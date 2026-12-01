import { expect, it, vi } from 'vitest';
import { createNativeInlineSources } from '../../src/desktop/nativeInlineSources';
import type { VaultContentScope } from '../../src/application/vaultContent';
import type { VaultContentRequest } from '../../src/documents/vaultContent';
import { createHash } from 'node:crypto';
import type { SourceWitness } from '../../src/editor/sourceWitness';

function fixture() {
  let scope: VaultContentScope = {
    vaultId: 'vault',
    generation: 1,
    inventoryStale: false,
    paths: [
      'notes/note.mdx',
      'ui/counter.js',
      'ui/label.ts',
      ...Array.from({ length: 60 }, (_, i) => 'unrelated-' + i + '.md'),
    ],
  };
  const live = new Map<string, SourceWitness>();
  const disk = new Map([
    ['ui/counter.js', 'export const count = 1'],
    ['ui/label.ts', 'export const label = "A"'],
  ]);
  const read = vi.fn(async ({ vaultId, paths }: VaultContentRequest) => ({
    vaultId,
    consumed: paths.length,
    entries: paths.map((path) =>
      disk.has(path)
        ? {
            path,
            status: 'read',
            source: disk.get(path),
            revision: createHash('sha256')
              .update(disk.get(path)!)
              .digest('hex'),
          }
        : { path, status: 'unavailable' },
    ),
  }));
  const ports = {
    contentScope: () => scope,
    contentLive: (path: string) => live.get(path) ?? null,
    readVaultSources: read,
  };
  const graph = createNativeInlineSources(ports)('notes/note.mdx', {
    'notes/note.mdx': '<Counter />',
  });
  return {
    graph,
    read,
    live,
    disk,
    changeScope: (patch: Partial<VaultContentScope>) => {
      scope = { ...scope, ...patch };
    },
  };
}

it('reads only traversed imports and prefers accepted live sources', async () => {
  const { graph, live, read } = fixture();
  live.set('ui/label.ts', {
    sessionId: 'live',
    editorRevision: 7,
    source: 'export const label = "B"',
  });
  expect(await graph.resolve('../ui/counter', 'notes/note.mdx')).toEqual({
    path: 'ui/counter.js',
    source: 'export const count = 1',
  });
  expect(await graph.resolve('./label', 'ui/counter.js')).toEqual({
    path: 'ui/label.ts',
    source: 'export const label = "B"',
  });
  expect(read.mock.calls.map(([request]) => request.paths)).toEqual([
    ['ui/counter.js'],
  ]);
  expect(await graph.current()).toBe(true);
  live.set('ui/label.ts', {
    sessionId: 'live',
    editorRevision: 8,
    source: 'export const label = "C"',
  });
  expect(await graph.current()).toBe(false);
});

it('rejects unauthorized and unknown importer paths before any read', async () => {
  const { graph, read, changeScope } = fixture();
  await expect(
    graph.resolve('../../escape', 'notes/note.mdx'),
  ).rejects.toThrow();
  await expect(graph.resolve('../ui/label', 'forged.mdx')).rejects.toThrow();
  await expect(graph.resolve('../missing', 'notes/note.mdx')).rejects.toThrow();
  changeScope({ inventoryStale: true });
  await expect(
    graph.resolve('../ui/counter', 'notes/note.mdx'),
  ).rejects.toThrow();
  expect(read).not.toHaveBeenCalled();
});

it('checks new higher-priority candidates and rereads a closed module changed in place', async () => {
  const { graph, disk, changeScope } = fixture();
  await graph.resolve('../ui/counter', 'notes/note.mdx');
  disk.set('ui/counter.js', 'export const count = 2');
  expect(await graph.current()).toBe(false);
  disk.set('ui/counter.js', 'export const count = 1');
  changeScope({ paths: ['notes/note.mdx', 'ui/counter.ts', 'ui/counter.js'] });
  expect(await graph.current()).toBe(false);
});

it('discards a late vault read after the authorization scope changes', async () => {
  const { graph, read, changeScope } = fixture();
  let resolve!: (value: Awaited<ReturnType<typeof read>>) => void;
  read.mockImplementationOnce(
    () =>
      new Promise((yes) => {
        resolve = yes;
      }),
  );
  const pending = graph.resolve('../ui/counter', 'notes/note.mdx');
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  changeScope({ vaultId: 'replacement' });
  resolve({
    vaultId: 'vault',
    consumed: 1,
    entries: [
      {
        path: 'ui/counter.js',
        status: 'read',
        source: 'stale',
        revision: 'a'.repeat(64),
      },
    ],
  });
  await expect(pending).rejects.toThrow('scope changed');
});

it('never binds an old compile to a replacement vault on its first import', async () => {
  const { graph, read, changeScope } = fixture();
  changeScope({ vaultId: 'replacement' });
  await expect(
    graph.resolve('../ui/counter', 'notes/note.mdx'),
  ).rejects.toThrow('scope changed');
  expect(read).not.toHaveBeenCalled();
});

it('rejects imported source bytes that do not match the disk revision', async () => {
  const { graph, read } = fixture();
  read.mockResolvedValueOnce({
    vaultId: 'vault',
    consumed: 1,
    entries: [
      {
        path: 'ui/counter.js',
        status: 'read',
        source: 'unverified',
        revision: 'a'.repeat(64),
      },
    ],
  });
  await expect(
    graph.resolve('../ui/counter', 'notes/note.mdx'),
  ).rejects.toThrow('digest');
});

import { createHash, webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeVaultContent } from '../../src/documents/vaultContent';
beforeEach(() => vi.stubGlobal('crypto', webcrypto));
afterEach(() => vi.unstubAllGlobals());
import { parseSourceWikilinks } from '../../src/links/workspaceLinks';
import { VaultContent } from '../../src/application/vaultContent';
import type { VaultContentRequest } from '../../src/documents/vaultContent';
import type { SourceWitness } from '../../src/editor/sourceWitness';
import { indexFileReferences } from '../../src/links/referenceIndex';
import { proposeReferencePatches } from '../../src/links/referencePlanner';

const revision = (source: string) =>
  createHash('sha256').update(source).digest('hex');
const vaultId = 'c'.repeat(32);
const target = 'Target.md';

function reply(request: VaultContentRequest, source: (p: string) => string) {
  return {
    vaultId: request.vaultId,
    consumed: request.paths.length,
    entries: request.paths.map((path) => ({
      path,
      status: 'read',
      source: source(path),
      revision: revision(source(path)),
    })),
  };
}
function fixture(
  paths: string[],
  read: (r: VaultContentRequest) => Promise<unknown>,
) {
  const scope = { vaultId, generation: 1, paths, inventoryStale: false };
  const live = new Map<string, SourceWitness>();
  const index = new VaultContent({
    scope: () => scope,
    live: (path) => live.get(path) ?? null,
    read,
    changed: () => {},
  });
  return { index, scope, live };
}

describe('vault content discovery', () => {
  it('finds an unopened note beyond the grant limit with exact aliased backlink', async () => {
    const paths = [
      target,
      ...Array.from({ length: 38 }, (_, i) => `Notes/${i}.md`),
    ];
    const last = paths.at(-1)!;
    const source = '\uFEFF# A\r\nUNIQUE sentence [[Target|go here]]';
    const requests: string[][] = [];
    const { index, live } = fixture(paths, async (r) => {
      requests.push([...r.paths]);
      return reply(r, (path) => (path === last ? source : '`[[Target]]`'));
    });
    live.set(target, {
      sessionId: 'target',
      editorRevision: 0,
      source: 'current',
    });
    await index.start('unique SENTENCE', target);
    const state = index.state();
    expect(state.phase).toBe('done');
    expect(state.checked).toBe(39);
    expect(requests.flat()).toEqual(paths.slice(1));
    expect(requests.every((p) => p.length <= 8)).toBe(true);
    expect(state.search.map((hit) => hit.path)).toEqual([last]);
    expect(state.backlinks).toHaveLength(1);
    const hit = state.backlinks[0]!;
    expect(hit.displayText).toBe('go here');
    expect(source.slice(hit.from, hit.to)).toBe('[[Target|go here]]');
    vi.stubGlobal('crypto', webcrypto);
    expect(index.currentHit(hit)).toBe(true);
    const opened = { sessionId: 'opened', editorRevision: 0, source };
    live.set(last, opened);
    expect(await index.locate(hit, last, opened)).toEqual({
      from: hit.from,
      to: hit.to,
    });
    const edited = {
      ...opened,
      editorRevision: 1,
      source: source + ' changed elsewhere',
    };
    live.set(last, edited);
    expect(await index.locate(hit, last, edited)).toBeNull();
  });

  it('uses the accepted overlay if the note opens while disk is being read', async () => {
    let finish!: (value: unknown) => void;
    let request!: VaultContentRequest;
    const { index, live } = fixture([target], (r) => {
      request = r;
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    const pending = index.start('accepted', null);
    await Promise.resolve();
    live.set(target, { sessionId: 'a', editorRevision: 2, source: 'accepted' });
    finish(reply(request, () => 'obsolete'));
    await pending;
    expect(index.state().search.map((hit) => hit.path)).toEqual([target]);
  });
});

describe('bounded vault content coverage', () => {
  it('discards late results across vaults and serializes replacement reads', async () => {
    let finish!: () => void;
    let active = 0;
    let max = 0;
    const calls: string[] = [];
    const { index, scope } = fixture([target], async (r) => {
      active++;
      max = Math.max(max, active);
      calls.push(r.vaultId);
      if (calls.length === 1)
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
      active--;
      return reply(r, () =>
        r.vaultId === vaultId ? 'old value' : 'new value',
      );
    });
    const first = index.start('old', null);
    await Promise.resolve();
    scope.vaultId = 'b'.repeat(32);
    const second = index.start('old', null);
    finish();
    await Promise.all([first, second]);
    expect(max).toBe(1);
    expect(calls).toEqual([vaultId, scope.vaultId]);
    expect(index.state().search).toHaveLength(0);
    expect(index.state().phase).toBe('done');
  });

  it('reports withheld rows and invalid source syntax while retaining genuine body hits', async () => {
    const paths = [
      target,
      'Other/Target.md',
      'Unreadable.md',
      'Broken.mdx',
      'Links.md',
    ];
    const { index } = fixture(paths, async (r) => {
      const first = r.paths[0]!;
      if (first === 'Unreadable.md')
        return {
          vaultId,
          consumed: 1,
          entries: [{ path: first, status: 'unavailable' }],
        };
      return reply({ ...r, paths: [first] }, () =>
        first === 'Broken.mdx'
          ? '[[Target]] {'
          : first === 'Links.md'
            ? '[[Target]] and [[Other/Target]]'
            : '',
      );
    });
    await index.start('[[target]]', target);
    expect(index.state()).toMatchObject({
      phase: 'done',
      checked: 5,
      unavailable: 1,
      limited: 1,
      backlinks: [],
    });
    expect(index.state().search.map((h) => h.path)).toEqual([
      'Broken.mdx',
      'Links.md',
    ]);
  });

  it('stops at a bounded byte tranche and can continue explicitly', async () => {
    const paths = Array.from({ length: 24 }, (_, i) => `n${i}.md`);
    const { index } = fixture(paths, async (r) =>
      reply({ ...r, paths: r.paths.slice(0, 2) }, () => 'x'.repeat(500000)),
    );
    await index.start('absent', null);
    expect(index.state().phase).toBe('paused');
    expect(index.state().checked).toBeGreaterThan(0);
    expect(index.state().checked).toBeLessThan(paths.length);
    await index.more();
    expect(index.state()).toMatchObject({ phase: 'done', checked: 24 });
  });

  it('rejects stale inventory and malformed prefix envelopes', async () => {
    const read = vi.fn(async (r: VaultContentRequest) => ({
      ...reply(r, () => ''),
      consumed: 0,
    }));
    const { index, scope } = fixture([target], read);
    scope.inventoryStale = true;
    await index.start('q', target);
    expect(read).not.toHaveBeenCalled();
    scope.inventoryStale = false;
    await index.start('q', target);
    expect(index.state()).toMatchObject({ phase: 'unavailable', checked: 0 });
    const r = { vaultId, paths: [target] };
    const good = reply(r, () => '﻿abc');
    expect(decodeVaultContent(r, good)).toHaveLength(1);
    for (const invalid of [
      { ...good, vaultId: 'other' },
      { ...good, entries: [{ ...good.entries[0], path: 'other.md' }] },
      { ...good, entries: [{ ...good.entries[0], revision: 'x' }] },
      { ...good, entries: [{ ...good.entries[0], source: '\ud800' }] },
    ])
      expect(() => decodeVaultContent(r, invalid)).toThrow();
  });
});

describe('reference move snapshots', () => {
  it('does not read live text beyond the reference budget', async () => {
    const accepted = Array.from({ length: 8 }, (_, i) => `Notes/${i}.md`);
    const omitted = 'Omitted.md';
    const { index, live } = fixture([target, ...accepted, omitted], async (r) =>
      reply(r, () => ''),
    );
    const source = 'x'.repeat(500_000);
    for (const path of accepted)
      live.set(path, { sessionId: path, editorRevision: 0, source });
    const omittedText = vi.fn(() => 'Unavailable to this capture');
    live.set(omitted, {
      sessionId: omitted,
      editorRevision: 0,
      get source() {
        return omittedText();
      },
    });

    const input = (await index.captureReferenceInput())!;
    expect(input.catalog.at(-1)).toBe(omitted);
    expect(input.sources.map((row) => row.logicalPath)).toEqual([
      target,
      ...accepted,
    ]);
    expect(omittedText).not.toHaveBeenCalled();
  });

  it('preserves the catalog and marks withheld source as incomplete coverage', async () => {
    const hidden = 'Hidden.md';
    const { index } = fixture([target, hidden], async (r) => {
      const packet = reply(r, () => '# Title');
      return {
        ...packet,
        entries: [packet.entries[0], { path: hidden, status: 'unavailable' }],
      };
    });
    const input = (await index.captureReferenceInput())!;
    expect(input.catalog).toEqual([target, hidden]);
    expect(indexFileReferences(input)).toMatchObject({
      status: 'indexed',
      complete: false,
      sources: expect.arrayContaining([
        expect.objectContaining({ logicalPath: hidden, coverage: 'omitted' }),
      ]),
    });
  });

  it('rejects well-formed closed source with a mismatched digest', async () => {
    const { index } = fixture([target], async (r) => {
      const packet = reply(r, () => '# Original');
      packet.entries[0]!.revision = revision('# Different');
      return packet;
    });
    expect(await index.captureReferenceInput()).toBeNull();
  });

  it('uses the exact live MDX and verified unopened sources for both link directions', async () => {
    const note = 'notes/lesson.mdx';
    const module = 'notes/diagram.tsx';
    const inbound = 'Index.md';
    const source =
      '\uFEFFimport Diagram from "./diagram"\r\n\r\n<Diagram />\r\n';
    const reader = vi.fn(async (r: VaultContentRequest) =>
      reply(r, (path) =>
        path === inbound
          ? '[Lesson](notes/lesson.mdx)\r\n'
          : 'export default () => null;',
      ),
    );
    const { index, live } = fixture([note, module, inbound], reader);
    const witness = { sessionId: 'live', editorRevision: 3, source };
    live.set(note, witness);

    const captured = await index.captureReferenceInput();
    expect(captured?.sources).toContainEqual({
      logicalPath: note,
      source,
      witness,
    });
    expect(reader.mock.calls.flatMap(([r]) => r.paths)).toEqual([
      module,
      inbound,
    ]);
    const plan = proposeReferencePatches(
      indexFileReferences(captured!),
      captured!,
      [{ from: note, to: 'archive/deep/lesson.mdx' }],
    );
    expect(plan).toMatchObject({
      proposals: expect.arrayContaining([
        expect.objectContaining({
          patches: expect.arrayContaining([
            expect.objectContaining({
              expected: './diagram',
              replacement: '../../notes/diagram.tsx',
            }),
          ]),
        }),
        expect.objectContaining({
          patches: expect.arrayContaining([
            expect.objectContaining({
              expected: 'notes/lesson.mdx',
              replacement: './archive/deep/lesson.mdx',
            }),
          ]),
        }),
      ]),
    });
  });

  it.each(['accepted source', 'inventory generation'])(
    'retires a capture when %s changes while a closed note is read',
    async (change) => {
      let finish!: (value: unknown) => void;
      let request!: VaultContentRequest;
      let entered!: () => void;
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const { index, live, scope } = fixture([target, 'Other.md'], (r) => {
        request = r;
        return new Promise((resolve) => {
          finish = resolve;
          entered();
        });
      });
      live.set(target, { sessionId: 'live', editorRevision: 1, source: 'old' });
      const task = index.captureReferenceInput();
      await started;
      if (change === 'accepted source')
        live.set(target, {
          sessionId: 'live',
          editorRevision: 2,
          source: 'new',
        });
      else scope.generation++;
      finish(reply(request, () => '[Target](Target.md)'));
      expect(await task).toBeNull();
    },
  );
});

it('retains the legacy empty projection but reports an exhausted syntax walk for discovery', async () => {
  const deep = '> '.repeat(80) + '[[Target]]';
  expect(parseSourceWikilinks(deep, 'Deep.md')).toEqual([]);
  const { index } = fixture([target, 'Deep.md'], async (r) =>
    reply(r, (p) => (p === 'Deep.md' ? deep : '')),
  );
  await index.start('', target);
  expect(index.state()).toMatchObject({
    phase: 'done',
    limited: 1,
    backlinks: [],
  });
});

it('rejects a mismatched well-formed content digest before publishing any row from that reply', async () => {
  vi.stubGlobal('crypto', webcrypto);
  const { index } = fixture([target, 'Other.md'], async (request) => {
    const packet = reply(request, () => 'needle');
    packet.entries[1]!.revision = revision('another note');
    return packet;
  });
  await index.start('needle', null);
  expect(index.state()).toMatchObject({
    phase: 'unavailable',
    checked: 0,
    search: [],
  });
});

import { expect, it, vi } from 'vitest';
import {
  createNativeWorkspace,
  type NativeWorkspacePorts,
} from '../../src/application/nativeWorkspace';
import {
  inventoryPorts,
  type InventoryFixtureReader,
} from '../helpers/nativeInventory';

function setup() {
  let sequence = 0;
  const metadata = vi.fn<InventoryFixtureReader>(async (vaultId) => ({
    vaultId,
    entries: [
      { kind: 'directory', logicalPath: 'folder' },
      { kind: 'file', logicalPath: 'folder/unopened.js', bytes: 8 },
      { kind: 'file', logicalPath: 'edit.md', bytes: 3 },
    ],
  }));
  const ports = {
    chooseVault: vi.fn<NativeWorkspacePorts['chooseVault']>(async () => ({
      vaultId: 'one',
      displayPath: 'one',
    })),
    vaultInventory: metadata,
    readVaultSources:
      vi.fn<NonNullable<NativeWorkspacePorts['readVaultSources']>>(),
    openVaultSources: vi.fn<NativeWorkspacePorts['openVaultSources']>(
      async (vaultId, paths) => ({
        vaultId,
        status: 'acquired',
        documents: paths.map((logicalPath) => ({
          id: 'grant-' + logicalPath,
          revision: 'rev',
          name: logicalPath,
          logicalPath,
          displayPath: logicalPath,
          source: 'old',
          durabilityWarning: false,
        })),
      }),
    ),
    createVaultSource: vi.fn<NativeWorkspacePorts['createVaultSource']>(),
    close: vi.fn<NativeWorkspacePorts['close']>(),
    save: vi.fn<NativeWorkspacePorts['save']>(async () => ({
      revision: 'new',
      durable: true,
    })),
  };
  return {
    ports,
    workspace: createNativeWorkspace(
      inventoryPorts(ports),
      () => 'session-' + ++sequence,
    ),
  };
}
it('keeps unopened content reads independent of typing, identical metadata sweeps and the grant budget', async () => {
  const { ports, workspace: w } = setup();
  expect(w.contentScope()).toBeNull();
  expect(w.supportsVaultContent).toBe(true);
  await w.choose();
  const scope = w.contentScope()!;
  expect(scope.paths).toEqual(['edit.md', 'folder/unopened.js']);
  expect(Object.isFrozen(scope.paths)).toBe(true);
  let deliver!: (value: unknown) => void;
  ports.readVaultSources.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        deliver = resolve;
      }),
  );
  const reading = w.readVaultSources({
    vaultId: 'one',
    paths: ['folder/unopened.js'],
  });
  expect(w.state().operation).toBeNull();
  expect(ports.openVaultSources).not.toHaveBeenCalled();
  const id = await w.open('edit.md');
  const session = w.session(id);
  session.publish({ expected: session.witness, source: 'new' });
  await w.controller.flush(id);
  await w.refreshInventory();
  expect(w.contentScope()).toBe(scope);
  const reply = { observed: true };
  deliver(reply);
  await expect(reading).resolves.toBe(reply);
  expect(ports.openVaultSources).toHaveBeenCalledTimes(1);
  expect(w.session(id).witness.source).toBe('new');
});
it('rejects retired reads and advances generation only for vault, catalog or stale transitions', async () => {
  const { ports, workspace: w } = setup();
  await w.choose();
  const initial = w.contentScope()!;
  let deliver!: (value: unknown) => void;
  ports.readVaultSources.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        deliver = resolve;
      }),
  );
  const req = { vaultId: 'one', paths: ['edit.md'] };
  const reading = w.readVaultSources(req);
  ports.vaultInventory.mockResolvedValueOnce({
    vaultId: 'one',
    entries: [{ kind: 'file', logicalPath: 'edit.md', bytes: 9 }],
  });
  await w.refreshInventory();
  expect(w.contentScope()!.generation).toBeGreaterThan(initial.generation);
  deliver('retired');
  await expect(reading).rejects.toThrow();
  const changed = w.contentScope()!;
  ports.vaultInventory.mockRejectedValueOnce(Error('read failure'));
  await expect(w.refreshInventory()).rejects.toThrow();
  expect(w.contentScope()).toMatchObject({
    inventoryStale: true,
    paths: changed.paths,
  });
  expect(w.contentScope()!.generation).toBeGreaterThan(changed.generation);
  await expect(w.readVaultSources(req)).rejects.toThrow();
  expect(ports.readVaultSources).toHaveBeenCalledTimes(1);
  await w.refreshInventory();
  const fresh = w.contentScope()!;
  expect(fresh.inventoryStale).toBe(false);
  ports.readVaultSources.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        deliver = resolve;
      }),
  );
  const replaced = w.readVaultSources(req);
  await w.choose();
  expect(w.contentScope()!.generation).toBeGreaterThan(fresh.generation);
  deliver('old vault');
  await expect(replaced).rejects.toThrow();
  await expect(
    w.readVaultSources({ vaultId: 'other', paths: ['edit.md'] }),
  ).rejects.toThrow();
});

it('changes the scope for a size-only edit and reports a missing content reader', async () => {
  const { ports } = setup();
  const { readVaultSources: omitted, ...withoutReader } = ports;
  const w = createNativeWorkspace(
    inventoryPorts(withoutReader),
    () => 'unused',
  );
  await w.choose();
  const initial = w.contentScope()!;
  expect(w.supportsVaultContent).toBe(false);
  await expect(
    w.readVaultSources({ vaultId: 'one', paths: ['edit.md'] }),
  ).rejects.toThrow();
  expect(omitted).not.toHaveBeenCalled();
  ports.vaultInventory.mockResolvedValueOnce({
    vaultId: 'one',
    entries: [
      { kind: 'file', logicalPath: 'edit.md', bytes: 4 },
      { kind: 'directory', logicalPath: 'folder' },
      { kind: 'file', logicalPath: 'folder/unopened.js', bytes: 8 },
    ],
  });
  await w.refreshInventory();
  expect(w.contentScope()!.paths).toEqual(initial.paths);
  expect(w.contentScope()!.generation).toBeGreaterThan(initial.generation);
});

it('tracks live witnesses across editing and close without involving unopened catalog paths', async () => {
  const { workspace: w } = setup();
  await w.choose();
  expect(w.contentLive('folder/unopened.js')).toBeNull();
  const id = await w.open('edit.md');
  const session = w.session(id);
  expect(w.contentLive('edit.md')).toEqual(session.witness);
  const updated = session.publish({
    expected: session.witness,
    source: 'accepted edit',
  });
  expect(w.contentVersions()).toEqual([
    ['edit.md', id, updated.editorRevision],
  ]);
  expect(w.contentLive('edit.md')).toEqual(updated);
  await w.close(id);
  expect(w.contentLive('edit.md')).toBeNull();
  expect(w.contentVersions()).toEqual([]);
});

it('retains the grant from a delayed open without selecting it after the navigation request expires', async () => {
  const { workspace: w, ports } = setup();
  await w.choose();
  const original = await w.open('edit.md');
  let deliver!: (
    result: Awaited<ReturnType<NativeWorkspacePorts['openVaultSources']>>,
  ) => void;
  ports.openVaultSources.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        deliver = resolve;
      }),
  );
  let current = true;
  const opening = w.open('folder/unopened.js', () => current);
  current = false;
  deliver({
    vaultId: 'one',
    status: 'acquired',
    documents: [
      {
        id: 'later',
        revision: 'rev',
        name: 'unopened.js',
        logicalPath: 'folder/unopened.js',
        displayPath: 'folder/unopened.js',
        source: 'export {}',
        durabilityWarning: false,
      },
    ],
  });
  const retained = await opening;
  expect(w.state().selectedSessionId).toBe(original);
  expect(w.session(retained).witness.source).toBe('export {}');
  expect(ports.close).not.toHaveBeenCalled();
});

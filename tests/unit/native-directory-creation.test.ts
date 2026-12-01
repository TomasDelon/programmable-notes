import { expect, it, vi } from 'vitest';
import { createNativeProduct } from '../../src/application/nativeProduct';
import { defaultDesktopContext } from '../../src/documents/context';
import {
  createNativeWorkspace,
  type NativeWorkspacePorts,
} from '../../src/application/nativeWorkspace';

const token = 'a'.repeat(32);
const file = { kind: 'file' as const, logicalPath: 'note.mdx', bytes: 12 };
const directory = { kind: 'directory' as const, logicalPath: 'Projects' };
function setup() {
  let entries: unknown[] = [file];
  const ports = {
    chooseVault: async () => ({ vaultId: 'vault', displayPath: '/label' }),
    vaultInventory: vi.fn(async () => ({
      status: 'page',
      vaultId: 'vault',
      sweepId: token,
      sequence: 0,
      entries,
      nextCursor: null,
    })),
    createVaultDirectory: vi.fn(
      async (input: {
        vaultId: string;
        operationId: string;
        path: string;
      }): Promise<unknown> => {
        entries = [file, { kind: 'directory', logicalPath: input.path }];
        return {
          status: 'created',
          vaultId: input.vaultId,
          operationId: input.operationId,
          directory: { logicalPath: input.path, durabilityWarning: false },
        };
      },
    ),
    openVaultSources: vi.fn(async () => ({
      status: 'acquired' as const,
      vaultId: 'vault',
      documents: [
        {
          id: 'grant',
          revision: 'disk',
          name: 'note.mdx',
          logicalPath: 'note.mdx',
          displayPath: '/label/note.mdx',
          source: '\uFEFF# Exact\r\n',
          durabilityWarning: false,
        },
      ],
    })),
    createVaultSource: vi.fn(async () => {
      throw Error('No source creation');
    }),
    close: vi.fn(async () => {}),
    save: vi.fn(async () => ({ revision: 'saved', durable: true })),
  };
  const workspace = createNativeWorkspace(
    ports as NativeWorkspacePorts,
    () => 'session',
  );
  return {
    ports,
    workspace,
    setEntries: (next: unknown[]) => {
      entries = next;
    },
  };
}
it('observes actual directory metadata without acquiring source grants or inventing bytes', async () => {
  const s = setup();
  s.setEntries([file, directory]);
  await s.workspace.choose();
  expect(s.workspace.state().inventory?.entries).toEqual([directory, file]);
  await expect(s.workspace.open('Projects')).rejects.toThrow();
  s.setEntries([{ kind: 'directory', logicalPath: 'trap.mdx' }]);
  await s.workspace.refreshInventory();
  await expect(s.workspace.open('trap.mdx')).rejects.toThrow();
  expect(s.ports.openVaultSources).not.toHaveBeenCalled();
});
it('creates a correlated directory then observes it while retaining the exact selected source owner', async () => {
  const s = setup();
  await s.workspace.choose();
  const id = await s.workspace.open('note.mdx');
  const session = s.workspace.session(id);
  const result = await s.workspace.createDirectory!('Projects');
  expect(result).toEqual({
    logicalPath: 'Projects',
    durabilityWarning: false,
    observed: true,
  });
  const [input] = s.ports.createVaultDirectory.mock.calls[0]!;
  expect(input).toEqual({
    vaultId: 'vault',
    operationId: expect.stringMatching(/^[a-f0-9]{32}$/),
    path: 'Projects',
  });
  await s.workspace.createDirectory!('Other');
  expect(s.ports.createVaultDirectory.mock.calls[1]![0].operationId).not.toBe(
    input.operationId,
  );
  expect(s.workspace.session(id)).toBe(session);
  expect(session.witness.source).toBe('\uFEFF# Exact\r\n');
  expect(s.workspace.state().selectedSessionId).toBe(id);
  expect(s.ports.openVaultSources).toHaveBeenCalledTimes(1);
  expect(s.ports.createVaultSource).not.toHaveBeenCalled();
  expect(s.ports.save).not.toHaveBeenCalled();
  expect(s.ports.close).not.toHaveBeenCalled();
});
it.each(['uncertain', 'lost', 'foreign-id', 'malformed'])(
  'keeps %s mkdir sticky even when later inventory contains the same pathname',
  async (fault) => {
    const s = setup();
    await s.workspace.choose();
    s.ports.createVaultDirectory.mockImplementationOnce(async (input) => {
      if (fault === 'lost') throw Error('lost reply');
      if (fault === 'malformed')
        return {
          status: 'created',
          vaultId: 'vault',
          operationId: input.operationId,
          directory: { logicalPath: input.path, durabilityWarning: false },
          extra: true,
        };
      return {
        status: 'uncertain',
        vaultId: 'vault',
        operationId:
          fault === 'foreign-id' ? 'b'.repeat(32) : input.operationId,
        path: input.path,
      };
    });
    await expect(s.workspace.createDirectory!('Projects')).rejects.toThrow(
      /unconfirmed|uncertain/i,
    );
    s.setEntries([file, directory]);
    await s.workspace.reconcileInventory(new AbortController().signal);
    expect(s.workspace.state().inventory?.entries).toContainEqual(directory);
    expect(s.workspace.state().unresolvedCleanup).toBe(1);
    await expect(s.workspace.createDirectory!('Projects')).rejects.toThrow();
    expect(s.ports.createVaultDirectory).toHaveBeenCalledTimes(1);
    expect(() => s.workspace.beginAggregateClose()).toThrow();
  },
);
it('retains confirmed creation if the later listing fails, without an optimistic row or resubmission', async () => {
  const s = setup();
  await s.workspace.choose();
  s.ports.vaultInventory.mockRejectedValueOnce(Error('listing unavailable'));
  const result = await s.workspace.createDirectory!('Projects');
  expect(result).toEqual({
    logicalPath: 'Projects',
    durabilityWarning: false,
    observed: false,
  });
  expect(s.workspace.state().inventory?.entries).toEqual([file]);
  expect(s.workspace.state().inventoryStale).toBe(true);
  expect(s.workspace.state().unresolvedCleanup).toBe(0);
  expect(s.ports.createVaultDirectory).toHaveBeenCalledTimes(1);
});
it('keeps confirmed collision retryable with a fresh correlation ID and refuses invalid paths before dispatch', async () => {
  const s = setup();
  await s.workspace.choose();
  s.ports.createVaultDirectory.mockImplementationOnce(async (input) => ({
    status: 'refused',
    ...input,
    code: 'conflict',
  }));
  await expect(s.workspace.createDirectory!('Projects')).rejects.toThrow(
    /refused|conflict/i,
  );
  expect(s.workspace.state().unresolvedCleanup).toBe(0);
  await s.workspace.createDirectory!('Projects');
  for (const path of [
    '/outside',
    '../outside',
    'a//b',
    'a\\b',
    '.git',
    'a/'.repeat(16) + 'b',
  ])
    await expect(s.workspace.createDirectory!(path)).rejects.toThrow();
  expect(s.ports.createVaultDirectory).toHaveBeenCalledTimes(2);
});
it('does not dispatch mkdir while current input is unapplied, and never marks its source session closing', async () => {
  const s = setup();
  await s.workspace.choose();
  const id = await s.workspace.open('note.mdx');
  s.workspace.controller.setUnapplied(id, true);
  await expect(s.workspace.createDirectory!('Projects')).rejects.toThrow();
  expect(s.ports.createVaultDirectory).not.toHaveBeenCalled();
  expect(s.workspace.controller.state(id).phase).toBe('open');
});
it.each(
  [
    [{ logicalPath: 'missing-kind.mdx', bytes: 1 }],
    [{ kind: 'directory', logicalPath: 'folder', bytes: 0 }],
    [
      { kind: 'file', logicalPath: 'same.mdx', bytes: 1 },
      { kind: 'directory', logicalPath: 'same.mdx' },
    ],
  ].map((entries) => ({ entries })),
)(
  'rejects malformed or cross-kind duplicate complete inventory candidates',
  async ({ entries }) => {
    const s = setup();
    await s.workspace.choose();
    s.setEntries(entries);
    await expect(s.workspace.refreshInventory()).rejects.toThrow();
    expect(s.workspace.state().inventory?.entries).toEqual([file]);
  },
);

it('keeps ordinary accepted autosaves available after an unknown mkdir while blocking structural work and close', async () => {
  const s = setup();
  await s.workspace.choose();
  const id = await s.workspace.open('note.mdx'),
    session = s.workspace.session(id);
  s.ports.createVaultDirectory.mockRejectedValueOnce(Error('lost'));
  await expect(s.workspace.createDirectory!('Projects')).rejects.toThrow(
    /unconfirmed/,
  );
  session.publish({
    expected: session.witness,
    source: session.witness.source + 'Still editing.',
  });
  await s.workspace.controller.flush(id);
  expect(s.ports.save).toHaveBeenCalledTimes(1);
  expect(s.workspace.controller.state(id).phase).toBe('open');
  await expect(s.workspace.close(id)).rejects.toThrow();
  await expect(s.workspace.open('another.mdx')).rejects.toThrow();
  expect(s.ports.close).not.toHaveBeenCalled();
  expect(s.ports.openVaultSources).toHaveBeenCalledTimes(1);
});
it('never restores a saved note hint that now identifies a directory, including source-shaped folder names', async () => {
  const s = setup();
  s.setEntries([{ kind: 'directory', logicalPath: 'note.mdx' }]);
  const initial = defaultDesktopContext();
  initial.status = 'ready';
  initial.warning = null;
  initial.writable = true;
  initial.context.lastVaultHint = {
    displayPath: '/label',
    relativePath: 'note.mdx',
  };
  const app = createNativeProduct(s.workspace, {
    setCloseState: async () => {},
    preserveAttempt: async () => ({ durable: true }),
    context: {
      initial,
      write: async () => ({ status: 'saved', warning: null }),
    },
  });
  const choice = await app.chooseVault();
  expect(choice?.restorePath()).toBeNull();
  expect(s.ports.openVaultSources).not.toHaveBeenCalled();
});
it.each(['created', 'refused', 'uncertain'])(
  'does not accept a foreign correlation ID on %s replies',
  async (status) => {
    const s = setup();
    await s.workspace.choose();
    s.ports.createVaultDirectory.mockImplementationOnce(async (input) =>
      status === 'created'
        ? {
            status,
            vaultId: input.vaultId,
            operationId: 'f'.repeat(32),
            directory: { logicalPath: input.path, durabilityWarning: false },
          }
        : status === 'refused'
          ? { status, ...input, operationId: 'f'.repeat(32), code: 'conflict' }
          : { status, ...input, operationId: 'f'.repeat(32) },
    );
    await expect(s.workspace.createDirectory!('Projects')).rejects.toThrow(
      /unconfirmed/,
    );
    expect(s.workspace.state().unresolvedCleanup).toBe(1);
  },
);

it('retains an already loaded source session when its former pathname is later observed as a directory', async () => {
  const s = setup();
  await s.workspace.choose();
  const id = await s.workspace.open('note.mdx'),
    session = s.workspace.session(id);
  s.setEntries([{ kind: 'directory', logicalPath: 'note.mdx' }]);
  await s.workspace.refreshInventory();
  expect(await s.workspace.open('note.mdx')).toBe(id);
  expect(s.workspace.session(id)).toBe(session);
  expect(session.witness.source).toBe('\uFEFF# Exact\r\n');
  expect(s.ports.openVaultSources).toHaveBeenCalledTimes(1);
  expect(s.ports.close).not.toHaveBeenCalled();
});

it('keeps close/update admission blocked through held and unknown mkdir without detaching or pausing accepted Source autosaves', async () => {
  const s = setup();
  let observed!: (
    state: import('../../src/product/productApplication').ProductCloseState,
  ) => void;
  const resolve = vi.fn(
    async (request: string, action: 'cancel' | 'commit') => ({
      request,
      status:
        action === 'cancel' ? ('cancelled' as const) : ('committing' as const),
      reason: null,
      state:
        action === 'cancel'
          ? { phase: 'idle' as const, request: null }
          : { phase: 'committing' as const, request },
    }),
  );
  const install = vi.fn(async () => ({ state: 'cancelled' }));
  const app = createNativeProduct(s.workspace, {
    setCloseState: async () => {},
    preserveAttempt: async () => ({ durable: true }),
    closeGuard: {
      observe: (changed) => {
        observed = changed;
        return () => {};
      },
      resolve,
    },
    updates: {
      check: async () => ({
        state: 'available',
        installedVersion: '0.1.2',
        availableVersion: '0.2.0',
        id: 'synthetic-update',
      }),
      install,
    },
  });
  const stop = app.subscribe(() => {});
  try {
    await app.chooseVault();
    await app.open('note.mdx');
    let fail!: (reason: Error) => void;
    const held = new Promise<unknown>((_yes, no) => {
      fail = no;
    });
    s.ports.createVaultDirectory.mockReturnValueOnce(held);
    const creating = app.createDirectory!('Projects');
    const rejected = expect(creating).rejects.toThrow(/unconfirmed/);
    await vi.waitFor(() =>
      expect(s.ports.createVaultDirectory).toHaveBeenCalledTimes(1),
    );
    const detach = vi.fn(() => true);
    for (const phase of ['held', 'unknown']) {
      if (phase === 'unknown') {
        fail(Error('lost'));
        await rejected;
      }
      await app.checkForUpdates!();
      expect(app.snapshot().updates?.canInstall).toBe(false);
      expect(await app.installUpdate!(detach)).toBe('editing');
      observed({ phase: 'requested', request: 'close-' + phase });
      expect(await app.prepareClose(detach)).toBe('editing');
      expect(detach).not.toHaveBeenCalled();
      expect(install).not.toHaveBeenCalled();
      expect(s.workspace.controller.state('session').phase).toBe('open');
      if (phase === 'held') {
        const source = app.session('session');
        source.publish({
          expected: source.witness,
          source: source.witness.source + 'While mkdir is held.',
        });
        await s.workspace.controller.flush('session');
        expect(s.ports.save).toHaveBeenCalledTimes(1);
        expect(s.ports.createVaultDirectory).toHaveBeenCalledTimes(1);
      }
    }
    expect(resolve.mock.calls.map((call) => call[1])).toEqual([
      'cancel',
      'cancel',
    ]);
    const session = app.session('session');
    session.publish({
      expected: session.witness,
      source: session.witness.source + 'Still saving.',
    });
    await s.workspace.controller.flush('session');
    expect(s.ports.save).toHaveBeenCalledTimes(2);
  } finally {
    stop();
  }
});

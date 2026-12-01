import { expect, it, vi } from 'vitest';
import { createNativeWorkspace } from '../../src/application/nativeWorkspace';
import { createNativeProduct } from '../../src/application/nativeProduct';
import type {
  NativeProductServices,
  ProductCloseState,
} from '../../src/product/productApplication';
import { inventoryPorts } from '../helpers/nativeInventory';
const source = '\uFEFF# Context\r\n\r\nExact history.\r\n';
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const tick = async () => {
  for (let i = 0; i < 40; i++) await Promise.resolve();
};
function fixture() {
  let closeChanged!: (state: ProductCloseState) => void;
  const contextWrite = vi.fn<(input: unknown) => Promise<unknown>>(
    async () => ({
      status: 'saved',
      warning: null,
    }),
  );
  let recentPaths: string[] = [];
  const recents = vi.fn(
    async (input: {
      action: 'read' | 'add' | 'remove' | 'move';
      vaultId: string;
      relativePath?: string;
    }) => {
      if (input.action === 'add' && !recentPaths.includes(input.relativePath!))
        recentPaths = [...recentPaths, input.relativePath!];
      if (input.action === 'remove')
        recentPaths = recentPaths.filter((path) => path !== input.relativePath);
      return recentPaths;
    },
  );
  const choose = vi.fn(
    async (): Promise<{ vaultId: string; displayPath: string } | null> => ({
      vaultId: 'vault',
      displayPath: '/synthetic/Notes',
    }),
  );
  const open = vi.fn(async () => ({
    status: 'acquired' as const,
    vaultId: 'vault',
    documents: [
      {
        id: 'grant',
        revision: 'disk-0',
        logicalPath: 'note.md',
        name: 'note.md',
        displayPath: '/synthetic/Notes/note.md',
        source,
        durabilityWarning: false,
      },
    ],
  }));
  const save = vi.fn(async () => ({ revision: 'disk-1', durable: true }));
  const inventory = vi.fn(async () => ({
    vaultId: 'vault',
    entries: [
      { kind: 'file' as const, logicalPath: 'note.md', bytes: source.length },
    ],
  }));
  const ports = inventoryPorts({
    chooseVault: choose,
    vaultInventory: inventory,
    openVaultSources: open,
    createVaultSource: async () => {
      throw Error('No create');
    },
    save,
    close: async () => {},
  });
  let sessions = 0;
  const workspace = createNativeWorkspace(ports, () =>
    ++sessions === 1 ? 'session' : `session-${sessions}`,
  );
  const services = {
    setCloseState: vi.fn(async () => {}),
    preserveAttempt: async () => ({ durable: true }),
    recents,
    context: {
      write: contextWrite,
      initial: {
        status: 'ready',
        writable: true,
        warning: null,
        context: {
          schema: 1,
          display: {
            mode: 'source',
            theme: 'dark',
            showComponentSource: false,
            corePlugins: { math: true, react: true },
          },
          lastVaultHint: {
            displayPath: '/synthetic/Notes',
            relativePath: 'note.md',
          },
        },
      },
    },
    closeGuard: {
      observe(changed: (state: ProductCloseState) => void) {
        closeChanged = changed;
        return () => {};
      },
      resolve: vi.fn(async (request: string, action: 'cancel' | 'commit') => ({
        request,
        status:
          action === 'cancel'
            ? ('cancelled' as const)
            : ('committing' as const),
        reason: null,
        state:
          action === 'cancel'
            ? { phase: 'idle' as const, request: null }
            : { phase: 'committing' as const, request },
      })),
    },
    updates: {
      check: async () => ({
        state: 'available',
        installedVersion: '0.1.2',
        availableVersion: '0.2.0',
        id: 'ticket',
      }),
      install: vi.fn(async () => ({ state: 'cancelled' })),
    },
  };
  const app = createNativeProduct(workspace, services as NativeProductServices);
  return {
    app,
    workspace,
    services,
    contextWrite,
    recents,
    inventory,
    choose,
    open,
    save,
    closeChanged: (state: ProductCloseState) => closeChanged(state),
  };
}
it('coordinates preference writes through the existing app and never opens a vault at startup', async () => {
  const h = fixture();
  expect(h.choose).not.toHaveBeenCalled();
  expect(h.open).not.toHaveBeenCalled();
  expect(h.app.writePreferences).toBeTypeOf('function');
  await h.app.writePreferences!({ mode: 'preview', theme: 'light' });
  expect(h.contextWrite).toHaveBeenCalledExactlyOnceWith({
    action: 'preferences',
    display: {
      mode: 'preview',
      theme: 'light',
      showComponentSource: false,
      corePlugins: { math: true, react: true },
    },
  });
  expect(h.save).not.toHaveBeenCalled();
});
it('does not dispatch an installer while an admitted preference transport remains held or rejects', async () => {
  const h = fixture(),
    held = deferred<unknown>();
  h.contextWrite.mockReturnValueOnce(held.promise);
  await h.app.checkForUpdates!();
  const write = h.app.writePreferences!({ mode: 'source', theme: 'light' });
  await tick();
  expect(h.app.snapshot().updates?.canInstall).toBe(false);
  expect(await h.app.installUpdate!(() => true)).toBe('editing');
  expect(h.services.updates.install).not.toHaveBeenCalled();
  held.reject(Error('Lost auxiliary reply'));
  await expect(write).rejects.toThrow('Lost auxiliary reply');
  expect(h.app.snapshot().error).toBeNull();
  expect(h.save).not.toHaveBeenCalled();
});
it('distinguishes cancelled OS authorization from a successful current metadata restore suggestion', async () => {
  const h = fixture();
  h.choose.mockResolvedValueOnce(null);
  expect(await h.app.chooseVault()).toBeUndefined();
  expect(h.contextWrite).not.toHaveBeenCalled();
  expect(h.open).not.toHaveBeenCalled();
});

it('offers a one-shot path only after fresh OS authorization and complete current metadata', async () => {
  const h = fixture();
  const choice = await h.app.chooseVault();
  expect(h.choose).toHaveBeenCalledTimes(1);
  expect(h.open).not.toHaveBeenCalled();
  expect(choice?.restorePath()).toBe('note.md');
  expect(choice?.restorePath()).toBeNull();
  await tick();
  expect(h.contextWrite).toHaveBeenLastCalledWith({
    action: 'remember',
    vaultId: 'vault',
    relativePath: 'note.md',
  });
});
it('does not restore an old hint after a later model selection or different authorized vault', async () => {
  const h = fixture();
  const choice = await h.app.chooseVault();
  await h.app.open('note.md');
  expect(choice?.restorePath()).toBeNull();
  expect(h.workspace.session('session').witness.source).toBe(source);
  const other = fixture();
  other.choose.mockResolvedValueOnce({
    vaultId: 'vault',
    displayPath: '/synthetic/Different',
  });
  expect((await other.app.chooseVault())?.restorePath()).toBeNull();
  await tick();
  expect(other.contextWrite).toHaveBeenCalledWith({
    action: 'remember',
    vaultId: 'vault',
    relativePath: null,
  });
});
it('holds aggregate close until an admitted auxiliary write physically settles', async () => {
  const h = fixture(),
    held = deferred<unknown>();
  const unsubscribe = h.app.subscribe(() => {});
  h.contextWrite.mockReturnValueOnce(held.promise);
  const write = h.app.writePreferences!({ mode: 'source', theme: 'light' });
  await tick();
  h.closeChanged({ phase: 'requested', request: 'nonce' });
  const close = h.app.prepareClose(() => true);
  await tick();
  expect(h.services.closeGuard.resolve).not.toHaveBeenCalled();
  held.resolve({ status: 'saved', warning: null });
  await write;
  expect(await close).toBe('committing');
  unsubscribe();
});
it('bounds rapid auxiliary preferences to the active call and newest queued display', async () => {
  const h = fixture(),
    held = deferred<unknown>();
  h.contextWrite.mockReturnValueOnce(held.promise);
  const first = h.app.writePreferences!({ mode: 'source', theme: 'dark' });
  await tick();
  const second = h.app.writePreferences!({ mode: 'preview', theme: 'dark' });
  const third = h.app.writePreferences!({ mode: 'source', theme: 'light' });
  await tick();
  expect(h.contextWrite).toHaveBeenCalledTimes(1);
  held.resolve({ status: 'saved', warning: null });
  await Promise.all([first, second, third]);
  expect(h.contextWrite).toHaveBeenCalledTimes(2);
  expect(h.contextWrite.mock.calls[1]![0]).toMatchObject({
    action: 'preferences',
    display: { mode: 'source', theme: 'light' },
  });
});
it('publishes update availability changes when auxiliary work starts and completes without a fresh check', async () => {
  const h = fixture(),
    held = deferred<unknown>(),
    availability: boolean[] = [];
  const unsubscribe = h.app.subscribe(() =>
    availability.push(h.app.snapshot().updates?.canInstall === true),
  );
  await h.app.checkForUpdates!();
  expect(availability.at(-1)).toBe(true);
  h.contextWrite.mockReturnValueOnce(held.promise);
  const write = h.app.writePreferences!({ mode: 'source', theme: 'light' });
  await tick();
  expect(availability.at(-1)).toBe(false);
  held.resolve({ status: 'saved', warning: null });
  await write;
  expect(availability.at(-1)).toBe(true);
  unsubscribe();
});
it('does not dispatch queued preferences after a rejected predecessor', async () => {
  const h = fixture(),
    held = deferred<unknown>();
  h.contextWrite.mockReturnValueOnce(held.promise);
  const first = h.app.writePreferences!({ mode: 'source', theme: 'dark' });
  await tick();
  const second = h.app.writePreferences!({ mode: 'preview', theme: 'light' });
  const outcomes = Promise.allSettled([first, second]);
  held.reject(Error('Unknown physical outcome'));
  await outcomes;
  expect(h.contextWrite).toHaveBeenCalledTimes(1);
  expect(h.app.snapshot().context?.writable).toBe(false);
});
it('retires queued preferences at close admission instead of dispatching after the held call', async () => {
  const h = fixture(),
    held = deferred<unknown>(),
    unsubscribe = h.app.subscribe(() => {});
  h.contextWrite.mockReturnValueOnce(held.promise);
  const first = h.app.writePreferences!({ mode: 'source', theme: 'dark' });
  await tick();
  const second = h.app.writePreferences!({ mode: 'preview', theme: 'light' });
  const outcomes = Promise.allSettled([first, second]);
  h.closeChanged({ phase: 'requested', request: 'nonce' });
  const close = h.app.prepareClose(() => true);
  await tick();
  expect(h.services.closeGuard.resolve).not.toHaveBeenCalled();
  held.resolve({ status: 'saved', warning: null });
  await outcomes;
  expect(await close).toBe('committing');
  expect(h.contextWrite).toHaveBeenCalledTimes(1);
  unsubscribe();
});
it('never acknowledges a reentrant coalesced preference call before its actual native completion', async () => {
  const h = fixture(),
    held = deferred<unknown>();
  h.contextWrite.mockReturnValueOnce(held.promise);
  let armed = false,
    joined: Promise<void> | undefined,
    settled = false;
  const unsubscribe = h.app.subscribe(() => {
    if (armed) {
      armed = false;
      joined = h.app.writePreferences!({ mode: 'preview', theme: 'light' });
      void joined.then(() => {
        settled = true;
      });
    }
  });
  await h.app.checkForUpdates!();
  armed = true;
  const first = h.app.writePreferences!({ mode: 'source', theme: 'dark' });
  await tick();
  expect(joined).toBeDefined();
  expect(settled).toBe(false);
  held.resolve({ status: 'saved', warning: null });
  await first;
  await joined;
  expect(settled).toBe(true);
  unsubscribe();
});

it('records a new vault even if its first inventory scan fails', async () => {
  const h = fixture();
  h.choose.mockResolvedValueOnce({
    vaultId: 'new-vault',
    displayPath: '/synthetic/New',
  });
  h.inventory.mockRejectedValueOnce(
    Error('Inventory temporarily unavailable.'),
  );
  await expect(h.app.chooseVault()).rejects.toThrow();
  await tick();
  expect(h.app.snapshot().vaultLabel).toBe('/synthetic/New');
  expect(h.contextWrite).toHaveBeenLastCalledWith({
    action: 'remember',
    vaultId: 'new-vault',
    relativePath: null,
  });
  expect(h.open).not.toHaveBeenCalled();
});

it('retains a same-vault missing path hint until a confirmed new selection replaces it', async () => {
  const h = fixture();
  h.inventory.mockResolvedValueOnce({ vaultId: 'vault', entries: [] });
  const missing = await h.app.chooseVault();
  expect(missing?.restorePath()).toBeNull();
  await tick();
  expect(h.contextWrite).toHaveBeenLastCalledWith({
    action: 'remember',
    vaultId: 'vault',
    relativePath: 'note.md',
  });
  expect(h.open).not.toHaveBeenCalled();
  const reauthorized = await h.app.chooseVault();
  expect(reauthorized?.restorePath()).toBe('note.md');
  expect(h.open).not.toHaveBeenCalled();
});

it('does not resurrect the startup path after a confirmed different-vault choice and return', async () => {
  const h = fixture();
  h.choose.mockResolvedValueOnce({
    vaultId: 'vault',
    displayPath: '/synthetic/Different',
  });
  expect((await h.app.chooseVault())?.restorePath()).toBeNull();
  await tick();
  expect((await h.app.chooseVault())?.restorePath()).toBeNull();
  await tick();
  expect(h.open).not.toHaveBeenCalled();
  expect(h.contextWrite.mock.calls.at(-1)?.[0]).toEqual({
    action: 'remember',
    vaultId: 'vault',
    relativePath: null,
  });
});

it('remembers a confirmed new document selection and an existing-session return using only current paths', async () => {
  const h = fixture();
  await h.app.chooseVault();
  await h.app.open('note.md');
  await tick();
  const otherSource = '\uFEFF# Other exact\r\n';
  h.open.mockResolvedValueOnce({
    status: 'acquired',
    vaultId: 'vault',
    documents: [
      {
        id: 'grant-other',
        revision: 'disk-0',
        logicalPath: 'other.md',
        name: 'other.md',
        displayPath: '/synthetic/Notes/other.md',
        source: otherSource,
        durabilityWarning: false,
      },
    ],
  });
  await h.app.open('other.md');
  await tick();
  expect(h.contextWrite.mock.calls.at(-1)?.[0]).toEqual({
    action: 'remember',
    vaultId: 'vault',
    relativePath: 'other.md',
  });
  expect(h.app.session('session-2').witness.source).toBe(otherSource);
  h.app.select('session');
  await tick();
  expect(h.contextWrite.mock.calls.at(-1)?.[0]).toEqual({
    action: 'remember',
    vaultId: 'vault',
    relativePath: 'note.md',
  });
  expect(h.app.session('session').witness.source).toBe(source);
  expect(h.open).toHaveBeenCalledTimes(2);
  expect(h.save).not.toHaveBeenCalled();
});

it('reads recent shortcuts without adding the restored note, then records an explicit visit', async () => {
  const h = fixture();
  await h.app.chooseVault();
  await h.app.open('note.md', undefined, false);
  await tick();
  expect(h.app.snapshot().recentPaths).toEqual([]);
  expect(h.recents.mock.calls.map(([input]) => input.action)).toEqual(['read']);

  h.app.select('session');
  await tick();
  expect(h.app.snapshot().recentPaths).toEqual(['note.md']);
  h.app.removeRecent!('note.md');
  await tick();
  expect(h.app.snapshot().selectedSessionId).toBe('session');
  expect(h.app.snapshot().recentPaths).toEqual([]);
  expect(h.recents.mock.calls.map(([input]) => input.action)).toEqual([
    'read',
    'add',
    'remove',
  ]);
});

it('preserves both ordered rapid shortcut changes when a write is held', async () => {
  const h = fixture();
  await h.app.chooseVault();
  const held = deferred<string[]>();
  h.recents.mockReturnValueOnce(held.promise);
  await h.app.open('note.md');
  h.app.removeRecent!('note.md');
  h.app.select('session');
  expect(h.app.snapshot().recentPaths).toEqual(['note.md']);
  expect(h.recents.mock.calls.map(([input]) => input.action)).toEqual([
    'read',
    'add',
  ]);
  held.resolve(['note.md']);
  await tick();
  expect(h.recents.mock.calls.map(([input]) => input.action)).toEqual([
    'read',
    'add',
    'remove',
    'add',
  ]);
  expect(h.app.snapshot().recentPaths).toEqual(['note.md']);
});

it('waits across a vault change for a held visit followed by removal', async () => {
  const h = fixture();
  await h.app.chooseVault();
  const held = deferred<string[]>();
  h.recents.mockReturnValueOnce(held.promise);
  await h.app.open('note.md');
  h.app.removeRecent!('note.md');
  await h.app.closeDocument('session');
  h.choose.mockResolvedValueOnce({
    vaultId: 'other',
    displayPath: '/synthetic/Other',
  });
  h.inventory.mockResolvedValueOnce({ vaultId: 'other', entries: [] });
  vi.useFakeTimers();
  try {
    const change = h.app.chooseVault();
    await vi.advanceTimersByTimeAsync(1_100);
    expect(h.choose).toHaveBeenCalledTimes(1);
    expect(h.recents.mock.calls.map(([input]) => input.action)).toEqual([
      'read',
      'add',
    ]);
    held.resolve(['note.md']);
    await change;
    await tick();
    expect(
      h.recents.mock.calls.map(([input]) => [input.action, input.vaultId]),
    ).toEqual([
      ['read', 'vault'],
      ['add', 'vault'],
      ['remove', 'vault'],
      ['read', 'other'],
    ]);
  } finally {
    vi.useRealTimers();
  }
});

it('drains ordered shortcut changes during normal close without reporting a document error', async () => {
  const h = fixture();
  const unsubscribe = h.app.subscribe(() => {});
  await h.app.chooseVault();
  const held = deferred<string[]>();
  h.recents.mockReturnValueOnce(held.promise);
  await h.app.open('note.md');
  h.app.removeRecent!('note.md');
  h.closeChanged({ phase: 'requested', request: 'nonce' });
  vi.useFakeTimers();
  try {
    const close = h.app.prepareClose(() => true);
    await vi.advanceTimersByTimeAsync(1_100);
    expect(h.services.closeGuard.resolve).not.toHaveBeenCalled();
    held.resolve(['note.md']);
    expect(await close).toBe('committing');
    expect(h.recents.mock.calls.map(([input]) => input.action)).toEqual([
      'read',
      'add',
      'remove',
    ]);
    expect(h.app.snapshot().error).toBeNull();
  } finally {
    vi.useRealTimers();
    unsubscribe();
  }
});

it('includes a late removal admitted before the outgoing vault chooser opens', async () => {
  const h = fixture();
  await h.app.chooseVault();
  const visit = deferred<string[]>();
  const removal = deferred<string[]>();
  h.recents
    .mockReturnValueOnce(visit.promise)
    .mockReturnValueOnce(removal.promise);
  await h.app.open('note.md');
  await h.app.closeDocument('session');
  h.choose.mockResolvedValueOnce({
    vaultId: 'other',
    displayPath: '/synthetic/Other',
  });
  h.inventory.mockResolvedValueOnce({ vaultId: 'other', entries: [] });

  const switching = h.app.chooseVault();
  await tick();
  h.app.removeRecent!('note.md');
  visit.resolve(['note.md']);
  await tick();
  expect(h.recents.mock.calls.map(([input]) => input.action)).toEqual([
    'read',
    'add',
    'remove',
  ]);
  expect(h.choose).toHaveBeenCalledTimes(1);
  removal.resolve([]);
  await switching;
  expect(h.choose).toHaveBeenCalledTimes(2);
});

it('a stalled optional shortcut transport cannot keep a pending vault change or window close open', async () => {
  const h = fixture();
  const unsubscribe = h.app.subscribe(() => {});
  await h.app.chooseVault();
  const held = deferred<string[]>();
  h.recents.mockReturnValueOnce(held.promise);
  await h.app.open('note.md');
  await h.app.closeDocument('session');
  vi.useFakeTimers();
  try {
    const switching = h.app.chooseVault();
    await tick();
    h.closeChanged({ phase: 'requested', request: 'nonce' });
    const close = h.app.prepareClose(() => true);
    await vi.advanceTimersByTimeAsync(5_100);
    expect(await switching).toBeUndefined();
    expect(await close).toBe('committing');
    expect(h.choose).toHaveBeenCalledTimes(1);
    expect(h.app.snapshot().error).toBeNull();
  } finally {
    held.resolve([]);
    vi.useRealTimers();
    unsubscribe();
  }
});

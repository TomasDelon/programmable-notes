import {
  inventoryPorts,
  type InventoryFixtureReader,
} from '../helpers/nativeInventory';
import { afterEach, expect, it, vi } from 'vitest';
import { createNativeWorkspace } from '../../src/application/nativeWorkspace';
import { createNativeProduct } from '../../src/application/nativeProduct';
import type {
  NativeProductServices,
  ProductCloseGuard,
  ProductCloseState,
} from '../../src/product/productApplication';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const tick = async () => {
  for (let i = 0; i < 40; i++) await Promise.resolve();
};
const source = '\uFEFF# Private update sentinel\r\n\r\nExact body.\n';
const ticket = '00000000-0000-4000-8000-000000000001';
const offer = {
  state: 'available',
  installedVersion: '0.1.2',
  availableVersion: '0.2.0',
  id: ticket,
};
const stops: Array<() => void> = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});
function fixture() {
  let observed!: (state: ProductCloseState) => void;
  const resolve = vi.fn<ProductCloseGuard['resolve']>(
    async (request, action) => ({
      request,
      status: action === 'commit' ? 'committing' : 'cancelled',
      reason: null,
      state:
        action === 'commit'
          ? { phase: 'committing', request }
          : { phase: 'idle', request: null },
    }),
  );
  const check = vi.fn(async (): Promise<unknown> => offer);
  const install = vi.fn(async (): Promise<unknown> => ({
    state: 'cancelled',
  }));
  const services: NativeProductServices = {
    closeGuard: {
      observe: (changed) => {
        observed = changed;
        return () => {};
      },
      resolve,
    },
    setCloseState: vi.fn(async () => {}),
    preserveAttempt: vi.fn(async () => ({ durable: true })),
    updates: { check, install },
  };
  const save = vi.fn(async () => ({ revision: 'disk-1', durable: true }));
  const close = vi.fn(async () => {});
  const inventory = vi.fn<InventoryFixtureReader>(async () => ({
    vaultId: 'vault',
    entries: [
      { kind: 'file' as const, logicalPath: 'note.md', bytes: source.length },
    ],
  }));
  const workspace = createNativeWorkspace(
    inventoryPorts({
      chooseVault: async () => ({
        vaultId: 'vault',
        displayPath: '/synthetic',
      }),
      vaultInventory: inventory,
      openVaultSources: async () => ({
        status: 'acquired',
        vaultId: 'vault',
        documents: [
          {
            id: 'grant',
            revision: 'disk-0',
            logicalPath: 'note.md',
            name: 'note.md',
            displayPath: '/synthetic/note.md',
            source,
            durabilityWarning: false,
          },
        ],
      }),
      createVaultSource: async () => {
        throw Error('Not needed');
      },
      save,
      close,
    }),
    () => 'session',
  );
  const app = createNativeProduct(workspace, services);
  stops.push(app.subscribe(() => {}));
  return {
    app,
    workspace,
    inventory,
    services,
    check,
    install,
    save,
    close,
    resolve,
    request: (request = 'request-1') =>
      observed({ phase: 'requested', request }),
    async open() {
      await app.chooseVault();
      await app.open('note.md');
      await tick();
      return app.snapshot().selectedSessionId!;
    },
  };
}

function expectReservation(h: ReturnType<typeof fixture>, held: boolean) {
  const id = h.app.snapshot().selectedSessionId!;
  const session = h.app.session(id);
  expect(h.workspace.controller.state(id).phase).toBe(
    held ? 'closing' : 'open',
  );
  // Validate through the actual captured source owner, without publishing a probe.
  expect(
    session.validate({
      expected: session.witness,
      source: session.witness.source,
    }),
  ).toBe(!held);
}

it('exposes only an explicit inactive check and never includes a ticket or source in public state', async () => {
  const h = fixture();
  await h.open();
  expect(h.check).not.toHaveBeenCalled();
  h.check.mockResolvedValueOnce({
    state: 'disabled',
    installedVersion: '0.1.2',
    message: 'PRIVATE REMOTE TEXT',
  });
  await h.app.checkForUpdates!();
  expect(h.app.snapshot().updates).toMatchObject({
    phase: 'disabled',
    installedVersion: '0.1.2',
    canInstall: false,
  });
  expect(h.install).not.toHaveBeenCalled();
  await h.app.checkForUpdates!();
  expect(h.app.snapshot().updates).toMatchObject({
    phase: 'available',
    availableVersion: '0.2.0',
    canInstall: true,
  });
  const publicState = JSON.stringify(h.app.snapshot());
  expect(publicState).not.toContain(ticket);
  expect(publicState).not.toContain('PRIVATE');
  expect(publicState).not.toContain(source);
  expect(h.check.mock.calls).toEqual([[], []]);
});

it.each([
  'interrupted',
  'previousInstalled',
  'previousUnchanged',
  'handoffUnavailable',
])(
  'keeps the open source editable and allows a fresh check after %s',
  async (phase) => {
    const h = fixture();
    const id = await h.open();
    h.check.mockResolvedValueOnce({ state: phase, installedVersion: '0.1.2' });
    await h.app.checkForUpdates!();
    expect(h.app.snapshot().updates).toMatchObject({
      phase,
      canInstall: false,
    });
    expectReservation(h, false);
    expect(h.app.session(id).witness.source).toBe(source);
    expect(h.install).not.toHaveBeenCalled();
    await h.app.checkForUpdates!();
    expect(h.check).toHaveBeenCalledTimes(2);
    expect(h.app.snapshot().updates?.phase).toBe('available');
  },
);

it.each([
  null,
  { ...offer, state: 'surprise' },
  { ...offer, installedVersion: 'PRIVATE' },
  { ...offer, id: undefined },
  { ...offer, availableVersion: undefined },
  { ...offer, source },
])(
  'refuses malformed check metadata before an install can be offered: %j',
  async (reply) => {
    const h = fixture();
    await h.open();
    h.check.mockResolvedValueOnce(reply);
    await expect(h.app.checkForUpdates!()).rejects.toThrow();
    expect(h.app.snapshot().updates).toMatchObject({
      phase: 'error',
      canInstall: false,
    });
    expect(h.install).not.toHaveBeenCalled();
    expect(JSON.stringify(h.app.snapshot())).not.toContain('PRIVATE');
  },
);

it.each(['unapplied', 'retained', 'writing'] as const)(
  'keeps %s writing intact and refuses installer authority',
  async (kind) => {
    const h = fixture();
    const id = await h.open();
    const session = h.app.session(id);
    const pending = deferred<{ revision: string; durable: boolean }>();
    if (kind === 'unapplied') h.workspace.controller.setUnapplied(id, true);
    else if (kind === 'retained')
      session.retainFailure({
        expected: session.witness,
        source: 'Retain this attempt',
      });
    else {
      h.save.mockReturnValueOnce(pending.promise);
      session.publish({
        expected: session.witness,
        source: source + 'Accepted edit.',
      });
      await tick();
    }
    const witness = session.witness;
    await h.app.checkForUpdates!();
    expect(h.app.snapshot().updates?.canInstall).toBe(false);
    const detach = vi.fn(() => true);
    expect(await h.app.installUpdate!(detach)).toBe('editing');
    expect(detach).not.toHaveBeenCalled();
    expect(h.install).not.toHaveBeenCalled();
    expect(session.witness).toEqual(witness);
    expect(h.close).not.toHaveBeenCalled();
    if (kind === 'writing') {
      pending.resolve({ revision: 'disk-1', durable: true });
      await h.workspace.controller.flush();
    }
  },
);

it('refuses a synchronous pending editor barrier without reserving or installing', async () => {
  const h = fixture();
  const id = await h.open();
  await h.app.checkForUpdates!();
  expect(await h.app.installUpdate!(() => false)).toBe('editing');
  expectReservation(h, false);
  expect(h.app.session(id).witness.source).toBe(source);
  expect(h.install).not.toHaveBeenCalled();
});

it('reserves synchronously after detachment and drains clean native hints before dispatch', async () => {
  const h = fixture();
  const id = await h.open();
  await h.app.checkForUpdates!();
  const ready = deferred<void>();
  vi.mocked(h.services.setCloseState).mockReturnValueOnce(ready.promise);
  let blockedAtNextMicrotask = false;
  h.install.mockImplementationOnce(async () => {
    expect(vi.mocked(h.services.setCloseState).mock.calls.at(-1)).toEqual([
      { dirty: false, busy: false },
    ]);
    return { state: 'cancelled' };
  });
  const installing = h.app.installUpdate!(() => {
    queueMicrotask(() => {
      blockedAtNextMicrotask = !h.app.session(id).validate({
        expected: h.app.session(id).witness,
        source: 'must not publish',
      });
    });
    return true;
  });
  expect(h.app.installUpdate!(() => false)).toBe(installing);
  await tick();
  expect(blockedAtNextMicrotask).toBe(true);
  expectReservation(h, true);
  expect(h.install).not.toHaveBeenCalled();
  expect(h.app.snapshot().updates?.phase).toBe('preparing');
  ready.resolve();
  expect(await installing).toBe('editing');
  expect(h.install).toHaveBeenCalledExactlyOnceWith(ticket);
  expect(vi.mocked(h.services.setCloseState).mock.calls).toContainEqual([
    { dirty: false, busy: false },
  ]);
  expect(h.app.session(id).witness.source).toBe(source);
  expectReservation(h, false);
  expect(h.app.snapshot().updates?.phase).toBe('cancelled');
  expect(h.save).not.toHaveBeenCalled();
});

it.each(['installed', 'unconfirmed', 'lost reply', 'malformed reply'] as const)(
  'keeps document/update exclusion after %s and sends no note data',
  async (kind) => {
    const h = fixture();
    const id = await h.open();
    await h.app.checkForUpdates!();
    const pending = deferred<unknown>();
    h.install.mockReturnValueOnce(pending.promise);
    const installing = h.app.installUpdate!(() => true);
    await tick();
    expect(h.app.snapshot().updates?.phase).toBe('installing');
    expect(h.install).toHaveBeenCalledExactlyOnceWith(ticket);
    expect(() =>
      h.app
        .session(id)
        .publish({ expected: h.app.session(id).witness, source: 'blocked' }),
    ).toThrow();
    await expect(h.app.create('other.md', '')).rejects.toThrow();
    await expect(h.app.retrySave(id)).rejects.toThrow();
    if (kind === 'lost reply')
      pending.reject(Error('PRIVATE TRANSPORT FAILURE'));
    else
      pending.resolve(
        kind === 'malformed reply'
          ? { state: 'cancelled', extra: 'PRIVATE' }
          : { state: kind },
      );
    expect(await installing).toBe(
      kind === 'installed' ? 'installed' : 'unconfirmed',
    );
    expectReservation(h, true);
    expect(h.app.snapshot().updates?.phase).toBe(
      kind === 'installed' ? 'installed' : 'unconfirmed',
    );
    await expect(h.app.checkForUpdates!()).rejects.toThrow();
    expect(await h.app.installUpdate!(() => true)).toBe(
      kind === 'installed' ? 'installed' : 'unconfirmed',
    );
    expect(h.install).toHaveBeenCalledTimes(1);
    expect(h.app.session(id).witness.source).toBe(source);
    expect(JSON.stringify(h.app.snapshot())).not.toContain('PRIVATE');
    expect(h.save).not.toHaveBeenCalled();
    expect(h.close).not.toHaveBeenCalled();
  },
);

it('consumes each private offer once and requires rechecking after authoritative cancellation', async () => {
  const h = fixture();
  await h.open();
  await h.app.checkForUpdates!();
  expect(await h.app.installUpdate!(() => true)).toBe('editing');
  expect(await h.app.installUpdate!(() => true)).toBe('editing');
  expect(h.install).toHaveBeenCalledTimes(1);
  await h.app.checkForUpdates!();
  expect(await h.app.installUpdate!(() => true)).toBe('editing');
  expect(h.install).toHaveBeenCalledTimes(2);
});

it('cancels OS close while install is active without releasing its reservation', async () => {
  const h = fixture();
  await h.open();
  await h.app.checkForUpdates!();
  const pending = deferred<unknown>();
  h.install.mockReturnValueOnce(pending.promise);
  const installing = h.app.installUpdate!(() => true);
  await tick();
  h.request();
  expect(await h.app.prepareClose(() => true)).toBe('editing');
  expect(h.resolve).toHaveBeenCalledWith('request-1', 'cancel');
  expectReservation(h, true);
  pending.resolve({ state: 'installed' });
  expect(await installing).toBe('installed');
});

it.each(['installed', 'unconfirmed'] as const)(
  'transfers the same %s reservation to guarded close and retains it across close cancellation',
  async (state) => {
    const h = fixture();
    const id = await h.open();
    await h.app.checkForUpdates!();
    h.install.mockResolvedValueOnce({ state });
    expect(await h.app.installUpdate!(() => true)).toBe(state);
    const reserve = vi.spyOn(h.workspace, 'beginAggregateClose');
    h.request();
    const owner = vi.fn(() => false);
    expect(await h.app.prepareClose(owner)).toBe('editing');
    expect(owner).toHaveBeenCalledOnce();
    expectReservation(h, true);
    expect(h.app.snapshot().updates?.phase).toBe(state);
    h.request('request-2');
    expect(await h.app.prepareClose(() => true)).toBe('committing');
    expect(reserve).not.toHaveBeenCalled();
    expect(h.app.session(id).witness.source).toBe(source);
    expect(h.close).not.toHaveBeenCalled();
  },
);

it('revalidates the same detached UI owner after asynchronous readiness before dispatch', async () => {
  const h = fixture();
  const id = await h.open();
  await h.app.checkForUpdates!();
  const ready = deferred<void>();
  vi.mocked(h.services.setCloseState).mockReturnValueOnce(ready.promise);
  let current = true;
  const detach = vi.fn(() => current);
  const pending = h.app.installUpdate!(detach);
  await tick();
  expectReservation(h, true);
  current = false;
  ready.resolve();
  expect(await pending).toBe('editing');
  expect(detach).toHaveBeenCalledTimes(2);
  expect(h.install).not.toHaveBeenCalled();
  expectReservation(h, false);
  expect(h.app.session(id).witness.source).toBe(source);
});

it('retains the transferred update reservation when native close commit is explicitly refused', async () => {
  const h = fixture();
  await h.open();
  await h.app.checkForUpdates!();
  h.install.mockResolvedValueOnce({ state: 'installed' });
  expect(await h.app.installUpdate!(() => true)).toBe('installed');
  const reserve = vi.spyOn(h.workspace, 'beginAggregateClose');
  h.resolve.mockResolvedValueOnce({
    status: 'refused',
    request: 'request-1',
    reason: 'system busy',
    state: { phase: 'requested', request: 'request-1' },
  });
  h.request();
  expect(await h.app.prepareClose(() => true)).toBe('editing');
  expect(h.resolve).toHaveBeenCalledWith('request-1', 'commit');
  expect(h.resolve).toHaveBeenCalledWith('request-1', 'cancel');
  expectReservation(h, true);
  expect(h.app.snapshot().updates?.phase).toBe('installed');
  h.request('request-2');
  expect(await h.app.prepareClose(() => true)).toBe('committing');
  expect(reserve).not.toHaveBeenCalled();
});

it('does not hand off updater authority when the clean native hint fails after detachment', async () => {
  const h = fixture();
  const id = await h.open();
  await h.app.checkForUpdates!();
  vi.mocked(h.services.setCloseState).mockRejectedValue(
    Error('PRIVATE HINT FAILURE'),
  );
  const detach = vi.fn(() => true);
  expect(await h.app.installUpdate!(detach)).toBe('editing');
  expect(detach).toHaveBeenCalledOnce();
  expect(h.install).not.toHaveBeenCalled();
  expectReservation(h, false);
  expect(h.app.session(id).witness.source).toBe(source);
  expect(JSON.stringify(h.app.snapshot())).not.toContain('PRIVATE');
});

it('keeps pending recovery authoritative even after original-file autosave becomes durable', async () => {
  const h = fixture();
  const id = await h.open();
  const recovery = deferred<{ durable: boolean }>();
  const save = deferred<{ revision: string; durable: boolean }>();
  vi.mocked(h.services.preserveAttempt).mockReturnValueOnce(recovery.promise);
  h.save.mockReturnValueOnce(save.promise);
  h.app.session(id).publish({
    expected: h.app.session(id).witness,
    source: source + 'Saved with pending recovery.',
  });
  await tick();
  expect(h.services.preserveAttempt).toHaveBeenCalledOnce();
  save.resolve({ revision: 'disk-1', durable: true });
  await h.workspace.controller.flush();
  await h.app.checkForUpdates!();
  expect(h.workspace.controller.state(id).autosave.status).toBe('saved');
  expect(h.app.snapshot().updates?.canInstall).toBe(false);
  expect(await h.app.installUpdate!(() => true)).toBe('editing');
  expect(h.install).not.toHaveBeenCalled();
  recovery.resolve({ durable: true });
  await tick();
  expect(h.app.session(id).witness.source).toBe(
    source + 'Saved with pending recovery.',
  );
});

it('refuses an external source observation and never reports a reserved scope clean', async () => {
  const h = fixture();
  const id = await h.open();
  const observer = h.workspace.controller.reserveObservation(id);
  await observer.settled();
  observer.retainReadFailure(h.app.session(id).witness, 'disk-0', 'unreadable');
  observer.release();
  await h.app.checkForUpdates!();
  expect(h.app.snapshot().updates?.canInstall).toBe(false);
  expect(await h.app.installUpdate!(() => true)).toBe('editing');
  expect(h.install).not.toHaveBeenCalled();
  expect(h.workspace.controller.state(id).externalObservation?.issue).toBe(
    'unreadable',
  );
  expect(h.app.session(id).witness.source).toBe(source);
});

it('does not evaluate accessor metadata from check or installation replies', async () => {
  const h = fixture();
  await h.open();
  const read = vi.fn(() => 'available');
  h.check.mockResolvedValueOnce(
    Object.defineProperty({ installedVersion: '0.1.2' }, 'state', {
      enumerable: true,
      get: read,
    }),
  );
  await expect(h.app.checkForUpdates!()).rejects.toThrow();
  expect(read).not.toHaveBeenCalled();
  await h.app.checkForUpdates!();
  h.install.mockResolvedValueOnce(
    Object.defineProperty({}, 'state', { enumerable: true, get: read }),
  );
  expect(await h.app.installUpdate!(() => true)).toBe('unconfirmed');
  expect(read).not.toHaveBeenCalled();
  expectReservation(h, true);
});

it('never hides a late retained source attempt behind the durable update reservation exemption', async () => {
  const h = fixture();
  const id = await h.open();
  await h.app.checkForUpdates!();
  const pending = deferred<unknown>();
  h.install.mockReturnValueOnce(pending.promise);
  const installing = h.app.installUpdate!(() => true);
  await tick();
  await h.app.retainAttempt(id, {
    expected: h.app.session(id).witness,
    source: 'Late unapplied text must survive.',
  });
  await tick();
  expect(vi.mocked(h.services.setCloseState).mock.calls.at(-1)?.[0].dirty).toBe(
    true,
  );
  pending.resolve({ state: 'installed' });
  expect(await installing).toBe('unconfirmed');
  expect(h.workspace.controller.state(id).retainedFailures[0]?.source).toBe(
    'Late unapplied text must survive.',
  );
  expect(h.app.session(id).witness.source).toBe(source);
  expectReservation(h, true);
  expect(h.save).not.toHaveBeenCalled();
});

it('notifies the offered update readiness when held recovery settles without another check or snapshot read', async () => {
  const h = fixture();
  const id = await h.open();
  let renderedCanInstall: boolean | undefined;
  const projections: boolean[] = [];
  const project = () => {
    renderedCanInstall = h.app.snapshot().updates?.canInstall;
    if (renderedCanInstall !== undefined) projections.push(renderedCanInstall);
  };
  // Root observes the application projection and the owning document separately.
  // Read snapshots only from actual subscription callbacks, never to stimulate readiness.
  stops.push(h.app.subscribe(project));
  stops.push(h.app.documents.subscribe(id, project));
  await h.app.checkForUpdates!();
  expect(renderedCanInstall).toBe(true);
  const recovery = deferred<{ durable: boolean }>();
  const saved = deferred<{ revision: string; durable: boolean }>();
  vi.mocked(h.services.preserveAttempt).mockReturnValueOnce(recovery.promise);
  h.save.mockReturnValueOnce(saved.promise);
  const session = h.app.session(id);
  session.publish({
    expected: session.witness,
    source: source + 'Accepted edit.',
  });
  await tick();
  expect(h.services.preserveAttempt).toHaveBeenCalledOnce();
  saved.resolve({ revision: 'disk-1', durable: true });
  await h.workspace.controller.flush();
  await tick();
  expect(renderedCanInstall).toBe(false);
  expect(h.workspace.controller.state(id).autosave.status).toBe('saved');
  expect(h.workspace.controller.state(id).autosave.durable).toBe(true);
  recovery.resolve({ durable: true });
  await tick();
  expect(renderedCanInstall).toBe(true);
  expect(projections.at(-1)).toBe(true);
  expect(h.check).toHaveBeenCalledTimes(1);
  expect(h.install).not.toHaveBeenCalled();
  expect(session.witness.source).toBe(source + 'Accepted edit.');
});

it.each(['success', 'failure', 'retired owner'] as const)(
  'waits for a physically held inventory response before update handoff: %s',
  async (kind) => {
    const h = fixture();
    const id = await h.open();
    await h.app.checkForUpdates!();
    const metadata = deferred<Awaited<ReturnType<InventoryFixtureReader>>>();
    const installer = deferred<unknown>();
    h.inventory.mockReturnValueOnce(metadata.promise);
    h.install.mockReturnValueOnce(installer.promise);
    let logicalRetired = false;
    const passive = h.workspace.reconcileInventory(
      new AbortController().signal,
    );
    void passive.then(() => {
      logicalRetired = true;
    });
    await tick();
    const reads = h.inventory.mock.calls.length;
    let currentOwner = true;
    const installing = h.app.installUpdate!(() => currentOwner);
    await tick();
    try {
      expect(logicalRetired).toBe(true);
      expectReservation(h, true);
      expect(h.install).not.toHaveBeenCalled();
      await h.workspace.reconcileInventory(new AbortController().signal);
      expect(h.inventory).toHaveBeenCalledTimes(reads);
      if (kind === 'retired owner') currentOwner = false;
      if (kind === 'failure')
        metadata.reject(Error('PRIVATE LOST INVENTORY REPLY'));
      else
        metadata.resolve({
          vaultId: 'vault',
          entries: [
            {
              kind: 'file' as const,
              logicalPath: 'note.md',
              bytes: source.length,
            },
          ],
        });
      await tick();
      if (kind === 'success') {
        expect(h.install).toHaveBeenCalledExactlyOnceWith(ticket);
        installer.resolve({ state: 'cancelled' });
      } else {
        expect(h.install).not.toHaveBeenCalled();
      }
      expect(await installing).toBe('editing');
      expectReservation(h, false);
      expect(h.app.session(id).witness.source).toBe(source);
      expect(h.app.snapshot().inventoryStale).toBe(false);
      expect(h.app.snapshot().error).toBeNull();
      expect(JSON.stringify(h.app.snapshot())).not.toContain('PRIVATE LOST');
      expect(h.save).not.toHaveBeenCalled();
      expect(h.close).not.toHaveBeenCalled();
    } finally {
      metadata.resolve({ vaultId: 'vault', entries: [] });
      installer.resolve({ state: 'cancelled' });
      await installing;
    }
  },
);

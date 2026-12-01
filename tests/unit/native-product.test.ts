import {
  inventoryPorts,
  type InventoryFixtureReader,
  type InventoryFixturePorts,
} from '../helpers/nativeInventory';
import { describe, expect, it, vi } from 'vitest';
import { DocumentWriteConflict } from '../../src/application/autosave';
import { createNativeWorkspace } from '../../src/application/nativeWorkspace';
import { createNativeProduct } from '../../src/application/nativeProduct';
import type { NativeProductServices } from '../../src/product/productApplication';
import { recoveryDigest } from '../../src/documents/recovery';
import { proposeReferencePatches } from '../../src/links/referencePlanner';

function setup(
  observation: Partial<InventoryFixturePorts> = {},
  extraServices: Partial<NativeProductServices> = {},
) {
  let sequence = 0;
  const disk = new Map([
    ['plain.md', '\uFEFF# Plain\r\n'],
    ['component.mdx', '# Component'],
  ]);
  const moveGrant = (path: string) =>
    path === 'plain.md' ? '1'.repeat(32) : '2'.repeat(32);
  const ports: InventoryFixturePorts = {
    chooseVault: vi.fn(async () => ({
      vaultId: 'vault',
      displayPath: '/display/vault',
    })),
    vaultInventory: vi.fn(async (vaultId) => ({
      vaultId,
      entries: [...disk].map(([logicalPath, source]) => ({
        kind: 'file' as const,
        logicalPath,
        bytes: new TextEncoder().encode(source).length,
      })),
    })),
    openVaultSources: vi.fn(async (vaultId, paths) => ({
      status: 'acquired' as const,
      vaultId,
      documents: paths.map((logicalPath: string) => ({
        id: observation.moveVaultFile
          ? moveGrant(logicalPath)
          : `grant-${logicalPath}`,
        revision: 'disk-0',
        logicalPath,
        name: logicalPath,
        displayPath: `/display/${logicalPath}`,
        source: disk.get(logicalPath)!,
        durabilityWarning: false,
      })),
    })),
    createVaultSource: vi.fn(async (vaultId, logicalPath, source) => {
      disk.set(logicalPath, source);
      return {
        status: 'acquired' as const,
        vaultId,
        document: {
          id: `grant-${logicalPath}`,
          revision: 'disk-0',
          logicalPath,
          name: logicalPath,
          displayPath: `/display/${logicalPath}`,
          source,
          durabilityWarning: false,
        },
      };
    }),
    save: vi.fn(async (id: string, _revision: string, source: string) => {
      disk.set(
        observation.moveVaultFile
          ? ([...disk.keys()].find((path) => moveGrant(path) === id) ?? id)
          : id.slice(6),
        source,
      );
      return { revision: 'disk-1', durable: true };
    }),
    close: vi.fn(async () => {}),
    ...observation,
  };
  const services: NativeProductServices = {
    setCloseState: vi.fn(async () => {}),
    preserveAttempt: vi.fn(async () => ({ durable: true })),
    ...extraServices,
  };
  const workspace = createNativeWorkspace(
    inventoryPorts(ports),
    () => `session-${++sequence}`,
  );
  return {
    ports,
    services,
    workspace,
    disk,
    app: createNativeProduct(workspace, services),
  };
}
const tick = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

it('cancels a picker when an external conflict arrives and keeps the accepted note intact', async () => {
  const token = 'a'.repeat(32);
  let resolveChooser!: (selection: unknown) => void;
  const chooseAttachments = vi.fn(
    () => new Promise<unknown>((resolve) => (resolveChooser = resolve)),
  );
  const attachmentBytes = vi.fn(async () => null);
  const finishAttachments = vi.fn(async () => null);
  const h = setup({
    chooseAttachments,
    attachmentBytes,
    finishAttachments,
    exportAttachment: vi.fn(),
    observe: vi.fn(async (_id: string, revision: string) => ({
      status: 'unchanged',
      revision,
    })),
    watch: vi.fn(async () => 'f'.repeat(32)),
    pollWatch: vi.fn(async () => false),
    unwatch: vi.fn(async () => null),
  });
  await h.app.chooseVault();
  await h.app.open('plain.md');
  const id = h.app.snapshot().selectedSessionId!;
  const witness = h.app.session(id).witness;
  const stop = h.app.observeExternal!(() => true);
  try {
    const importing = h.app.addAttachments!(witness);
    const failure = expect(importing).rejects.toThrow(
      'Resolve the current save before adding attachments.',
    );
    await vi.waitFor(() => expect(chooseAttachments).toHaveBeenCalledOnce());
    const lease = h.workspace.controller.reserveObservation(id);
    await lease.settled();
    lease.retainExternal(witness, 'disk-0', {
      source: 'External edit',
      diskRevision: 'disk-external',
    });
    lease.release();
    resolveChooser({
      token,
      files: [
        {
          id: 'sha256:' + 'b'.repeat(64),
          name: 'Report.pdf',
          mime: 'application/pdf',
          byteLength: 48,
        },
      ],
    });
    await failure;
    expect(attachmentBytes).not.toHaveBeenCalled();
    expect(finishAttachments).toHaveBeenCalledExactlyOnceWith(
      { vaultId: 'vault', documentId: 'grant-plain.md' },
      { action: 'cancel', token },
    );
    expect(h.app.session(id).witness).toEqual(witness);
    expect(h.ports.save).not.toHaveBeenCalled();
    await expect(h.app.addAttachments!(witness)).rejects.toThrow(
      'Resolve the current save',
    );
    expect(chooseAttachments).toHaveBeenCalledOnce();
  } finally {
    stop();
  }
});

describe('source export', () => {
  it('sends the exact accepted source once and keeps the selected note untouched', async () => {
    const exportSource = vi.fn(async () => 'exported');
    const h = setup({}, { exportSource });
    await h.app.chooseVault();
    await h.app.open('plain.md');
    const id = h.app.snapshot().selectedSessionId!;
    const expected = h.app.session(id).witness;
    expect(await h.app.exportSource!(expected)).toBe('exported');
    expect(exportSource).toHaveBeenCalledExactlyOnceWith(
      'plain.md',
      expected.source,
    );
    expect(h.app.session(id).witness).toEqual(expected);
    expect(h.app.snapshot().selectedSessionId).toBe(id);
    expect(h.workspace.state().sessions).toHaveLength(1);
    expect(h.ports.createVaultSource).not.toHaveBeenCalled();
    expect(h.ports.save).not.toHaveBeenCalled();

    await h.app.open('component.mdx');
    await expect(h.app.exportSource!(expected)).rejects.toThrow(/changed/);
    expect(exportSource).toHaveBeenCalledTimes(1);
  });

  it('reports cancellation and uncertain receipts without retrying exports', async () => {
    const exportSource = vi
      .fn()
      .mockResolvedValueOnce('cancelled')
      .mockResolvedValueOnce('uncertain')
      .mockResolvedValueOnce({ status: 'exported' })
      .mockRejectedValueOnce(Error('lost reply'))
      .mockResolvedValueOnce('occupied')
      .mockResolvedValueOnce('refused');
    const h = setup({}, { exportSource });
    await h.app.chooseVault();
    await h.app.open('plain.md');
    const expected = h.app.session(h.app.snapshot().selectedSessionId!).witness;
    expect(await h.app.exportSource!(expected)).toBe('cancelled');
    expect(await h.app.exportSource!(expected)).toBe('uncertain');
    expect(await h.app.exportSource!(expected)).toBe('uncertain');
    expect(await h.app.exportSource!(expected)).toBe('uncertain');
    await expect(h.app.exportSource!(expected)).rejects.toThrow(
      /already exists/,
    );
    await expect(h.app.exportSource!(expected)).rejects.toThrow(
      /could not create/i,
    );
    expect(exportSource).toHaveBeenCalledTimes(6);
    expect(h.ports.save).not.toHaveBeenCalled();
  });
});

describe('read-only full-vault content projections', () => {
  it('finds unopened body text and aliased inbound links beyond the editing graph without opening grants', async () => {
    const h = setup({
      readVaultSources: async ({ vaultId, paths }) => ({
        vaultId,
        consumed: paths.length,
        entries: await Promise.all(
          paths.map(async (path) => ({
            path,
            status: 'read',
            source: h.disk.get(path)!,
            revision: await recoveryDigest(h.disk.get(path)!),
          })),
        ),
      }),
    });
    for (let i = 0; i < 40; i++)
      h.disk.set(
        `unopened-${String(i).padStart(2, '0')}.md`,
        i === 39 ? 'needle in body [[plain|Alias]]' : 'ordinary source',
      );
    await h.app.chooseVault();
    await h.app.open('plain.md');
    expect(typeof h.app.scanContent).toBe('function');
    await h.app.scanContent!('needle', 'plain.md');
    expect(h.app.snapshot().content).toMatchObject({
      phase: 'done',
      total: 42,
      checked: 42,
      search: [{ path: 'unopened-39.md' }],
      backlinks: [{ path: 'unopened-39.md', displayText: 'Alias' }],
    });
    expect(h.workspace.state().sessions).toHaveLength(1);
    expect(h.ports.openVaultSources).toHaveBeenCalledTimes(1);
  });

  it('retires old negative results on nonselected accepted edits while excluding unapplied writing', async () => {
    const h = setup({
      readVaultSources: async ({ vaultId, paths }) => ({
        vaultId,
        consumed: paths.length,
        entries: paths.map((path) => ({ path, status: 'unavailable' })),
      }),
    });
    await h.app.chooseVault();
    await h.app.open('component.mdx');
    const helper = h.app.snapshot().selectedSessionId!;
    await h.app.open('plain.md');
    expect(typeof h.app.scanContent).toBe('function');
    await h.app.scanContent!('needle', 'plain.md');
    expect(h.app.snapshot().content?.search).toEqual([]);
    h.app.documents.setUnapplied(helper, true);
    expect(h.app.snapshot().content?.search).toEqual([]);
    h.app.documents.setUnapplied(helper, false);
    const session = h.app.session(helper);
    session.publish({ expected: session.witness, source: 'needle [[plain]]' });
    await vi.waitFor(() =>
      expect(h.app.snapshot().content).toMatchObject({
        phase: 'done',
        search: [{ path: 'component.mdx' }],
        backlinks: [{ path: 'component.mdx' }],
      }),
    );
    expect(h.app.snapshot().selectedSessionId).not.toBe(helper);
    const hit = h.app.snapshot().content!.search[0]!;
    expect(h.app.currentContentHit!(hit)).toBe(true);
    session.publish({ expected: session.witness, source: 'removed' });
    expect(h.app.currentContentHit!(hit)).toBe(false);
    await vi.waitFor(() =>
      expect(h.app.snapshot().content).toMatchObject({
        phase: 'done',
        search: [],
      }),
    );
  });
});

describe('native inventory observation ownership', () => {
  it('keeps metadata reconciliation independent without clearing uncertain source cleanup', async () => {
    vi.useFakeTimers();
    const h = setup({
      observe: async (_id, revision) => ({ status: 'unchanged', revision }),
      watch: async () => 'c'.repeat(32),
      pollWatch: async () => false,
      unwatch: async () => {
        throw Error('PRIVATE WATCH FAILURE');
      },
    });
    let unsubscribe = () => {};
    let unbind = () => {};
    try {
      await h.app.chooseVault();
      await h.app.open('plain.md');
      const id = h.app.snapshot().selectedSessionId!;
      const witness = h.app.session(id).witness;
      unsubscribe = h.app.subscribe(() => {});
      unbind = h.app.observeExternal!(() => true);
      await h.app.reconcileExternal!();
      unbind();
      await expect(h.app.reconcileExternal!()).rejects.toThrow(
        'cleanup is uncertain',
      );
      const sourceError = h.app.snapshot().error;
      h.disk.set('after-failure.md', '# Still observable');
      await vi.advanceTimersByTimeAsync(2000);
      await tick();
      expect(
        h.app.snapshot().entries.map((entry) => entry.logicalPath),
      ).toContain('after-failure.md');
      expect(h.app.snapshot().error).toBe(sourceError);
      expect(JSON.stringify(h.app.snapshot())).not.toContain('PRIVATE');
      expect(h.app.session(id).isCurrent(witness)).toBe(true);
      await expect(h.app.reconcileExternal!()).rejects.toThrow(
        'cleanup is uncertain',
      );
      expect(h.ports.openVaultSources).toHaveBeenCalledTimes(1);
      expect(h.ports.save).not.toHaveBeenCalled();
      expect(h.ports.close).not.toHaveBeenCalled();
    } finally {
      unbind();
      unsubscribe();
      await tick();
      vi.useRealTimers();
    }
  });

  it('refreshes membership without source observation or changes to the selected source', async () => {
    vi.useFakeTimers();
    const h = setup();
    let unsubscribe = () => {};
    try {
      await h.app.chooseVault();
      await h.app.open('plain.md');
      const id = h.app.snapshot().selectedSessionId!;
      const session = h.app.session(id);
      session.publish({
        expected: session.witness,
        source: '\uFEFF# Local\r\n\r\n<Opaque keep="yes" />\n',
      });
      await h.workspace.controller.flush();
      await tick();
      const witness = session.witness;
      const saved = vi.mocked(h.ports.save).mock.calls.length;
      unsubscribe = h.app.subscribe(() => {});
      await vi.advanceTimersByTimeAsync(0);
      h.disk.set('external.mdx', '# External');
      await vi.advanceTimersByTimeAsync(2000);
      await tick();
      expect(
        h.app.snapshot().entries.map((entry) => entry.logicalPath),
      ).toContain('external.mdx');
      expect(h.app.snapshot().selectedSessionId).toBe(id);
      expect(h.app.session(id)).toBe(session);
      expect(session.witness).toEqual(witness);
      expect(session.isCurrent(witness)).toBe(true);
      expect(h.ports.openVaultSources).toHaveBeenCalledTimes(1);
      expect(h.ports.createVaultSource).not.toHaveBeenCalled();
      expect(h.ports.close).not.toHaveBeenCalled();
      expect(h.ports.save).toHaveBeenCalledTimes(saved);

      h.disk.delete('plain.md');
      expect(h.app.reconcileExternal).toBeTypeOf('function');
      await h.app.reconcileExternal!();
      expect(
        h.app.snapshot().entries.map((entry) => entry.logicalPath),
      ).not.toContain('plain.md');
      expect(h.app.snapshot().loadedDocuments).toContainEqual({
        sessionId: id,
        logicalPath: 'plain.md',
      });
      expect(h.app.snapshot().selectedSessionId).toBe(id);
      expect(session.isCurrent(witness)).toBe(true);
      expect(h.disk.has('plain.md')).toBe(false);
      expect(h.ports.save).toHaveBeenCalledTimes(saved);
    } finally {
      unsubscribe();
      await tick();
      vi.useRealTimers();
    }
  });

  it('projects metadata staleness separately and retries on focus without source ports', async () => {
    vi.useFakeTimers();
    const h = setup();
    let unsubscribe = () => {};
    try {
      await h.app.chooseVault();
      await h.app.open('plain.md');
      unsubscribe = h.app.subscribe(() => {});
      await vi.advanceTimersByTimeAsync(0);
      const before = h.app.snapshot();
      const id = before.selectedSessionId!;
      const witness = h.app.session(id).witness;
      vi.mocked(h.ports.vaultInventory).mockRejectedValueOnce(
        Error('PRIVATE INVENTORY ERROR'),
      );
      expect(h.app.reconcileExternal).toBeTypeOf('function');
      await h.app.reconcileExternal!();
      await tick();
      expect(h.app.snapshot()).toMatchObject({
        inventoryStale: true,
        entries: before.entries,
        error: before.error,
        selectedSessionId: id,
      });
      expect(JSON.stringify(h.app.snapshot())).not.toContain('PRIVATE');
      expect(h.app.session(id).isCurrent(witness)).toBe(true);
      await h.app.reconcileExternal!();
      await tick();
      expect(h.app.snapshot()).toMatchObject({
        inventoryStale: false,
        error: before.error,
      });
      expect(h.app.session(id).isCurrent(witness)).toBe(true);
      expect(h.ports.openVaultSources).toHaveBeenCalledTimes(1);
      expect(h.ports.save).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
      await tick();
      vi.useRealTimers();
    }
  });

  it('retires a held metadata request on final unsubscribe without releasing its native read lane', async () => {
    vi.useFakeTimers();
    const h = setup();
    let unsubscribe = () => {};
    let finish!: (value: Awaited<ReturnType<InventoryFixtureReader>>) => void;
    try {
      await h.app.chooseVault();
      unsubscribe = h.app.subscribe(() => {});
      await vi.advanceTimersByTimeAsync(0);
      const before = h.app.snapshot().entries;
      vi.mocked(h.ports.vaultInventory).mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        }),
      );
      expect(h.app.reconcileExternal).toBeTypeOf('function');
      let retired = false;
      const pending = h.app.reconcileExternal!().then(() => {
        retired = true;
      });
      await tick();
      const calls = vi.mocked(h.ports.vaultInventory).mock.calls.length;
      unsubscribe();
      await tick();
      expect(retired).toBe(true);
      finish({
        vaultId: 'vault',
        entries: [
          { kind: 'file' as const, logicalPath: 'retired.mdx', bytes: 1 },
        ],
      });
      await pending;
      await tick();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(h.ports.vaultInventory).toHaveBeenCalledTimes(calls);
      expect(h.app.snapshot().entries).toEqual(before);
      expect(h.app.snapshot()).toMatchObject({ inventoryStale: false });
    } finally {
      unsubscribe();
      if (finish) finish({ vaultId: 'vault', entries: [] });
      await tick();
      vi.useRealTimers();
    }
  });
});

describe('native product application (PRODUCT-01, DATA-01/02, EDIT-01)', () => {
  it('composes the existing source session, exact autosave and stable structural projection', async () => {
    const h = setup();
    await h.app.chooseVault();
    await h.app.open('plain.md');
    const before = h.app.snapshot();
    const id = before.selectedSessionId!;
    expect(h.app.session(id)).toBe(h.workspace.session(id));
    expect(h.app.snapshot()).toBe(before);
    h.app.session(id).publish({
      expected: h.app.session(id).witness,
      source: '\uFEFF# Changed\r\n$unfinished',
    });
    await h.workspace.controller.flush();
    await tick();
    expect(h.disk.get('plain.md')).toBe('\uFEFF# Changed\r\n$unfinished');
    expect(h.app.snapshot()).toBe(before);
    expect(h.app.documents.state(id).autosave.status).toBe('saved');
    expect(JSON.stringify(h.app.snapshot())).not.toContain('grant-');
  });
  it('keeps immutable loaded metadata when inventory disappears and rejects retired identities', async () => {
    const h = setup();
    await h.app.chooseVault();
    await h.app.open('plain.md');
    const id = h.app.snapshot().selectedSessionId!;
    const metadata = h.app.loadedDocument(id);
    expect(Object.isFrozen(metadata)).toBe(true);
    h.disk.clear();
    await h.app.refreshInventory();
    expect(h.app.snapshot().entries).toEqual([]);
    expect(h.app.loadedDocument(id)).toBe(metadata);
    expect(h.app.snapshot().loadedDocuments).toEqual([metadata]);
    await h.app.closeDocument(id);
    expect(() => h.app.loadedDocument(id)).toThrow();
  });
  it('keeps external-conflict disk CAS on explicit retry and retains the edited buffer', async () => {
    const h = setup();
    await h.app.chooseVault();
    await h.app.open('plain.md');
    const id = h.app.snapshot().selectedSessionId!;
    vi.mocked(h.ports.save).mockRejectedValue(Error('external conflict'));
    h.app
      .session(id)
      .publish({ expected: h.app.session(id).witness, source: 'local edited' });
    await expect(h.workspace.controller.flush()).rejects.toThrow();
    await expect(h.app.retrySave(id)).rejects.toThrow();
    expect(
      vi.mocked(h.ports.save).mock.calls.every((call) => call[1] === 'disk-0'),
    ).toBe(true);
    expect(h.app.session(id).witness.source).toBe('local edited');
    expect(h.disk.get('plain.md')).toBe('\uFEFF# Plain\r\n');
  });
  it('clears only the matching retained batch after a durable recovery acknowledgement', async () => {
    const h = setup();
    await h.app.chooseVault();
    await h.app.open('plain.md');
    const id = h.app.snapshot().selectedSessionId!;
    const a = { expected: h.app.session(id).witness, source: 'attempt A' };
    const b = { expected: h.app.session(id).witness, source: 'attempt B' };
    h.app.session(id).retainFailure(a);
    h.app.session(id).retainFailure(b);
    vi.mocked(h.services.preserveAttempt).mockResolvedValueOnce({
      durable: false,
    });
    await expect(h.app.resolveAttempt(id, a, 'keep')).rejects.toThrow();
    expect(h.app.documents.state(id).retainedFailures).toHaveLength(2);
    await h.app.resolveAttempt(id, a, 'keep');
    expect(h.app.documents.state(id).retainedFailures).toEqual([b]);
    expect(h.app.session(id).witness.source).toBe('\uFEFF# Plain\r\n');
  });
  it('explicitly blocks aggregate native close without sending a clean closable hint', async () => {
    const h = setup();
    await h.app.chooseVault();
    await h.app.open('plain.md');
    await expect(h.app.prepareClose()).rejects.toThrow(
      /close.*unavailable|activation.*blocked/i,
    );
    expect(h.app.snapshot().closing).toBe(false);
    expect(
      h.app.documents.state(h.app.snapshot().selectedSessionId!).phase,
    ).toBe('open');
    expect(
      vi
        .mocked(h.services.setCloseState)
        .mock.calls.every(([s]) => s.busy || s.dirty),
    ).toBe(true);
  });
});

it('coalesces secondary recovery while its acknowledgement is held', async () => {
  const h = setup();
  await h.app.chooseVault();
  await h.app.open('plain.md');
  const id = h.app.snapshot().selectedSessionId!;
  let acknowledge!: (value: { durable: boolean }) => void;
  const held = new Promise<{ durable: boolean }>((resolve) => {
    acknowledge = resolve;
  });
  vi.mocked(h.services.preserveAttempt).mockReturnValueOnce(held);
  vi.mocked(h.ports.save).mockReturnValue(new Promise(() => {}));
  for (let i = 0; i < 6; i++) {
    h.app
      .session(id)
      .publish({ expected: h.app.session(id).witness, source: `changed ${i}` });
    await tick();
  }
  acknowledge({ durable: true });
  await tick();
  expect(
    vi.mocked(h.services.preserveAttempt).mock.calls.length,
  ).toBeLessThanOrEqual(2);
  expect(
    vi.mocked(h.services.preserveAttempt).mock.calls.at(-1)![0].batch.source,
  ).toBe('changed 5');
});

it('persists an editor retained report without clearing it or claiming a memory copy is durable', async () => {
  const h = setup();
  await h.app.chooseVault();
  await h.app.open('plain.md');
  const id = h.app.snapshot().selectedSessionId!;
  const batch = {
    expected: h.app.session(id).witness,
    source: 'retained exact source',
  };
  vi.mocked(h.services.preserveAttempt).mockResolvedValueOnce({
    durable: false,
  });
  await expect(h.app.retainAttempt(id, batch)).rejects.toThrow(/durable/);
  expect(h.app.documents.state(id).retainedFailures).toEqual([batch]);
  await h.app.retainAttempt(id, batch);
  expect(h.app.documents.state(id).retainedFailures).toEqual([batch]);
});

it('does not suppress another subscriber when a reader observes a deferred workspace change', async () => {
  const h = setup();
  await h.app.chooseVault();
  await h.app.open('plain.md');
  const first = h.app.snapshot().selectedSessionId!;
  await h.app.open('component.mdx');
  await tick();
  const changed = vi.fn();
  const unsubscribe = h.app.subscribe(changed);
  h.workspace.select(first);
  expect(h.app.snapshot().selectedSessionId).toBe(first);
  await tick();
  expect(changed).toHaveBeenCalledTimes(1);
  unsubscribe();
});
it('flushes a held accepted write before reporting that native close release is unavailable', async () => {
  const h = setup();
  await h.app.chooseVault();
  await h.app.open('plain.md');
  const id = h.app.snapshot().selectedSessionId!;
  let acknowledge!: (value: { revision: string; durable: boolean }) => void;
  vi.mocked(h.ports.save).mockReturnValueOnce(
    new Promise((resolve) => {
      acknowledge = resolve;
    }),
  );
  h.app
    .session(id)
    .publish({ expected: h.app.session(id).witness, source: 'held source' });
  await tick();
  let settled = false;
  const closing = h.app.prepareClose().catch((error) => {
    settled = true;
    return error;
  });
  await tick();
  expect(settled).toBe(false);
  acknowledge({ revision: 'disk-held', durable: true });
  expect((await closing).message).toMatch(/activation.*blocked/i);
  expect(h.app.documents.state(id).autosave.status).toBe('saved');
});

it('retains direct editor reports while a native protection acknowledgement is held', async () => {
  const h = setup();
  await h.app.chooseVault();
  await h.app.open('plain.md');
  await tick();
  const id = h.app.snapshot().selectedSessionId!;
  let acknowledge!: () => void;
  vi.mocked(h.services.setCloseState).mockReturnValueOnce(
    new Promise<void>((resolve) => {
      acknowledge = resolve;
    }),
  );
  const closing = h.app.prepareClose();
  const refused = expect(closing).rejects.toThrow();
  const before = h.app.session(id).witness;
  expect(() =>
    h.app.session(id).publish({ expected: before, source: 'must not publish' }),
  ).toThrow();
  h.app.documents.setUnapplied(id, true);
  const retained = { expected: before, source: 'exact late draft' };
  h.app.session(id).retainFailure(retained);
  await tick();
  acknowledge();
  await refused;
  expect(h.app.documents.state(id)).toMatchObject({
    phase: 'open',
    unapplied: true,
    retainedFailures: [retained],
    witness: before,
  });
  expect(h.ports.save).not.toHaveBeenCalled();
  expect(h.ports.close).not.toHaveBeenCalled();
  expect(
    vi
      .mocked(h.services.setCloseState)
      .mock.calls.every(([state]) => state.busy || state.dirty),
  ).toBe(true);
});
it('navigates a large inventory without reinterpreting it as the loaded graph and creates through native ports', async () => {
  const h = setup();
  for (let i = 0; i < 100; i++) h.disk.set(`notes/${i}.md`, `# ${i}`);
  await h.app.chooseVault();
  expect(h.app.snapshot().entries).toHaveLength(102);
  expect(h.app.snapshot().loadedDocuments).toHaveLength(0);
  await h.app.open('notes/99.md');
  expect(h.app.snapshot().loadedDocuments).toHaveLength(1);
  await h.app.create('new.md', '\uFEFFNew\r\n');
  const id = h.app.snapshot().selectedSessionId!;
  expect(h.app.loadedDocument(id).logicalPath).toBe('new.md');
  expect(h.ports.createVaultSource).toHaveBeenCalledExactlyOnceWith(
    'vault',
    'new.md',
    '\uFEFFNew\r\n',
  );
  h.app.session(id).publish({
    expected: h.app.session(id).witness,
    source: '\uFEFFNew edited\r\n',
  });
  await h.workspace.controller.flush();
  expect(h.disk.get('new.md')).toBe('\uFEFFNew edited\r\n');
});

it.each([true, false])(
  'confirms only a completed durable current-source recovery receipt (durable=%s)',
  async (durable) => {
    const h = setup();
    await h.app.chooseVault();
    await h.app.open('plain.md');
    const id = h.app.snapshot().selectedSessionId!;
    expect(h.app.recoveryAcknowledged?.(id)).toBe(false);
    let release!: (receipt: { durable: boolean }) => void;
    const held = new Promise<{ durable: boolean }>((resolve) => {
      release = resolve;
    });
    vi.mocked(h.services.preserveAttempt).mockReturnValue(held);
    vi.mocked(h.ports.save).mockRejectedValue(Error('save refused'));
    h.app.session(id).publish({
      expected: h.app.session(id).witness,
      source: 'pending exact source',
    });
    await expect(h.workspace.controller.flush()).rejects.toThrow();
    await tick();
    expect(h.app.recoveryAcknowledged?.(id)).toBe(false);
    release({ durable });
    await tick();
    expect(h.app.recoveryAcknowledged?.(id)).toBe(durable);
    expect(h.app.documents.state(id).autosave.status).toBe('blocked');
    expect(h.disk.get('plain.md')).toBe('\uFEFF# Plain\r\n');
  },
);

it('cannot reuse a late recovery acknowledgement after same-byte history changes', async () => {
  const h = setup();
  await h.app.chooseVault();
  await h.app.open('plain.md');
  const id = h.app.snapshot().selectedSessionId!;
  const replies: ((receipt: { durable: boolean }) => void)[] = [];
  vi.mocked(h.services.preserveAttempt).mockImplementation(
    () => new Promise((resolve) => replies.push(resolve)),
  );
  vi.mocked(h.ports.save).mockRejectedValue(Error('save refused'));
  const publish = (source: string) =>
    h.app.session(id).publish({ expected: h.app.session(id).witness, source });
  publish('same');
  await expect(h.workspace.controller.flush()).rejects.toThrow();
  await tick();
  publish('different');
  publish('same');
  await tick();
  expect(replies).toHaveLength(1);
  replies[0]!({ durable: true });
  await tick();
  expect(h.app.recoveryAcknowledged?.(id)).toBe(false);
  expect(replies).toHaveLength(2);
  replies[1]!({ durable: true });
  await tick();
  expect(h.app.recoveryAcknowledged?.(id)).toBe(true);
  expect(h.app.session(id).witness.source).toBe('same');
});

it('does not claim current source recovery after retaining a different unapplied attempt', async () => {
  const h = setup();
  await h.app.chooseVault();
  await h.app.open('plain.md');
  const id = h.app.snapshot().selectedSessionId!;
  vi.mocked(h.ports.save).mockRejectedValue(Error('save refused'));
  h.app.session(id).publish({
    expected: h.app.session(id).witness,
    source: 'canonical source',
  });
  await expect(h.workspace.controller.flush()).rejects.toThrow();
  await tick();
  expect(h.app.recoveryAcknowledged?.(id)).toBe(true);
  const batch = {
    expected: h.app.session(id).witness,
    source: 'different retained text',
  };
  await h.app.retainAttempt(id, batch);
  await h.app.resolveAttempt(id, batch, 'discard');
  expect(h.app.documents.state(id).retainedFailures).toHaveLength(0);
  expect(h.app.recoveryAcknowledged?.(id)).toBe(false);
  expect(h.app.session(id).witness.source).toBe('canonical source');
});

it('keeps a held recovery acknowledgement scoped through document selection A-to-B-to-A', async () => {
  const h = setup();
  await h.app.chooseVault();
  await h.app.open('plain.md');
  const a = h.app.snapshot().selectedSessionId!;
  let release!: (receipt: { durable: boolean }) => void;
  const held = new Promise<{ durable: boolean }>((resolve) => {
    release = resolve;
  });
  vi.mocked(h.services.preserveAttempt).mockReturnValue(held);
  vi.mocked(h.ports.save).mockRejectedValue(Error('save refused'));
  h.app
    .session(a)
    .publish({ expected: h.app.session(a).witness, source: 'pending A' });
  await expect(h.workspace.controller.flush()).rejects.toThrow();
  await tick();
  await h.app.open('component.mdx');
  const b = h.app.snapshot().selectedSessionId!;
  release({ durable: true });
  await tick();
  expect(h.app.snapshot().selectedSessionId).toBe(b);
  expect(h.app.recoveryAcknowledged?.(b)).toBe(false);
  expect(h.app.recoveryAcknowledged?.(a)).toBe(true);
  h.app.select(a);
  expect(h.app.session(a).witness.source).toBe('pending A');
  expect(h.app.recoveryAcknowledged?.(a)).toBe(true);
});

it('never revives recovery confirmation after the source session is retired', async () => {
  const h = setup();
  await h.app.chooseVault();
  await h.app.open('plain.md');
  const id = h.app.snapshot().selectedSessionId!;
  let releaseRecovery!: (receipt: { durable: boolean }) => void;
  let releaseSave!: (receipt: { revision: string; durable: boolean }) => void;
  vi.mocked(h.services.preserveAttempt).mockReturnValue(
    new Promise((resolve) => {
      releaseRecovery = resolve;
    }),
  );
  vi.mocked(h.ports.save).mockReturnValue(
    new Promise((resolve) => {
      releaseSave = resolve;
    }),
  );
  h.app.session(id).publish({
    expected: h.app.session(id).witness,
    source: 'saved before retirement',
  });
  const flushing = h.workspace.controller.flush();
  await tick();
  expect(h.services.preserveAttempt).toHaveBeenCalled();
  releaseSave({ revision: 'disk-1', durable: true });
  await flushing;
  await h.app.closeDocument(id);
  releaseRecovery({ durable: true });
  await tick();
  expect(h.app.recoveryAcknowledged?.(id)).toBe(false);
  expect(() => h.app.session(id)).toThrow();
});

it('keeps native close dirty for retained external source even when the last local write was durable', async () => {
  const h = setup();
  await h.app.chooseVault();
  await h.app.open('plain.md');
  const id = h.app.snapshot().selectedSessionId!;
  const lease = h.workspace.controller.reserveObservation(id);
  await lease.settled();
  lease.retainExternal(h.app.session(id).witness, 'disk-0', {
    source: 'external',
    diskRevision: 'other',
  });
  lease.release();
  await tick();
  expect(h.services.setCloseState).toHaveBeenLastCalledWith(
    expect.objectContaining({ dirty: true }),
  );
  expect(h.app.documents.state(id).autosave.status).toBe('saved');
  await expect(h.app.closeDocument(id)).rejects.toThrow();
  expect(h.ports.close).not.toHaveBeenCalled();
});

describe('using the reviewed disk version', () => {
  const local = '\uFEFF# My accepted draft\r\n\r\nLes mathématiques.\r\n';
  const diskSource = '\uFEFF# Active external edit\r\n\r\n$x$.\r\n';

  async function conflict(writeFailure?: Error) {
    const observe = vi.fn(async (_id: string, revision: string) =>
      revision === 'disk-external' || revision === 'disk-1'
        ? { status: 'unchanged', revision }
        : {
            status: 'changed',
            baselineRevision: revision,
            revision: 'disk-external',
            source: diskSource,
          },
    );
    const h = setup({
      observe,
      ...(writeFailure
        ? {
            save: vi.fn(async () => {
              throw writeFailure;
            }),
          }
        : {}),
      watch: async () => 'a'.repeat(32),
      pollWatch: async () => false,
      unwatch: async () => {},
    });
    await h.app.chooseVault();
    await h.app.open('plain.md');
    const id = h.app.snapshot().selectedSessionId!;
    const session = h.app.session(id);
    if (writeFailure) {
      session.publish({ expected: session.witness, source: local });
      await expect(h.workspace.controller.flush()).rejects.toThrow();
    }
    const held = h.workspace.controller.reserveObservation(id);
    await held.settled();
    if (!writeFailure)
      session.publish({ expected: session.witness, source: local });
    held.retainExternal(session.witness, 'disk-0', {
      source: diskSource,
      diskRevision: 'disk-external',
    });
    held.release();
    const ready = vi.fn(() => true);
    const unbind = h.app.observeExternal!(ready);
    await h.app.reconcileExternal!();
    await tick();
    vi.mocked(h.services.preserveAttempt).mockClear();
    observe.mockClear();
    const expected = {
      sessionId: id,
      local: session.witness,
      diskRevision: 'disk-external',
      vaultLabel: '/display/vault',
    };
    return { ...h, id, session, expected, observe, unbind, ready };
  }

  it('retains the exact local draft and adopts the disk revision without writing', async () => {
    const h = await conflict();
    try {
      await h.app.useDiskVersion!(h.expected);
      expect(h.services.preserveAttempt).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          sessionId: h.id,
          logicalPath: 'plain.md',
          batch: {
            expected: {
              sessionId: h.id,
              editorRevision: 0,
              source: '\uFEFF# Plain\r\n',
            },
            source: local,
          },
        }),
      );
      expect(h.observe).toHaveBeenCalledWith('grant-plain.md', 'disk-external');
      const state = h.app.documents.state(h.id);
      expect(state.externalObservation).toBeUndefined();
      expect(state.externalCheckpoint).toEqual(h.expected.local);
      expect(state.witness.source).toBe(diskSource);
      expect(state.autosave).toMatchObject({
        status: 'saved',
        diskRevision: 'disk-external',
      });
      expect(h.ports.save).not.toHaveBeenCalled();
      await h.app.reconcileExternal!();
      h.session.publish({ expected: state.witness, source: diskSource + 'x' });
      await h.workspace.controller.flush();
      expect(h.ports.save).toHaveBeenCalledExactlyOnceWith(
        'grant-plain.md',
        'disk-external',
        diskSource + 'x',
      );
    } finally {
      h.unbind();
      await h.app.reconcileExternal!();
    }
  });

  it('keeps both choices recoverable if retention fails or the displayed disk version is stale', async () => {
    const h = await conflict();
    try {
      vi.mocked(h.services.preserveAttempt).mockResolvedValueOnce({
        durable: false,
      });
      await expect(h.app.useDiskVersion!(h.expected)).rejects.toThrow(
        /durable recovery/,
      );
      expect(h.observe).not.toHaveBeenCalledWith(
        'grant-plain.md',
        'disk-external',
      );
      expect(h.session.witness).toEqual(h.expected.local);

      const later = { revision: 'later-disk', source: 'New external version' };
      h.observe.mockImplementation(async (_id, revision) => ({
        status: 'changed',
        baselineRevision: revision,
        ...later,
      }));
      await expect(h.app.useDiskVersion!(h.expected)).rejects.toThrow(
        /changed/,
      );
      expect(h.session.witness).toEqual(h.expected.local);
      expect(h.app.documents.state(h.id).externalObservation?.observed).toEqual(
        { diskRevision: later.revision, source: later.source },
      );
      expect(h.ports.save).not.toHaveBeenCalled();
    } finally {
      h.unbind();
      await h.app.reconcileExternal!();
    }
  });

  it('can use disk after an explicit native conflict refusal, but keeps ambiguous writes blocked', async () => {
    const h = await conflict(new DocumentWriteConflict());
    try {
      expect(h.app.documents.state(h.id).autosave.status).toBe('blocked');
      await h.app.useDiskVersion!(h.expected);
      expect(h.app.documents.state(h.id).autosave).toMatchObject({
        status: 'saved',
        diskRevision: 'disk-external',
      });
      expect(h.session.witness.source).toBe(diskSource);
      expect(h.ports.save).toHaveBeenCalledTimes(1);
    } finally {
      h.unbind();
      await h.app.reconcileExternal!();
    }

    const unknown = await conflict(Error('Native save reply lost'));
    try {
      await expect(
        unknown.app.useDiskVersion!(unknown.expected),
      ).rejects.toThrow(/changed/);
      expect(unknown.session.witness.source).toBe(local);
      expect(unknown.app.documents.state(unknown.id).autosave.status).toBe(
        'blocked',
      );
      expect(unknown.ports.save).toHaveBeenCalledTimes(1);
    } finally {
      unknown.unbind();
      await unknown.app.reconcileExternal!();
    }
  });

  it('keeps the existing choice if the review closes during retention', async () => {
    const h = await conflict();
    const cancelled = new AbortController();
    try {
      vi.mocked(h.services.preserveAttempt).mockImplementationOnce(async () => {
        cancelled.abort();
        return { durable: true };
      });
      await expect(
        h.app.useDiskVersion!(h.expected, cancelled.signal),
      ).rejects.toThrow();
      expect(h.session.witness).toEqual(h.expected.local);
      expect(h.observe).not.toHaveBeenCalledWith(
        'grant-plain.md',
        'disk-external',
      );
      expect(h.ports.save).not.toHaveBeenCalled();
    } finally {
      h.unbind();
      await h.app.reconcileExternal!();
    }
  });

  it('refuses a stale local witness after asynchronous retention', async () => {
    const h = await conflict();
    try {
      vi.mocked(h.services.preserveAttempt).mockImplementationOnce(async () => {
        h.session.publish({ expected: h.session.witness, source: 'new local' });
        return { durable: true };
      });
      await expect(h.app.useDiskVersion!(h.expected)).rejects.toThrow(
        /changed/,
      );
      expect(h.session.witness.source).toBe('new local');
      expect(
        h.app.documents.state(h.id).externalObservation?.observed?.source,
      ).toBe(diskSource);
      expect(h.ports.save).not.toHaveBeenCalled();
    } finally {
      h.unbind();
      await h.app.reconcileExternal!();
    }
  });
});

it('owns live external observation through trusted surface binding and drains before native document close', async () => {
  const observe = vi.fn(async (_id: string, revision: string) => ({
    status: 'unchanged',
    revision,
  }));
  const watch = vi.fn(async () => 'a'.repeat(32));
  const unwatch = vi.fn(async () => {});
  const h = setup({ observe, watch, pollWatch: async () => false, unwatch });
  await h.app.chooseVault();
  await h.app.open('plain.md');
  const id = h.app.snapshot().selectedSessionId!;
  const unbind = h.app.observeExternal!(() => true);
  await h.app.reconcileExternal!();
  expect(observe).toHaveBeenCalled();
  const tokenCount = watch.mock.calls.length;
  h.app.select(id);
  await h.app.reconcileExternal!();
  expect(watch).toHaveBeenCalledTimes(tokenCount);
  await h.app.closeDocument(id);
  expect(unwatch).toHaveBeenCalledExactlyOnceWith(
    'grant-plain.md',
    'a'.repeat(32),
  );
  expect(h.ports.close).toHaveBeenCalledExactlyOnceWith('grant-plain.md');
  unbind();
  await h.app.reconcileExternal!();
});

it('serializes surface replay cleanup before restarting an idempotent watch', async () => {
  let active = false;
  const events: string[] = [];
  const h = setup({
    observe: async (_id, revision) => ({ status: 'unchanged', revision }),
    watch: async () => {
      expect(active).toBe(false);
      active = true;
      events.push('watch');
      return 'b'.repeat(32);
    },
    pollWatch: async () => false,
    unwatch: async () => {
      await tick();
      active = false;
      events.push('unwatch');
    },
  });
  await h.app.chooseVault();
  await h.app.open('plain.md');
  const first = h.app.observeExternal!(() => true);
  await h.app.reconcileExternal!();
  first();
  const second = h.app.observeExternal!(() => true);
  await h.app.reconcileExternal!();
  expect(events).toEqual(['watch', 'unwatch', 'watch']);
  second();
  await h.app.reconcileExternal!();
  expect(active).toBe(false);
});

describe('native move coordination', () => {
  const vaultId = 'e'.repeat(32);
  const witness = (h: ReturnType<typeof setup>, id: string) => ({
    ...h.app.session(id).witness,
    logicalPath: h.app.loadedDocument(id).logicalPath,
    diskRevision: h.app.documents.state(id).autosave.diskRevision,
  });
  const echo = (
    r: import('../../src/documents/vaultMove').VaultMoveRequest,
  ) => ({
    vaultId: r.vaultId,
    operationId: r.operationId,
    sourcePath: r.sourcePath,
    destinationPath: r.destinationPath,
    grantId: r.grantId,
  });
  it('reviews references in the authorized vault without dispatching a move', async () => {
    const closedSource = '[Plain](plain.md)';
    const readVaultSources = vi.fn<
      NonNullable<InventoryFixturePorts['readVaultSources']>
    >(async (request) => ({
      vaultId: request.vaultId,
      consumed: 1,
      entries: [
        {
          path: 'component.mdx',
          status: 'read',
          source: closedSource,
          revision: await recoveryDigest(closedSource),
        },
      ],
    }));
    const moveVaultFile =
      vi.fn<NonNullable<InventoryFixturePorts['moveVaultFile']>>();
    const h = setup({
      chooseVault: async () => ({ vaultId, displayPath: '/display/vault' }),
      readVaultSources,
      moveVaultFile,
    });
    await h.app.chooseVault();
    await h.app.open('plain.md');
    const expected = witness(h, h.app.snapshot().selectedSessionId!);
    const signal = new AbortController().signal;
    expect(
      await h.app.reviewMoveReferences!(
        { ...expected, editorRevision: 7 },
        signal,
      ),
    ).toBeNull();
    expect(readVaultSources).not.toHaveBeenCalled();
    const review = (await h.app.reviewMoveReferences!(expected, signal))!;
    expect(readVaultSources).toHaveBeenCalledExactlyOnceWith({
      vaultId,
      paths: ['component.mdx'],
    });
    expect(
      proposeReferencePatches(review.index, review.current, [
        { from: 'plain.md', to: 'folder/renamed.md' },
      ]),
    ).toMatchObject({
      proposals: expect.arrayContaining([
        expect.objectContaining({
          patches: expect.arrayContaining([
            expect.objectContaining({
              expected: 'plain.md',
              replacement: './folder/renamed.md',
            }),
          ]),
        }),
      ]),
    });
    expect(h.disk.get('plain.md')).toBe(expected.source);
    expect(moveVaultFile).not.toHaveBeenCalled();
  });
  it('preserves accepted source before dispatch and allows selecting, editing and saving B while A waits', async () => {
    let release!: () => void;
    const pending = new Promise<void>((r) => {
      release = r;
    });
    const moveVaultFile = vi.fn<
      NonNullable<InventoryFixturePorts['moveVaultFile']>
    >(async (r) => {
      if (r.action === 'acknowledge')
        return { ...echo(r), status: 'acknowledged' };
      await pending;
      return { ...echo(r), status: 'confirmed', revision: 'moved' };
    });
    const h = setup({
      chooseVault: async () => ({ vaultId, displayPath: '/display/vault' }),
      moveVaultFile,
    });
    await h.app.chooseVault();
    await h.app.open('component.mdx');
    const b = h.app.snapshot().selectedSessionId!;
    await h.app.open('plain.md');
    const a = h.app.snapshot().selectedSessionId!,
      expected = witness(h, a);
    const moving = h.app.moveDocument!(expected, 'new.md');
    expect(h.app.documents.state(a).phase).toBe('moving');
    h.app.select(b);
    const other = h.app.session(b);
    other.publish({ expected: other.witness, source: 'unrelated writing' });
    await h.workspace.controller.flush(b);
    await tick();
    expect(h.disk.get('component.mdx')).toBe('unrelated writing');
    expect(h.services.preserveAttempt).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: a,
        logicalPath: 'plain.md',
        batch: expect.objectContaining({ source: expected.source }),
      }),
    );
    expect(moveVaultFile.mock.calls[0]?.[0].action).toBe('move');
    release();
    expect(await moving).toBe('confirmed');
    expect(h.app.snapshot().selectedSessionId).toBe(b);
    expect(h.app.loadedDocument(a).logicalPath).toBe('new.md');
    expect(h.app.session(a).witness).toEqual({
      sessionId: a,
      editorRevision: 0,
      source: expected.source,
    });
    expect(h.app.documents.state(a).autosave.diskRevision).toBe('moved');
    expect(moveVaultFile.mock.calls.map(([r]) => r.action)).toEqual([
      'move',
      'acknowledge',
    ]);
  });
  it('inspects an exact uncertain operation and retries only a lost terminal acknowledgement', async () => {
    let count = 0;
    const moveVaultFile = vi.fn<
      NonNullable<InventoryFixturePorts['moveVaultFile']>
    >(async (r) => {
      if (r.action === 'move' || (r.action === 'acknowledge' && ++count === 1))
        throw Error('lost response');
      if (r.action === 'inspect')
        return { ...echo(r), status: 'confirmed', revision: 'checked' };
      return { ...echo(r), status: 'acknowledged' };
    });
    const h = setup({
      chooseVault: async () => ({ vaultId, displayPath: '/display/vault' }),
      moveVaultFile,
    });
    await h.app.chooseVault();
    await h.app.open('component.mdx');
    await h.app.open('plain.md');
    expect(h.app.snapshot().recentPaths).toEqual(['component.mdx', 'plain.md']);
    const a = h.app.snapshot().selectedSessionId!,
      expected = witness(h, a);
    expect(await h.app.moveDocument!(expected, 'new.md')).toBe('uncertain');
    expect(h.app.documents.state(a).phase).toBe('move-uncertain');
    await expect(h.app.moveDocument!(expected, 'another.md')).rejects.toThrow();
    await expect(h.workspace.close(a)).rejects.toThrow();
    expect(await h.app.inspectDocumentMove!(a)).toBe('uncertain');
    expect(h.app.documents.state(a).logicalPath).toBe('new.md');
    expect(await h.app.inspectDocumentMove!(a)).toBe('confirmed');
    expect(h.app.snapshot().recentPaths).toEqual(['component.mdx', 'new.md']);
    expect(moveVaultFile.mock.calls.map(([r]) => r.action)).toEqual([
      'move',
      'inspect',
      'acknowledge',
      'acknowledge',
    ]);
    expect(
      new Set(moveVaultFile.mock.calls.map(([r]) => r.operationId)).size,
    ).toBe(1);
    expect(h.app.documents.state(a).phase).toBe('open');
  });
  it('rejects unapplied and stale versions before dispatch and retains late draft reports during preparation', async () => {
    const moveVaultFile =
      vi.fn<NonNullable<InventoryFixturePorts['moveVaultFile']>>();
    const h = setup({
      chooseVault: async () => ({ vaultId, displayPath: '/display/vault' }),
      moveVaultFile,
    });
    await h.app.chooseVault();
    await h.app.open('plain.md');
    const a = h.app.snapshot().selectedSessionId!,
      expected = witness(h, a);
    h.app.documents.setUnapplied(a, true);
    await expect(h.app.moveDocument!(expected, 'new.md')).rejects.toThrow();
    h.app.documents.setUnapplied(a, false);
    await expect(
      h.app.moveDocument!({ ...expected, diskRevision: 'stale' }, 'new.md'),
    ).rejects.toThrow();
    vi.mocked(h.services.preserveAttempt).mockImplementationOnce(async () => {
      h.app.documents.setUnapplied(a, true);
      h.app.documents.setUnapplied(a, false);
      return { durable: true };
    });
    await expect(h.app.moveDocument!(expected, 'new.md')).rejects.toThrow();
    expect(h.app.documents.state(a).phase).toBe('open');
    expect(h.app.documents.state(a).logicalPath).toBe('plain.md');
    expect(moveVaultFile).not.toHaveBeenCalled();
  });
});

it('rebinds the moved note watch and preserves an unrelated loaded watch', async () => {
  const moveVaultFile = vi.fn<
    NonNullable<InventoryFixturePorts['moveVaultFile']>
  >(async (r) => {
    const { operationId, vaultId, grantId, sourcePath, destinationPath } = r;
    const receipt = {
      operationId,
      vaultId,
      grantId,
      sourcePath,
      destinationPath,
    };
    return r.action === 'acknowledge'
      ? { ...receipt, status: 'acknowledged' }
      : { ...receipt, status: 'confirmed', revision: 'moved-disk' };
  });
  const watch = vi.fn<NonNullable<InventoryFixturePorts['watch']>>(
    async (grant) =>
      grant === '1'.repeat(32) ? 'a'.repeat(32) : 'b'.repeat(32),
  );
  const unwatch = vi.fn(async () => {});
  const h = setup({
    chooseVault: async () => ({
      vaultId: 'c'.repeat(32),
      displayPath: '/display/vault',
    }),
    moveVaultFile,
    watch,
    unwatch,
    pollWatch: async () => false,
    observe: async (_id, revision) => ({ status: 'unchanged', revision }),
  });
  await h.app.chooseVault();
  await h.app.open('component.mdx');
  await h.app.open('plain.md');
  const stop = h.app.observeExternal!(() => true);
  try {
    await h.app.reconcileExternal!();
    const id = h.app.snapshot().selectedSessionId!;
    const expected = {
      ...h.app.session(id).witness,
      logicalPath: 'plain.md',
      diskRevision: 'disk-0',
    };
    expect(await h.app.moveDocument!(expected, 'new.md')).toEqual('confirmed');
    await h.app.reconcileExternal!();
    expect(unwatch.mock.calls).toEqual([['1'.repeat(32), 'a'.repeat(32)]]);
    expect(
      watch.mock.calls.filter(([grant]) => grant === '2'.repeat(32)),
    ).toHaveLength(1);
    expect(watch).toHaveBeenCalledWith('1'.repeat(32), 'moved-disk');
  } finally {
    stop();
  }
});

it('discovers pending moves on vault authorization without blocking an unrelated note when recovery is unavailable', async () => {
  const moveRecovery = vi.fn<
    NonNullable<InventoryFixturePorts['moveRecovery']>
  >(async () => {
    throw Error('damaged move receipt');
  });
  const h = setup({ moveRecovery });
  await h.app.chooseVault();
  await tick();
  expect(moveRecovery).toHaveBeenCalledWith({
    action: 'list',
    vaultId: 'vault',
  });
  expect(h.app.snapshot().pendingMoves?.status).toBe('unavailable');
  await h.app.open('component.mdx');
  const id = h.app.snapshot().selectedSessionId!;
  const b = h.app.session(id);
  b.publish({ expected: b.witness, source: 'unrelated remains writable' });
  await h.workspace.controller.flush(id);
  expect(h.disk.get('component.mdx')).toBe('unrelated remains writable');
});

it('retains accepted and late failed input before retrying only exact move release', async () => {
  let failed = true;
  const grant = '0123456789abcdef'.repeat(2);
  const moveVaultFile = vi.fn<
    NonNullable<InventoryFixturePorts['moveVaultFile']>
  >(async (r) => {
    if (r.action === 'move' || failed) {
      if (r.action === 'retain-and-close') failed = false;
      throw Error('lost response');
    }
    return {
      status: 'released',
      grantId: r.grantId,
      operationId: r.operationId,
      vaultId: r.vaultId,
      sourcePath: r.sourcePath,
      destinationPath: r.destinationPath,
    };
  });
  const h = setup({
    chooseVault: async () => ({
      vaultId: 'c'.repeat(32),
      displayPath: '/display/vault',
    }),
    openVaultSources: async (vaultId, paths) => ({
      vaultId,
      status: 'acquired',
      documents: paths.map((logicalPath) => ({
        id: grant,
        logicalPath,
        name: 'plain.md',
        displayPath: logicalPath,
        source: '\uFEFFmine\r\n',
        revision: 'disk-0',
        durabilityWarning: false,
      })),
    }),
    moveVaultFile,
  });
  await h.app.chooseVault();
  await h.app.open('plain.md');
  const id = h.app.snapshot().selectedSessionId!,
    session = h.app.session(id);
  const expected = {
    ...session.witness,
    logicalPath: 'plain.md',
    diskRevision: 'disk-0',
  };
  expect(await h.app.moveDocument!(expected, 'new.md')).toEqual('uncertain');
  expect(moveVaultFile.mock.calls[0]?.[0].operationId.slice(0, 16)).toBe(
    grant.slice(0, 16),
  );
  h.app.documents.setUnapplied(id, true);
  await expect(h.app.retainAndCloseMove!(id)).rejects.toThrow();
  h.app.documents.setUnapplied(id, false);
  const failedInput = { expected: session.witness, source: '<pending\r\n' };
  session.retainFailure(failedInput);
  await expect(h.app.retainAndCloseMove!(id)).rejects.toThrow();
  expect(h.app.documents.state(id).phase).toBe('move-uncertain');
  await expect(h.app.inspectDocumentMove!(id)).rejects.toThrow();
  expect(h.services.preserveAttempt).toHaveBeenCalledWith({
    sessionId: id,
    logicalPath: 'plain.md',
    batch: failedInput,
  });
  await h.app.retainAndCloseMove!(id);
  expect(h.app.snapshot().loadedDocuments).toEqual([]);
  expect(moveVaultFile.mock.calls.map(([r]) => r.action)).toEqual([
    'move',
    'retain-and-close',
    'retain-and-close',
  ]);
  expect(h.ports.close).not.toHaveBeenCalled();
});

it('keeps a late failed batch after native move release until that exact text is durably rescued', async () => {
  let complete!: () => void;
  const waiting = new Promise<void>((r) => {
    complete = r;
  });
  let started!: () => void;
  const sent = new Promise<void>((r) => {
    started = r;
  });
  const moveVaultFile = vi.fn<
    NonNullable<InventoryFixturePorts['moveVaultFile']>
  >(async (r) => {
    if (r.action !== 'retain-and-close') throw Error('move response lost');
    started();
    await waiting;
    return {
      status: 'released',
      operationId: r.operationId,
      sourcePath: r.sourcePath,
      destinationPath: r.destinationPath,
      grantId: r.grantId,
      vaultId: r.vaultId,
    };
  });
  const h = setup({ moveVaultFile });
  await h.app.chooseVault();
  await h.app.open('component.mdx');
  const b = h.app.snapshot().selectedSessionId!;
  await h.app.open('plain.md');
  const a = h.app.snapshot().selectedSessionId!,
    session = h.app.session(a);
  await h.app.moveDocument!(
    { ...session.witness, logicalPath: 'plain.md', diskRevision: 'disk-0' },
    'new.md',
  );
  h.app.select(b);
  const release = h.app.retainAndCloseMove!(a);
  await sent;
  const late = { expected: session.witness, source: '\uFEFF<late\r\n' };
  session.retainFailure(late);
  complete();
  await expect(release).rejects.toThrow();
  expect(h.app.documents.state(a).retainedFailures).toEqual([late]);
  vi.mocked(h.services.preserveAttempt).mockResolvedValueOnce({
    durable: false,
  });
  await expect(h.app.retainAndCloseMove!(a)).rejects.toThrow();
  expect(h.app.snapshot().loadedDocuments).toHaveLength(2);
  await h.app.retainAndCloseMove!(a);
  expect(h.app.snapshot().selectedSessionId).toBe(b);
  expect(h.app.snapshot().loadedDocuments.map((d) => d.sessionId)).toEqual([b]);
  expect(h.services.preserveAttempt).toHaveBeenCalledWith({
    sessionId: a,
    logicalPath: 'plain.md',
    batch: late,
  });
  expect(moveVaultFile.mock.calls.map(([r]) => r.action)).toEqual([
    'move',
    'retain-and-close',
  ]);
});

describe('native source import', () => {
  it('accepts a confirmed folder tree only for a folder import in the active vault', async () => {
    const paths = ['Course/lesson.mdx', 'Course/examples/Widget.tsx'];
    const importVaultSources = vi.fn(async () => ({
      status: 'folderImported',
      vaultId: 'vault',
      folder: 'Course',
      paths,
    }));
    const h = setup({ importVaultSources });
    await h.app.chooseVault();
    expect(await h.app.importSources!('folder')).toEqual({
      status: 'finished',
      files: paths.map((relativePath) => ({
        relativePath,
        status: 'imported',
      })),
    });
    expect(importVaultSources).toHaveBeenCalledExactlyOnceWith(
      'vault',
      'folder',
    );
    expect(h.ports.openVaultSources).not.toHaveBeenCalled();

    expect(await h.app.importSources!()).toEqual({ status: 'unconfirmed' });
    expect(h.app.snapshot().importInspectionRequired).toBe(true);
  });

  it('refuses to open a folder import receipt with a file in its own ancestry', async () => {
    const importVaultSources = vi.fn(async () => ({
      status: 'folderImported',
      vaultId: 'vault',
      folder: 'Course',
      paths: ['Course/lesson.mdx/nested.tsx', 'Course/lesson.mdx'],
    }));
    const h = setup({ importVaultSources });
    await h.app.chooseVault();
    expect(await h.app.importSources!('folder')).toEqual({
      status: 'unconfirmed',
    });
    expect(h.ports.openVaultSources).not.toHaveBeenCalled();
  });

  it('cancels without refreshing the vault or replacing the current note', async () => {
    const importVaultSources = vi.fn(async () => ({ status: 'cancelled' }));
    const h = setup({ importVaultSources });
    await h.app.chooseVault();
    await h.app.open('plain.md');
    const selected = h.app.snapshot().selectedSessionId;
    const sweeps = vi.mocked(h.ports.vaultInventory).mock.calls.length;
    expect(await h.app.importSources!()).toEqual({ status: 'cancelled' });
    expect(importVaultSources).toHaveBeenCalledExactlyOnceWith('vault');
    expect(h.app.snapshot().selectedSessionId).toBe(selected);
    expect(h.ports.vaultInventory).toHaveBeenCalledTimes(sweeps);
  });

  it('reports exact partial results and refreshes the directory without opening any file', async () => {
    const files = [
      { relativePath: 'lesson.mdx', status: 'imported' },
      { relativePath: 'Widget.tsx', status: 'uncertain' },
      { relativePath: 'Examples.ts', status: 'unattempted' },
    ];
    const importVaultSources = vi.fn(async () => ({
      status: 'finished',
      vaultId: 'vault',
      files,
    }));
    const h = setup({ importVaultSources });
    await h.app.chooseVault();
    expect(await h.app.importSources!()).toEqual({ status: 'finished', files });
    expect(h.app.snapshot().importInspectionRequired).toBe(true);
    expect(h.ports.vaultInventory).toHaveBeenCalledTimes(2);
    expect(h.ports.openVaultSources).not.toHaveBeenCalled();
    await expect(h.app.importSources!()).rejects.toThrow(/inspect/i);
    await h.app.refreshInventory();
    expect(h.app.snapshot().importInspectionRequired).toBeUndefined();
  });

  it('treats a wrong-scope reply as unconfirmed and never opens its alleged copy', async () => {
    const importVaultSources = vi.fn(async () => ({
      status: 'finished',
      vaultId: 'foreign',
      files: [{ relativePath: 'other.md', status: 'imported' }],
    }));
    const h = setup({ importVaultSources });
    await h.app.chooseVault();
    expect(await h.app.importSources!()).toEqual({ status: 'unconfirmed' });
    expect(h.app.snapshot().importInspectionRequired).toBe(true);
    expect(h.ports.openVaultSources).not.toHaveBeenCalled();
  });
});

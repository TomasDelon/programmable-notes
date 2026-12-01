import { expect, it, vi } from 'vitest';
import { createMoveRecovery } from '../../src/application/moveRecovery';
import type { MoveRecoveryPort } from '../../src/documents/moveRecovery';
const op = '1'.repeat(32),
  token = '2'.repeat(32);
const entry = {
  operationId: op,
  sourcePath: 'a.md',
  destinationPath: 'b.md',
  status: 'uncertain',
  source: 'absent',
  destination: 'matches',
};
it('requires a separate current scoped inspection to acknowledge an observed placement', async () => {
  const send = vi.fn<MoveRecoveryPort>(async (r) =>
    r.action === 'list'
      ? { action: r.action, vaultId: r.vaultId, entries: [entry] }
      : r.action === 'inspect-pending'
        ? {
            action: r.action,
            vaultId: r.vaultId,
            entry: { ...entry, observationId: token },
          }
        : { ...r },
  );
  const owner = createMoveRecovery(
    send,
    () => true,
    () => false,
    () => {},
  );
  await owner.select('vault');
  const generation = owner.inventory()!.generation;
  const reviewed = await owner.inspect(generation, op);
  await expect(
    owner.acknowledge(generation, { ...reviewed }),
  ).rejects.toThrow();
  await owner.acknowledge(generation, reviewed);
  expect(send).toHaveBeenLastCalledWith({
    action: 'acknowledge-pending',
    vaultId: 'vault',
    operationId: op,
    observationId: token,
  });
  expect(owner.inventory()!.entries).toEqual([]);
  await owner.select('another');
  await expect(owner.inspect(generation, op)).rejects.toThrow();
});

it('rejects ambiguous positions, filters live operations, and discards late results after reauthorization', async () => {
  let resolve!: (value: unknown) => void;
  const wait = new Promise<unknown>((r) => {
    resolve = r;
  });
  let slow = false,
    active = false;
  const send = vi.fn<MoveRecoveryPort>(async (r) => {
    if (r.action === 'list')
      return { action: r.action, vaultId: r.vaultId, entries: [entry] };
    if (r.action === 'inspect-pending')
      return slow
        ? wait
        : {
            action: r.action,
            vaultId: r.vaultId,
            entry: { ...entry, destination: 'different', observationId: token },
          };
    throw Error('A competing placement was acknowledged');
  });
  const owner = createMoveRecovery(
    send,
    () => true,
    () => active,
    () => {},
  );
  await owner.select('first');
  const first = owner.inventory()!.generation;
  const observed = await owner.inspect(first, op);
  await expect(owner.acknowledge(first, observed)).rejects.toThrow();
  slow = true;
  const late = owner.inspect(first, op);
  active = true;
  await owner.select('second');
  resolve({
    action: 'inspect-pending',
    vaultId: 'first',
    entry: { ...entry, observationId: token },
  });
  await expect(late).rejects.toThrow();
  expect(owner.inventory()!.entries).toEqual([]);
  expect(send.mock.calls.map(([r]) => r.action)).not.toContain(
    'acknowledge-pending',
  );
});

it('reports malformed duplicate entries as unavailable and invalidates a reviewed receipt on refresh', async () => {
  let malformed = false;
  const send = vi.fn<MoveRecoveryPort>(async (r) =>
    r.action === 'list'
      ? {
          action: r.action,
          vaultId: r.vaultId,
          entries: malformed ? [entry, entry] : [entry],
        }
      : {
          action: r.action,
          vaultId: r.vaultId,
          entry: { ...entry, observationId: token },
        },
  );
  const owner = createMoveRecovery(
    send,
    () => true,
    () => false,
    () => {},
  );
  await owner.select('vault');
  const initial = owner.inventory()!.generation;
  const old = await owner.inspect(initial, op);
  malformed = true;
  await owner.refresh();
  expect(owner.inventory()!.status).toBe('unavailable');
  expect(owner.inventory()!.entries).toEqual([entry]);
  await expect(owner.acknowledge(initial, old)).rejects.toThrow();
});

it('retries an unconfirmed retirement using only the exact separately inspected object and token', async () => {
  let refused = true;
  const send = vi.fn<MoveRecoveryPort>(async (r) => {
    if (r.action === 'list')
      return { action: r.action, vaultId: r.vaultId, entries: [entry] };
    if (r.action === 'inspect-pending')
      return {
        action: r.action,
        vaultId: r.vaultId,
        entry: { ...entry, observationId: token },
      };
    if (refused) {
      refused = false;
      throw Error('lost acknowledgement after unlink');
    }
    return { ...r };
  });
  const owner = createMoveRecovery(
    send,
    () => true,
    () => false,
    () => {},
  );
  await owner.select('vault');
  const g = owner.inventory()!.generation;
  const checked = await owner.inspect(g, op);
  await expect(owner.acknowledge(g, checked)).rejects.toThrow();
  expect(owner.inventory()!.entries).toEqual([entry]);
  await expect(owner.acknowledge(g, { ...checked })).rejects.toThrow();
  await owner.acknowledge(g, checked);
  expect(send.mock.calls.map(([r]) => r.action)).toEqual([
    'list',
    'inspect-pending',
    'acknowledge-pending',
    'acknowledge-pending',
  ]);
  expect(send.mock.calls[2]).toEqual(send.mock.calls[3]);
  expect(owner.inventory()!.entries).toEqual([]);
});

it('defers a catalog refresh requested by a different released note while exact retirement retry is pending', async () => {
  let linked = true;
  const send = vi.fn<MoveRecoveryPort>(async (r) => {
    if (r.action === 'list')
      return {
        action: r.action,
        vaultId: r.vaultId,
        entries: linked ? [entry] : [],
      };
    if (r.action === 'inspect-pending')
      return {
        action: r.action,
        vaultId: r.vaultId,
        entry: { ...entry, observationId: token },
      };
    if (linked) {
      linked = false;
      owner.refreshAfterRelease();
      throw Error('directory sync not confirmed');
    }
    return { ...r };
  });
  const owner = createMoveRecovery(
    send,
    () => true,
    () => false,
    () => {},
  );
  await owner.select('vault');
  const g = owner.inventory()!.generation;
  const reviewed = await owner.inspect(g, op);
  await expect(owner.acknowledge(g, reviewed)).rejects.toThrow();
  owner.refreshAfterRelease();
  expect(owner.inventory()!.generation).toBe(g);
  await owner.acknowledge(g, reviewed);
  expect(send.mock.calls.map(([r]) => r.action)).toEqual([
    'list',
    'inspect-pending',
    'acknowledge-pending',
    'acknowledge-pending',
    'list',
  ]);
});

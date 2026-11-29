import { expect, it, vi } from 'vitest';
import { createNativeWorkspace } from '../../src/application/nativeWorkspace';
import type { NativeWorkspacePorts } from '../../src/application/nativeWorkspace';

type Request =
  | { action: 'start'; vaultId: string }
  | { action: 'continue'; vaultId: string; sweepId: string; cursor: string }
  | { action: 'retire'; vaultId: string; sweepId: string };
const a = 'a'.repeat(32),
  b = 'b'.repeat(32),
  c = 'c'.repeat(32);
const row = (logicalPath: string) => ({
  kind: 'file' as const,
  logicalPath,
  bytes: 12,
});
const page = (
  entries = [row('old.mdx')],
  sequence = 0,
  nextCursor: string | null = null,
  sweepId = a,
) => ({
  status: 'page',
  vaultId: 'vault',
  sweepId,
  sequence,
  entries,
  nextCursor,
});
const retired = (sweepId: string) => ({
  status: 'retired',
  vaultId: 'vault',
  sweepId,
});
function deferred() {
  let resolve!: (value: unknown) => void, reject!: (reason: Error) => void;
  const promise = new Promise<unknown>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const tick = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
async function setup() {
  let handler = async (input: Request): Promise<unknown> => {
    expect(input).toEqual({ action: 'start', vaultId: 'vault' });
    return page();
  };
  const inventory = vi.fn(async (input: Request) => handler(input));
  const ports = {
    chooseVault: async () => ({ vaultId: 'vault', displayPath: '/label' }),
    vaultInventory: inventory,
    openVaultSources: vi.fn(async () => ({
      status: 'acquired' as const,
      vaultId: 'vault',
      documents: [
        {
          id: 'grant',
          revision: 'disk-0',
          name: 'old.mdx',
          logicalPath: 'old.mdx',
          displayPath: '/label/old.mdx',
          source: '\uFEFF# Exact\r\n',
          durabilityWarning: false,
        },
      ],
    })),
    createVaultSource: vi.fn(async () => {
      throw Error('No create');
    }),
    save: vi.fn(async () => ({ revision: 'disk-1', durable: true })),
    close: vi.fn(async () => {}),
  };
  const workspace = createNativeWorkspace(
    ports as unknown as NativeWorkspacePorts,
    () => 'session',
  );
  await workspace.choose();
  inventory.mockClear();
  return {
    workspace,
    ports,
    inventory,
    setHandler: (next: typeof handler) => {
      handler = next;
    },
  };
}
function noSourceCalls(ports: Awaited<ReturnType<typeof setup>>['ports']) {
  expect(ports.openVaultSources).not.toHaveBeenCalled();
  expect(ports.createVaultSource).not.toHaveBeenCalled();
  expect(ports.save).not.toHaveBeenCalled();
  expect(ports.close).not.toHaveBeenCalled();
}

it('keeps partial pages private and serializes the entire sweep before the coalesced tail', async () => {
  const s = await setup();
  const held = deferred();
  let starts = 0;
  s.setHandler(async (input) => {
    if (input.action === 'start')
      return ++starts === 1
        ? page([row('partial.mdx')], 0, c, b)
        : page([row('tail.mdx')], 0, null, c);
    if (input.action === 'continue') {
      expect(input).toEqual({
        action: 'continue',
        vaultId: 'vault',
        sweepId: b,
        cursor: c,
      });
      return held.promise;
    }
    return retired(input.sweepId);
  });
  const before = s.workspace.state().inventory;
  const first = s.workspace.reconcileInventory(new AbortController().signal);
  await tick();
  const tail = s.workspace.reconcileInventory(new AbortController().signal);
  await tick();
  expect(starts).toBe(1);
  expect(s.workspace.state().inventory).toEqual(before);
  held.resolve(page([row('complete.mdx')], 1, null, b));
  await first;
  await tail;
  expect(starts).toBe(2);
  expect(s.workspace.state().inventory?.entries).toEqual([row('tail.mdx')]);
  noSourceCalls(s.ports);
});

it('accepts a zero-row work page and publishes only the completed detached metadata', async () => {
  const s = await setup();
  const replies = [page([], 0, b), page([row('new.mdx')], 1, c), page([], 2)];
  s.setHandler(async () => replies.shift());
  await s.workspace.reconcileInventory(new AbortController().signal);
  expect(s.workspace.state().inventory?.entries).toEqual([row('new.mdx')]);
  expect(s.inventory.mock.calls.map(([input]) => input.action)).toEqual([
    'start',
    'continue',
    'continue',
  ]);
  noSourceCalls(s.ports);
});

for (const [name, reply] of [
  ['duplicate across pages', page([row('partial.mdx')], 1, null, b)],
  ['wrong sequence', page([], 2, null, b)],
  ['foreign sweep', page([], 1, null, c)],
  ['reused cursor', page([], 1, c, b)],
  ['unstable', { status: 'unstable', vaultId: 'vault', sweepId: b }],
  ['retired', retired(b)],
  ['extra page field', { ...page([], 1, null, b), source: 'not metadata' }],
] as const)
  it(`rejects later ${name} and retires only the owned sweep`, async () => {
    const s = await setup(),
      before = s.workspace.state().inventory;
    s.setHandler(async (input) =>
      input.action === 'start'
        ? page([row('partial.mdx')], 0, c, b)
        : input.action === 'continue'
          ? reply
          : retired(input.sweepId),
    );
    await s.workspace.reconcileInventory(new AbortController().signal);
    expect(s.workspace.state()).toMatchObject({
      inventory: before,
      inventoryStale: true,
      error: null,
      unresolvedCleanup: 0,
    });
    expect(
      s.inventory.mock.calls.filter(([input]) => input.action === 'retire'),
    ).toEqual([[{ action: 'retire', vaultId: 'vault', sweepId: b }]]);
    noSourceCalls(s.ports);
  });

it('rejects page/cumulative budgets and never calls an accessor', async () => {
  for (const kind of [
    'oversized-page',
    'cumulative',
    'accessor',
    'page-bound',
  ] as const) {
    const s = await setup(),
      before = s.workspace.state().inventory;
    let sequence = 0;
    const getter = vi.fn(() => []);
    s.setHandler(async (input) => {
      if (input.action === 'retire') return retired(input.sweepId);
      const seq = sequence++;
      if (kind === 'accessor')
        return Object.defineProperty(page([], 0, c, b), 'entries', {
          get: getter,
          enumerable: true,
        });
      const entries =
        kind === 'page-bound'
          ? []
          : Array.from(
              {
                length: kind === 'oversized-page' ? 257 : seq === 16 ? 1 : 256,
              },
              (_, i) => row(`${seq}-${i}.mdx`),
            );
      return page(entries, seq, (seq + 1).toString(16).padStart(32, '0'), b);
    });
    await s.workspace.reconcileInventory(new AbortController().signal);
    expect(s.workspace.state().inventory).toEqual(before);
    expect(s.workspace.state().inventoryStale).toBe(true);
    expect(getter).not.toHaveBeenCalled();
    expect(sequence).toBeLessThanOrEqual(370);
    noSourceCalls(s.ports);
  }
});

it.each(['resolve', 'reject'] as const)(
  'aborts logically but holds raw execution and retirement through late %s',
  async (completion) => {
    const s = await setup(),
      held = deferred(),
      abort = new AbortController();
    s.setHandler(async (input) =>
      input.action === 'start'
        ? page([], 0, c, b)
        : input.action === 'continue'
          ? held.promise
          : retired(input.sweepId),
    );
    const request = s.workspace.reconcileInventory(abort.signal);
    await tick();
    abort.abort();
    await request;
    const admission = s.workspace.beginAggregateClose();
    let completed = false;
    const drain = s.workspace.quiesceInventory().then(
      () => {
        completed = true;
      },
      (error: unknown) => {
        completed = true;
        throw error;
      },
    );
    await tick();
    expect(completed).toBe(false);
    if (completion === 'resolve') held.resolve(page([], 1, null, b));
    else held.reject(Error('Lost continuation reply'));
    if (completion === 'resolve') await drain;
    else
      await expect(drain).rejects.toThrow('completion could not be verified');
    expect(
      s.inventory.mock.calls.filter(([input]) => input.action === 'retire'),
    ).toHaveLength(1);
    expect(s.workspace.state().inventoryStale).toBe(false);
    admission.abort();
    noSourceCalls(s.ports);
  },
);

it('does not turn a completed malformed metadata reply into a raw transport failure', async () => {
  const s = await setup();
  s.setHandler(async (input) =>
    input.action === 'retire'
      ? retired(input.sweepId)
      : page([row('../bad.mdx')], 0, c, b),
  );
  await s.workspace.reconcileInventory(new AbortController().signal);
  expect(s.workspace.state().inventoryStale).toBe(true);
  const admission = s.workspace.beginAggregateClose();
  await s.workspace.quiesceInventory();
  admission.abort();
  noSourceCalls(s.ports);
});

it('does not allow successful retirement to erase a rejected continuation outcome', async () => {
  const s = await setup();
  s.setHandler(async (input) => {
    if (input.action === 'start') return page([], 0, c, b);
    if (input.action === 'retire') return retired(input.sweepId);
    throw Error('Lost native reply');
  });
  await s.workspace.reconcileInventory(new AbortController().signal);
  const admission = s.workspace.beginAggregateClose();
  await expect(s.workspace.quiesceInventory()).rejects.toThrow(
    'completion could not be verified',
  );
  admission.abort();
});

it.each(['reject', 'malformed'] as const)(
  'does not guess an owned token after an unknown start %s',
  async (kind) => {
    const s = await setup();
    s.setHandler(async () => {
      if (kind === 'reject') throw Error('Unknown start outcome');
      return { ...page([], 0, c, b), sweepId: 'foreign' };
    });
    await s.workspace.reconcileInventory(new AbortController().signal);
    expect(s.inventory.mock.calls.map(([input]) => input.action)).toEqual([
      'start',
    ]);
    expect(s.workspace.state()).toMatchObject({
      inventoryStale: true,
      error: null,
    });
    noSourceCalls(s.ports);
  },
);

it.each(['reject', 'malformed'] as const)(
  'holds the handoff through retirement %s without publishing partial metadata',
  async (kind) => {
    const s = await setup(),
      held = deferred(),
      before = s.workspace.state().inventory;
    s.setHandler(async (input) =>
      input.action === 'start'
        ? page([], 0, c, b)
        : input.action === 'continue'
          ? page([row('../bad.mdx')], 1, null, b)
          : held.promise,
    );
    const refresh = s.workspace.reconcileInventory(
      new AbortController().signal,
    );
    await tick();
    const admission = s.workspace.beginAggregateClose();
    let settled = false;
    const drain = s.workspace.quiesceInventory().finally(() => {
      settled = true;
    });
    await tick();
    expect(settled).toBe(false);
    if (kind === 'reject') held.reject(Error('Retirement failed'));
    else held.resolve({ ...retired(b), sweepId: c });
    await refresh;
    await expect(drain).rejects.toThrow('completion could not be verified');
    expect(s.workspace.state().inventory).toEqual(before);
    expect(
      s.inventory.mock.calls.filter(([input]) => input.action === 'retire'),
    ).toHaveLength(1);
    admission.abort();
    noSourceCalls(s.ports);
  },
);

it('discards an old sweep when a new vault object reuses the same opaque vault id', async () => {
  const s = await setup(),
    held = deferred();
  let starts = 0;
  s.setHandler(async (input) => {
    if (input.action === 'start')
      return ++starts === 1
        ? page([row('partial.mdx')], 0, c, b)
        : page([row('new-scope.mdx')], 0, null, c);
    return input.action === 'continue' ? held.promise : retired(input.sweepId);
  });
  const old = s.workspace.reconcileInventory(new AbortController().signal);
  await tick();
  const replacement = s.workspace.choose();
  await old;
  await tick();
  expect(starts).toBe(1);
  held.resolve(page([row('obsolete.mdx')], 1, null, b));
  await replacement;
  expect(s.workspace.state().inventory?.entries).toEqual([
    row('new-scope.mdx'),
  ]);
  expect(
    s.inventory.mock.calls.filter(([input]) => input.action === 'retire'),
  ).toEqual([[{ action: 'retire', vaultId: 'vault', sweepId: b }]]);
  noSourceCalls(s.ports);
});

it('publishes the same UTF-8 lexical order across differently ordered pages', async () => {
  const s = await setup();
  const expected = [
    'A.mdx',
    'z.mdx',
    'é.mdx',
    '\uE000.mdx',
    '\u{10000}.mdx',
  ].map(row);
  // Rust String ordering compares UTF-8 bytes; the supplementary character
  // follows the private-use BMP character even though UTF-16 compares it first.
  for (const batches of [
    [
      ['\u{10000}.mdx', 'z.mdx'],
      ['\uE000.mdx', 'é.mdx', 'A.mdx'],
    ],
    [
      ['é.mdx', '\uE000.mdx', 'A.mdx'],
      ['z.mdx', '\u{10000}.mdx'],
    ],
  ]) {
    const held = deferred();
    s.setHandler(async (input) =>
      input.action === 'start'
        ? page(batches[0]!.map(row), 0, c, b)
        : input.action === 'continue'
          ? held.promise
          : retired(input.sweepId),
    );
    const before = s.workspace.state().inventory;
    const refresh = s.workspace.reconcileInventory(
      new AbortController().signal,
    );
    await tick();
    expect(s.workspace.state().inventory).toEqual(before);
    held.resolve(page(batches[1]!.map(row), 1, null, b));
    await refresh;
    expect(s.workspace.state().inventory?.entries).toEqual(expected);
  }
  noSourceCalls(s.ports);
});

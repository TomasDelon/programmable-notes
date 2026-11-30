import { describe, expect, it, vi } from 'vitest';
import { createConflictCopyRecovery } from '../../src/application/conflictCopyRecovery';
import type { CopyRecoveryInput } from '../../src/documents/conflictCopyRecovery';

const attemptId = '7'.repeat(32);
const path = 'copy.md';
const item = { attemptId, path };
const flush = () => new Promise<void>((resolve) => queueMicrotask(resolve));

describe('vault-authorized recovery of retained conflict copies', () => {
  it('discards a late list for a replaced vault grant with overlapping attempts', async () => {
    let finish!: (value: unknown) => void;
    const held = new Promise<unknown>((resolve) => {
      finish = resolve;
    });
    const service = createConflictCopyRecovery(
      async (input) =>
        input.vaultId === 'old' ? held : { ...input, entries: [] },
      (p) => p === path,
      () => {},
    );
    service.select('old');
    service.select('new');
    await flush();
    finish({ action: 'list', vaultId: 'old', entries: [item] });
    await flush();
    expect(service.inventory()).toEqual({
      generation: 2,
      status: 'ready',
      entries: [],
    });
  });

  it('rejects a mismatched observation, a forged dismissal and a superseded inspection', async () => {
    let stale = true;
    let finish!: (value: unknown) => void;
    const held = new Promise<unknown>((resolve) => {
      finish = resolve;
    });
    let delay = false;
    const invoke = vi.fn(async (input: CopyRecoveryInput) => {
      if (input.action === 'list') return { ...input, entries: [item] };
      if (input.action === 'inspect')
        return delay
          ? held
          : {
              action: 'inspect',
              vaultId: input.vaultId,
              entry: {
                ...item,
                path: stale ? 'other.md' : path,
                source: 'exact',
                contents: 'absent',
              },
            };
      return input;
    });
    const service = createConflictCopyRecovery(
      invoke,
      (p) => p === path,
      () => {},
    );
    service.select('one');
    await flush();
    await expect(service.inspect(1, attemptId)).rejects.toThrow();
    stale = false;
    const reviewed = await service.inspect(1, attemptId);
    await expect(service.acknowledge(1, { ...reviewed })).rejects.toThrow();
    delay = true;
    const late = service.inspect(1, attemptId);
    service.select('two');
    finish({
      action: 'inspect',
      vaultId: 'one',
      entry: { ...item, source: 'old text', contents: 'match' },
    });
    await expect(late).rejects.toThrow();
    await expect(service.acknowledge(1, reviewed)).rejects.toThrow();
    expect(invoke.mock.calls.some(([r]) => r.action === 'acknowledge')).toBe(
      false,
    );
  });
});

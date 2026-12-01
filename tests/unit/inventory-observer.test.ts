import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createInventoryObserver } from '../../src/application/inventoryObserver';

const flush = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};
function pending() {
  let resolve!: () => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<void>((accept, refuse) => {
    resolve = accept;
    reject = refuse;
  });
  return { promise, resolve, reject };
}
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('inventory observation ownership', () => {
  it('starts asynchronously and waits 2000ms after each periodic read settles', async () => {
    const reads: ReturnType<typeof pending>[] = [];
    const owner = createInventoryObserver(() => {
      const read = pending();
      reads.push(read);
      return read.promise;
    });
    expect(reads).toHaveLength(0);
    await flush();
    expect(reads).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(reads).toHaveLength(1);
    reads[0]!.resolve();
    await flush();
    await vi.advanceTimersByTimeAsync(1999);
    expect(reads).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(reads).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(reads).toHaveLength(2);
    owner.stop();
    reads[1]!.resolve();
    await flush();
  });

  it('passes the same live owner signal to periodic and on-demand reconciliation', async () => {
    const signals: AbortSignal[] = [];
    const owner = createInventoryObserver(async (signal) => {
      signals.push(signal);
    });
    await flush();
    await owner.reconcile();
    await vi.advanceTimersByTimeAsync(2000);
    expect(signals).toHaveLength(3);
    expect(new Set(signals).size).toBe(1);
    expect(signals[0]!.aborted).toBe(false);
    owner.stop();
    expect(signals[0]!.aborted).toBe(true);
  });

  it('consumes background rejection and retries only at the bounded cadence', async () => {
    let calls = 0;
    const owner = createInventoryObserver(async () => {
      calls++;
      throw Error('Metadata scan failed');
    });
    await flush();
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(1999);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toBe(2);
    await vi.advanceTimersByTimeAsync(2000);
    expect(calls).toBe(3);
    owner.stop();
  });

  it('returns on-demand completion and rejection to the explicit caller', async () => {
    let calls = 0;
    const read = pending();
    const owner = createInventoryObserver(async () => {
      if (++calls > 1) await read.promise;
    });
    await flush();
    let settled = false;
    const request = owner.reconcile();
    void request.catch(() => {
      settled = true;
    });
    await flush();
    expect(calls).toBe(2);
    expect(settled).toBe(false);
    read.reject(Error('Explicit scan failed'));
    await expect(request).rejects.toThrow('Explicit scan failed');
    owner.stop();
  });

  it('stops before initial work without capturing or scheduling a request', async () => {
    let calls = 0;
    const owner = createInventoryObserver(async () => {
      calls++;
    });
    owner.stop();
    owner.stop();
    await flush();
    await owner.reconcile();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['resolve', 'reject'] as const)(
    'aborts a held request immediately and never reschedules after late %s',
    async (completion) => {
      const read = pending();
      const signals: AbortSignal[] = [];
      const owner = createInventoryObserver((signal) => {
        signals.push(signal);
        return read.promise;
      });
      await flush();
      expect(signals).toHaveLength(1);
      owner.stop();
      expect(signals[0]!.aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      await owner.reconcile();
      if (completion === 'resolve') read.resolve();
      else read.reject(Error('Late uncancellable IPC failure'));
      await flush();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(signals).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('clears a scheduled periodic request on stop', async () => {
    let calls = 0;
    const owner = createInventoryObserver(async () => {
      calls++;
    });
    await flush();
    expect(vi.getTimerCount()).toBe(1);
    owner.stop();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toBe(1);
  });

  it('gives a fresh owner a new signal while the retired request finishes', async () => {
    const oldRead = pending();
    const oldSignals: AbortSignal[] = [];
    const oldOwner = createInventoryObserver((signal) => {
      oldSignals.push(signal);
      return oldRead.promise;
    });
    await flush();
    oldOwner.stop();
    const newSignals: AbortSignal[] = [];
    const newOwner = createInventoryObserver(async (signal) => {
      newSignals.push(signal);
    });
    await flush();
    expect(oldSignals[0]!.aborted).toBe(true);
    expect(newSignals[0]!.aborted).toBe(false);
    expect(newSignals[0]).not.toBe(oldSignals[0]);
    oldRead.resolve();
    await flush();
    await vi.advanceTimersByTimeAsync(2000);
    expect(oldSignals).toHaveLength(1);
    expect(newSignals).toHaveLength(2);
    newOwner.stop();
  });
});

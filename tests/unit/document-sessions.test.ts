import { describe, expect, it, vi } from 'vitest';
import {
  DocumentSessions,
  type SessionBudgets,
} from '../../src/application/documentSessions';
import type {
  DocumentWrite,
  WriteReceipt,
} from '../../src/application/autosave';
import type { SourceSession } from '../../src/editor/sourceWitness';
import {
  MAX_FILE_BYTES,
  MAX_FILES,
  MAX_TOTAL_BYTES,
} from '../../src/documents/workspace';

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
  for (let i = 0; i < 12; i++) await Promise.resolve();
};
const baseline = (sessionId = 'a', source = 'original') => ({
  witness: { sessionId, editorRevision: 0, source },
  logicalPath: 'notes/a.mdx',
  diskRevision: 'disk-0',
});
const publish = (session: SourceSession, source: string) =>
  session.publish({ expected: session.witness, source });
const saved = async (): Promise<WriteReceipt> => ({
  diskRevision: 'disk-1',
  durable: true,
});

describe('accepted document sessions', () => {
  it('gates every issued SourceSession synchronously during aggregate flush and restores them on abort', async () => {
    const write = deferred<WriteReceipt>();
    const writer = vi.fn(() => write.promise);
    const closed = vi.fn(async () => {});
    const controller = new DocumentSessions(writer, closed);
    const a = controller.attach(baseline('a', '\uFEFFa\r\n'));
    const b = controller.attach(baseline('b', 'b\r'));
    publish(a, '\uFEFFchanged\r\n');
    const admission = controller.beginAggregateClose();
    expect(controller.state('a').phase).toBe('closing');
    expect(controller.state('b').phase).toBe('closing');
    expect(() => publish(a, 'blocked a')).toThrow();
    expect(() => publish(b, 'blocked b')).toThrow();
    expect(() => controller.attach(baseline('c'))).toThrow();
    await expect(controller.close('a')).rejects.toThrow();
    const flushing = admission.flush();
    await tick();
    expect(writer).toHaveBeenCalledTimes(1);
    expect(closed).not.toHaveBeenCalled();
    write.resolve({ diskRevision: 'new-disk', durable: true });
    await flushing;
    admission.assertCurrent();
    admission.abort();
    expect(controller.state('a').phase).toBe('open');
    expect(a.witness.source).toBe('\uFEFFchanged\r\n');
    expect(b.witness.source).toBe('b\r');
    publish(b, 'allowed after abort');
    await controller.flush();
  });

  it('retains late draft and failed exact text reports and permanently invalidates their held admission', async () => {
    const controller = new DocumentSessions(saved, async () => {});
    controller.attach(baseline('a'));
    const b = controller.attach(baseline('b', 'b\r\n'));
    const admission = controller.beginAggregateClose();
    await admission.flush();
    const failed = { expected: b.witness, source: '\uFEFFlate\r\n<Broken\r' };
    controller.setUnapplied('b', true);
    controller.setUnapplied('b', false);
    b.retainFailure(failed);
    expect(() => admission.assertCurrent()).toThrow();
    await expect(admission.flush()).rejects.toThrow();
    expect(controller.state('b').retainedFailures).toEqual([failed]);
    admission.abort();
    expect(controller.state('b').phase).toBe('open');
    expect(controller.state('b').retainedFailures[0]?.source).toBe(
      failed.source,
    );
    expect(b.witness.source).toBe('b\r\n');
  });

  it('rejects a held flush when another loaded editor reports exact text while its write acknowledgement awaits', async () => {
    const write = deferred<WriteReceipt>();
    const closed = vi.fn(async () => {});
    const controller = new DocumentSessions(() => write.promise, closed);
    const a = controller.attach(baseline('a'));
    const b = controller.attach(baseline('b', 'other\r\n'));
    publish(a, 'accepted\r');
    const admission = controller.beginAggregateClose();
    const flushing = admission.flush();
    await tick();
    const failed = { expected: b.witness, source: '\uFEFFIME attempt\r\n' };
    expect(() => b.publish(failed)).toThrow();
    b.retainFailure(failed);
    controller.setUnapplied('b', true);
    write.resolve({ diskRevision: 'new-disk', durable: true });
    await expect(flushing).rejects.toThrow();
    expect(closed).not.toHaveBeenCalled();
    admission.abort();
    expect(controller.state('b')).toMatchObject({
      phase: 'open',
      unapplied: true,
      retainedFailures: [failed],
    });
    expect(a.witness.source).toBe('accepted\r');
    expect(b.witness.source).toBe('other\r\n');
  });

  it('cannot let a late old flush or uncertain handle affect a replacement admission', async () => {
    const write = deferred<WriteReceipt>();
    const controller = new DocumentSessions(
      () => write.promise,
      async () => {},
    );
    const session = controller.attach(baseline());
    publish(session, 'pending');
    const old = controller.beginAggregateClose();
    const flushing = old.flush();
    await tick();
    old.abort();
    const current = controller.beginAggregateClose();
    write.resolve({ diskRevision: 'new-disk', durable: true });
    await expect(flushing).rejects.toThrow();
    expect(() => old.markUncertain()).toThrow();
    expect(controller.state('a').phase).toBe('closing');
    await current.flush();
    current.abort();
    expect(controller.state('a').phase).toBe('open');
  });

  it('does not freeze unrelated source publication after an individual uncertain close', async () => {
    const controller = new DocumentSessions(saved, async () => {
      throw Error('lost individual close');
    });
    controller.attach(baseline('a'));
    const other = controller.attach(baseline('b'));
    await expect(controller.close('a')).rejects.toThrow();
    expect(controller.state('a').phase).toBe('close-uncertain');
    publish(other, 'unrelated exact\r\n');
    await controller.flush('b');
    expect(other.witness.source).toBe('unrelated exact\r\n');
    expect(controller.state('b').autosave.status).toBe('saved');
  });

  it('does not revive a permanently invalidated admission after a transient draft signal clears', async () => {
    const controller = new DocumentSessions(saved, async () => {});
    controller.attach(baseline());
    const admission = controller.beginAggregateClose();
    await admission.flush();
    controller.setUnapplied('a', true);
    controller.setUnapplied('a', false);
    expect(() => admission.assertCurrent()).toThrow();
    admission.abort();
    const next = controller.beginAggregateClose();
    expect(() => admission.abort()).toThrow();
    expect(controller.state('a').phase).toBe('closing');
    await next.flush();
    next.abort();
  });

  it('keeps uncertain aggregate close held and records reports without reopening identities', async () => {
    const controller = new DocumentSessions(saved, async () => {});
    const session = controller.attach(baseline());
    const admission = controller.beginAggregateClose();
    await admission.flush();
    const uncertainty = Error('lost native acknowledgement');
    admission.markUncertain(uncertainty);
    expect(controller.state('a')).toMatchObject({
      phase: 'close-uncertain',
      closeError: uncertainty,
    });
    expect(() => admission.abort()).toThrow();
    expect(() => controller.beginAggregateClose()).toThrow();
    expect(() => publish(session, 'must retain')).toThrow();
    const failed = { expected: session.witness, source: 'must retain\r\n' };
    session.retainFailure(failed);
    controller.setUnapplied('a', true);
    expect(controller.state('a')).toMatchObject({
      unapplied: true,
      retainedFailures: [failed],
    });
    expect(() => admission.assertCurrent()).toThrow();
  });

  it('aborts a failed aggregate write without releasing grants or changing the disk CAS baseline on retry', async () => {
    const writer = vi
      .fn()
      .mockRejectedValueOnce(Error('conflict'))
      .mockResolvedValueOnce({ diskRevision: 'disk-1', durable: true });
    const closed = vi.fn(async () => {});
    const controller = new DocumentSessions(writer, closed);
    const session = controller.attach(baseline());
    publish(session, 'exact\r\n');
    const admission = controller.beginAggregateClose();
    await expect(admission.flush()).rejects.toThrow();
    admission.abort();
    expect(session.witness.source).toBe('exact\r\n');
    await controller.retrySave('a');
    expect(
      writer.mock.calls.map(([input]) => input.expectedDiskRevision),
    ).toEqual(['disk-0', 'disk-0']);
    expect(closed).not.toHaveBeenCalled();
  });

  it('resolves only one exact retained batch and refuses resolution or retry during close admission', async () => {
    const controller = new DocumentSessions(saved, async () => {});
    const session = controller.attach(baseline());
    const first = { expected: session.witness, source: 'failed\r\n' };
    const second = { expected: session.witness, source: 'other\r' };
    session.retainFailure(first);
    session.retainFailure(second);
    expect(() =>
      controller.resolveRetained('a', { ...first, source: 'foreign' }),
    ).toThrow();
    controller.resolveRetained('a', first);
    expect(controller.state('a').retainedFailures).toEqual([second]);
    expect(() => controller.resolveRetained('a', first)).toThrow();
    controller.resolveRetained('a', second);
    const admission = controller.beginAggregateClose();
    await expect(controller.retrySave('a')).rejects.toThrow();
    expect(() => controller.resolveRetained('a', second)).toThrow();
    admission.abort();
  });

  it('admits clean empty and unchanged sets without writers and refuses partially closing sets atomically', async () => {
    const writer = vi.fn(saved);
    const close = deferred<void>();
    const controller = new DocumentSessions(writer, () => close.promise);
    const empty = controller.beginAggregateClose();
    await empty.flush();
    empty.abort();
    controller.attach(baseline('a'));
    controller.attach(baseline('b'));
    const closing = controller.close('a');
    expect(() => controller.beginAggregateClose()).toThrow();
    expect(controller.state('b').phase).toBe('open');
    close.resolve();
    await closing;
    const clean = controller.beginAggregateClose();
    await clean.flush();
    clean.assertCurrent();
    clean.abort();
    expect(writer).not.toHaveBeenCalled();
  });
  it('retains limits supplied through inherited budget properties', () => {
    const budgets = Object.create({
      maxDocumentBytes: 4,
      maxLoadedBytes: 8,
      maxSessions: 2,
    }) as SessionBudgets;
    const controller = new DocumentSessions(saved, async () => {}, budgets);
    expect(() => controller.attach(baseline('a', '12345'))).toThrow();
    controller.attach(baseline('a', '1234'));
    controller.attach(baseline('b', '1234'));
    expect(() => controller.attach(baseline('c', ''))).toThrow();
  });

  it('captures each budget getter once and stores exactly the validated values', () => {
    let documentReads = 0;
    let loadedReads = 0;
    let sessionReads = 0;
    const controller = new DocumentSessions(saved, async () => {}, {
      get maxDocumentBytes() {
        return ++documentReads === 1 ? 4 : 100;
      },
      get maxLoadedBytes() {
        return ++loadedReads === 1 ? 6 : 100;
      },
      get maxSessions() {
        return ++sessionReads === 1 ? 2 : 10;
      },
    });
    expect([documentReads, loadedReads, sessionReads]).toEqual([1, 1, 1]);
    expect(() => controller.attach(baseline('a', '12345'))).toThrow();
    controller.attach(baseline('a', '1234'));
    expect(() => controller.attach(baseline('b', '123'))).toThrow();
    controller.attach(baseline('b', '12'));
    expect(() => controller.attach(baseline('c', ''))).toThrow();
    expect([documentReads, loadedReads, sessionReads]).toEqual([1, 1, 1]);
  });

  it('targets initial delivery to a reentrantly added subscriber without rebroadcast loops', async () => {
    const controller = new DocumentSessions(saved, async () => {});
    controller.attach(baseline());
    await tick();
    let calls = 0;
    const child = vi.fn();
    controller.subscribe('a', () => {
      calls++;
      // Bound the regression so a broken controller cannot starve the runner.
      if (calls < 5) controller.subscribe('a', child);
    });
    await tick();
    expect(calls).toBe(1);
    expect(child).toHaveBeenCalledTimes(1);
  });

  it('does not notify an unchanged unapplied-text state', async () => {
    const controller = new DocumentSessions(saved, async () => {});
    controller.attach(baseline());
    await tick();
    const listener = vi.fn();
    controller.subscribe('a', listener);
    await tick();
    listener.mockClear();
    controller.setUnapplied('a', false);
    await tick();
    expect(listener).not.toHaveBeenCalled();
    controller.setUnapplied('a', true);
    await tick();
    expect(listener).toHaveBeenCalledTimes(1);
    controller.setUnapplied('a', true);
    await tick();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      maxDocumentBytes: MAX_FILE_BYTES + 1,
      maxLoadedBytes: MAX_TOTAL_BYTES,
      maxSessions: MAX_FILES,
    },
    {
      maxDocumentBytes: MAX_FILE_BYTES,
      maxLoadedBytes: MAX_TOTAL_BYTES + 1,
      maxSessions: MAX_FILES,
    },
    {
      maxDocumentBytes: MAX_FILE_BYTES,
      maxLoadedBytes: MAX_TOTAL_BYTES,
      maxSessions: MAX_FILES + 1,
    },
  ])(
    'refuses a budget override that widens native source limits: %j',
    (budgets) => {
      expect(
        () => new DocumentSessions(saved, async () => {}, budgets),
      ).toThrow();
    },
  );

  it.each(['maxDocumentBytes', 'maxLoadedBytes', 'maxSessions'] as const)(
    'refuses an omitted %s budget at the runtime boundary',
    (field) => {
      const budgets: Partial<SessionBudgets> = {
        maxDocumentBytes: 4,
        maxLoadedBytes: 8,
        maxSessions: 2,
      };
      delete budgets[field];
      expect(
        () =>
          new DocumentSessions(
            saved,
            async () => {},
            budgets as SessionBudgets,
          ),
      ).toThrow();
    },
  );

  it('publishes synchronously, validates without side effects and rejects same-byte stale witnesses', async () => {
    const writer = vi.fn(saved);
    const controller = new DocumentSessions(writer, async () => {});
    const session = controller.attach(baseline());
    const old = session.witness;
    expect(session.validate({ expected: old, source: 'next' })).toBe(true);
    expect(session.witness).toEqual(old);
    expect(writer).not.toHaveBeenCalled();
    const next = publish(session, 'next');
    expect(next).toEqual({ sessionId: 'a', editorRevision: 1, source: 'next' });
    expect(controller.state('a').autosave.latest.editorRevision).toBe(1);
    publish(session, 'original');
    expect(session.isCurrent(old)).toBe(false);
    expect(() => session.publish({ expected: old, source: 'stale' })).toThrow();
    expect(session.witness.editorRevision).toBe(2);
    await controller.flush('a');
  });

  it('coalesces rapid edits, preserves exact bytes and never acknowledges a newer revision early', async () => {
    const first = deferred<WriteReceipt>();
    const second = deferred<WriteReceipt>();
    const writes: DocumentWrite[] = [];
    const controller = new DocumentSessions(
      (input) => {
        writes.push(input);
        return writes.length === 1 ? first.promise : second.promise;
      },
      async () => {},
    );
    const session = controller.attach(baseline());
    publish(session, 'one');
    await tick();
    publish(session, 'two');
    publish(session, '\uFEFF# latest\r\n<Broken');
    first.resolve({ diskRevision: 'disk-1', durable: true });
    await tick();
    expect(writes).toEqual([
      { documentId: 'a', expectedDiskRevision: 'disk-0', source: 'one' },
      {
        documentId: 'a',
        expectedDiskRevision: 'disk-1',
        source: '\uFEFF# latest\r\n<Broken',
      },
    ]);
    expect(controller.state('a').autosave.persisted.source).toBe('one');
    expect(controller.state('a').autosave.status).toBe('writing');
    second.resolve({ diskRevision: 'disk-2', durable: true });
    await controller.flush('a');
    expect(controller.state('a').autosave.status).toBe('saved');
  });

  it('keeps callbacks bound to their open session and retires identities permanently', async () => {
    const writes: DocumentWrite[] = [];
    const controller = new DocumentSessions(
      async (input) => {
        writes.push(input);
        return saved();
      },
      async () => {},
    );
    const a = controller.attach(baseline('a'));
    const b = controller.attach(baseline('b', 'other'));
    const old = a.witness;
    publish(b, 'B edit');
    a.publish({ expected: old, source: 'late A' });
    await controller.flush();
    expect(writes.map((write) => [write.documentId, write.source])).toEqual([
      ['b', 'B edit'],
      ['a', 'late A'],
    ]);
    await controller.close('a');
    expect(a.isCurrent(a.witness)).toBe(false);
    expect(() => publish(a, 'retired')).toThrow();
    expect(() => controller.attach(baseline('a'))).toThrow();
    const reopened = controller.attach(baseline('new-a'));
    expect(reopened.validate({ expected: old, source: 'wrong session' })).toBe(
      false,
    );
    expect(reopened.witness.editorRevision).toBe(0);
  });

  it('defers observers and writer until the receipt exists, and tolerates observer reentrancy', async () => {
    const writer = vi.fn(async (input: DocumentWrite) => {
      expect(session.witness.source).toBe(input.source);
      return saved();
    });
    const controller = new DocumentSessions(writer, async () => {});
    const session = controller.attach(baseline());
    let seen = 0;
    controller.subscribe('a', (state) => {
      seen++;
      if (state.witness.source === 'one') publish(session, 'two');
    });
    expect(seen).toBe(0);
    publish(session, 'one');
    expect(seen).toBe(0);
    expect(writer).not.toHaveBeenCalled();
    await controller.flush('a');
    expect(session.witness.source).toBe('two');
    expect(seen).toBeGreaterThan(0);
  });

  it('isolates attached inputs, returned witnesses, observations and retained batches', async () => {
    const controller = new DocumentSessions(saved, async () => {});
    const input = baseline();
    const session = controller.attach(input);
    input.witness.source = 'tampered';
    const observed = controller.state('a');
    (observed.witness as { source: string }).source = 'tampered';
    const witness = session.witness;
    (witness as { source: string }).source = 'tampered';
    expect(session.witness.source).toBe('original');
    const batch = { expected: session.witness, source: 'unapplied' };
    session.retainFailure(batch);
    batch.source = 'tampered';
    const failure = controller.state('a').retainedFailures[0]!;
    (failure.expected as { source: string }).source = 'tampered';
    expect(controller.state('a').retainedFailures[0]).toEqual({
      expected: baseline().witness,
      source: 'unapplied',
    });
    expect(controller.state('a').autosave.latest.source).toBe('original');
    await expect(controller.close('a')).rejects.toThrow();
  });

  it('enforces loaded-source budgets before publication and does not consume a revision', () => {
    const controller = new DocumentSessions(saved, async () => {}, {
      maxDocumentBytes: 4,
      maxLoadedBytes: 6,
      maxSessions: 2,
    });
    const a = controller.attach(baseline('a', 'é'));
    controller.attach(baseline('b', 'bbb'));
    expect(a.validate({ expected: a.witness, source: 'ééé' })).toBe(false);
    expect(a.validate({ expected: a.witness, source: 'éé' })).toBe(false);
    expect(() => publish(a, 'éé')).toThrow();
    expect(a.witness.editorRevision).toBe(0);
    expect(() => controller.attach(baseline('c', ''))).toThrow();
    expect(() => controller.attach(baseline('a', ''))).toThrow();
  });

  it('gates publication and waits for disk before native close, then releases', async () => {
    const write = deferred<WriteReceipt>();
    const nativeClose = deferred<void>();
    const close = vi.fn(() => nativeClose.promise);
    const controller = new DocumentSessions(() => write.promise, close);
    const session = controller.attach(baseline());
    publish(session, 'pending');
    const closing = controller.close('a');
    expect(controller.state('a').phase).toBe('closing');
    expect(
      session.validate({ expected: session.witness, source: 'later' }),
    ).toBe(false);
    expect(() => publish(session, 'later')).toThrow();
    expect(close).not.toHaveBeenCalled();
    write.resolve({ diskRevision: 'disk-1', durable: true });
    await tick();
    expect(close).toHaveBeenCalledExactlyOnceWith('a');
    expect(controller.state('a').phase).toBe('closing');
    nativeClose.resolve();
    await closing;
    expect(() => controller.state('a')).toThrow();
    expect(() => controller.attach(baseline('a'))).toThrow();
  });

  it('blocks close on unapplied text even when the file baseline is saved', async () => {
    const close = vi.fn(async () => {});
    const controller = new DocumentSessions(saved, close);
    controller.attach(baseline());
    controller.setUnapplied('a', true);
    await expect(controller.close('a')).rejects.toThrow();
    expect(close).not.toHaveBeenCalled();
    expect(controller.state('a').phase).toBe('open');
    controller.setUnapplied('a', false);
    await controller.close('a');
  });

  it('rechecks unapplied text that arrives while close is flushing', async () => {
    const write = deferred<WriteReceipt>();
    const close = vi.fn(async () => {});
    const controller = new DocumentSessions(() => write.promise, close);
    const session = controller.attach(baseline());
    publish(session, 'next');
    const closing = controller.close('a');
    controller.setUnapplied('a', true);
    write.resolve({ diskRevision: 'disk-1', durable: true });
    await expect(closing).rejects.toThrow();
    expect(close).not.toHaveBeenCalled();
    expect(controller.state('a').phase).toBe('open');
  });

  it('retains latest accepted source after external conflict without automatic retry', async () => {
    const writer = vi.fn(async () => {
      throw Error('external conflict');
    });
    const close = vi.fn(async () => {});
    const controller = new DocumentSessions(writer, close);
    const session = controller.attach(baseline());
    publish(session, 'local one');
    await expect(controller.flush()).rejects.toThrow();
    publish(session, 'local two');
    await expect(controller.close('a')).rejects.toThrow();
    expect(writer).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
    expect(session.witness.source).toBe('local two');
    expect(controller.state('a').autosave.persisted.source).toBe('original');
    expect(controller.state('a').autosave.status).toBe('blocked');
    expect(controller.state('a').phase).toBe('open');
  });

  it('does not release or retry a session after uncertain native close', async () => {
    const close = vi.fn(async () => {
      throw Error('lost close reply');
    });
    const controller = new DocumentSessions(saved, close);
    const session = controller.attach(baseline());
    await expect(controller.close('a')).rejects.toThrow('lost close reply');
    expect(controller.state('a').phase).toBe('close-uncertain');
    expect(controller.state('a').autosave.latest.source).toBe('original');
    expect(() => publish(session, 'unsafe')).toThrow();
    await expect(controller.close('a')).rejects.toThrow();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('retains an attempt received during native close without claiming safe retirement', async () => {
    const nativeClose = deferred<void>();
    const close = vi.fn(() => nativeClose.promise);
    const controller = new DocumentSessions(saved, close);
    const session = controller.attach(baseline());
    const closing = controller.close('a');
    await tick();
    expect(close).toHaveBeenCalledTimes(1);
    session.retainFailure({
      expected: session.witness,
      source: 'late unapplied text',
    });
    nativeClose.resolve();
    await expect(closing).rejects.toThrow();
    expect(controller.state('a').phase).toBe('close-uncertain');
    expect(controller.state('a').retainedFailures[0]!.source).toBe(
      'late unapplied text',
    );
    expect(controller.state('a').autosave.latest.source).toBe('original');
  });

  it('rejects concurrent closes without invoking the port twice', async () => {
    const nativeClose = deferred<void>();
    const close = vi.fn(() => nativeClose.promise);
    const controller = new DocumentSessions(saved, close);
    controller.attach(baseline());
    const closing = controller.close('a');
    await expect(controller.close('a')).rejects.toThrow();
    await tick();
    expect(close).toHaveBeenCalledTimes(1);
    nativeClose.resolve();
    await closing;
  });

  it('advances a same-source receipt without rewriting durable identical bytes', async () => {
    const writer = vi.fn(saved);
    const controller = new DocumentSessions(writer, async () => {});
    const session = controller.attach(baseline());
    const old = session.witness;
    const next = publish(session, old.source);
    expect(next.editorRevision).toBe(1);
    expect(session.isCurrent(old)).toBe(false);
    await controller.flush();
    expect(controller.state('a').autosave.persisted.editorRevision).toBe(1);
    expect(writer).not.toHaveBeenCalled();
  });

  it('does not close a baseline whose durability has not been confirmed', async () => {
    const writer = vi.fn(saved);
    const close = vi.fn(async () => {});
    const controller = new DocumentSessions(writer, close);
    controller.attach({ ...baseline(), durable: false });
    await expect(controller.close('a')).rejects.toThrow();
    expect(controller.state('a').autosave.durable).toBe(false);
    expect(writer).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });

  it('refuses revision exhaustion and copies caller budget configuration', () => {
    const budgets = { maxDocumentBytes: 4, maxLoadedBytes: 8, maxSessions: 2 };
    const controller = new DocumentSessions(saved, async () => {}, budgets);
    budgets.maxDocumentBytes = 100;
    const session = controller.attach({
      ...baseline('a', 'a'),
      witness: {
        sessionId: 'a',
        editorRevision: Number.MAX_SAFE_INTEGER,
        source: 'a',
      },
    });
    expect(session.validate({ expected: session.witness, source: 'b' })).toBe(
      false,
    );
    expect(() => publish(session, 'b')).toThrow();
    expect(() => controller.attach(baseline('b', '12345'))).toThrow();
    expect(
      () =>
        new DocumentSessions(saved, async () => {}, {
          ...budgets,
          maxSessions: 0,
        }),
    ).toThrow();
  });

  it('suppresses unsubscribed callbacks and contains throwing/asynchronous observers', async () => {
    const controller = new DocumentSessions(saved, async () => {});
    const session = controller.attach(baseline());
    const removed = vi.fn();
    const unsubscribe = controller.subscribe('a', removed);
    unsubscribe();
    controller.subscribe('a', () => {
      throw Error('observer');
    });
    controller.subscribe('a', async () => {
      throw Error('async observer');
    });
    publish(session, 'next');
    await controller.flush();
    await tick();
    expect(removed).not.toHaveBeenCalled();
    expect(controller.state('a').autosave.status).toBe('saved');
  });
});

describe('single document move admission', () => {
  it('drains only A and rebinds its disk revision without changing editor history or pausing B', async () => {
    const slow = deferred<WriteReceipt>();
    const writer = vi.fn((input: DocumentWrite) =>
      input.documentId === 'a' && input.expectedDiskRevision === 'disk-0'
        ? slow.promise
        : saved(),
    );
    const controller = new DocumentSessions(writer, async () => {});
    const a = controller.attach(baseline('a')),
      b = controller.attach(baseline('b'));
    const exact = publish(a, '\uFEFFedited\r\n');
    const move = controller.beginMove(exact, 'notes/new.mdx', 'a'.repeat(32));
    expect(controller.state('a').phase).toBe('moving');
    expect(() => publish(a, 'blocked')).toThrow();
    publish(b, 'unrelated');
    await controller.flush('b');
    const drained = move.drain();
    slow.resolve({ diskRevision: 'saved-a', durable: true });
    expect(await drained).toBe('saved-a');
    move.adopt('moved-a');
    move.finish();
    expect(controller.state('a').logicalPath).toBe('notes/new.mdx');
    expect(a.witness).toEqual(exact);
    publish(a, 'next edit');
    await controller.flush('a');
    expect(writer).toHaveBeenLastCalledWith({
      documentId: 'a',
      expectedDiskRevision: 'moved-a',
      source: 'next edit',
    });
  });
});

describe('folder move session admission', () => {
  it('reserves and adopts every affected session together, preserving their source witnesses', async () => {
    const writer = vi.fn(saved);
    const controller = new DocumentSessions(writer, async () => {});
    const a = controller.attach({
      ...baseline('a'),
      logicalPath: 'Notes/A.mdx',
    });
    const b = controller.attach({
      ...baseline('b'),
      logicalPath: 'Notes/Sub/B.mdx',
    });
    const outside = controller.attach({
      ...baseline('c'),
      logicalPath: 'Notes-old/C.mdx',
    });
    const originals = [a.witness, b.witness];
    const id = 'a'.repeat(32);
    expect(() =>
      controller.beginFolderMove(
        [a.witness, outside.witness],
        'Notes',
        'Archive',
        id,
      ),
    ).toThrow();
    expect(controller.state('a').phase).toBe('open');
    expect(controller.state('c').phase).toBe('open');

    const group = controller.beginFolderMove(originals, 'Notes', 'Archive', id);
    expect(controller.state('a').phase).toBe('moving');
    expect(controller.state('b').phase).toBe('moving');
    expect(controller.state('c').phase).toBe('open');
    publish(outside, 'unrelated accepted text');
    await controller.flush('c');
    expect(await group.drain()).toEqual(
      new Map([
        ['a', 'disk-0'],
        ['b', 'disk-0'],
      ]),
    );
    group.assertReady();
    expect(() =>
      group.adopt(
        new Map([
          ['a', 'moved-a'],
          ['b', 'disk-0'],
        ]),
      ),
    ).toThrow();
    expect(controller.state('a').logicalPath).toBe('Notes/A.mdx');
    expect(controller.state('a').autosave.diskRevision).toBe('disk-0');
    expect(controller.state('b').logicalPath).toBe('Notes/Sub/B.mdx');

    group.adopt(
      new Map([
        ['a', 'moved-a'],
        ['b', 'moved-b'],
      ]),
    );
    group.finish();
    expect(controller.state('a').logicalPath).toBe('Archive/A.mdx');
    expect(controller.state('b').logicalPath).toBe('Archive/Sub/B.mdx');
    expect([a.witness, b.witness]).toEqual(originals);
    publish(b, 'continued');
    await controller.flush('b');
    expect(writer).toHaveBeenLastCalledWith({
      documentId: 'b',
      expectedDiskRevision: 'moved-b',
      source: 'continued',
    });
  });
});

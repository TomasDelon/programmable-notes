import { expect, test, vi } from 'vitest';
import {
  AutosaveCoordinator,
  type AcceptedSource,
  type DocumentWriter,
  type WriteReceipt,
} from '../../src/application/autosave';

const accepted = (editorRevision: number, source: string): AcceptedSource => ({
  documentId: 'a',
  editorRevision,
  source,
});
function setup() {
  const write = vi
    .fn<DocumentWriter>()
    .mockResolvedValue({ diskRevision: 'written', durable: true });
  const queue = new AutosaveCoordinator(write);
  queue.attach({ ...accepted(0, 'Base'), diskRevision: 'disk-0' });
  const lease = queue.reserve('a');
  return { queue, write, lease };
}
const disk = { revision: 'foreign', source: 'Disk' };

test('keeps the foreign baseline separate from canonical acknowledgements and coalesces later typing', async () => {
  const { queue, write, lease } = setup();
  queue.accept(accepted(1, 'Local'));
  await lease.settled();
  lease.reconcile(
    { ...accepted(1, 'Local'), diskRevision: 'disk-0' },
    accepted(2, 'Merged'),
    disk,
  );
  expect(queue.state('a')).toMatchObject({
    latest: { editorRevision: 2, source: 'Merged' },
    persisted: { editorRevision: 0, source: 'Base' },
    diskRevision: 'foreign',
    diskBaseline: disk,
    status: 'pending',
  });
  queue.accept(accepted(3, 'Merged plus typing'));
  expect(write).not.toHaveBeenCalled();
  lease.release();
  await queue.flush();
  expect(write).toHaveBeenCalledExactlyOnceWith({
    documentId: 'a',
    expectedDiskRevision: 'foreign',
    source: 'Merged plus typing',
  });
  expect(queue.state('a')).toMatchObject({
    persisted: { editorRevision: 3, source: 'Merged plus typing' },
    diskBaseline: { revision: 'written', source: 'Merged plus typing' },
    status: 'saved',
  });
});

test('writes an unchanged canonical revision when the disk baseline contains different bytes', async () => {
  const { queue, write, lease } = setup();
  await lease.settled();
  lease.reconcile(
    { ...accepted(0, 'Base'), diskRevision: 'disk-0' },
    accepted(0, 'Base'),
    disk,
  );
  expect(queue.state('a').status).toBe('pending');
  lease.release();
  await queue.flush();
  expect(write).toHaveBeenCalledExactlyOnceWith({
    documentId: 'a',
    expectedDiskRevision: 'foreign',
    source: 'Base',
  });
  expect(queue.state('a').persisted).toEqual({
    editorRevision: 0,
    source: 'Base',
  });
});

test('undo to older canonical bytes still writes against the foreign revision', async () => {
  const { queue, write, lease } = setup();
  queue.accept(accepted(1, 'Local'));
  await lease.settled();
  lease.reconcile(
    { ...accepted(1, 'Local'), diskRevision: 'disk-0' },
    accepted(2, 'Merged'),
    disk,
  );
  queue.accept(accepted(3, 'Base'));
  lease.release();
  await queue.flush();
  expect(write).toHaveBeenCalledExactlyOnceWith({
    documentId: 'a',
    expectedDiskRevision: 'foreign',
    source: 'Base',
  });
});

test('acknowledges matching checked disk bytes without inventing another canonical revision or echo write', async () => {
  const { queue, write, lease } = setup();
  queue.accept(accepted(1, 'Disk'));
  await lease.settled();
  lease.reconcile(
    { ...accepted(1, 'Disk'), diskRevision: 'disk-0' },
    accepted(1, 'Disk'),
    disk,
  );
  expect(queue.state('a')).toMatchObject({
    latest: { editorRevision: 1, source: 'Disk' },
    persisted: { editorRevision: 1, source: 'Disk' },
    diskBaseline: disk,
    status: 'saved',
  });
  await expect(queue.flush()).rejects.toThrow();
  lease.release();
  await queue.flush();
  expect(write).not.toHaveBeenCalled();
});

test.each([
  { expected: { documentId: 'other' } },
  { expected: { editorRevision: 0 } },
  { expected: { source: 'Other capture' } },
  { expected: { diskRevision: 'stale' } },
  { next: { documentId: 'other' } },
  { next: { editorRevision: 1 } },
  { next: { editorRevision: 3 } },
  { next: { editorRevision: NaN } },
  { baseline: { revision: '' } },
  { baseline: { source: null as unknown as string } },
])(
  'rejects a stale or invalid reconciliation without consuming current state: %j',
  async (change) => {
    const { queue, write, lease } = setup();
    queue.accept(accepted(1, 'Local'));
    await lease.settled();
    const before = queue.state('a');
    expect(() =>
      lease.reconcile(
        { ...accepted(1, 'Local'), diskRevision: 'disk-0', ...change.expected },
        { ...accepted(2, 'Merged'), ...change.next },
        { ...disk, ...change.baseline },
      ),
    ).toThrow();
    expect(queue.state('a')).toEqual(before);
    expect(write).not.toHaveBeenCalled();
    lease.release();
    await queue.flush();
  },
);

test('a released or retired lease cannot replace a newer reservation or baseline', async () => {
  const { queue, write, lease } = setup();
  await lease.settled();
  lease.release();
  const current = queue.reserve('a');
  expect(() =>
    lease.reconcile(
      { ...accepted(0, 'Base'), diskRevision: 'disk-0' },
      accepted(1, 'Merged'),
      disk,
    ),
  ).toThrow();
  lease.release();
  await expect(queue.flush()).rejects.toThrow();
  current.release();
  await queue.flush();
  queue.release('a');
  expect(() =>
    current.reconcile(
      { ...accepted(0, 'Base'), diskRevision: 'disk-0' },
      accepted(1, 'Merged'),
      disk,
    ),
  ).toThrow();
  expect(write).not.toHaveBeenCalled();
});

test('settles its dispatched acknowledgement before rebasing and rejects the older local capture', async () => {
  let started!: () => void;
  let finish!: (receipt: WriteReceipt) => void;
  const dispatched = new Promise<void>((resolve) => {
    started = resolve;
  });
  const write = vi
    .fn<DocumentWriter>()
    .mockImplementationOnce(() => {
      started();
      return new Promise((resolve) => {
        finish = resolve;
      });
    })
    .mockResolvedValue({ diskRevision: 'final', durable: true });
  const queue = new AutosaveCoordinator(write);
  queue.attach({ ...accepted(0, 'Base'), diskRevision: 'disk-0' });
  queue.accept(accepted(1, 'First'));
  await dispatched;
  const lease = queue.reserve('a');
  const settled = lease.settled();
  queue.accept(accepted(2, 'Later'));
  expect(() =>
    lease.reconcile(
      { ...accepted(2, 'Later'), diskRevision: 'disk-0' },
      accepted(3, 'Merged'),
      disk,
    ),
  ).toThrow();
  finish({ diskRevision: 'own-ack', durable: true });
  await settled;
  expect(queue.state('a').diskBaseline).toEqual({
    revision: 'own-ack',
    source: 'First',
  });
  expect(() =>
    lease.reconcile(
      { ...accepted(1, 'First'), diskRevision: 'own-ack' },
      accepted(2, 'Merged'),
      disk,
    ),
  ).toThrow();
  lease.reconcile(
    { ...accepted(2, 'Later'), diskRevision: 'own-ack' },
    accepted(3, 'Merged'),
    disk,
  );
  expect(queue.state('a').persisted).toEqual({
    editorRevision: 1,
    source: 'First',
  });
  lease.release();
  await queue.flush();
  expect(write.mock.calls.map(([input]) => input)).toEqual([
    { documentId: 'a', expectedDiskRevision: 'disk-0', source: 'First' },
    { documentId: 'a', expectedDiskRevision: 'foreign', source: 'Merged' },
  ]);
});

test.each(['lost acknowledgement', 'non-durable publication'])(
  'a checked read alone cannot clear %s',
  async (failure) => {
    const write = vi.fn<DocumentWriter>();
    if (failure === 'lost acknowledgement')
      write.mockRejectedValue(Error(failure));
    else write.mockResolvedValue({ diskRevision: 'published', durable: false });
    const queue = new AutosaveCoordinator(write);
    queue.attach({ ...accepted(0, 'Base'), diskRevision: 'disk-0' });
    queue.accept(accepted(1, 'Local'));
    await expect(queue.flush()).rejects.toThrow();
    const lease = queue.reserve('a');
    await lease.settled();
    const before = queue.state('a');
    expect(() =>
      lease.reconcile(
        { ...accepted(1, 'Local'), diskRevision: before.diskRevision },
        accepted(2, 'Merged'),
        disk,
      ),
    ).toThrow();
    expect(queue.state('a')).toEqual(before);
    lease.release();
    await expect(queue.flush()).rejects.toThrow();
    expect(write).toHaveBeenCalledTimes(1);
  },
);

test('copies checked baselines and accepted inputs instead of exposing mutable persistence state', async () => {
  const { queue, write, lease } = setup();
  queue.accept(accepted(1, 'Local'));
  await lease.settled();
  const foreign = { ...disk };
  const next = { ...accepted(2, 'Merged') };
  lease.reconcile(
    { ...accepted(1, 'Local'), diskRevision: 'disk-0' },
    next,
    foreign,
  );
  foreign.source = 'Changed caller data';
  next.source = 'Changed caller data';
  (queue.state('a').diskBaseline as { source: string }).source =
    'Changed returned data';
  expect(queue.state('a').diskBaseline).toEqual(disk);
  expect(queue.state('a').latest.source).toBe('Merged');
  lease.release();
  await queue.flush();
  expect(write).toHaveBeenCalledExactlyOnceWith({
    documentId: 'a',
    expectedDiskRevision: 'foreign',
    source: 'Merged',
  });
});

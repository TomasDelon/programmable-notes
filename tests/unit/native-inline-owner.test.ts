import { expect, it, vi } from 'vitest';
import {
  createNativeInlineOwner,
  type NativeInlinePorts,
} from '../../src/desktop/nativeInlineOwner';
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function fixture() {
  let id = 0;
  const ports = {
    begin: vi.fn<NativeInlinePorts['begin']>(async () => {}),
    stop: vi.fn<NativeInlinePorts['stop']>(async () => {}),
    attach: vi.fn<NativeInlinePorts['attach']>(async () => ++id),
    detach: vi.fn<NativeInlinePorts['detach']>(async () => {}),
    status: vi.fn<NativeInlinePorts['status']>(async () => true),
    layout: vi.fn<NativeInlinePorts['layout']>(async () => {}),
  };
  return { ports, owner: createNativeInlineOwner(ports) };
}
it('starts lazily and shares one generation across islands', async () => {
  const { owner, ports } = fixture();
  const doc = owner.document();
  await owner.select(doc);
  expect(ports.begin).not.toHaveBeenCalled();
  const a = await owner.attach(doc, 'counter', 400, 180);
  const b = await owner.attach(doc, 'field', 400, 180);
  expect(a.id).not.toBe(b.id);
  expect(a.generation).toBe(b.generation);
  expect(ports.begin).toHaveBeenCalledTimes(1);
  await owner.detach(doc, a);
  expect(ports.detach).toHaveBeenCalledWith(a.generation, a.id);
  expect(ports.stop).not.toHaveBeenCalled();
  await owner.close(doc);
  expect(ports.stop).toHaveBeenCalledWith(a.generation);
});
it('retains failed cleanup across document unmount and refuses a new service', async () => {
  const { owner, ports } = fixture();
  const doc = owner.document();
  await owner.select(doc);
  const a = await owner.attach(doc, 'counter', 400, 180);
  ports.stop.mockRejectedValue(Error('lost cleanup'));
  await expect(owner.close(doc)).rejects.toThrow('lost cleanup');
  const next = owner.document();
  await expect(owner.select(next)).rejects.toThrow('lost cleanup');
  await expect(owner.attach(next, 'next', 400, 180)).rejects.toThrow();
  expect(ports.begin).toHaveBeenCalledTimes(1);
  ports.stop.mockResolvedValue();
  await owner.select(next);
  const b = await owner.attach(next, 'next', 400, 180);
  expect(b.generation).toBeGreaterThan(a.generation);
  expect(ports.begin).toHaveBeenCalledTimes(2);
  await owner.close(doc);
  expect(ports.stop).toHaveBeenCalledTimes(3);
  await owner.close(next);
});
it('withdraws a late attachment and stops its service before the next document starts', async () => {
  const { owner, ports } = fixture();
  const pending = deferred<number>();
  ports.attach.mockImplementationOnce(() => pending.promise);
  const doc = owner.document();
  await owner.select(doc);
  const attached = owner.attach(doc, 'old', 400, 180);
  await vi.waitFor(() => expect(ports.attach).toHaveBeenCalledTimes(1));
  const result = attached.catch((e) => e);
  const next = owner.document();
  const selected = owner.select(next);
  pending.resolve(1);
  expect(await result).toBeInstanceOf(Error);
  await selected;
  await owner.attach(next, 'new', 400, 180);
  expect(ports.stop.mock.invocationCallOrder[0]).toBeLessThan(
    ports.begin.mock.invocationCallOrder[1]!,
  );
  await owner.close(next);
});
it('bounds queued HTML before capturing more pending work', async () => {
  const { owner, ports } = fixture();
  const pending = deferred<number>();
  ports.attach
    .mockImplementationOnce(() => pending.promise)
    .mockResolvedValueOnce(2);
  const doc = owner.document();
  await owner.select(doc);
  const large = 'x'.repeat(2 * 1024 * 1024);
  const a = owner.attach(doc, large, 400, 180);
  const b = owner.attach(doc, large, 400, 180);
  await expect(owner.attach(doc, 'overflow', 400, 180)).rejects.toThrow(
    'budget',
  );
  pending.resolve(1);
  await a;
  await b;
  await owner.close(doc);
});
it('keeps ambiguous startup ownership until an acknowledged Stop', async () => {
  const { owner, ports } = fixture();
  const doc = owner.document();
  await owner.select(doc);
  ports.begin.mockRejectedValueOnce(Error('lost start'));
  await expect(owner.attach(doc, 'counter', 400, 180)).rejects.toThrow(
    'lost start',
  );
  await expect(owner.check(doc)).rejects.toThrow('lost start');
  await expect(owner.attach(doc, 'counter', 400, 180)).rejects.toThrow();
  expect(ports.begin).toHaveBeenCalledTimes(1);
  await owner.close(doc);
  expect(ports.stop).toHaveBeenCalledTimes(1);
});
it('native renderer loss ends the document and retains Stop ownership', async () => {
  const { owner, ports } = fixture();
  const doc = owner.document();
  await owner.select(doc);
  await owner.attach(doc, 'counter', 400, 180);
  ports.status.mockResolvedValue(false);
  await expect(owner.check(doc)).rejects.toThrow('ended');
  await expect(owner.attach(doc, 'counter', 400, 180)).rejects.toThrow();
  await owner.close(doc);
  expect(ports.stop).toHaveBeenCalledTimes(1);
});
it('does not mistake an admitted startup still awaiting native acknowledgement for failure', async () => {
  const { owner, ports } = fixture(),
    starting = deferred<void>(),
    doc = owner.document();
  ports.begin.mockImplementationOnce(() => starting.promise);
  await owner.select(doc);
  const attached = owner.attach(doc, 'counter', 400, 180);
  await vi.waitFor(() => expect(ports.begin).toHaveBeenCalledTimes(1));
  await expect(owner.check(doc)).resolves.toBeUndefined();
  expect(ports.status).not.toHaveBeenCalled();
  starting.resolve();
  await attached;
  await owner.check(doc);
  expect(ports.status).toHaveBeenCalledTimes(1);
  await owner.close(doc);
});

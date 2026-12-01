import type { NativeWorkspacePorts } from '../../src/application/nativeWorkspace';
import type { NativeVaultInventoryReply } from '../../src/documents/inventoryProtocol';

/** Synthetic metadata inputs only; this fixture is not evidence of native work bounds. */
export type InventoryFixtureReader = (vaultId: string) => Promise<unknown>;
export type InventoryFixturePorts = Omit<
  NativeWorkspacePorts,
  'vaultInventory'
> & {
  vaultInventory: InventoryFixtureReader;
};
export function inventoryPorts<T extends InventoryFixturePorts>(ports: T) {
  return { ...ports, vaultInventory: inventoryFixture(ports.vaultInventory) };
}
export function inventoryFixture(
  read: InventoryFixtureReader,
): NativeWorkspacePorts['vaultInventory'] {
  let token = 0;
  const nextToken = () => (++token).toString(16).padStart(32, '0');
  const owned = new Map<string, string>();
  const active = new Map<
    string,
    {
      snapshot: object;
      rows: unknown[];
      offset: number;
      sequence: number;
      cursor: string;
    }
  >();
  function reply(
    snapshot: object,
    sweepId: string,
    sequence: number,
    nextCursor: string | null,
    rows?: unknown[],
  ) {
    const result = Object.create(Object.getPrototypeOf(snapshot));
    Object.defineProperties(result, {
      status: { value: 'page', enumerable: true, configurable: true },
      sweepId: { value: sweepId, enumerable: true, configurable: true },
      sequence: { value: sequence, enumerable: true, configurable: true },
      nextCursor: { value: nextCursor, enumerable: true, configurable: true },
      ...Object.getOwnPropertyDescriptors(snapshot),
      ...(rows
        ? { entries: { value: rows, enumerable: true, configurable: true } }
        : {}),
    });
    return result as NativeVaultInventoryReply;
  }
  return async (input) => {
    if (input.action === 'retire') {
      if (owned.get(input.sweepId) !== input.vaultId)
        throw Error('Unknown synthetic inventory sweep');
      active.delete(input.sweepId);
      return {
        status: 'retired',
        vaultId: input.vaultId,
        sweepId: input.sweepId,
      };
    }
    if (input.action === 'continue') {
      const capture = active.get(input.sweepId);
      if (
        owned.get(input.sweepId) !== input.vaultId ||
        !capture ||
        capture.cursor !== input.cursor
      )
        throw Error('Unknown synthetic inventory cursor');
      const rows = Array.prototype.slice.call(
        capture.rows,
        capture.offset,
        capture.offset + 256,
      ) as unknown[];
      capture.offset += rows.length;
      capture.sequence++;
      const nextCursor =
        capture.offset < capture.rows.length ? nextToken() : null;
      if (nextCursor) capture.cursor = nextCursor;
      else active.delete(input.sweepId);
      return reply(
        capture.snapshot,
        input.sweepId,
        capture.sequence,
        nextCursor,
        rows,
      );
    }
    const snapshot = await read(input.vaultId);
    if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot))
      return snapshot as NativeVaultInventoryReply;
    const sweepId = nextToken();
    owned.set(sweepId, input.vaultId);
    const descriptor = Object.getOwnPropertyDescriptor(snapshot, 'entries');
    const rows: unknown =
      descriptor && 'value' in descriptor ? descriptor.value : null;
    // Preserve malformed/accessor inputs for the actual decoder; never invoke them here.
    if (
      Array.isArray(rows) &&
      Object.getPrototypeOf(rows) === Array.prototype &&
      rows.length <= 4096 &&
      Reflect.ownKeys(rows).length === rows.length + 1 &&
      Array.from({ length: rows.length }, (_, i) =>
        Object.getOwnPropertyDescriptor(rows, String(i)),
      ).every((item) => item && 'value' in item) &&
      rows.length > 256
    ) {
      const cursor = nextToken();
      active.set(sweepId, { snapshot, rows, offset: 256, sequence: 0, cursor });
      return reply(
        snapshot,
        sweepId,
        0,
        cursor,
        Array.prototype.slice.call(rows, 0, 256) as unknown[],
      );
    }
    return reply(snapshot, sweepId, 0, null);
  };
}

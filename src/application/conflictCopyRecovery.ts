import { MAX_FILE_BYTES } from '../documents/workspace';
import type {
  CopyRecoveryPort,
  InspectedCopy,
  PendingCopy,
  PendingCopyInventory,
} from '../documents/conflictCopyRecovery';

export function createConflictCopyRecovery(
  invoke: CopyRecoveryPort,
  validPath: (path: string) => boolean,
  notify: () => void,
) {
  const emptyEntries: readonly PendingCopy[] = Object.freeze([]);
  let sequence = 0;
  let scope: { vaultId: string; generation: number } | null = null;
  let inventory: PendingCopyInventory | undefined;
  let reviewed: InspectedCopy | null = null;
  let working = false;
  let refreshQueued = false;
  function finish(captured: NonNullable<typeof scope>) {
    if (captured !== scope) return;
    working = false;
    if (refreshQueued) {
      refreshQueued = false;
      void refresh();
    } else notify();
  }
  const invalid = () =>
    Error('Copy recovery could not verify the native response.');
  function fields(value: unknown, keys: string[]): Record<string, unknown> {
    if (
      !value ||
      typeof value !== 'object' ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
      Reflect.ownKeys(value).length !== keys.length ||
      !keys.every((key) => {
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        return descriptor && 'value' in descriptor;
      })
    )
      throw invalid();
    return value as Record<string, unknown>;
  }
  function pending(entry: Record<string, unknown>): PendingCopy {
    if (
      typeof entry.attemptId !== 'string' ||
      !/^[a-f0-9]{32}$/.test(entry.attemptId) ||
      typeof entry.path !== 'string' ||
      !validPath(entry.path)
    )
      throw invalid();
    return Object.freeze({ attemptId: entry.attemptId, path: entry.path });
  }
  async function refresh() {
    const captured = scope;
    if (!captured || working) return;
    working = true;
    reviewed = null;
    const entries = inventory?.entries ?? emptyEntries;
    inventory = { generation: captured.generation, entries, status: 'loading' };
    notify();
    try {
      const raw = fields(
        await invoke({ action: 'list', vaultId: captured.vaultId }),
        ['action', 'vaultId', 'entries'],
      );
      if (
        raw.action !== 'list' ||
        raw.vaultId !== captured.vaultId ||
        !Array.isArray(raw.entries) ||
        raw.entries.length > 32 ||
        Reflect.ownKeys(raw.entries).length !== raw.entries.length + 1
      )
        throw invalid();
      const ids = new Set<string>();
      const checked: PendingCopy[] = [];
      for (let i = 0; i < raw.entries.length; i++) {
        const item = pending(
          fields(Object.getOwnPropertyDescriptor(raw.entries, i)?.value, [
            'attemptId',
            'path',
          ]),
        );
        if (ids.has(item.attemptId)) throw invalid();
        ids.add(item.attemptId);
        checked.push(item);
      }
      if (captured === scope)
        inventory = {
          generation: captured.generation,
          status: 'ready',
          entries: Object.freeze(checked),
        };
    } catch {
      if (captured === scope)
        inventory = {
          generation: captured.generation,
          status: 'unavailable',
          entries,
        };
    } finally {
      finish(captured);
    }
  }
  async function inspect(
    generation: number,
    attemptId: string,
  ): Promise<InspectedCopy> {
    const captured = scope;
    const item = inventory?.entries.find((e) => e.attemptId === attemptId);
    if (!captured || captured.generation !== generation || !item || working)
      throw invalid();
    working = true;
    reviewed = null;
    try {
      const raw = fields(
        await invoke({
          action: 'inspect',
          vaultId: captured.vaultId,
          attemptId,
        }),
        ['action', 'vaultId', 'entry'],
      );
      if (
        scope !== captured ||
        raw.action !== 'inspect' ||
        raw.vaultId !== captured.vaultId
      )
        throw invalid();
      const entry = fields(raw.entry, [
        'attemptId',
        'path',
        'contents',
        'source',
      ]);
      if (
        entry.attemptId !== attemptId ||
        entry.path !== item.path ||
        typeof entry.contents !== 'string' ||
        ![
          'match',
          'different',
          'absent',
          'unavailable',
          'refused',
          'not-dispatched',
        ].includes(entry.contents) ||
        typeof entry.source !== 'string' ||
        entry.source.length > MAX_FILE_BYTES ||
        new TextEncoder().encode(entry.source).length > MAX_FILE_BYTES
      )
        throw invalid();
      reviewed = Object.freeze({
        ...item,
        contents: entry.contents as InspectedCopy['contents'],
        source: entry.source,
      });
      return reviewed;
    } finally {
      finish(captured);
    }
  }
  async function acknowledge(generation: number, entry: InspectedCopy) {
    const captured = scope;
    if (
      !captured ||
      captured.generation !== generation ||
      !inventory ||
      reviewed !== entry ||
      entry.contents === 'unavailable' ||
      working
    )
      throw invalid();
    working = true;
    const attemptId = entry.attemptId;
    try {
      const raw = fields(
        await invoke({
          action: 'acknowledge',
          vaultId: captured.vaultId,
          attemptId,
        }),
        ['action', 'vaultId', 'attemptId'],
      );
      if (
        scope !== captured ||
        raw.action !== 'acknowledge' ||
        raw.vaultId !== captured.vaultId ||
        raw.attemptId !== attemptId
      )
        throw invalid();
      inventory = {
        ...inventory,
        entries: Object.freeze(
          inventory.entries.filter((item) => item.attemptId !== attemptId),
        ),
      };
      reviewed = null;
    } finally {
      finish(captured);
    }
  }
  return {
    select(vaultId: string | null) {
      scope = vaultId ? { vaultId, generation: ++sequence } : null;
      working = false;
      refreshQueued = false;
      reviewed = null;
      inventory = undefined;
      void refresh();
    },
    inventory: () => inventory && Object.freeze({ ...inventory }),
    refresh,
    refreshAfterWrite() {
      if (!working) {
        void refresh();
        return;
      }
      refreshQueued = true;
      if (inventory) inventory = { ...inventory, status: 'loading' };
      notify();
    },
    inspect,
    acknowledge,
    async acknowledgeLive(vaultId: string, operationId: number) {
      const captured = scope;
      if (!captured || captured.vaultId !== vaultId) throw invalid();
      const raw = fields(
        await invoke({ action: 'ack-live', vaultId, operationId }),
        ['action', 'vaultId', 'operationId'],
      );
      if (
        scope !== captured ||
        raw.action !== 'ack-live' ||
        raw.vaultId !== vaultId ||
        raw.operationId !== operationId
      )
        throw invalid();
    },
  };
}

import {
  canAcknowledgeMove,
  type InspectedMove,
  type MovePlacement,
  type MoveRecoveryPort,
  type PendingMove,
  type PendingMoveInventory,
} from '../documents/moveRecovery';

const invalid = () =>
  Error('Move recovery could not verify the current observation.');
function fields(
  raw: unknown,
  names: readonly string[],
): Record<string, unknown> {
  if (
    !raw ||
    typeof raw !== 'object' ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(raw)) ||
    Reflect.ownKeys(raw).length !== names.length ||
    !names.every((name) => {
      const d = Object.getOwnPropertyDescriptor(raw, name);
      return d && 'value' in d;
    })
  )
    throw invalid();
  return raw as Record<string, unknown>;
}
function token(raw: unknown): raw is string {
  return typeof raw === 'string' && /^[a-f0-9]{32}$/.test(raw);
}
function placement(raw: unknown): raw is MovePlacement {
  return (
    raw === 'matches' ||
    raw === 'absent' ||
    raw === 'different' ||
    raw === 'parentChanged' ||
    raw === 'unavailable'
  );
}

export function createMoveRecovery(
  invoke: MoveRecoveryPort,
  validPath: (path: string) => boolean,
  live: (id: string) => boolean,
  notify: () => void,
) {
  let sequence = 0;
  let catalog: PendingMoveInventory | undefined;
  let scope: {
    vaultId: string;
    busy: boolean;
    refreshQueued: boolean;
    retirementUnconfirmed: boolean;
    reviewed: InspectedMove | null;
  } | null = null;
  const rowFields = [
    'operationId',
    'sourcePath',
    'destinationPath',
    'status',
    'source',
    'destination',
  ];
  function row(raw: Record<string, unknown>): PendingMove {
    const {
      operationId,
      sourcePath,
      destinationPath,
      status,
      source,
      destination,
    } = raw;
    if (
      !token(operationId) ||
      typeof sourcePath !== 'string' ||
      typeof destinationPath !== 'string' ||
      !validPath(sourcePath) ||
      !validPath(destinationPath) ||
      sourcePath === destinationPath ||
      (status !== 'confirmed' &&
        status !== 'refused' &&
        status !== 'uncertain') ||
      !placement(source) ||
      !placement(destination)
    )
      throw invalid();
    return Object.freeze({
      operationId,
      sourcePath,
      destinationPath,
      status,
      source,
      destination,
    });
  }
  function finish(owner: NonNullable<typeof scope>) {
    owner.busy = false;
    if (
      scope === owner &&
      owner.refreshQueued &&
      !owner.retirementUnconfirmed
    ) {
      owner.refreshQueued = false;
      void refresh();
    }
  }
  async function refresh() {
    const owner = scope;
    if (!owner) return;
    if (owner.busy) throw invalid();
    owner.busy = true;
    owner.reviewed = null;
    owner.retirementUnconfirmed = false;
    owner.refreshQueued = false;
    const generation = ++sequence,
      entries = catalog?.entries ?? Object.freeze([]);
    catalog = Object.freeze({ generation, status: 'loading', entries });
    notify();
    try {
      const raw = fields(
        await invoke({ action: 'list', vaultId: owner.vaultId }),
        ['action', 'vaultId', 'entries'],
      );
      if (
        raw.action !== 'list' ||
        raw.vaultId !== owner.vaultId ||
        !Array.isArray(raw.entries) ||
        raw.entries.length > 64 ||
        Reflect.ownKeys(raw.entries).length !== raw.entries.length + 1
      )
        throw invalid();
      const ids = new Set<string>(),
        checked: PendingMove[] = [];
      for (let i = 0; i < raw.entries.length; i++) {
        const entry = row(
          fields(
            Object.getOwnPropertyDescriptor(raw.entries, i)?.value,
            rowFields,
          ),
        );
        if (ids.has(entry.operationId)) throw invalid();
        ids.add(entry.operationId);
        if (!live(entry.operationId)) checked.push(entry);
      }
      if (owner === scope)
        catalog = Object.freeze({
          generation,
          status: 'ready',
          entries: Object.freeze(checked),
        });
    } catch {
      if (owner === scope)
        catalog = Object.freeze({ generation, status: 'unavailable', entries });
    } finally {
      finish(owner);
      if (owner === scope) notify();
    }
  }
  function current(generation: number, id: string) {
    const owner = scope;
    const item = catalog?.entries.find((row) => row.operationId === id);
    if (
      !owner ||
      owner.busy ||
      !item ||
      catalog?.generation !== generation ||
      catalog.status !== 'ready' ||
      live(id)
    )
      throw invalid();
    return { owner, item };
  }
  return {
    select(vaultId: string | null) {
      scope = vaultId
        ? {
            vaultId,
            busy: false,
            refreshQueued: false,
            retirementUnconfirmed: false,
            reviewed: null,
          }
        : null;
      catalog = undefined;
      return refresh();
    },
    inventory: () => catalog,
    refresh,
    refreshAfterRelease() {
      if (!scope) return;
      if (scope.busy || scope.retirementUnconfirmed) scope.refreshQueued = true;
      else void refresh();
    },
    async inspect(
      generation: number,
      operationId: string,
    ): Promise<InspectedMove> {
      const { owner, item } = current(generation, operationId);
      owner.reviewed = null;
      owner.retirementUnconfirmed = false;
      owner.busy = true;
      try {
        const raw = fields(
          await invoke({
            action: 'inspect-pending',
            vaultId: owner.vaultId,
            operationId,
          }),
          ['action', 'vaultId', 'entry'],
        );
        if (
          owner !== scope ||
          live(operationId) ||
          raw.action !== 'inspect-pending' ||
          raw.vaultId !== owner.vaultId
        )
          throw invalid();
        const value = fields(raw.entry, [...rowFields, 'observationId']);
        const inspected = row(value);
        if (
          inspected.operationId !== operationId ||
          inspected.sourcePath !== item.sourcePath ||
          inspected.destinationPath !== item.destinationPath ||
          !token(value.observationId)
        )
          throw invalid();
        owner.reviewed = Object.freeze({
          ...inspected,
          observationId: value.observationId,
        });
        return owner.reviewed;
      } finally {
        finish(owner);
      }
    },
    async acknowledge(generation: number, inspected: InspectedMove) {
      const { operationId, observationId } = inspected;
      const { owner } = current(generation, operationId);
      if (owner.reviewed !== inspected || !canAcknowledgeMove(inspected))
        throw invalid();
      // A transport failure can arrive after the private entry was unlinked.
      // Keep precisely this observation so the backend can finish its directory sync.
      owner.retirementUnconfirmed = true;
      owner.busy = true;
      try {
        const raw = fields(
          await invoke({
            action: 'acknowledge-pending',
            vaultId: owner.vaultId,
            operationId,
            observationId,
          }),
          ['action', 'vaultId', 'operationId', 'observationId'],
        );
        if (
          !catalog ||
          owner !== scope ||
          raw.action !== 'acknowledge-pending' ||
          raw.vaultId !== owner.vaultId ||
          raw.operationId !== operationId ||
          raw.observationId !== observationId
        )
          throw invalid();
        owner.reviewed = null;
        owner.retirementUnconfirmed = false;
        catalog = Object.freeze({
          ...catalog,
          entries: Object.freeze(
            catalog.entries.filter((r) => r.operationId !== operationId),
          ),
        });
        notify();
      } finally {
        finish(owner);
      }
    },
  };
}

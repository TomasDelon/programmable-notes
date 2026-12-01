import type {
  MoveWitness,
  MoveStatus,
  VaultMoveRequest,
} from '../documents/vaultMove';
import type { PendingMoveInventory } from '../documents/moveRecovery';
import { createMoveRecovery } from './moveRecovery';
import { createConflictCopyRecovery } from './conflictCopyRecovery';
import type { PendingCopyInventory } from '../documents/conflictCopyRecovery';
import {
  decodeConflictCopy,
  type ConflictCopyWitness,
  type ConflictCopyResult,
  type ConflictCopyRequest,
} from '../documents/conflictCopy';
import { createNativeSessions } from '../documents/nativeSessions';
import type { NativeDocument } from '../documents/workspace';
import type {
  nativeDocuments,
  NativeVaultInfo,
  DirectoryCreationResult,
  NativeVaultInventory,
  NativeVaultInventoryInput,
  NativeVaultRefusalCode,
} from '../documents/native';
import type { VaultContentScope } from './vaultContent';
import {
  CONTENT_BATCH_PATHS,
  type VaultContentRequest,
} from '../documents/vaultContent';
import { MAX_INVENTORY_PAGES } from '../documents/inventoryProtocol';
import type {
  SourceBatch,
  SourceSession,
  SourceWitness,
} from '../editor/sourceWitness';
import { isSupportedSource } from '../sourceTypes';
import type {
  ImportedVaultSource,
  VaultImportOutcome,
} from '../documents/vaultImport';
import type { NativeObservationPorts } from '../documents/nativeObservation';

export type NativeWorkspacePorts = Pick<
  typeof nativeDocuments,
  | 'chooseVault'
  | 'vaultInventory'
  | 'openVaultSources'
  | 'createVaultSource'
  | 'save'
  | 'close'
> &
  Partial<NativeObservationPorts> &
  Partial<
    Pick<
      typeof nativeDocuments,
      | 'readVaultSources'
      | 'createVaultDirectory'
      | 'conflictCopy'
      | 'conflictCopyRecovery'
      | 'moveRecovery'
      | 'moveVaultFile'
      | 'restoreLastVault'
      | 'importVaultSources'
      | 'chooseAttachments'
      | 'attachmentBytes'
      | 'finishAttachments'
      | 'exportAttachment'
    >
  >;
export interface NativeWorkspaceObservationScope {
  readonly sessionId: string;
  readonly vaultId: string;
  readonly logicalPath: string;
  isCurrent(): boolean;
}
type Operation =
  | 'choose'
  | 'index'
  | 'open'
  | 'create'
  | 'createDirectory'
  | 'import'
  | 'close';
export interface NativeWorkspaceAssociation {
  readonly sessionId: string;
  readonly vaultId: string;
  readonly logicalPath: string;
}
export interface NativeWorkspaceState {
  readonly vault: NativeVaultInfo | null;
  readonly inventory: NativeVaultInventory | null;
  readonly inventoryStale: boolean;
  readonly importInspectionRequired?: true;
  readonly selectedSessionId: string | null;
  readonly sessions: readonly NativeWorkspaceAssociation[];
  readonly operation: Operation | null;
  readonly error: string | null;
  readonly unresolvedCleanup: number;
  readonly pendingMoves?: PendingMoveInventory;
  readonly pendingCopies?: PendingCopyInventory;
  readonly uncertainConflictCopy?: { sessionId: string; path: string };
}
type Listener = (state: NativeWorkspaceState) => void;

function exactWireRecord(
  value: unknown,
  keys: readonly string[],
): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return (
    (prototype === Object.prototype || prototype === null) &&
    Reflect.ownKeys(value).length === keys.length &&
    keys.every((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return descriptor !== undefined && 'value' in descriptor;
    })
  );
}
function refusalCode(value: unknown): value is NativeVaultRefusalCode {
  return value === 'rejected' || value === 'io' || value === 'conflict';
}

function validPath(path: string): boolean {
  // Mirror native-documents/src/vault.rs::validate_source_path. These checks
  // preserve spelling; Rust still owns descriptor traversal and authorization.
  const reserved = ['.git', 'node_modules', '.programmable-notes'];
  return (
    typeof path === 'string' &&
    path.length <= 4096 &&
    isSupportedSource(path) &&
    !path.startsWith('/') &&
    !/[\\\0]/.test(path) &&
    new TextEncoder().encode(path).byteLength <= 4096 &&
    path.split('/').length <= 17 &&
    !path
      .split('/')
      .some(
        (part) =>
          !part || part === '.' || part === '..' || reserved.includes(part),
      )
  );
}
function decodeVaultImport(
  raw: unknown,
  vaultId: string,
  kind?: 'folder',
): VaultImportOutcome {
  if (exactWireRecord(raw, ['status']) && raw.status === 'cancelled')
    return { status: 'cancelled' };
  if (
    exactWireRecord(raw, ['status', 'reason']) &&
    raw.status === 'refused' &&
    typeof raw.reason === 'string' &&
    raw.reason.length > 0 &&
    raw.reason.length <= 256
  )
    return { status: 'refused', reason: raw.reason };
  if (kind === 'folder') {
    if (
      !exactWireRecord(raw, ['status', 'vaultId', 'folder', 'paths']) ||
      raw.status !== 'folderImported' ||
      raw.vaultId !== vaultId ||
      !validDirectoryPath(raw.folder) ||
      raw.folder.includes('/') ||
      !Array.isArray(raw.paths) ||
      !raw.paths.length ||
      raw.paths.length > 32
    )
      return { status: 'unconfirmed' };
    const prefix = `${raw.folder}/`;
    const paths = new Set<string>();
    for (const path of raw.paths) {
      if (
        typeof path !== 'string' ||
        !path.startsWith(prefix) ||
        !validPath(path) ||
        paths.has(path)
      )
        return { status: 'unconfirmed' };
      paths.add(path);
    }
    for (const path of paths) {
      for (let slash = path.lastIndexOf('/'); slash > 0;) {
        if (paths.has(path.slice(0, slash))) return { status: 'unconfirmed' };
        slash = path.lastIndexOf('/', slash - 1);
      }
    }
    return {
      status: 'finished',
      files: [...paths].map((relativePath) => ({
        relativePath,
        status: 'imported',
      })),
    };
  }
  if (
    !exactWireRecord(raw, ['status', 'vaultId', 'files']) ||
    raw.status !== 'finished' ||
    raw.vaultId !== vaultId ||
    !Array.isArray(raw.files) ||
    !raw.files.length ||
    raw.files.length > 32
  )
    return { status: 'unconfirmed' };
  const names = new Set<string>();
  const files: ImportedVaultSource[] = [];
  let interrupted = false;
  for (const item of raw.files) {
    if (
      !exactWireRecord(item, ['relativePath', 'status']) ||
      typeof item.relativePath !== 'string' ||
      item.relativePath.includes('/') ||
      !validPath(item.relativePath) ||
      names.has(item.relativePath)
    )
      return { status: 'unconfirmed' };
    const status = item.status;
    if (
      status !== 'imported' &&
      status !== 'occupied' &&
      status !== 'refused' &&
      status !== 'uncertain' &&
      status !== 'unattempted'
    )
      return { status: 'unconfirmed' };
    if (interrupted !== (status === 'unattempted'))
      return { status: 'unconfirmed' };
    interrupted ||= status === 'uncertain';
    names.add(item.relativePath);
    files.push({ relativePath: item.relativePath, status });
  }
  return { status: 'finished', files };
}

function validDirectoryPath(path: unknown): path is string {
  return (
    typeof path === 'string' &&
    path.length > 0 &&
    path.length <= 4096 &&
    new TextEncoder().encode(path).byteLength <= 4096 &&
    !/[\\\0]/.test(path) &&
    path.split('/').length <= 16 &&
    !path
      .split('/')
      .some(
        (part) =>
          !part ||
          part === '.' ||
          part === '..' ||
          ['.git', 'node_modules', '.programmable-notes'].includes(part),
      )
  );
}
class DirectoryCreationUncertain extends Error {
  constructor() {
    super(
      'Folder creation is unconfirmed. Do not retry; native completion must be resolved. Existing document editing remains available.',
    );
  }
}
class DirectoryCreationRefused extends Error {
  constructor(code: NativeVaultRefusalCode) {
    super(`Folder creation refused (${code}). No directory was created.`);
  }
}
const inventoryToken = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
function inventoryEnvelope(
  input: unknown,
  vaultId: string,
  sweepId: string | null,
  sequence: number,
) {
  const invalid = () => Error('Invalid native inventory response.');
  if (
    exactWireRecord(input, ['status', 'vaultId', 'sweepId']) &&
    (input.status === 'unstable' || input.status === 'retired') &&
    input.vaultId === vaultId &&
    inventoryToken(input.sweepId) &&
    (sweepId === null || input.sweepId === sweepId)
  )
    return {
      status: input.status,
      sweepId: input.sweepId,
      entries: undefined,
      nextCursor: null,
    };
  if (
    !exactWireRecord(input, [
      'status',
      'vaultId',
      'sweepId',
      'sequence',
      'entries',
      'nextCursor',
    ]) ||
    input.status !== 'page' ||
    input.vaultId !== vaultId ||
    !inventoryToken(input.sweepId) ||
    (sweepId !== null && input.sweepId !== sweepId) ||
    input.sequence !== sequence ||
    (input.nextCursor !== null && !inventoryToken(input.nextCursor))
  )
    throw invalid();
  return {
    status: 'page' as const,
    sweepId: input.sweepId,
    entries: input.entries,
    nextCursor: input.nextCursor,
  };
}
function inventoryRows(
  rows: unknown,
  paths: Set<string>,
): NativeVaultInventory['entries'] {
  const invalid = () => Error('Invalid native inventory response.');
  if (
    !Array.isArray(rows) ||
    Object.getPrototypeOf(rows) !== Array.prototype ||
    rows.length > 256 ||
    paths.size + rows.length > 4096 ||
    Reflect.ownKeys(rows).length !== rows.length + 1
  )
    throw invalid();
  const entries: NativeVaultInventory['entries'] = [];
  for (let index = 0; index < rows.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(rows, String(index));
    if (!descriptor || !('value' in descriptor)) throw invalid();
    const entry: unknown = descriptor.value;
    if (!entry || typeof entry !== 'object') throw invalid();
    const row = entry as Record<string, unknown>;
    const kind = Object.getOwnPropertyDescriptor(row, 'kind');
    if (!kind || !('value' in kind)) throw invalid();
    if (kind.value === 'file') {
      if (
        !exactWireRecord(row, ['kind', 'logicalPath', 'bytes']) ||
        typeof row.logicalPath !== 'string' ||
        !validPath(row.logicalPath) ||
        typeof row.bytes !== 'number' ||
        !Number.isSafeInteger(row.bytes) ||
        row.bytes < 0
      )
        throw invalid();
    } else if (kind.value === 'directory') {
      if (
        !exactWireRecord(row, ['kind', 'logicalPath']) ||
        !validDirectoryPath(row.logicalPath)
      )
        throw invalid();
    } else throw invalid();
    if (typeof row.logicalPath !== 'string' || paths.has(row.logicalPath))
      throw invalid();
    paths.add(row.logicalPath);
    entries.push(
      row.kind === 'file'
        ? {
            kind: 'file',
            logicalPath: row.logicalPath,
            bytes: row.bytes as number,
          }
        : { kind: 'directory', logicalPath: row.logicalPath },
    );
  }
  return entries;
}
type InventorySweep = {
  inventory?: NativeVaultInventory;
  metadataFailed?: true;
  metadataError?: unknown;
};

function documentSnapshot(input: NativeDocument): NativeDocument {
  const {
    id,
    revision,
    logicalPath,
    source,
    name,
    displayPath,
    durabilityWarning,
  } = input;
  if (
    typeof id !== 'string' ||
    !id ||
    typeof revision !== 'string' ||
    !revision ||
    !validPath(logicalPath) ||
    typeof source !== 'string' ||
    typeof name !== 'string' ||
    typeof displayPath !== 'string' ||
    typeof durabilityWarning !== 'boolean'
  )
    throw Error('Invalid native document response.');
  return {
    id,
    revision,
    logicalPath,
    source,
    name,
    displayPath,
    durabilityWarning,
  };
}
class CreatedNotOpened extends Error {
  constructor() {
    super('The file was created but not opened. Its file was retained.');
  }
}
class UncertainAcquisition extends Error {
  constructor(kind: 'open' | 'create') {
    super(
      `${kind === 'create' ? 'Creation' : 'Opening'} outcome is uncertain. A ${kind === 'create' ? 'file or ' : ''}native grant may exist; reconciliation is required.`,
    );
  }
}
class ConfirmedRefusal extends Error {
  constructor(kind: 'open' | 'create', code: NativeVaultRefusalCode) {
    super(
      `Native ${kind} refused (${code}). No target file or document grant was published.`,
    );
  }
}

/** Trusted application use cases only. No UI, runtime, filesystem fallback or editing history. */
export function createNativeWorkspace(
  ports: NativeWorkspacePorts,
  newSessionId: () => string,
) {
  // Capture injected ports once; later caller mutation cannot retarget an operation.
  const {
    chooseVault,
    restoreLastVault,
    importVaultSources,
    chooseAttachments,
    attachmentBytes,
    finishAttachments,
    exportAttachment,
    vaultInventory,
    readVaultSources,
    openVaultSources,
    createVaultSource,
    createVaultDirectory,
    conflictCopy,
    moveVaultFile,
    save,
    close,
    observe,
    watch,
    pollWatch,
    unwatch,
  } = ports;
  const native = createNativeSessions({
    moveVaultFile,
    chooseAttachments,
    attachmentBytes,
    finishAttachments,
    exportAttachment,
    save,
    close,
    observe,
    watch,
    pollWatch,
    unwatch,
  });
  const controller = native.controller;
  const associations = new Map<string, NativeWorkspaceAssociation>();
  const sessions = new Map<string, SourceSession>();
  // Ownership tombstones solely prevent cleanup of old/cross-aliased identities.
  const protectedIdentities = new Set<string>();
  let vault: NativeVaultInfo | null = null;
  let inventory: NativeVaultInventory | null = null;
  let inventoryStale = false;
  let importInspectionRequired = false;
  let contentVault: NativeVaultInfo | null = null;
  let content: VaultContentScope | null = null;
  let contentGeneration = 0;
  let catalog = new Map<string, number | null>();

  // Only a published metadata or realm change invalidates a content batch.
  // Native inventory sweeps can retire for many unrelated editing operations.
  function updateInventory(next: NativeVaultInventory | null, stale: boolean) {
    const rows = next?.entries ?? [];
    const scopeStale = !next || stale;
    const sameRows =
      inventory === next ||
      (catalog.size === rows.length &&
        rows.every(
          (row) =>
            catalog.get(row.logicalPath) ===
            (row.kind === 'file' ? row.bytes : null),
        ));
    inventory = next;
    inventoryStale = stale;
    if (
      contentVault === vault &&
      sameRows &&
      content?.inventoryStale === scopeStale
    )
      return;
    if (!sameRows || contentVault !== vault) {
      catalog = new Map(
        rows.map((row) => [
          row.logicalPath,
          row.kind === 'file' ? row.bytes : null,
        ]),
      );
    }
    const paths =
      sameRows && contentVault === vault && content
        ? content.paths
        : Object.freeze(
            rows
              .filter((row) => row.kind === 'file')
              .map((row) => row.logicalPath),
          );
    contentVault = vault;
    content = vault
      ? Object.freeze({
          vaultId: vault.vaultId,
          generation: ++contentGeneration,
          paths,
          inventoryStale: scopeStale,
        })
      : null;
  }
  let inventoryGeneration = 0;
  let inventoryLane: Promise<void> = Promise.resolve();
  let inventoryOutcome: Promise<unknown> = inventoryLane;
  type InventoryDemand = {
    readonly vault: NativeVaultInfo;
    readonly generation: number;
    dispatched: boolean;
    retired: boolean;
    readonly clients: Map<
      AbortSignal,
      {
        promise: Promise<void>;
        resolve(): void;
        abort(): void;
      }
    >;
  };
  let passiveActive: InventoryDemand | null = null;
  let passivePending: InventoryDemand | null = null;
  let passiveScheduled = false;
  let selected: string | null = null;
  let selectionEpoch = 0;
  let operation: Operation | null = null;
  let error: string | null = null;
  const unresolvedGrants = new Set<string>();
  let uncertainResponses = 0;
  const uncertainDirectoryOperations = new Set<string>();
  let copySequence = 0;
  let copyInFlight = false;
  let uncertainCopy: {
    sessionId: string;
    request: ConflictCopyRequest;
    durableCreationObserved: boolean;
  } | null = null;
  let moveSequence = 0;
  type MoveAttempt = {
    association: NativeWorkspaceAssociation;
    admission: ReturnType<typeof controller.beginMove>;
    input: Omit<VaultMoveRequest, 'grantId'>;
    flight: boolean;
    terminal?: 'confirmed' | 'refused';
    release?: 'requested' | 'confirmed';
  };
  const moves = new Map<string, MoveAttempt>();
  const moveProtects = (path: string) =>
    [...moves.values()].some(
      ({ input }) =>
        input.sourcePath === path || input.destinationPath === path,
    ) ||
    !!moveRecovery
      ?.inventory()
      ?.entries.some(
        (entry) =>
          entry.status === 'uncertain' &&
          (entry.sourcePath === path || entry.destinationPath === path),
      );
  async function completeMove(
    attempt: MoveAttempt,
    inspect: boolean,
  ): Promise<MoveStatus> {
    const { admission, input, association } = attempt;
    const id = association.sessionId;
    try {
      if (!attempt.terminal) {
        const result = await native.move!(id, {
          ...input,
          action: inspect ? 'inspect' : 'move',
        });
        if (result.status === 'confirmed') {
          admission.adopt(result.revision);
          associations.set(id, {
            ...association,
            logicalPath: input.destinationPath,
          });
          retireInventoryDemand();
          updateInventory(inventory, true);
          attempt.terminal = 'confirmed';
          notify();
        } else if (result.status === 'refused') {
          attempt.terminal = 'refused';
        } else throw Error('Move placement requires inspection.');
      }
      const ack = await native.move!(id, { ...input, action: 'acknowledge' });
      if (ack.status !== 'acknowledged')
        throw Error('Move receipt awaits acknowledgement.');
      admission.finish();
      moves.delete(id);
      if (attempt.terminal === 'confirmed')
        void index(input.vaultId).catch(() => {});
      return attempt.terminal;
    } catch {
      admission.uncertain();
      return 'uncertain';
    } finally {
      attempt.flight = false;
      notify();
    }
  }
  const cleanupCount = () =>
    unresolvedGrants.size +
    uncertainResponses +
    uncertainDirectoryOperations.size +
    Number(!!uncertainCopy);
  const listeners = new Set<{ listener: Listener }>();
  const pendingListeners = new Set<{ listener: Listener }>();
  let notificationPending = false;
  const recovery = ports.conflictCopyRecovery
    ? createConflictCopyRecovery(ports.conflictCopyRecovery, validPath, notify)
    : null;

  const moveRecovery = ports.moveRecovery
    ? createMoveRecovery(
        ports.moveRecovery,
        validPath,
        (id) =>
          [...moves.values()].some((move) => move.input.operationId === id),
        notify,
      )
    : null;
  function state(): NativeWorkspaceState {
    return {
      vault: vault ? { ...vault } : null,
      inventory: inventory
        ? {
            vaultId: inventory.vaultId,
            entries: inventory.entries.map((entry) => ({ ...entry })),
          }
        : null,
      inventoryStale,
      ...(vault && importInspectionRequired
        ? { importInspectionRequired: true }
        : {}),
      selectedSessionId: selected,
      sessions: [...associations.values()].map((entry) => ({ ...entry })),
      operation,
      error,
      unresolvedCleanup: cleanupCount(),
      pendingCopies: recovery?.inventory(),
      pendingMoves: moveRecovery?.inventory(),
      ...(uncertainCopy
        ? {
            uncertainConflictCopy: {
              sessionId: uncertainCopy.sessionId,
              path: uncertainCopy.request.path,
            },
          }
        : {}),
    };
  }
  function notify(initial?: { listener: Listener }) {
    for (const subscription of initial ? [initial] : listeners)
      pendingListeners.add(subscription);
    if (notificationPending || !pendingListeners.size) return;
    notificationPending = true;
    queueMicrotask(() => {
      notificationPending = false;
      const deliveries = [...pendingListeners];
      pendingListeners.clear();
      for (const subscription of deliveries) {
        if (!listeners.has(subscription)) continue;
        try {
          void Promise.resolve(subscription.listener(state())).catch(() => {});
        } catch {
          /* Observations never affect authority or expose their errors. */
        }
      }
    });
  }
  async function inventorySweep(
    vaultId: string,
    current: () => boolean,
  ): Promise<InventorySweep> {
    if (!current()) return {};
    let sweepId: string | null = null;
    const entries: NativeVaultInventory['entries'] = [];
    const paths = new Set<string>(),
      cursors = new Set<string>();
    let request: NativeVaultInventoryInput = { action: 'start', vaultId };
    let complete = false,
      discarded = false,
      metadataFailed = false;
    let metadataError: unknown;
    let transportFailed = false,
      transportError: unknown;
    let cleanupFailed = false;
    async function invoke(input: NativeVaultInventoryInput) {
      try {
        return await vaultInventory(input);
      } catch (reason) {
        if (!transportFailed) {
          transportFailed = true;
          transportError = reason;
        }
        throw reason;
      }
    }
    try {
      for (let sequence = 0; sequence < MAX_INVENTORY_PAGES; sequence++) {
        const envelope = inventoryEnvelope(
          await invoke(request),
          vaultId,
          sweepId,
          sequence,
        );
        sweepId = envelope.sweepId;
        if (!current()) {
          discarded = true;
          break;
        }
        if (envelope.status !== 'page')
          throw Error('Native inventory sweep is no longer stable.');
        entries.push(...inventoryRows(envelope.entries, paths));
        if (envelope.nextCursor === null) {
          complete = true;
          break;
        }
        if (cursors.has(envelope.nextCursor))
          throw Error('Native inventory cursor was replayed.');
        cursors.add(envelope.nextCursor);
        request = {
          action: 'continue',
          vaultId,
          sweepId,
          cursor: envelope.nextCursor,
        };
      }
      if (!complete && !discarded)
        throw Error('Native inventory sweep exceeds page limit.');
    } catch (reason) {
      metadataFailed = true;
      metadataError = reason;
    } finally {
      if (sweepId !== null && !complete) {
        try {
          const reply: unknown = await invoke({
            action: 'retire',
            vaultId,
            sweepId,
          });
          if (
            !exactWireRecord(reply, ['status', 'vaultId', 'sweepId']) ||
            reply.status !== 'retired' ||
            reply.vaultId !== vaultId ||
            reply.sweepId !== sweepId
          )
            cleanupFailed = true;
        } catch {
          cleanupFailed = true;
        }
      }
    }
    // Raw RPC/retirement failures remain visible to privileged handoff even if
    // retirement succeeds; logical metadata errors alone do not become source failures.
    if (transportFailed) throw transportError;
    if (cleanupFailed)
      throw Error('Native inventory retirement could not be verified.');
    if (metadataFailed) return { metadataFailed: true, metadataError };
    if (!complete) return {};
    // Preserve Rust's UTF-8 lexical path order independently of directory/page
    // traversal order. Only the fully validated private accumulation is sorted.
    const encoder = new TextEncoder();
    const ordered = entries.map((entry) => ({
      entry,
      key: encoder.encode(entry.logicalPath),
    }));
    ordered.sort((left, right) => {
      for (
        let index = 0;
        index < Math.min(left.key.length, right.key.length);
        index++
      ) {
        const difference = left.key[index]! - right.key[index]!;
        if (difference) return difference;
      }
      return (
        left.key.length - right.key.length ||
        (left.entry.logicalPath < right.entry.logicalPath
          ? -1
          : left.entry.logicalPath > right.entry.logicalPath
            ? 1
            : 0)
      );
    });
    return {
      inventory: { vaultId, entries: ordered.map(({ entry }) => entry) },
    };
  }
  function readInventory(
    request: () => Promise<InventorySweep> | undefined,
  ): Promise<InventorySweep | undefined> {
    const read = inventoryLane.then(request);
    inventoryOutcome = read;
    // Retiring a caller never releases this lane before its native IPC settles.
    inventoryLane = read.then(
      () => {},
      () => {},
    );
    return read;
  }
  function finishInventoryDemand(demand: InventoryDemand) {
    demand.retired = true;
    for (const [signal, client] of demand.clients) {
      signal.removeEventListener('abort', client.abort);
      client.resolve();
    }
    demand.clients.clear();
  }
  function retireInventoryDemand() {
    inventoryGeneration++;
    if (passiveActive) finishInventoryDemand(passiveActive);
    if (passivePending) finishInventoryDemand(passivePending);
    passivePending = null;
  }
  function currentInventoryDemand(demand: InventoryDemand): boolean {
    return (
      !demand.retired &&
      demand.clients.size > 0 &&
      demand.vault === vault &&
      demand.generation === inventoryGeneration &&
      !operation &&
      !controller.aggregateCloseHeld
    );
  }
  function scheduleInventoryDemand() {
    if (
      passiveScheduled ||
      passiveActive ||
      !passivePending ||
      operation ||
      controller.aggregateCloseHeld
    )
      return;
    passiveScheduled = true;
    queueMicrotask(() => {
      passiveScheduled = false;
      if (
        passiveActive ||
        !passivePending ||
        operation ||
        controller.aggregateCloseHeld
      )
        return;
      const demand = passivePending;
      passivePending = null;
      if (!currentInventoryDemand(demand)) {
        finishInventoryDemand(demand);
        return;
      }
      passiveActive = demand;
      void (async () => {
        try {
          const result = await readInventory(() => {
            if (!currentInventoryDemand(demand)) return;
            demand.dispatched = true;
            return inventorySweep(demand.vault.vaultId, () =>
              currentInventoryDemand(demand),
            );
          });
          if (currentInventoryDemand(demand)) {
            if (result?.metadataFailed) throw result.metadataError;
            if (!result?.inventory) return;
            updateInventory(result.inventory, false);
            notify();
          }
        } catch {
          if (currentInventoryDemand(demand)) {
            updateInventory(inventory, true);
            notify();
          }
        } finally {
          finishInventoryDemand(demand);
          passiveActive = null;
          // Do not clear pending demand here: completion callbacks may request
          // another capture, including after the last native promise settles.
          scheduleInventoryDemand();
        }
      })();
    });
  }
  function reconcileInventory(signal: AbortSignal): Promise<void> {
    if (signal.aborted || !vault || controller.aggregateCloseHeld)
      return Promise.resolve();
    let demand =
      passiveActive &&
      !passiveActive.dispatched &&
      !passiveActive.retired &&
      passiveActive.vault === vault &&
      passiveActive.generation === inventoryGeneration
        ? passiveActive
        : passivePending;
    if (
      !demand ||
      demand.retired ||
      demand.vault !== vault ||
      demand.generation !== inventoryGeneration
    ) {
      if (demand) finishInventoryDemand(demand);
      demand = {
        vault,
        generation: inventoryGeneration,
        dispatched: false,
        retired: false,
        clients: new Map(),
      };
      passivePending = demand;
    }
    const existing = demand.clients.get(signal);
    if (existing) return existing.promise;
    const captured = demand;
    let resolve!: () => void;
    const promise = new Promise<void>((complete) => {
      resolve = complete;
    });
    const abort = () => {
      captured.clients.delete(signal);
      signal.removeEventListener('abort', abort);
      resolve();
      if (!captured.clients.size) {
        finishInventoryDemand(captured);
        if (passivePending === captured) passivePending = null;
      }
    };
    captured.clients.set(signal, { promise, resolve, abort });
    signal.addEventListener('abort', abort, { once: true });
    scheduleInventoryDemand();
    return promise;
  }
  function removeSession(sessionId: string) {
    associations.delete(sessionId);
    sessions.delete(sessionId);
    if (selected === sessionId) {
      selected =
        [...associations.keys()].find(
          (id) => controller.state(id).phase === 'open',
        ) ?? null;
      selectionEpoch++;
    }
  }
  function canLeaveSelection(): boolean {
    if (!selected) return true;
    const current = controller.state(selected);
    return (
      (current.phase === 'open' || !!current.move) &&
      !current.unapplied &&
      !current.retainedFailures.length
    );
  }
  function select(sessionId: string) {
    if (controller.aggregateCloseHeld)
      throw Error('Aggregate close admission is held.');
    if (!associations.has(sessionId))
      throw Error('Document session is not in this workspace.');
    if (selected === sessionId) return;
    if (copyInFlight || uncertainCopy)
      throw Error('Inspect the pending copy before switching notes.');
    if (uncertainDirectoryOperations.size)
      throw new DirectoryCreationUncertain();
    if (!canLeaveSelection())
      throw Error('Retained or unapplied text prevents switching documents.');
    if (
      controller.state(sessionId).phase !== 'open' &&
      !controller.state(sessionId).move
    )
      throw Error('Document close is pending or uncertain.');
    retireInventoryDemand();
    selected = sessionId;
    selectionEpoch++;
    notify();
  }
  async function run<T>(kind: Operation, action: () => Promise<T>): Promise<T> {
    if (uncertainDirectoryOperations.size && kind !== 'index')
      throw new DirectoryCreationUncertain();
    if (controller.aggregateCloseHeld)
      throw Error('Aggregate close admission is held.');
    if (operation) throw Error('A workspace operation is already running.');
    operation = kind;
    retireInventoryDemand();
    error = null;
    notify();
    try {
      return await action();
    } catch (reason) {
      error =
        reason instanceof CreatedNotOpened ||
        reason instanceof ConfirmedRefusal ||
        reason instanceof UncertainAcquisition ||
        reason instanceof DirectoryCreationUncertain ||
        reason instanceof DirectoryCreationRefused
          ? reason.message
          : `${kind} failed. Existing document text was retained.`;
      throw reason;
    } finally {
      operation = null;
      notify();
      scheduleInventoryDemand();
    }
  }
  function requireVault(): string {
    if (!vault) throw Error('Choose a local vault first.');
    if (cleanupCount()) throw Error('Native grant cleanup is unresolved.');
    return vault.vaultId;
  }
  async function acquire<T>(
    kind: 'open' | 'create',
    request: () => Promise<T>,
  ): Promise<T> {
    try {
      return await request();
    } catch {
      // A rejected promise cannot distinguish a backend refusal from lost IPC
      // after acquisition/publication. Unknown-outcome reconciliation remains
      // future work; never infer no side effects from native error message strings.
      uncertainResponses++;
      throw new UncertainAcquisition(kind);
    }
  }
  async function dispatchCopy(
    sessionId: string,
    request: ConflictCopyRequest,
  ): Promise<ConflictCopyResult> {
    copyInFlight = true;
    try {
      let response: unknown;
      try {
        response = await conflictCopy!(request);
      } catch {
        // The exclusive create may already have published its destination.
      }
      let result = decodeConflictCopy(request, response);
      const durableCreationObserved =
        !!uncertainCopy?.durableCreationObserved ||
        (result.status === 'created' && result.durabilityWarning === false);
      const retained =
        result.durabilityWarning ||
        (!durableCreationObserved &&
          ['matching', 'different', 'absent'].includes(result.status));
      if (retained && recovery) {
        recovery.refreshAfterWrite();
        result = {
          ...result,
          message:
            (result.status === 'absent'
              ? 'The destination is currently absent.'
              : result.message) +
            ' Review retained text under Pending conflict copies in Documents.',
        };
      } else if (result.status !== 'uncertain' && recovery) {
        try {
          await recovery.acknowledgeLive(
            request.vaultId,
            request.copy.operationId,
          );
        } catch {
          result = {
            status: 'uncertain',
            path: request.path,
            message:
              'Copy recovery acknowledgement is unconfirmed. Inspect this attempt before trying again.',
          };
        }
      }
      if (result.status === 'uncertain') {
        uncertainCopy = { sessionId, request, durableCreationObserved };
      } else {
        uncertainCopy = null;
        if (
          result.status === 'created' ||
          result.status === 'matching' ||
          result.status === 'different'
        ) {
          // Get actual membership and metadata through the existing scoped inventory.
          try {
            await index(request.vaultId);
          } catch {
            /* index records stale metadata */
          }
        }
      }
      return result;
    } finally {
      copyInFlight = false;
      notify();
    }
  }
  async function index(vaultId: string) {
    const scope = vault;
    const generation = inventoryGeneration;
    const current = () =>
      scope !== null &&
      vault === scope &&
      scope.vaultId === vaultId &&
      generation === inventoryGeneration;
    try {
      const result = await readInventory(() =>
        inventorySweep(vaultId, current),
      );
      if (!current()) throw Error('Native inventory scope retired.');
      if (result?.metadataFailed) throw result.metadataError;
      if (!result?.inventory) throw Error('Invalid native inventory response.');
      updateInventory(result.inventory, false);
      notify();
    } catch (reason) {
      if (current()) {
        updateInventory(inventory, true);
        notify();
      }
      throw reason;
    }
  }
  async function attach(
    vaultId: string,
    path: string,
    document: NativeDocument,
    epoch: number,
    expectedSource?: string,
    stillCurrent?: () => boolean,
  ): Promise<string> {
    if (
      document.logicalPath !== path ||
      vault?.vaultId !== vaultId ||
      protectedIdentities.has(document.id)
    ) {
      uncertainResponses++;
      throw new UncertainAcquisition(
        expectedSource === undefined ? 'open' : 'create',
      );
    }
    // This matching acknowledgement is the only grant eligible for failed-attach cleanup.
    protectedIdentities.add(document.id);
    let id: string;
    let session: SourceSession;
    try {
      if (expectedSource !== undefined && document.source !== expectedSource)
        throw Error('Created source did not match the acknowledged file.');
      id = newSessionId();
      if (protectedIdentities.has(id))
        throw Error('Document session identity was already used.');
      session = native.attach(id, document);
    } catch (reason) {
      try {
        await close(document.id);
      } catch {
        unresolvedGrants.add(document.id);
      }
      throw reason;
    }
    protectedIdentities.add(id);
    associations.set(id, { sessionId: id, vaultId, logicalPath: path });
    sessions.set(id, session);
    // A newly opened buffer is retained even if a draft/new selection appeared while reading.
    if (
      epoch === selectionEpoch &&
      canLeaveSelection() &&
      stillCurrent?.() !== false
    )
      select(id);
    notify();
    return id;
  }
  function outcomeDocument(
    kind: 'open' | 'create',
    vaultId: string,
    path: string,
    response: unknown,
  ): NativeDocument {
    try {
      const requestKey = kind === 'open' ? 'paths' : 'path';
      if (
        exactWireRecord(response, ['status', 'vaultId', requestKey, 'code']) &&
        response.status === 'refused' &&
        response.vaultId === vaultId &&
        refusalCode(response.code)
      ) {
        const origin = response[requestKey];
        const matches =
          kind === 'create'
            ? origin === path
            : Array.isArray(origin) &&
              Object.getPrototypeOf(origin) === Array.prototype &&
              origin.length === 1 &&
              Reflect.ownKeys(origin).length === 2 &&
              Object.getOwnPropertyDescriptor(origin, '0')?.value === path;
        if (matches) throw new ConfirmedRefusal(kind, response.code);
      }
      const sourceKey = kind === 'open' ? 'documents' : 'document';
      if (
        !exactWireRecord(response, ['status', 'vaultId', sourceKey]) ||
        response.status !== 'acquired' ||
        response.vaultId !== vaultId
      )
        throw Error('Unexpected native acquisition response.');
      const payload = response[sourceKey];
      if (kind === 'open' && (!Array.isArray(payload) || payload.length !== 1))
        throw Error('Expected one native source acknowledgement.');
      const input = kind === 'open' ? (payload as unknown[])[0] : payload;
      const document = documentSnapshot(input as NativeDocument);
      if (document.logicalPath !== path)
        throw Error('Unexpected native response scope.');
      return document;
    } catch (reason) {
      if (reason instanceof ConfirmedRefusal) throw reason;
      // Foreign/malformed responses cannot authorize cleanup of arbitrary IDs.
      uncertainResponses++;
      throw new UncertainAcquisition(kind);
    }
  }

  return {
    get supportsVaultContent() {
      return !!readVaultSources;
    },
    contentScope: () => content,
    contentLive(path: string): SourceWitness | null {
      for (const [id, association] of associations) {
        if (
          association.logicalPath === path &&
          association.vaultId === vault?.vaultId
        )
          return sessions.get(id)?.witness ?? null;
      }
      return null;
    },
    contentVersions(): readonly (readonly [string, string, number])[] {
      const versions: [string, string, number][] = [];
      for (const [id, association] of associations) {
        const session = sessions.get(id);
        if (session && association.vaultId === vault?.vaultId)
          versions.push([
            association.logicalPath,
            id,
            session.witness.editorRevision,
          ]);
      }
      return versions;
    },
    async readVaultSources(request: VaultContentRequest): Promise<unknown> {
      const current = content;
      const paths = [...request.paths];
      if (
        !current ||
        current.inventoryStale ||
        current.vaultId !== request.vaultId ||
        !readVaultSources ||
        !paths.length ||
        paths.length > CONTENT_BATCH_PATHS ||
        new Set(paths).size !== paths.length ||
        !paths.every((path) => typeof catalog.get(path) === 'number')
      ) {
        throw Error('Vault content is unavailable.');
      }
      const result = await readVaultSources({
        vaultId: current.vaultId,
        paths,
      });
      if (content !== current) throw Error('Vault content scope changed.');
      return result;
    },
    // Close/attach stay workspace-owned; these existing observation/draft/flush methods
    // are trusted host services, never a document-runtime capability facade.
    controller: controller as Pick<
      typeof controller,
      | 'state'
      | 'subscribe'
      | 'setUnapplied'
      | 'flush'
      | 'retrySave'
      | 'resolveRetained'
      | 'reserveObservation'
    >,
    observation: native.observation
      ? Object.freeze({
          ...native.observation,
          scope(sessionId: string): NativeWorkspaceObservationScope {
            const association = associations.get(sessionId);
            const capturedVault = vault;
            const epoch = selectionEpoch;
            if (
              !association ||
              !capturedVault ||
              association.vaultId !== capturedVault.vaultId ||
              controller.state(sessionId).phase !== 'open'
            )
              throw Error('Document observation has no current vault scope.');
            return Object.freeze({
              sessionId,
              vaultId: association.vaultId,
              logicalPath: association.logicalPath,
              isCurrent: () =>
                associations.get(sessionId) === association &&
                vault === capturedVault &&
                selectionEpoch === epoch &&
                controller.state(sessionId).phase === 'open',
            });
          },
        })
      : null,
    ...(native.attachments
      ? {
          attachmentScope(sessionId: string) {
            const association = associations.get(sessionId);
            const currentVault = vault;
            const epoch = selectionEpoch;
            if (
              !association ||
              !currentVault ||
              association.vaultId !== currentVault.vaultId ||
              selected !== sessionId ||
              controller.state(sessionId).phase !== 'open'
            )
              throw Error('Open a note in the current vault.');
            return {
              transport: native.attachments!(sessionId, currentVault.vaultId),
              isCurrent: () =>
                selected === sessionId &&
                controller.state(sessionId).phase === 'open' &&
                associations.get(sessionId) === association &&
                vault === currentVault &&
                selectionEpoch === epoch,
            };
          },
        }
      : {}),
    beginAggregateClose() {
      if (operation || cleanupCount())
        throw Error(
          'Resolve workspace operations and native cleanup before aggregate close.',
        );
      const admission = controller.beginAggregateClose();
      retireInventoryDemand();
      return admission;
    },
    state,
    reconcileInventory,
    /** The caller holds aggregate publication admission so no fresh capture can start. */
    async quiesceInventory(): Promise<void> {
      if (!controller.aggregateCloseHeld)
        throw Error(
          'Reserve document operations before quiescing native inventory.',
        );
      retireInventoryDemand();
      const lane = inventoryLane;
      const outcome = inventoryOutcome;
      await lane;
      try {
        await outcome;
      } catch {
        // A rejected transport does not acknowledge native Operation cleanup.
        // Refuse the privileged handoff instead of treating logical retirement as a drain.
        throw Error('Native inventory completion could not be verified.');
      }
    },
    subscribe(listener: Listener): () => void {
      const subscription = { listener };
      listeners.add(subscription);
      notify(subscription);
      return () => {
        listeners.delete(subscription);
        pendingListeners.delete(subscription);
      };
    },
    session(sessionId: string): SourceSession {
      const session = sessions.get(sessionId);
      if (!session) throw Error('Document session is not in this workspace.');
      return session;
    },
    select,
    choose: (
      restore = false,
      onActivated?: (displayPath: string, vaultId: string) => void,
    ) =>
      run('choose', async () => {
        if (associations.size || cleanupCount())
          throw Error(
            'Close all document sessions and resolve cleanup before replacing the vault.',
          );
        let result: NativeVaultInfo | null;
        try {
          result = restore
            ? ((await restoreLastVault?.()) ?? null)
            : await chooseVault();
        } catch (reason) {
          vault = null;
          recovery?.select(null);
          void moveRecovery?.select(null);
          updateInventory(null, false);
          throw reason;
        }
        if (result === null) return;
        importInspectionRequired = false;
        vault = null;
        updateInventory(null, false);
        recovery?.select(null);
        void moveRecovery?.select(null);
        const { vaultId, displayPath } = result;
        if (
          typeof vaultId !== 'string' ||
          !vaultId ||
          typeof displayPath !== 'string'
        ) {
          vault = null;
          throw Error('Invalid native vault acknowledgement.');
        }
        // Native selection already replaced its active token. Index failure cannot roll it back.
        vault = { vaultId, displayPath };
        updateInventory(null, false);
        recovery?.select(vaultId);
        void moveRecovery?.select(vaultId);
        notify();
        onActivated?.(displayPath, vaultId);
        await index(vaultId);
        const scope = vault,
          generation = inventoryGeneration;
        return {
          vaultId,
          displayPath,
          startupPath:
            restore && validPath(result.restorePath ?? '')
              ? result.restorePath
              : undefined,
          current: () => vault === scope && inventoryGeneration === generation,
        };
      }),
    refreshInventory: () =>
      run('index', async () => {
        const vaultId = requireVault();
        await index(vaultId);
        importInspectionRequired = false;
      }),
    ...(importVaultSources
      ? {
          importSources: (kind?: 'folder'): Promise<VaultImportOutcome> =>
            run('import', async () => {
              const vaultId = requireVault();
              if (importInspectionRequired)
                throw Error(
                  'Refresh and inspect the vault before retrying an unconfirmed import.',
                );
              if (!canLeaveSelection())
                throw Error(
                  'Finish the current editor input before importing.',
                );
              let result: VaultImportOutcome;
              try {
                result = decodeVaultImport(
                  kind
                    ? await importVaultSources(vaultId, kind)
                    : await importVaultSources(vaultId),
                  vaultId,
                  kind,
                );
              } catch {
                result = { status: 'unconfirmed' };
              }
              importInspectionRequired =
                result.status === 'unconfirmed' ||
                (result.status === 'finished' &&
                  result.files.some((file) => file.status === 'uncertain'));
              if (
                importInspectionRequired ||
                (result.status === 'finished' &&
                  result.files.some((file) => file.status === 'imported'))
              )
                await index(vaultId).catch(() => {});
              return result;
            }),
        }
      : {}),
    open: (path: string, stillCurrent?: () => boolean) =>
      run('open', async () => {
        if (!validPath(path)) throw Error('Unsupported relative source path.');
        const vaultId = requireVault();
        const loaded = [...associations.values()].find(
          (entry) => entry.vaultId === vaultId && entry.logicalPath === path,
        );
        if (loaded) {
          if (stillCurrent?.() !== false) select(loaded.sessionId);
          return loaded.sessionId;
        }
        if (
          inventory?.entries.some(
            (entry) => entry.kind === 'directory' && entry.logicalPath === path,
          )
        )
          throw Error('Directories cannot be opened as source documents.');
        if (!canLeaveSelection())
          throw Error(
            'Retained or unapplied text prevents opening another document.',
          );
        if (moveProtects(path))
          throw Error('This location is held for move inspection.');
        const epoch = selectionEpoch;
        const response = await acquire('open', () =>
          openVaultSources(vaultId, [path]),
        );
        const document = outcomeDocument('open', vaultId, path, response);
        return attach(vaultId, path, document, epoch, undefined, stillCurrent);
      }),
    ...(createVaultDirectory
      ? {
          createDirectory: (path: string): Promise<DirectoryCreationResult> =>
            run('createDirectory', async () => {
              if (!validDirectoryPath(path) || moveProtects(path))
                throw Error('Unsupported relative folder path.');
              const vaultId = requireVault(),
                scope = vault;
              if (!canLeaveSelection())
                throw Error(
                  'Retained or unapplied input prevents folder creation.',
                );
              const operationId = Array.from(
                globalThis.crypto.getRandomValues(new Uint8Array(16)),
                (byte) => byte.toString(16).padStart(2, '0'),
              ).join('');
              const uncertain = () => {
                uncertainDirectoryOperations.add(operationId);
                throw new DirectoryCreationUncertain();
              };
              let response: unknown;
              try {
                response = await createVaultDirectory({
                  vaultId,
                  operationId,
                  path,
                });
              } catch {
                return uncertain();
              }
              if (!response || typeof response !== 'object') return uncertain();
              const value = response as Record<string, unknown>;
              if (
                !exactWireRecord(value, [
                  'status',
                  'vaultId',
                  'operationId',
                  'directory',
                ]) &&
                !exactWireRecord(value, [
                  'status',
                  'vaultId',
                  'operationId',
                  'path',
                  'code',
                ]) &&
                !exactWireRecord(value, [
                  'status',
                  'vaultId',
                  'operationId',
                  'path',
                ])
              )
                return uncertain();
              if (
                value.vaultId !== vaultId ||
                value.operationId !== operationId
              )
                return uncertain();
              if (
                exactWireRecord(value, [
                  'status',
                  'vaultId',
                  'operationId',
                  'path',
                  'code',
                ]) &&
                value.status === 'refused' &&
                value.path === path &&
                refusalCode(value.code)
              )
                throw new DirectoryCreationRefused(value.code);
              if (
                exactWireRecord(value, [
                  'status',
                  'vaultId',
                  'operationId',
                  'path',
                ]) &&
                value.status === 'uncertain' &&
                value.path === path
              )
                return uncertain();
              if (
                !exactWireRecord(value, [
                  'status',
                  'vaultId',
                  'operationId',
                  'directory',
                ]) ||
                value.status !== 'created' ||
                !exactWireRecord(value.directory, [
                  'logicalPath',
                  'durabilityWarning',
                ]) ||
                value.directory.logicalPath !== path ||
                typeof value.directory.durabilityWarning !== 'boolean'
              )
                return uncertain();
              const result = {
                logicalPath: path,
                durabilityWarning: value.directory.durabilityWarning,
                observed: false,
              };
              if (vault !== scope) return result;
              try {
                await index(vaultId);
              } catch {
                updateInventory(inventory, true);
                notify();
                return result;
              }
              result.observed =
                vault === scope &&
                !!inventory?.entries.some(
                  (entry) =>
                    entry.kind === 'directory' && entry.logicalPath === path,
                );
              return result;
            }),
        }
      : {}),
    ...(native.move
      ? {
          async moveDocument(
            expected: MoveWitness,
            destinationPath: string,
            prepare: (witness: MoveWitness) => Promise<void>,
          ): Promise<MoveStatus> {
            const vaultId = requireVault();
            const id = expected.sessionId;
            const association = associations.get(id);
            if (
              operation ||
              !association ||
              selected !== id ||
              association.vaultId !== vaultId ||
              association.logicalPath !== expected.logicalPath ||
              controller.state(id).autosave.diskRevision !==
                expected.diskRevision ||
              !validPath(destinationPath) ||
              destinationPath === expected.logicalPath ||
              moveProtects(expected.logicalPath) ||
              moveProtects(destinationPath) ||
              [...associations.values()].some(
                (a) => a.logicalPath === destinationPath,
              ) ||
              ++moveSequence > Number.MAX_SAFE_INTEGER
            )
              throw Error(
                'Move selection, destination, or source revision changed.',
              );
            const operationId = native.moveOperationId!(id, moveSequence);
            const witness = Object.freeze({ ...expected });
            const admission = controller.beginMove(
              witness,
              destinationPath,
              operationId,
            );
            const attempt: MoveAttempt = {
              association,
              admission,
              flight: true,
              input: {
                action: 'move',
                vaultId,
                operationId,
                sourcePath: association.logicalPath,
                destinationPath,
                revision: expected.diskRevision,
              },
            };
            moves.set(id, attempt);
            notify();
            try {
              const revision = await admission.drain();
              await prepare(witness);
              admission.assertReady();
              attempt.input = { ...attempt.input, revision };
            } catch (reason) {
              admission.finish();
              moves.delete(id);
              notify();
              throw reason;
            }
            return completeMove(attempt, false);
          },
          async retainAndCloseMove(
            id: string,
            preserve: (batch: SourceBatch, path: string) => Promise<void>,
          ) {
            const attempt = moves.get(id);
            if (
              !attempt ||
              attempt.flight ||
              controller.state(id).phase !== 'move-uncertain'
            )
              throw Error('This note has no unresolved move to release.');
            const release = attempt.admission.captureRelease();
            attempt.flight = true;
            try {
              for (const batch of release.batches) {
                await preserve(batch, attempt.input.sourcePath);
                release.assertCurrent();
              }
              if (attempt.release !== 'confirmed') {
                release.markRequested();
                attempt.release = 'requested';
                const receipt = await native.move!(id, {
                  ...attempt.input,
                  action: 'retain-and-close',
                });
                if (receipt.status !== 'released')
                  throw Error(
                    'Move session release has not been acknowledged.',
                  );
                attempt.release = 'confirmed';
              }
              release.retire();
              moves.delete(id);
              removeSession(id);
              moveRecovery?.refreshAfterRelease();
            } finally {
              attempt.flight = false;
              notify();
            }
          },
          async inspectDocumentMove(id: string): Promise<MoveStatus> {
            const attempt = moves.get(id);
            if (
              !attempt ||
              attempt.release ||
              attempt.flight ||
              controller.state(id).phase !== 'move-uncertain'
            )
              throw Error('No current move is available for inspection.');
            attempt.flight = true;
            return completeMove(attempt, true);
          },
        }
      : {}),
    ...(moveRecovery
      ? {
          refreshPendingMoves: moveRecovery.refresh,
          inspectPendingMove: moveRecovery.inspect,
          acknowledgePendingMove: moveRecovery.acknowledge,
        }
      : {}),
    ...(recovery
      ? {
          refreshPendingCopies: recovery.refresh,
          inspectPendingCopy: recovery.inspect,
          acknowledgePendingCopy: recovery.acknowledge,
        }
      : {}),
    ...(conflictCopy
      ? {
          saveConflictCopy: (expected: ConflictCopyWitness, path: string) =>
            run('create', async () => {
              const vaultId = requireVault();
              const association = associations.get(expected.sessionId);
              if (
                !association ||
                selected !== association.sessionId ||
                vaultId !== association.vaultId ||
                vault?.displayPath !== expected.vaultLabel
              )
                throw Error('The selected note or vault changed.');
              const current = controller.state(association.sessionId);
              if (
                current.phase !== 'open' ||
                !sessions
                  .get(association.sessionId)
                  ?.isCurrent(expected.local) ||
                !current.externalObservation?.observed ||
                current.externalObservation.issue ||
                current.externalObservation.observed.diskRevision !==
                  expected.diskRevision ||
                current.unapplied ||
                current.retainedFailures.length
              )
                throw Error(
                  'Review the current versions before saving a copy.',
                );
              if (
                !validPath(path) ||
                moveProtects(path) ||
                path === association.logicalPath ||
                [...associations.values()].some(
                  (entry) => entry.logicalPath === path,
                )
              ) {
                return {
                  status: 'refused',
                  path,
                  message: 'Choose an unused vault-relative filename.',
                } satisfies ConflictCopyResult;
              }
              const pending = recovery?.inventory();
              if (recovery && pending?.status !== 'ready') {
                return {
                  status: 'refused',
                  path,
                  message:
                    'Copy recovery has not finished checking this vault. Retry copy recovery in Documents before creating a copy.',
                } satisfies ConflictCopyResult;
              }
              if (pending?.entries.some((entry) => entry.path === path)) {
                return {
                  status: 'refused',
                  path,
                  message:
                    'Inspect the pending attempt for this destination in Documents before trying again.',
                } satisfies ConflictCopyResult;
              }
              return dispatchCopy(association.sessionId, {
                vaultId,
                path,
                source: expected.local.source,
                copy: { action: 'publish', operationId: ++copySequence },
              });
            }),
          inspectConflictCopy: () =>
            run('index', async () => {
              if (
                !uncertainCopy ||
                selected !== uncertainCopy.sessionId ||
                vault?.vaultId !== uncertainCopy.request.vaultId
              )
                throw Error('No pending copy to inspect in this note.');
              const { sessionId, request } = uncertainCopy;
              return dispatchCopy(sessionId, {
                ...request,
                copy: { ...request.copy, action: 'inspect' },
              });
            }),
        }
      : {}),
    create: (path: string, source: string) =>
      run('create', async () => {
        if (
          !validPath(path) ||
          moveProtects(path) ||
          typeof source !== 'string'
        )
          throw Error('Unsupported source creation.');
        const vaultId = requireVault();
        if (
          [...associations.values()].some(
            (entry) => entry.vaultId === vaultId && entry.logicalPath === path,
          )
        )
          throw Error('A document at this path is already loaded.');
        if (!canLeaveSelection())
          throw Error(
            'Retained or unapplied text prevents creating another document.',
          );
        const epoch = selectionEpoch;
        const response = await acquire('create', () =>
          createVaultSource(vaultId, path, source),
        );
        const document = outcomeDocument('create', vaultId, path, response);
        try {
          const id = await attach(vaultId, path, document, epoch, source);
          // Metadata is observational; only the acknowledged created path is added here.
          if (
            inventory &&
            !inventory.entries.some((entry) => entry.logicalPath === path)
          )
            updateInventory(
              {
                ...inventory,
                entries: [
                  ...inventory.entries,
                  {
                    kind: 'file',
                    logicalPath: path,
                    bytes: new TextEncoder().encode(document.source).byteLength,
                  },
                ],
              },
              inventoryStale,
            );
          notify();
          return id;
        } catch (reason) {
          if (reason instanceof UncertainAcquisition) throw reason;
          throw new CreatedNotOpened();
        }
      }),
    close: (sessionId: string) =>
      run('close', async () => {
        if (uncertainCopy?.sessionId === sessionId)
          throw Error('Inspect the pending copy before closing this note.');
        if (!associations.has(sessionId))
          throw Error('Document session is not in this workspace.');
        await controller.close(sessionId);
        removeSession(sessionId);
        notify();
      }),
  };
}

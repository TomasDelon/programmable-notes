import { isMdxSource } from '../sourceTypes';
import { canAdoptReviewedDisk } from './autosave';
import {
  decodeContextWrite,
  decodeDesktopDisplay,
  decodeRecentPaths,
  MAX_RECENT_PATHS,
  validContextPath,
  type DesktopContextInput,
  type DesktopRecentsInput,
} from '../documents/context';
import type { MoveWitness } from '../documents/vaultMove';
import { displayFromPreferences } from '../product/productPreferences';
import { createWorkspaceObserver } from './workspaceObserver';
import { createInventoryObserver } from './inventoryObserver';
import type { createNativeWorkspace } from './nativeWorkspace';
import type { AggregateCloseAdmission } from './documentSessions';
import { VaultContent } from './vaultContent';
import {
  appendAttachmentReferences,
  importVaultAttachments,
  readVaultAttachment,
} from '../documents/vaultAttachments';
import {
  sameSourceWitness,
  type SourceBatch,
  type SourceWitness,
  type PrepareExternalHistory,
} from '../editor/sourceWitness';
import type {
  ConflictCopyWitness,
  LoadedProductDocument,
  NativeProductServices,
  ProductApplication,
  ProductSnapshot,
  ProductCloseState,
  ProductCloseResolution,
  ProductCloseOutcome,
  ProductRecoveryState,
  ProductUpdateState,
  ProductUpdateOutcome,
} from '../product/productApplication';

function updateRecord(
  input: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
): input is Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  const prototype = Object.getPrototypeOf(input);
  if (prototype !== Object.prototype && prototype !== null) return false;
  const keys = Reflect.ownKeys(input);
  return (
    required.every((key) => keys.includes(key)) &&
    keys.every(
      (key) =>
        typeof key === 'string' &&
        (required.includes(key) || optional.includes(key)) &&
        'value' in Object.getOwnPropertyDescriptor(input, key)!,
    )
  );
}
function updateVersion(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 128 &&
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(
      value,
    )
  );
}
function decodeUpdateCheck(input: unknown): {
  phase:
    | 'available'
    | 'disabled'
    | 'current'
    | 'handoffUnavailable'
    | 'previousInstalled'
    | 'previousUnchanged'
    | 'interrupted';
  installedVersion: string;
  availableVersion: string | null;
  ticket: string | null;
} {
  if (
    !updateRecord(
      input,
      ['state', 'installedVersion'],
      ['availableVersion', 'id', 'message'],
    ) ||
    !updateVersion(input.installedVersion) ||
    ('message' in input &&
      (typeof input.message !== 'string' || input.message.length > 4096))
  )
    throw Error('The update check could not be verified.');
  if (
    input.state === 'available' &&
    updateVersion(input.availableVersion) &&
    typeof input.id === 'string' &&
    /^[A-Za-z0-9_-]{1,128}$/.test(input.id)
  )
    return {
      phase: 'available' as const,
      installedVersion: input.installedVersion,
      availableVersion: input.availableVersion,
      ticket: input.id,
    };
  if (
    (input.state === 'disabled' ||
      input.state === 'current' ||
      input.state === 'handoffUnavailable' ||
      input.state === 'previousInstalled' ||
      input.state === 'previousUnchanged' ||
      input.state === 'interrupted') &&
    !('availableVersion' in input) &&
    !('id' in input)
  )
    return {
      phase: input.state,
      installedVersion: input.installedVersion,
      availableVersion: null,
      ticket: null,
    };
  throw Error('The update check could not be verified.');
}
function decodeUpdateInstall(
  input: unknown,
): 'installed' | 'cancelled' | 'unconfirmed' {
  if (
    !updateRecord(input, ['state'], ['message']) ||
    ('message' in input &&
      (typeof input.message !== 'string' || input.message.length > 4096)) ||
    !['installed', 'cancelled', 'unconfirmed'].includes(input.state as string)
  )
    throw Error('The update result could not be verified.');
  return input.state as 'installed' | 'cancelled' | 'unconfirmed';
}

/** Application projection only. Source/history/grants stay in the existing workspace. */
export function createNativeProduct(
  workspace: ReturnType<typeof createNativeWorkspace>,
  services: NativeProductServices,
): ProductApplication {
  const {
    setCloseState,
    preserveAttempt: persistAttempt,
    closeGuard,
    recents: accessRecents,
  } = services;
  let recentShelf: {
    vaultId: string;
    generation: number;
    paths: readonly string[];
    lane: Promise<void>;
    pending: number;
    retiring: boolean;
  } | null = null;
  let choosingVault = false;
  const updatePort = services.updates ? { ...services.updates } : undefined;
  const contextPort = services.context ? { ...services.context } : undefined;
  const contextWritable = contextPort?.initial.writable === true;
  let contextWarning = contextPort?.initial.warning ?? null;
  let contextTransportUncertain = contextPort?.transportUncertain === true;
  let auxiliaryLane: Promise<void> = Promise.resolve();
  let auxiliaryWork = 0;
  const auxiliaryPending = new Map<
    DesktopContextInput['action'],
    { input: DesktopContextInput; generation: number; task: Promise<void> }
  >();
  const initialHint = contextPort?.initial.context.lastVaultHint;
  let contextHint = initialHint ? { ...initialHint } : null;
  let updateState: Omit<ProductUpdateState, 'canInstall'> = {
    phase: 'idle',
    installedVersion: null,
    availableVersion: null,
    message: null,
  };
  let updateTicket: string | null = null;
  let updateAdmission: AggregateCloseAdmission | null = null;
  let updateFlight: Promise<ProductUpdateOutcome> | null = null;
  const listeners = new Set<() => void>();
  const loaded = new Map<string, LoadedProductDocument>();
  const subscriptions = new Map<string, () => void>();
  const recoveryKeys = new Map<string, string>();
  const recoveryAttempts = new Map<string, object>();
  const confirmedRecoveryKeys = new Map<string, string>();
  const resolving = new Set<string>();
  const pendingRecovery = new Set<string>();
  const recoveryPort = services.recovery;
  let structuralGeneration = 0;
  let recoveryFlight = false;
  let recoveryState: ProductRecoveryState = {
    versions: [],
    warning: false,
    operation: null,
    attempt: null,
  };
  let closing = false;
  let closeUncertain = false;
  let closeActive = false;
  let closeFlight: Promise<ProductCloseOutcome> | null = null;
  let capturedCloseRequest: string | null = null;
  let retiredCloseRequest: string | null = null;
  let nativeCloseState: ProductCloseState = { phase: 'idle', request: null };
  let stopCloseObserver: (() => void) | null = null;
  let observerGeneration = 0;
  let productOperations = 0;
  let commitDispatched = false;
  let heldAdmission: AggregateCloseAdmission | null = null;
  let hintError: unknown = null;
  let localError: string | null = null;
  let cache: ProductSnapshot;
  let fingerprint = '';
  let notificationPending = false;
  let contentDemand: { query: string; target: string | null } | null = null;
  let contentFingerprint = '';
  let contentTimer: ReturnType<typeof setTimeout> | null = null;
  const content = new VaultContent({
    scope: () => workspace.contentScope(),
    live: (path) => workspace.contentLive(path),
    read: (request) => workspace.readVaultSources(request),
    changed: () => {
      refresh();
    },
  });
  function contentIdentity() {
    const scope = workspace.contentScope();
    return JSON.stringify([
      scope?.vaultId,
      scope?.generation,
      scope?.inventoryStale,
      workspace.contentVersions(),
    ]);
  }
  function synchronizeContent() {
    if (!contentDemand) return;
    const key = contentIdentity();
    if (key === contentFingerprint) return;
    // Retire both old positive and old negative matches synchronously. Debounce
    // rescanning accepted revisions; status/selection-only changes keep coverage.
    contentFingerprint = key;
    if (contentTimer !== null) clearTimeout(contentTimer);
    content.invalidate();
    contentTimer = setTimeout(() => {
      contentTimer = null;
      const demand = contentDemand;
      if (demand) void content.start(demand.query, demand.target);
    }, 120);
  }
  async function scanContent(
    query: string,
    target: string | null,
    force = false,
  ) {
    const normalized = query.trim().toLocaleLowerCase();
    // Cancelling a read projection needs no document-operation admission, even
    // while the editor is detaching for normal close or update.
    if (normalized || target !== null) admitted();
    const key = contentIdentity();
    if (
      !force &&
      contentDemand?.query === normalized &&
      contentDemand.target === target &&
      contentFingerprint === key
    ) {
      return Promise.resolve();
    }
    if (contentTimer !== null) clearTimeout(contentTimer);
    contentTimer = null;
    contentDemand =
      normalized || target !== null ? { query: normalized, target } : null;
    contentFingerprint = key;
    return content.start(normalized, target);
  }
  let inventoryObserver: ReturnType<typeof createInventoryObserver> | null =
    null;
  function synchronizeInventoryObservation() {
    const active =
      listeners.size > 0 &&
      !closing &&
      !closeActive &&
      !closeUncertain &&
      !updateFlight &&
      !updateAdmission &&
      nativeCloseState.phase === 'idle';
    if (!active) {
      inventoryObserver?.stop();
      inventoryObserver = null;
    } else if (!inventoryObserver) {
      inventoryObserver = createInventoryObserver((signal) =>
        workspace.reconcileInventory(signal),
      );
    }
  }
  let externalSurface: {
    canAdopt: (sessionId: string) => boolean;
    prepareHistory?: PrepareExternalHistory;
  } | null = null;
  let externalObserver: ReturnType<typeof createWorkspaceObserver> | null =
    null;
  let observationQueue = Promise.resolve();
  let observationGeneration = 0;
  let observationFailure = false;
  function queueObservation(stop: 'none' | 'drain' | 'cancel'): Promise<void> {
    const generation = ++observationGeneration;
    const job = observationQueue.then(async () => {
      if (stop !== 'none' && externalObserver) {
        const previous = externalObserver;
        externalObserver = null;
        if (stop === 'cancel') await previous.stop();
        else await previous.quiesce();
      }
      if (
        generation !== observationGeneration ||
        externalObserver ||
        !externalSurface ||
        !workspace.observation ||
        productOperations ||
        updateFlight ||
        updateAdmission ||
        closeActive ||
        closing ||
        closeUncertain ||
        observationFailure
      )
        return;
      const surface = externalSurface;
      externalObserver = createWorkspaceObserver(
        {
          controller: workspace.controller,
          observation: workspace.observation,
          state: workspace.state,
          subscribe: workspace.subscribe,
        },
        (id) => externalSurface === surface && surface.canAdopt(id),
        () => {
          observationFailure = true;
          error(
            'External file observation cleanup is uncertain. Document operations remain protected.',
          );
          void protect().catch(() => {});
        },
        (before, source) => {
          if (externalSurface !== surface) return null;
          return surface.prepareHistory
            ? surface.prepareHistory(before, source)
            : () => {};
        },
      );
    });
    observationQueue = job.catch(() => {
      observationFailure = true;
      error(
        'External file observation cleanup is uncertain. Document operations remain protected.',
      );
    });
    return job;
  }
  let hintQueue = Promise.resolve();
  let recoveryQueue = Promise.resolve();
  const copyBatch = (batch: SourceBatch): SourceBatch =>
    Object.freeze({
      expected: Object.freeze({ ...batch.expected }),
      source: batch.source,
    });
  function emit() {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        /* Observers do not own application state. */
      }
    }
  }
  function error(message: string) {
    if (localError === message) return;
    localError = message;
    refresh();
  }
  function updateReservationCurrent(): boolean {
    if (!updateAdmission) return false;
    try {
      updateAdmission.assertCurrent();
      return true;
    } catch {
      return false;
    }
  }
  function dirty(): boolean {
    const current = workspace.state();
    const reservedUpdate = updateReservationCurrent();
    return (
      current.unresolvedCleanup > 0 ||
      current.sessions.some(({ sessionId }) => {
        const state = workspace.controller.state(sessionId);
        return (
          (state.phase !== 'open' &&
            !(reservedUpdate && state.phase === 'closing')) ||
          !!state.externalObservation ||
          state.unapplied ||
          state.retainedFailures.length > 0 ||
          state.autosave.status !== 'saved' ||
          !state.autosave.durable
        );
      })
    );
  }
  function canInstallUpdate(): boolean {
    return (
      !!updatePort &&
      !!updateTicket &&
      updateState.phase === 'available' &&
      !!closeGuard &&
      !updateFlight &&
      !updateAdmission &&
      !closing &&
      !closeActive &&
      !closeUncertain &&
      nativeCloseState.phase === 'idle' &&
      !observationFailure &&
      !hintError &&
      !contextTransportUncertain &&
      !dirty() &&
      !productOperations &&
      !workspace.state().operation &&
      !resolving.size &&
      !pendingRecovery.size &&
      !recoveryFlight
    );
  }
  function protect(): Promise<void> {
    // Boolean hints never authorize close. A negotiated guard protects the OS
    // window independently; legacy/no-guard callers remain permanently protected.
    const state = {
      dirty: dirty(),
      busy:
        observationFailure ||
        !closeGuard ||
        closing ||
        productOperations > 0 ||
        !!workspace.state().operation ||
        resolving.size > 0 ||
        pendingRecovery.size > 0,
    };
    const pending = hintQueue.then(async () => {
      try {
        await setCloseState(state);
        hintError = null;
      } catch (reason) {
        hintError = reason;
        throw reason;
      }
    });
    hintQueue = pending.catch(() => {
      error(
        'Native close protection could not be acknowledged. Activation remains blocked.',
      );
    });
    return pending;
  }
  function recoveryKey(id: string): string | null {
    const state = workspace.controller.state(id);
    if (state.autosave.status === 'saved' && state.autosave.durable)
      return null;
    return `${state.witness.editorRevision}:${state.autosave.persisted.editorRevision}:${state.autosave.diskRevision}:${state.autosave.durable}`;
  }
  async function preserveAttempt(
    input: Parameters<NativeProductServices['preserveAttempt']>[0],
  ) {
    const id = input.sessionId;
    const attempt = {};
    recoveryAttempts.set(id, attempt);
    confirmedRecoveryKeys.delete(id);
    const key = loaded.has(id) ? recoveryKey(id) : null;
    emit();
    try {
      const receipt = await persistAttempt(input);
      if (
        receipt.durable === true &&
        key !== null &&
        loaded.has(id) &&
        recoveryAttempts.get(id) === attempt &&
        recoveryKey(id) === key &&
        workspace.session(id).witness.source === input.batch.source
      ) {
        confirmedRecoveryKeys.set(id, key);
      }
      return receipt;
    } finally {
      // Acknowledgement is operational observation, not structural metadata or
      // a new source/history owner. Structural snapshots keep their identity.
      emit();
    }
  }
  function recoveryAcknowledged(id: string): boolean {
    if (!loaded.has(id)) return false;
    const state = workspace.controller.state(id);
    const key = recoveryKey(id);
    return (
      key !== null &&
      confirmedRecoveryKeys.get(id) === key &&
      !state.externalObservation &&
      !state.unapplied &&
      state.retainedFailures.length === 0
    );
  }
  function observeDocument(id: string) {
    synchronizeContent();
    void protect().catch(() => {});
    const key = recoveryKey(id);
    if (key === null || recoveryKeys.get(id) === key || pendingRecovery.has(id))
      return;
    pendingRecovery.add(id);
    recoveryQueue = recoveryQueue
      .then(async () => {
        const metadata = loaded.get(id);
        if (!metadata) return;
        const currentKey = recoveryKey(id);
        if (currentKey === null || recoveryKeys.get(id) === currentKey) return;
        recoveryKeys.set(id, currentKey);
        const state = workspace.controller.state(id);
        const batch = copyBatch({
          expected: {
            sessionId: id,
            editorRevision: state.autosave.persisted.editorRevision,
            source: state.autosave.persisted.source,
          },
          source: state.autosave.latest.source,
        });
        const acknowledgement = await preserveAttempt(
          Object.freeze({
            sessionId: id,
            logicalPath: metadata.logicalPath,
            batch,
          }),
        );
        if (acknowledgement.durable !== true)
          throw Error('Recovery not durable.');
      })
      .catch(() => {
        error(
          'Automatic recovery could not be confirmed. Accepted and retained text remains owned by its session.',
        );
      })
      .finally(() => {
        pendingRecovery.delete(id);
        if (loaded.has(id)) observeDocument(id);
        // Update readiness depends on this reservation, beyond document autosave state.
        refresh();
      });
  }
  function refresh(notify = true): ProductSnapshot {
    synchronizeContent();
    if (notify) synchronizeInventoryObservation();
    const state = workspace.state();
    const ids = new Set(state.sessions.map((s) => s.sessionId));
    for (const [id, unsubscribe] of subscriptions)
      if (!ids.has(id)) {
        unsubscribe();
        subscriptions.delete(id);
        loaded.delete(id);
        recoveryKeys.delete(id);
        recoveryAttempts.delete(id);
        confirmedRecoveryKeys.delete(id);
      }
    for (const association of state.sessions) {
      if (
        loaded.get(association.sessionId)?.logicalPath !==
        association.logicalPath
      )
        loaded.set(
          association.sessionId,
          Object.freeze({
            sessionId: association.sessionId,
            logicalPath: association.logicalPath,
          }),
        );
      if (!subscriptions.has(association.sessionId))
        subscriptions.set(
          association.sessionId,
          workspace.controller.subscribe(association.sessionId, () =>
            observeDocument(association.sessionId),
          ),
        );
    }
    const value = {
      ...(workspace.supportsVaultContent ? { content: content.state() } : {}),
      ...(recoveryPort ? { recovery: recoveryState } : {}),
      ...(updatePort
        ? {
            updates: Object.freeze({
              ...updateState,
              canInstall: canInstallUpdate(),
            }),
          }
        : {}),
      ...(contextPort
        ? {
            context: {
              warning: contextWarning,
              writable: contextWritable && !contextTransportUncertain,
            },
          }
        : {}),
      pendingCopies: state.pendingCopies,
      pendingMoves: state.pendingMoves,
      recentPaths:
        recentShelf && recentShelf.vaultId === state.vault?.vaultId
          ? recentShelf.paths
          : [],
      vaultScope: state.vault?.vaultId ?? null,
      vaultLabel: state.vault?.displayPath ?? null,
      inventoryStale: state.inventoryStale,
      ...(state.importInspectionRequired
        ? { importInspectionRequired: true as const }
        : {}),
      entries: (state.inventory?.entries ?? []).map((entry) => ({
        ...entry,
        loadedSessionId:
          entry.kind === 'directory'
            ? null
            : (state.sessions.find((s) => s.logicalPath === entry.logicalPath)
                ?.sessionId ?? null),
      })),
      loadedDocuments: [...loaded.values()],
      selectedSessionId: state.selectedSessionId,
      operation: state.operation,
      error: state.error ?? localError,
      unresolvedCleanup: state.unresolvedCleanup,
      ...(state.uncertainConflictCopy
        ? { uncertainConflictCopy: state.uncertainConflictCopy }
        : {}),
      closing,
      closeRequestId: closeActive
        ? capturedCloseRequest
        : nativeCloseState.phase === 'requested'
          ? nativeCloseState.request
          : null,
      closeUncertain,
    };
    const nextFingerprint = JSON.stringify(value);
    if (nextFingerprint !== fingerprint) {
      fingerprint = nextFingerprint;
      cache = Object.freeze({
        ...value,
        entries: Object.freeze(value.entries.map((e) => Object.freeze(e))),
        loadedDocuments: Object.freeze(value.loadedDocuments),
      });
      notificationPending = true;
    }
    if (notify && notificationPending) {
      notificationPending = false;
      emit();
    }
    return cache;
  }
  const exportSource = services.exportSource;
  let exportingSource = false;
  let importingAttachments = false;
  function admitted() {
    if (closing || closeActive)
      throw Error('Aggregate document close is pending.');
    if (updateFlight || updateAdmission)
      throw Error('A desktop update is holding document operations.');
  }
  async function perform<T>(
    action: () => Promise<T>,
    quiesce = false,
  ): Promise<T> {
    admitted();
    productOperations++;
    refresh();
    try {
      if (observationFailure)
        throw Error('External file observation cleanup is uncertain.');
      if (quiesce) await queueObservation('drain');
      await protect();
      return await action();
    } finally {
      productOperations--;
      await queueObservation('none');
      refresh();
      void protect().catch(() => {});
    }
  }
  async function useDiskVersion(
    input: ConflictCopyWitness,
    signal?: AbortSignal,
  ): Promise<void> {
    const observation = workspace.observation;
    const surface = externalSurface;
    const { sessionId: id, diskRevision, vaultLabel } = input;
    const local = { ...input.local };
    const generation = structuralGeneration;
    if (!observation || !surface)
      throw Error('Document observation is unavailable.');
    const scope = observation.scope(id);
    const current = () => {
      signal?.throwIfAborted();
      const session = workspace.controller.state(id);
      const competing = session.externalObservation;
      const selection = workspace.state();
      if (
        structuralGeneration !== generation ||
        externalSurface !== surface ||
        selection.operation ||
        selection.selectedSessionId !== id ||
        selection.vault?.displayPath !== vaultLabel ||
        !scope.isCurrent() ||
        !sameSourceWitness(session.witness, local) ||
        session.unapplied ||
        session.retainedFailures.length ||
        !canAdoptReviewedDisk(session.autosave) ||
        !competing?.observed ||
        competing.issue ||
        competing.observed.diskRevision !== diskRevision ||
        !surface.canAdopt(id)
      )
        throw Error(
          'The reviewed versions or editor changed. Review them again.',
        );
      return {
        competing,
        observed: competing.observed,
        baseline: session.autosave.diskRevision,
      };
    };
    return perform(async () => {
      current();
      const lease = workspace.controller.reserveObservation(id);
      try {
        await lease.settled();
        const { competing, baseline } = current();
        const receipt = await preserveAttempt({
          sessionId: id,
          logicalPath: scope.logicalPath,
          batch: { expected: competing.base, source: local.source },
        });
        if (receipt.durable !== true)
          throw Error(
            'The local draft has no durable recovery acknowledgement.',
          );
        current();
        const result = await observation.read(id, diskRevision).catch(() => ({
          status: 'unavailable' as const,
          reason: 'unreadable' as const,
        }));
        const { observed } = current();
        if (result.status === 'changed') {
          lease.retainExternal(local, baseline, {
            source: result.source,
            diskRevision: result.revision,
          });
          throw Error('The disk version changed. Review the new text.');
        }
        if (result.status === 'unavailable') {
          lease.retainReadFailure(local, baseline, result.reason);
          throw Error('The reviewed disk version could not be verified.');
        }
        const applyHistory = surface.prepareHistory?.(local, observed.source);
        if (applyHistory === null)
          throw Error('The editor history changed. Review the versions again.');
        current();
        lease.adoptReviewed(local, baseline, observed);
        applyHistory?.();
      } finally {
        lease.release();
      }
    }, true);
  }
  function writeContext(input: DesktopContextInput): Promise<void> {
    admitted();
    if (!contextPort || !contextWritable || contextTransportUncertain)
      return Promise.reject(
        Error(contextWarning ?? 'Desktop preferences are unavailable.'),
      );
    const pending = auxiliaryPending.get(input.action);
    if (pending) {
      pending.input = input;
      pending.generation = structuralGeneration;
      return pending.task;
    }
    const previous = auxiliaryLane;
    let resolve!: () => void, reject!: (reason: unknown) => void;
    const promise = new Promise<void>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    const slot = { input, generation: structuralGeneration, task: promise };
    auxiliaryPending.set(input.action, slot);
    auxiliaryWork++;
    const task = perform(async () => {
      await previous;
      auxiliaryPending.delete(input.action);
      admitted();
      if (
        input.action === 'remember' &&
        slot.generation !== structuralGeneration
      )
        return;
      if (contextTransportUncertain)
        throw Error('Desktop preferences completion could not be verified.');
      // At most one queued value per closed action; admission lasts through physical completion.
      try {
        let reply: unknown;
        try {
          reply = await contextPort.write(slot.input);
        } catch (reason) {
          contextTransportUncertain = true;
          contextWarning =
            'Desktop preferences completion could not be verified.';
          throw reason;
        }
        try {
          contextWarning = decodeContextWrite(reply);
        } catch (reason) {
          contextTransportUncertain = true;
          contextWarning = 'Desktop preferences write could not be verified.';
          throw reason;
        }
        if (contextWarning) throw Error(contextWarning);
      } finally {
        refresh();
      }
    });
    void task.then(resolve, reject);
    const finish = () => {
      auxiliaryWork--;
      if (auxiliaryPending.get(input.action) === slot)
        auxiliaryPending.delete(input.action);
    };
    auxiliaryLane = task.then(finish, finish);
    return promise;
  }
  function rememberContext(path: string | null) {
    if (!contextPort) return;
    const current = workspace.state();
    if (!current.vault) return;
    contextHint = {
      displayPath: current.vault.displayPath,
      relativePath: path,
    };
    const input: DesktopContextInput = {
      action: 'remember',
      vaultId: current.vault.vaultId,
      relativePath: path,
    };
    try {
      void writeContext(input).catch(() => {});
    } catch {
      /* Context persistence never owns document selection. */
    }
  }
  function queueRecent(
    shelf: NonNullable<typeof recentShelf>,
    input: DesktopRecentsInput,
  ) {
    if (!accessRecents) return;
    const generation = ++shelf.generation;
    shelf.pending++;
    shelf.lane = shelf.lane.then(async () => {
      try {
        if (shelf !== recentShelf) return;
        const paths = decodeRecentPaths(await accessRecents(input));
        if (shelf === recentShelf && shelf.generation === generation) {
          shelf.paths = paths;
          refresh();
        }
      } catch {
        // A shelf can remain session-only. Source and recovery are independent.
      } finally {
        shelf.pending--;
      }
    });
  }
  async function drainRecentWork(retire = false) {
    const shelf = recentShelf;
    if (!shelf) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let expired = false;
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        expired = true;
        resolve();
      }, 5_000);
    });
    try {
      // Changes made while the outgoing vault is still visible can append
      // to the lane. Close and switch stay available if transport stops.
      while (shelf.pending && !expired) {
        await Promise.race([shelf.lane, deadline]);
      }
    } finally {
      clearTimeout(timer);
      if (retire) shelf.retiring = true;
    }
  }
  function changeRecent(action: 'add' | 'remove', path: string) {
    const shelf = recentShelf;
    if (
      !shelf ||
      shelf.retiring ||
      shelf.vaultId !== workspace.state().vault?.vaultId ||
      !validContextPath(path)
    )
      return;
    if (action === 'remove')
      shelf.paths = Object.freeze(
        shelf.paths.filter((entry) => entry !== path),
      );
    else if (!shelf.paths.includes(path))
      shelf.paths = Object.freeze(
        [...shelf.paths, path].slice(-MAX_RECENT_PATHS),
      );
    queueRecent(shelf, { action, vaultId: shelf.vaultId, relativePath: path });
    refresh();
  }
  function moveRecent(previous: string, destination: string) {
    const shelf = recentShelf;
    if (
      !shelf ||
      shelf.vaultId !== workspace.state().vault?.vaultId ||
      previous === destination ||
      !validContextPath(previous) ||
      !validContextPath(destination)
    )
      return;
    if (shelf.paths.includes(previous))
      shelf.paths = Object.freeze(
        shelf.paths
          .filter((path) => path !== destination)
          .map((path) => (path === previous ? destination : path)),
      );
    queueRecent(shelf, {
      action: 'move',
      vaultId: shelf.vaultId,
      previous,
      destination,
    });
  }
  function adoptRecentMove(
    sessionId: string,
    previous: string,
    destination: string,
  ) {
    const current = workspace.state();
    const moved = current.sessions.find(
      (entry) => entry.sessionId === sessionId,
    );
    if (moved?.logicalPath !== destination) return;
    moveRecent(previous, destination);
    if (current.selectedSessionId === sessionId) rememberContext(destination);
  }
  async function drainAuxiliary() {
    const captured = auxiliaryLane;
    await captured;
    if (contextTransportUncertain)
      throw Error('Desktop preferences completion could not be verified.');
  }
  function updatePhase(
    phase: ProductUpdateState['phase'],
    message: string | null,
  ) {
    updateState = { ...updateState, phase, message };
    synchronizeInventoryObservation();
    refresh();
  }
  async function checkForUpdates() {
    admitted();
    if (updateState.phase === 'checking')
      throw Error('An update check is already running.');
    updateTicket = null;
    updatePhase('checking', 'Checking for updates…');
    try {
      const checked = decodeUpdateCheck(await updatePort!.check());
      updateTicket = checked.ticket;
      updateState = {
        ...updateState,
        installedVersion: checked.installedVersion,
        availableVersion: checked.availableVersion,
      };
      updatePhase(
        checked.phase,
        checked.phase === 'handoffUnavailable'
          ? 'Verified package handoff to the system installer is unavailable.'
          : checked.phase === 'interrupted'
            ? 'A previous system installation is unconfirmed. Check the system installer, then check again. Editing is available.'
            : checked.phase === 'previousInstalled'
              ? 'The previous update finished and this version is running.'
              : checked.phase === 'previousUnchanged'
                ? 'The previous installation ended with the prior package version still installed.'
                : checked.phase === 'disabled'
                  ? 'The signed desktop update channel is not configured in this build.'
                  : checked.phase === 'current'
                    ? 'This version is up to date.'
                    : 'A newer package is available. Its signature and version are verified before installation.',
      );
    } catch {
      updateTicket = null;
      updatePhase('error', 'The update check could not be verified.');
      throw Error('The update check could not be verified.');
    }
  }
  async function prepareUpdate(
    ticket: string,
    detachEditor: () => boolean,
  ): Promise<ProductUpdateOutcome> {
    let dispatched = false;
    try {
      if (
        !closeGuard ||
        closing ||
        closeActive ||
        closeUncertain ||
        nativeCloseState.phase !== 'idle' ||
        observationFailure ||
        dirty() ||
        productOperations ||
        resolving.size ||
        pendingRecovery.size ||
        recoveryFlight ||
        workspace.state().operation ||
        workspace.state().unresolvedCleanup
      )
        throw Error('Pending document work.');
      await queueObservation('drain');
      await drainCloseWork();
      if (
        dirty() ||
        closing ||
        closeActive ||
        closeUncertain ||
        nativeCloseState.phase !== 'idle'
      )
        throw Error('Pending document work.');
      // No await or callback separates actual editor teardown from publication reservation.
      if (!detachEditor()) throw Error('The owning editor has pending input.');
      updateAdmission = workspace.beginAggregateClose();
      updateAdmission.assertCurrent();
      // Logical observer retirement cannot release a native inventory Operation.
      await workspace.quiesceInventory();
      updateAdmission.assertCurrent();
      await protect();
      await drainCloseWork();
      updateAdmission.assertCurrent();
      if (
        closing ||
        closeActive ||
        closeUncertain ||
        nativeCloseState.phase !== 'idle'
      )
        throw Error('Native close is pending.');
      updatePhase(
        'installing',
        'Preparing the update in the system installer…',
      );
      // Readiness awaited native work; revalidate the same detached UI owner
      // after publishing phase changes, immediately before granting privilege.
      if (!detachEditor()) throw Error('The owning editor changed.');
      updateAdmission.assertCurrent();
      dispatched = true;
      const result = decodeUpdateInstall(await updatePort!.install(ticket));
      updateAdmission.assertCurrent();
      if (result === 'cancelled') {
        updateAdmission.abort();
        updateAdmission = null;
        updatePhase(
          'cancelled',
          'Installation cancelled. Check again for a new update offer.',
        );
        return 'editing';
      }
      updatePhase(
        result,
        result === 'installed'
          ? 'Update installed. Close and reopen Programmable Notes.'
          : 'The update result is unconfirmed. Check the system installer before reopening Programmable Notes.',
      );
      return result;
    } catch {
      if (!dispatched) {
        try {
          updateAdmission?.abort();
          updateAdmission = null;
          updatePhase(
            'error',
            'Finish pending edits and file operations before installing an update.',
          );
          return 'editing';
        } catch {
          /* A reservation that cannot be released never authorizes input. */
        }
      }
      updatePhase(
        'unconfirmed',
        'The update result is unconfirmed. Check the system installer before reopening Programmable Notes.',
      );
      return 'unconfirmed';
    }
  }
  function installUpdate(
    detachEditor: () => boolean,
  ): Promise<ProductUpdateOutcome> {
    if (updateFlight) return updateFlight;
    if (updateAdmission)
      return Promise.resolve(
        updateState.phase === 'installed' ? 'installed' : 'unconfirmed',
      );
    if (!canInstallUpdate() || !updateTicket) {
      updateTicket = null;
      updatePhase(
        'error',
        'Finish pending edits and file operations before installing an update.',
      );
      return Promise.resolve('editing');
    }
    const ticket = updateTicket;
    updateTicket = null;
    let settle!: (result: ProductUpdateOutcome) => void;
    const flight = new Promise<ProductUpdateOutcome>((resolve) => {
      settle = resolve;
    });
    updateFlight = flight;
    updatePhase('preparing', 'Preparing the update…');
    void prepareUpdate(ticket, detachEditor).then((result) => {
      updateFlight = null;
      synchronizeInventoryObservation();
      void queueObservation('none').catch(() => {});
      void protect().catch(() => {});
      refresh();
      settle(result);
    });
    return flight;
  }
  function uncertain(reason: unknown): ProductCloseOutcome {
    closing = true;
    closeUncertain = true;
    if (heldAdmission) heldAdmission.markUncertain(reason);
    error(
      'Native close acknowledgement is uncertain. Existing source and identities remain protected.',
    );
    refresh();
    return 'uncertain';
  }
  function validState(state: ProductCloseState): boolean {
    if (!state || typeof state !== 'object') return false;
    if (state.phase === 'idle') return state.request === null;
    if (state.phase === 'requested' || state.phase === 'committing')
      return typeof state.request === 'string' && state.request.length > 0;
    return (
      state.phase === 'uncertain' &&
      (state.request === null ||
        (typeof state.request === 'string' && state.request.length > 0))
    );
  }
  function startObserver() {
    if (!closeGuard || stopCloseObserver) return;
    const generation = ++observerGeneration;
    const current = () =>
      generation === observerGeneration && listeners.size > 0;
    try {
      const stop = closeGuard.observe(
        (state) => {
          if (!current()) return;
          if (!validState(state)) {
            if (commitDispatched)
              uncertain(Error('Malformed close observation.'));
            else
              error(
                'Native close state could not be verified. Window close remains guarded.',
              );
            return;
          }
          if (
            state.phase === 'requested' &&
            state.request === retiredCloseRequest
          )
            return;
          nativeCloseState = Object.freeze({
            phase: state.phase,
            request: state.request,
          });
          if (
            state.phase === 'uncertain' ||
            (state.phase === 'committing' && !commitDispatched)
          )
            uncertain(
              Error(
                'Native close state changed outside the current close request.',
              ),
            );
          else refresh();
        },
        () => {
          if (!current()) return;
          if (commitDispatched)
            uncertain(Error('Native close observation was interrupted.'));
          else
            error(
              'Native close state could not be read. Window close remains guarded.',
            );
        },
      );
      if (current()) stopCloseObserver = stop;
      else stop();
    } catch {
      error(
        'Native close observation could not start. Window close remains guarded.',
      );
    }
  }
  async function drainCloseWork() {
    await drainAuxiliary();
    await drainRecentWork();
    for (;;) {
      const hints = hintQueue,
        recovery = recoveryQueue;
      await recovery;
      await hints;
      if (
        hints === hintQueue &&
        recovery === recoveryQueue &&
        pendingRecovery.size === 0
      )
        break;
    }
    if (hintError) throw Error('Native close protection was not acknowledged.');
    if (
      productOperations ||
      resolving.size ||
      workspace.state().operation ||
      workspace.state().unresolvedCleanup
    )
      throw Error('A document operation is still running.');
  }
  function exactReply(reply: ProductCloseResolution, request: string): boolean {
    return (
      !!reply &&
      reply.request === request &&
      validState(reply.state) &&
      ['cancelled', 'committing', 'refused'].includes(reply.status)
    );
  }
  async function guardedClose(
    detachEditor?: () => boolean,
  ): Promise<ProductCloseOutcome> {
    const request = capturedCloseRequest!;
    const requireRequest = () => {
      if (
        closeUncertain ||
        nativeCloseState.phase !== 'requested' ||
        nativeCloseState.request !== request
      )
        throw Error('Native close request is no longer current.');
    };
    const cancel = async (): Promise<ProductCloseOutcome> => {
      try {
        const reply = await closeGuard!.resolve(request, 'cancel');
        if (
          !exactReply(reply, request) ||
          reply.status !== 'cancelled' ||
          reply.reason !== null ||
          reply.state.phase !== 'idle' ||
          reply.state.request !== null ||
          closeUncertain ||
          nativeCloseState.phase === 'committing' ||
          nativeCloseState.phase === 'uncertain'
        )
          return uncertain(
            Error('Native close cancellation was not confirmed.'),
          );
        // A new OS request may arrive after native cancellation but before its
        // reply. Keep it buffered until this flight has actually completed.
        if (
          nativeCloseState.phase !== 'requested' ||
          nativeCloseState.request === request
        )
          nativeCloseState = reply.state;
        if (heldAdmission !== updateAdmission) heldAdmission?.abort();
        heldAdmission = null;
        retiredCloseRequest = request;
        closing = false;
        return 'editing';
      } catch (reason) {
        return uncertain(reason);
      }
    };
    try {
      requireRequest();
      if (auxiliaryWork || contextTransportUncertain) await drainAuxiliary();
      requireRequest();
      if (
        updateFlight ||
        productOperations ||
        resolving.size ||
        workspace.state().operation ||
        workspace.state().unresolvedCleanup
      )
        throw Error('Finish the current operation before closing.');
      if (observationFailure)
        throw Error('External file observation cleanup is uncertain.');
      if (workspace.observation) await queueObservation('drain');
      requireRequest();
      if (!detachEditor || !detachEditor())
        throw Error('Finish the current edit before closing.');
      heldAdmission = updateAdmission ?? workspace.beginAggregateClose();
      closing = true;
      refresh();
      await protect();
      await heldAdmission.flush();
      await drainCloseWork();
      heldAdmission.assertCurrent();
      requireRequest();
    } catch (reason) {
      error(
        reason instanceof Error
          ? reason.message
          : 'Close refused. Source retained.',
      );
      return cancel();
    }
    try {
      commitDispatched = true;
      const reply = await closeGuard!.resolve(request, 'commit');
      if (!exactReply(reply, request))
        return uncertain(Error('Native close response identity changed.'));
      if (
        reply.status === 'committing' &&
        reply.reason === null &&
        reply.state.phase === 'committing' &&
        reply.state.request === request &&
        !closeUncertain
      ) {
        // A late report is not permission to reopen after a possibly consumed
        // permit. Preserve it and make the final acknowledgement uncertain.
        heldAdmission!.assertCurrent();
        nativeCloseState = reply.state;
        return 'committing';
      }
      if (
        reply.status === 'refused' &&
        typeof reply.reason === 'string' &&
        reply.state.phase !== 'committing' &&
        reply.state.phase !== 'uncertain' &&
        !closeUncertain
      ) {
        commitDispatched = false; // Exact refusal proves this command armed no permit.
        return cancel();
      }
      return uncertain(Error('Native close response could not be verified.'));
    } catch (reason) {
      return uncertain(reason);
    }
  }
  refresh();
  workspace.subscribe(() => {
    refresh();
    void protect().catch(() => {});
  });
  void protect().catch(() => {});
  return {
    snapshot: () => refresh(false),
    ...(workspace.supportsVaultContent
      ? ({
          scanContent,
          continueContent: () => {
            admitted();
            return content.more();
          },
          currentContentHit: (hit) => {
            synchronizeContent();
            return content.currentHit(hit);
          },
          verifyContentHit: (hit, path, accepted) =>
            content.verifyHit(hit, path, accepted),
          locateContentLink: (hit, path, accepted) =>
            content.locate(hit, path, accepted),
        } satisfies Partial<ProductApplication>)
      : {}),
    refreshPendingMoves: workspace.refreshPendingMoves,
    inspectPendingMove: workspace.inspectPendingMove,
    acknowledgePendingMove: workspace.acknowledgePendingMove,
    refreshPendingCopies: workspace.refreshPendingCopies,
    inspectPendingCopy: workspace.inspectPendingCopy,
    acknowledgePendingCopy: workspace.acknowledgePendingCopy,
    ...(workspace.moveDocument && workspace.inspectDocumentMove
      ? {
          ...(workspace.supportsVaultContent
            ? ({
                async reviewMoveReferences(expected, signal) {
                  admitted();
                  const currentNote = () => {
                    if (
                      signal.aborted ||
                      closing ||
                      closeActive ||
                      updateFlight ||
                      updateAdmission
                    )
                      return false;
                    const live = workspace.contentLive(expected.logicalPath);
                    return !!live && sameSourceWitness(live, expected);
                  };
                  if (!currentNote()) return null;
                  const identity = contentIdentity();
                  const [{ indexFileReferences }, current] = await Promise.all([
                    import('../links/referenceIndex'),
                    content.captureReferenceInput(signal),
                  ]);
                  if (
                    !current ||
                    !currentNote() ||
                    contentIdentity() !== identity
                  )
                    return null;
                  return { current, index: indexFileReferences(current) };
                },
              } satisfies Pick<ProductApplication, 'reviewMoveReferences'>)
            : {}),
          async moveDocument(expected: MoveWitness, destinationPath: string) {
            admitted();
            if (observationFailure || resolving.has(expected.sessionId))
              throw Error('Resolve document recovery before moving this note.');
            if (
              externalSurface &&
              !externalSurface.canAdopt(expected.sessionId)
            )
              throw Error(
                'Finish the current editor input before moving this note.',
              );
            const result = await workspace.moveDocument!(
              expected,
              destinationPath,
              async (witness) => {
                await protect();
                await externalObserver?.retireSession(witness.sessionId);
                const acknowledgement = await preserveAttempt(
                  Object.freeze({
                    sessionId: witness.sessionId,
                    logicalPath: witness.logicalPath,
                    batch: copyBatch({
                      expected: witness,
                      source: witness.source,
                    }),
                  }),
                );
                if (acknowledgement.durable !== true)
                  throw Error(
                    'The original source requires a durable recovery acknowledgement before moving.',
                  );
              },
            );
            if (result === 'confirmed')
              adoptRecentMove(
                expected.sessionId,
                expected.logicalPath,
                destinationPath,
              );
            refresh();
            return result;
          },
          async retainAndCloseMove(id: string) {
            admitted();
            await workspace.retainAndCloseMove!(id, async (batch, path) => {
              const receipt = await preserveAttempt(
                Object.freeze({
                  sessionId: id,
                  logicalPath: path,
                  batch: copyBatch(batch),
                }),
              );
              if (receipt.durable !== true)
                throw Error(
                  'Keep each version in Recovery before releasing this note.',
                );
            });
            refresh();
            void protect().catch(() => {});
          },
          async inspectDocumentMove(id: string) {
            admitted();
            const move = workspace.controller.state(id).move;
            const result = await workspace.inspectDocumentMove!(id);
            if (result === 'confirmed' && move)
              adoptRecentMove(id, move.sourcePath, move.destinationPath);
            refresh();
            return result;
          },
        }
      : {}),
    ...(workspace.saveConflictCopy && workspace.inspectConflictCopy
      ? {
          saveConflictCopy(expected, path) {
            const generation = structuralGeneration;
            const witness = { ...expected, local: { ...expected.local } };
            return perform(() => {
              if (generation !== structuralGeneration)
                throw Error('The selected note changed.');
              return workspace.saveConflictCopy!(witness, path);
            });
          },
          inspectConflictCopy: () =>
            perform(() => workspace.inspectConflictCopy!()),
        }
      : {}),
    ...(updatePort ? { checkForUpdates, installUpdate } : {}),
    ...(contextPort
      ? {
          writePreferences: (
            preferences: Parameters<
              NonNullable<ProductApplication['writePreferences']>
            >[0],
          ) =>
            writeContext({
              action: 'preferences',
              display: decodeDesktopDisplay(
                displayFromPreferences(preferences),
              ),
            }),
        }
      : {}),
    recoveryAcknowledged,
    ...(workspace.attachmentScope
      ? {
          async addAttachments(expected: SourceWitness) {
            if (importingAttachments)
              throw Error('An attachment picker is already open.');
            const witness = { ...expected };
            const { sessionId } = witness;
            const scope = workspace.attachmentScope!(sessionId);
            const session = workspace.session(sessionId);
            const requireCurrent = () => {
              admitted();
              const document = workspace.controller.state(sessionId);
              if (
                document.externalObservation ||
                document.autosave.status === 'blocked'
              )
                throw Error(
                  'Resolve the current save before adding attachments.',
                );
              if (
                !scope.isCurrent() ||
                workspace.state().operation ||
                !isMdxSource(document.logicalPath) ||
                document.unapplied ||
                document.retainedFailures.length ||
                !session.isCurrent(witness) ||
                externalSurface?.canAdopt(sessionId) !== true
              )
                throw Error(
                  'The note changed. Add attachments to the current note again.',
                );
            };
            importingAttachments = true;
            try {
              return await perform(async () => {
                requireCurrent();
                const source = await importVaultAttachments(
                  scope.transport,
                  (files) => {
                    const source = appendAttachmentReferences(
                      witness.source,
                      files,
                      workspace.controller.state(sessionId).logicalPath,
                    );
                    if (!session.validate({ expected: witness, source }))
                      throw Error(
                        'The note cannot fit the attachment references.',
                      );
                    return source;
                  },
                  requireCurrent,
                );
                if (source === null) return false;
                requireCurrent();
                session.publish({ expected: witness, source });
                return true;
              });
            } finally {
              importingAttachments = false;
            }
          },
          async readAttachment(
            expected: SourceWitness,
            id: string,
            label: string,
          ) {
            const { sessionId } = expected;
            const scope = workspace.attachmentScope!(sessionId);
            const session = workspace.session(sessionId);
            if (
              !session.isCurrent(expected) ||
              !expected.source.includes(`attachment:${id}`)
            )
              return null;
            const asset = await readVaultAttachment(scope.transport, id, label);
            return scope.isCurrent() &&
              session.witness.source.includes(`attachment:${id}`)
              ? asset
              : null;
          },
          async exportAttachment(
            expected: SourceWitness,
            id: string,
            name: string,
          ) {
            const { sessionId } = expected;
            const scope = workspace.attachmentScope!(sessionId);
            await perform(async () => {
              const session = workspace.session(sessionId);
              if (
                !scope.isCurrent() ||
                !session.isCurrent(expected) ||
                !expected.source.includes(`attachment:${id}`)
              )
                throw Error('The attachment selection changed.');
              const result = await scope.transport.export(id, name);
              if (result === 'cancelled' || result === 'exported') return;
              if (result === 'occupied')
                throw Error(
                  'A file with this name already exists in the destination folder.',
                );
              throw Error('The attachment download could not be confirmed.');
            });
          },
        }
      : {}),
    ...(exportSource
      ? {
          async exportSource(expected: SourceWitness) {
            if (exportingSource)
              throw Error('A source export is already open.');
            const witness = { ...expected };
            const generation = structuralGeneration;
            exportingSource = true;
            try {
              return await perform(async () => {
                const state = workspace.state();
                if (state.selectedSessionId !== witness.sessionId)
                  throw Error('The selected note changed.');
                const document = workspace.controller.state(witness.sessionId);
                if (
                  structuralGeneration !== generation ||
                  closeUncertain ||
                  state.operation ||
                  document.phase !== 'open' ||
                  document.unapplied ||
                  document.retainedFailures.length ||
                  !isMdxSource(document.logicalPath) ||
                  !sameSourceWitness(document.witness, witness)
                )
                  throw Error(
                    'The note changed. Export the current source again.',
                  );
                const name = document.logicalPath.split('/').at(-1)!;
                // A missing or malformed reply cannot establish that the copy was not created.
                const outcome = await exportSource(name, witness.source).catch(
                  () => 'uncertain',
                );
                if (outcome === 'exported' || outcome === 'cancelled')
                  return outcome;
                if (outcome === 'occupied')
                  throw Error(
                    'A file with this name already exists. Choose a different folder.',
                  );
                if (outcome === 'refused')
                  throw Error('Could not create a new copy in that folder.');
                return 'uncertain';
              });
            } finally {
              exportingSource = false;
            }
          },
        }
      : {}),
    ...(workspace.observation
      ? {
          useDiskVersion,
          observeExternal(
            canAdopt: (sessionId: string) => boolean,
            prepareHistory?: PrepareExternalHistory,
          ) {
            const surface = { canAdopt, prepareHistory };
            externalSurface = surface;
            void queueObservation('cancel').catch(() => {});
            return () => {
              if (externalSurface !== surface) return;
              externalSurface = null;
              void queueObservation('cancel').catch(() => {});
            };
          },
        }
      : {}),
    async reconcileExternal() {
      // Metadata remains independent of source-observer readiness and cleanup.
      const inventory = inventoryObserver?.reconcile().catch(() => {});
      await observationQueue;
      if (observationFailure)
        throw Error('External file observation cleanup is uncertain.');
      await Promise.all([inventory, externalObserver?.reconcile()]);
    },
    subscribe(changed) {
      listeners.add(changed);
      if (listeners.size === 1) startObserver();
      synchronizeInventoryObservation();
      return () => {
        listeners.delete(changed);
        synchronizeInventoryObservation();
        if (listeners.size === 0) {
          observerGeneration++;
          const stop = stopCloseObserver;
          stopCloseObserver = null;
          try {
            stop?.();
          } catch {
            /* Retired observers never own source. */
          }
        }
      };
    },
    ...(recoveryPort
      ? {
          async refreshRecovery(signal: AbortSignal) {
            admitted();
            if (recoveryFlight)
              throw Error('A recovery operation is already running.');
            recoveryFlight = true;
            recoveryState = { ...recoveryState, operation: 'list' };
            refresh();
            try {
              await perform(async () => {
                if (signal.aborted)
                  throw Error('Recovery discovery was cancelled.');
                const catalog = await recoveryPort.list();
                if (signal.aborted)
                  throw Error('Recovery discovery was cancelled.');
                recoveryState = { ...recoveryState, ...catalog };
              });
            } finally {
              recoveryFlight = false;
              recoveryState = { ...recoveryState, operation: null };
              refresh();
            }
          },
          async restoreRecoveryCopy(
            file: string,
            path: string,
            signal: AbortSignal,
          ) {
            admitted();
            if (recoveryFlight)
              throw Error('A recovery operation is already running.');
            if (
              recoveryState.attempt?.uncertain ||
              workspace.state().unresolvedCleanup
            )
              throw Error(
                'Recovery creation outcome is unresolved. Do not retry automatically.',
              );
            const version = recoveryState.versions.find(
              (entry) => entry.file === file,
            );
            const initial = workspace.state();
            const generation = structuralGeneration;
            const vaultId = initial.vault?.vaultId;
            const selected = initial.selectedSessionId;
            if (!version || !vaultId)
              throw Error(
                'Choose a vault and a retained recovery version first.',
              );
            const current = () => {
              const state = workspace.state();
              if (
                signal.aborted ||
                generation !== structuralGeneration ||
                state.vault?.vaultId !== vaultId ||
                state.selectedSessionId !== selected ||
                state.unresolvedCleanup ||
                closing ||
                closeActive
              )
                throw Error(
                  'Recovery creation was cancelled or its destination changed.',
                );
            };
            current();
            recoveryFlight = true;
            recoveryState = {
              ...recoveryState,
              operation: 'read',
              attempt: null,
            };
            refresh();
            try {
              await perform(async () => {
                current();
                const source = await recoveryPort.read(version);
                current();
                if (
                  typeof source !== 'string' ||
                  new TextEncoder().encode(source).length !==
                    version.metadata.sourceBytes ||
                  version.metadata.sourceBytes > 500_000
                )
                  throw Error(
                    'Recovery source does not match the selected version.',
                  );
                recoveryState = {
                  ...recoveryState,
                  operation: 'create',
                  attempt: Object.freeze({
                    version,
                    path,
                    source,
                    uncertain: false,
                  }),
                };
                refresh();
                // Last synchronous check before the existing exclusive file authority.
                current();
                try {
                  await workspace.create(path, source);
                } catch (reason) {
                  recoveryState = {
                    ...recoveryState,
                    attempt: Object.freeze({
                      version,
                      path,
                      source,
                      uncertain: workspace.state().unresolvedCleanup > 0,
                    }),
                  };
                  throw reason;
                }
                recoveryState = { ...recoveryState, attempt: null };
              });
            } finally {
              recoveryFlight = false;
              recoveryState = { ...recoveryState, operation: null };
              refresh();
            }
          },
        }
      : {}),
    documents: {
      state: (id) => workspace.controller.state(id),
      subscribe: (id, changed) => workspace.controller.subscribe(id, changed),
      setUnapplied: (id, pending) =>
        workspace.controller.setUnapplied(id, pending),
    },
    session: (id) => workspace.session(id),
    loadedDocument(id) {
      refresh(false);
      const metadata = loaded.get(id);
      if (!metadata) throw Error('Document session is not loaded.');
      return metadata;
    },
    chooseVault: async (restore = false) => {
      admitted();
      if (choosingVault) throw Error('A vault choice is already in progress.');
      choosingVault = true;
      const outgoingShelf = recentShelf;
      const generation = ++structuralGeneration;
      const hint = contextHint;
      const previousPath = (displayPath: string) =>
        hint?.displayPath === displayPath ? hint.relativePath : null;
      const choice: {
        value?: NonNullable<Awaited<ReturnType<typeof workspace.choose>>>;
      } = {};
      try {
        if (outgoingShelf?.pending) {
          await drainRecentWork(true);
          if (generation !== structuralGeneration) return;
        } else if (outgoingShelf) {
          outgoingShelf.retiring = true;
        }
        await perform(async () => {
          choice.value = await workspace.choose(
            restore,
            (displayPath, vaultId) => {
              const shelf = {
                vaultId,
                generation: 0,
                paths: [],
                lane: Promise.resolve(),
                pending: 0,
                retiring: false,
              };
              recentShelf = shelf;
              queueRecent(shelf, { action: 'read', vaultId });
              if (!restore) rememberContext(previousPath(displayPath));
            },
          );
        }, true);
      } finally {
        if (outgoingShelf) outgoingShelf.retiring = false;
        choosingVault = false;
      }
      if (!choice.value) return;
      const selected = choice.value;
      const path = restore
        ? selected.startupPath
        : previousPath(selected.displayPath);
      let consumed = false;
      return {
        restorePath() {
          if (consumed) return null;
          consumed = true;
          const state = workspace.state();
          if (
            generation !== structuralGeneration ||
            !selected.current() ||
            state.inventoryStale ||
            state.selectedSessionId !== null ||
            !path ||
            !state.inventory?.entries.some(
              (entry) => entry.kind === 'file' && entry.logicalPath === path,
            )
          )
            return null;
          return path;
        },
      };
    },
    refreshInventory: () => perform(() => workspace.refreshInventory()),
    ...(workspace.importSources
      ? {
          importSources: (kind?: 'folder') =>
            perform(() => workspace.importSources!(kind)),
        }
      : {}),
    open: (path, stillCurrent, recordRecent = true) => {
      structuralGeneration++;
      return perform(async () => {
        const session = await workspace.open(path, stillCurrent);
        if (
          workspace.state().selectedSessionId === session &&
          stillCurrent?.() !== false
        ) {
          rememberContext(path);
          if (recordRecent) changeRecent('add', path);
        }
      });
    },
    removeRecent(path) {
      admitted();
      changeRecent('remove', path);
    },
    ...(workspace.createDirectory
      ? {
          createDirectory: (path: string) =>
            perform(() => workspace.createDirectory!(path)),
        }
      : {}),
    create: (path, source) => {
      structuralGeneration++;
      return perform(async () => {
        await workspace.create(path, source);
        rememberContext(path);
        changeRecent('add', path);
      });
    },
    select(id) {
      structuralGeneration++;
      admitted();
      workspace.select(id);
      const path = workspace
        .state()
        .sessions.find((entry) => entry.sessionId === id)?.logicalPath;
      rememberContext(path ?? null);
      if (path) changeRecent('add', path);
      refresh();
    },
    retrySave: (id) =>
      perform(async () => {
        recoveryKeys.delete(id);
        await workspace.controller.retrySave(id);
      }),
    async retainAttempt(id, input) {
      // Reports remain admissible while aggregate publication is gated. They
      // invalidate close admission rather than being dropped to keep it clean.
      const batch = copyBatch(input);
      const state = workspace.controller.state(id);
      if (batch.expected.sessionId !== id)
        throw Error('Retained attempt belongs to another session.');
      const metadata = loaded.get(id);
      if (!metadata) throw Error('Document session is not loaded.');
      if (
        !state.retainedFailures.some(
          (f) =>
            sameSourceWitness(f.expected, batch.expected) &&
            f.source === batch.source,
        )
      )
        workspace.session(id).retainFailure(batch);
      const acknowledgement = await preserveAttempt(
        Object.freeze({
          sessionId: id,
          logicalPath: metadata.logicalPath,
          batch,
        }),
      );
      if (acknowledgement.durable !== true)
        throw Error(
          'The retained attempt has no durable recovery acknowledgement.',
        );
      void protect().catch(() => {});
    },
    async resolveAttempt(id, input, action) {
      admitted();
      if (action !== 'keep' && action !== 'discard')
        throw Error('Unknown retained-attempt resolution.');
      if (resolving.has(id))
        throw Error('A retained-attempt resolution is already running.');
      const batch = copyBatch(input);
      if (
        !workspace.controller
          .state(id)
          .retainedFailures.some(
            (f) =>
              sameSourceWitness(f.expected, batch.expected) &&
              f.source === batch.source,
          )
      )
        throw Error('The exact retained attempt is no longer available.');
      const metadata = loaded.get(id);
      if (!metadata) throw Error('Document session is not loaded.');
      resolving.add(id);
      try {
        if (action === 'keep') {
          const receipt = await preserveAttempt(
            Object.freeze({
              sessionId: id,
              logicalPath: metadata.logicalPath,
              batch,
            }),
          );
          if (receipt.durable !== true)
            throw Error(
              'The retained attempt has no durable recovery acknowledgement.',
            );
        }
        workspace.controller.resolveRetained(id, batch);
      } finally {
        resolving.delete(id);
        void protect().catch(() => {});
      }
    },
    closeDocument: (id) => {
      structuralGeneration++;
      return perform(async () => {
        await workspace.close(id);
        rememberContext(
          workspace
            .state()
            .sessions.find(
              (entry) =>
                entry.sessionId === workspace.state().selectedSessionId,
            )?.logicalPath ?? null,
        );
      }, true);
    },
    prepareClose(detachEditor) {
      structuralGeneration++;
      if (closeUncertain) return Promise.resolve('uncertain');
      if (closeFlight) return closeFlight;
      if (closeGuard) {
        if (closing || closeUncertain) return Promise.resolve('uncertain');
        if (nativeCloseState.phase !== 'requested' || !nativeCloseState.request)
          return Promise.resolve('editing');
        closeActive = true;
        synchronizeInventoryObservation();
        capturedCloseRequest = nativeCloseState.request;
        // Reserve the promise before calling trusted synchronous editor code:
        // disposal notifications may reenter application observers in this task.
        let settle!: (outcome: ProductCloseOutcome) => void;
        const flight = new Promise<ProductCloseOutcome>((resolve) => {
          settle = resolve;
        });
        closeFlight = flight;
        void guardedClose(detachEditor).then(
          (outcome) => {
            if (!closing && !closeUncertain) {
              closeActive = false;
              capturedCloseRequest = null;
              closeFlight = null;
              void queueObservation('none').catch(() => {});
            }
            settle(outcome);
            refresh();
          },
          (reason: unknown) => {
            settle(uncertain(reason));
          },
        );
        return flight;
      }
      return (async (): Promise<ProductCloseOutcome> => {
        admitted();
        if (auxiliaryWork || contextTransportUncertain) await drainAuxiliary();
        if (observationFailure)
          throw Error('External file observation cleanup is uncertain.');
        if (workspace.observation) await queueObservation('drain');
        const admission = workspace.beginAggregateClose();
        closing = true;
        refresh();
        try {
          await protect();
          await admission.flush();
          admission.assertCurrent();
          // No native release was requested: the existing async boolean command
          // lacks the generation-bound final acknowledgement required by this gate.
          throw Error(
            'Safe aggregate native close acknowledgement is unavailable. Native entry activation remains blocked.',
          );
        } catch (reason) {
          admission.abort();
          closing = false;
          error(
            reason instanceof Error
              ? reason.message
              : 'Aggregate close refused. Source retained.',
          );
          throw reason;
        } finally {
          void queueObservation('none').catch(() => {});
          void protect().catch(() => {});
        }
      })();
    },
  };
}

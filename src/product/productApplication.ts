import type {
  InspectedCopy,
  PendingCopyInventory,
} from '../documents/conflictCopyRecovery';
import type { MoveWitness, MoveStatus } from '../documents/vaultMove';
import type {
  FileReferenceIndex,
  ReferenceIndexInput,
} from '../links/referenceIndex';
import type {
  InspectedMove,
  PendingMoveInventory,
} from '../documents/moveRecovery';
import type {
  ConflictCopyResult,
  ConflictCopyWitness,
} from '../documents/conflictCopy';
export type {
  ConflictCopyResult,
  ConflictCopyWitness,
} from '../documents/conflictCopy';
import type {
  DesktopContextRead,
  DesktopContextInput,
  DesktopRecentsInput,
} from '../documents/context';
import type { VaultImportOutcome } from '../documents/vaultImport';
import type { ProductPreferences } from './productPreferences';
import type { RecoverySnapshot, RecoveryCatalog } from '../documents/recovery';
import type { DocumentSessions } from '../application/documentSessions';
import type {
  VaultContentState,
  VaultSearchHit,
  VaultBacklinkHit,
} from '../application/vaultContent';
import type { SourceWitness } from '../editor/sourceWitness';
import type { StoredAsset } from '../assets/catalog';
import type {
  SourceBatch,
  SourceSession,
  PrepareExternalHistory,
} from '../editor/sourceWitness';

export type ProductNavigationEntry =
  import('../documents/inventoryProtocol').NativeInventoryEntry & {
    readonly loadedSessionId: string | null;
  };
export interface LoadedProductDocument {
  readonly sessionId: string;
  readonly logicalPath: string;
}
export interface ProductCloseState {
  readonly phase: 'idle' | 'requested' | 'committing' | 'uncertain';
  readonly request: string | null;
}
export interface ProductCloseResolution {
  readonly status: 'cancelled' | 'committing' | 'refused';
  readonly request: string;
  readonly reason: string | null;
  readonly state: ProductCloseState;
}
/** Fixed native-close lifecycle, privately bound to the negotiated epoch. */
export interface ProductCloseGuard {
  observe(
    changed: (state: ProductCloseState) => void,
    onError: (reason: unknown) => void,
  ): () => void;
  resolve(
    request: string,
    action: 'cancel' | 'commit',
  ): Promise<ProductCloseResolution>;
}
export type SourceExportOutcome = 'exported' | 'cancelled' | 'uncertain';
export type ProductCloseOutcome = 'editing' | 'committing' | 'uncertain';
export interface RecoveryCopyAttempt {
  readonly version: RecoverySnapshot;
  readonly path: string;
  readonly source: string;
  readonly uncertain: boolean;
}
export interface ProductRecoveryState extends RecoveryCatalog {
  readonly operation: 'list' | 'read' | 'create' | null;
  readonly attempt: RecoveryCopyAttempt | null;
}
export type ProductUpdatePhase =
  | 'idle'
  | 'checking'
  | 'handoffUnavailable'
  | 'previousInstalled'
  | 'previousUnchanged'
  | 'interrupted'
  | 'disabled'
  | 'current'
  | 'available'
  | 'preparing'
  | 'installing'
  | 'cancelled'
  | 'installed'
  | 'unconfirmed'
  | 'error';
export interface ProductUpdateState {
  readonly phase: ProductUpdatePhase;
  readonly installedVersion: string | null;
  readonly availableVersion: string | null;
  readonly message: string | null;
  /** Presentation hint only; detachment and the coordinator reservation authorize installation. */
  readonly canInstall: boolean;
}
export type ProductUpdateOutcome = 'editing' | 'installed' | 'unconfirmed';
export interface ProductSnapshot {
  readonly content?: VaultContentState;
  readonly recentPaths?: readonly string[];
  readonly importInspectionRequired?: true;
  readonly pendingMoves?: PendingMoveInventory;
  readonly pendingCopies?: PendingCopyInventory;
  readonly uncertainConflictCopy?: { sessionId: string; path: string };
  readonly context?: {
    readonly warning: string | null;
    readonly writable: boolean;
  };
  readonly updates?: ProductUpdateState;
  readonly recovery?: ProductRecoveryState;
  /** Current authorization identity for chrome state, never document authority. */
  readonly vaultScope?: string | null;
  readonly vaultLabel: string | null;
  /** Navigation metadata only; never a source/save failure or filesystem grant. */
  readonly inventoryStale?: boolean;
  readonly entries: readonly ProductNavigationEntry[];
  readonly loadedDocuments: readonly LoadedProductDocument[];
  readonly selectedSessionId: string | null;
  readonly operation:
    | 'choose'
    | 'index'
    | 'open'
    | 'create'
    | 'createDirectory'
    | 'import'
    | 'close'
    | null;
  readonly error: string | null;
  readonly unresolvedCleanup: number;
  readonly closing: boolean;
  readonly closeRequestId: string | null;
  readonly closeUncertain: boolean;
}
export interface MoveReferenceReview {
  readonly current: ReferenceIndexInput;
  readonly index: FileReferenceIndex;
}
export interface ProductApplication {
  /** Editor-owned, bounded read-only projections; never an authored-code port. */
  scanContent?(
    query: string,
    targetPath: string | null,
    refresh?: boolean,
  ): Promise<void>;
  continueContent?(): Promise<void>;
  currentContentHit?(hit: VaultSearchHit): boolean;
  verifyContentHit?(
    hit: VaultSearchHit,
    path: string,
    accepted: SourceWitness,
  ): Promise<boolean>;
  locateContentLink?(
    hit: VaultBacklinkHit,
    path: string,
    accepted: SourceWitness,
  ): Promise<{ from: number; to: number } | null>;
  moveDocument?(
    expected: MoveWitness,
    destination: string,
  ): Promise<MoveStatus>;
  reviewMoveReferences?(
    expected: MoveWitness,
    signal: AbortSignal,
  ): Promise<MoveReferenceReview | null>;
  inspectDocumentMove?(sessionId: string): Promise<MoveStatus>;
  retainAndCloseMove?(sessionId: string): Promise<void>;
  refreshPendingMoves?(): Promise<void>;
  inspectPendingMove?(
    generation: number,
    operationId: string,
  ): Promise<InspectedMove>;
  acknowledgePendingMove?(
    generation: number,
    entry: InspectedMove,
  ): Promise<void>;
  refreshPendingCopies?(): Promise<void>;
  inspectPendingCopy?(
    generation: number,
    attemptId: string,
  ): Promise<InspectedCopy>;
  acknowledgePendingCopy?(
    generation: number,
    entry: InspectedCopy,
  ): Promise<void>;
  exportSource?(expected: SourceWitness): Promise<SourceExportOutcome>;
  useDiskVersion?(
    expected: ConflictCopyWitness,
    signal?: AbortSignal,
  ): Promise<void>;
  saveConflictCopy?(
    expected: ConflictCopyWitness,
    path: string,
  ): Promise<ConflictCopyResult>;
  inspectConflictCopy?(): Promise<ConflictCopyResult>;
  /** Explicit read-only check; no automatic network request on startup or Settings open. */
  checkForUpdates?(): Promise<void>;
  /** Synchronously detach the actual clean editor; repeat calls must revalidate that same owner. */
  installUpdate?(detachEditor: () => boolean): Promise<ProductUpdateOutcome>;
  /** Trusted editor lifecycle only; authored documents never receive these ports. */
  observeExternal?(
    canAdopt: (sessionId: string) => boolean,
    prepareHistory?: PrepareExternalHistory,
  ): () => void;
  reconcileExternal?(): Promise<void>;
  /** A completed durable/readback receipt for the current accepted source only. */
  recoveryAcknowledged?(sessionId: string): boolean;
  refreshRecovery?(signal: AbortSignal): Promise<void>;
  restoreRecoveryCopy?(
    file: string,
    path: string,
    signal: AbortSignal,
  ): Promise<void>;
  snapshot(): ProductSnapshot;
  subscribe(changed: () => void): () => void;
  readonly documents: Pick<
    DocumentSessions,
    'state' | 'subscribe' | 'setUnapplied'
  >;
  session(sessionId: string): SourceSession;
  loadedDocument(sessionId: string): LoadedProductDocument;
  chooseVault(
    restore?: boolean,
  ): Promise<void | { restorePath(): string | null }>;
  writePreferences?(preferences: ProductPreferences): Promise<void>;
  refreshInventory(): Promise<void>;
  importSources?(kind?: 'folder'): Promise<VaultImportOutcome>;
  addAttachments?(expected: SourceWitness): Promise<boolean>;
  readAttachment?(
    expected: SourceWitness,
    id: string,
    label: string,
  ): Promise<StoredAsset | null>;
  exportAttachment?(
    expected: SourceWitness,
    id: string,
    name: string,
  ): Promise<void>;
  open(
    logicalPath: string,
    stillCurrent?: () => boolean,
    recordRecent?: boolean,
  ): Promise<void>;
  removeRecent?(path: string): void;
  create(logicalPath: string, initialSource: string): Promise<void>;
  /** Optional scoped platform capability; no filesystem fallback. */
  createDirectory?(
    path: string,
  ): Promise<import('../documents/native').DirectoryCreationResult>;
  select(sessionId: string): void;
  retrySave(sessionId: string): Promise<void>;
  retainAttempt(sessionId: string, batch: SourceBatch): Promise<void>;
  resolveAttempt(
    sessionId: string,
    batch: SourceBatch,
    action: 'keep' | 'discard',
  ): Promise<void>;
  closeDocument(sessionId: string): Promise<void>;
  prepareClose(detachEditor?: () => boolean): Promise<ProductCloseOutcome>;
}
/** Privileged host ports; never passed to authored document code. */
export interface NativeProductServices {
  recents?(input: DesktopRecentsInput): Promise<unknown>;
  readonly context?: {
    readonly initial: DesktopContextRead;
    readonly transportUncertain?: boolean;
    write(input: DesktopContextInput): Promise<unknown>;
  };
  readonly updates?: {
    check(): Promise<unknown>;
    install(id: string): Promise<unknown>;
  };
  readonly recovery?: {
    list(): Promise<RecoveryCatalog>;
    read(version: RecoverySnapshot): Promise<string>;
  };
  exportSource?(name: string, source: string): Promise<unknown>;
  readonly closeGuard?: ProductCloseGuard;
  setCloseState(state: { dirty: boolean; busy: boolean }): Promise<void>;
  preserveAttempt(input: {
    sessionId: string;
    logicalPath: string;
    batch: SourceBatch;
  }): Promise<{ durable: boolean }>;
}

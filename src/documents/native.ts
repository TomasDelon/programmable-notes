import { DocumentWriteConflict } from '../application/autosave';
import type { MoveRecoveryInput } from './moveRecovery';
import type { VaultContentRequest } from './vaultContent';
import type { VaultMoveRequest } from './vaultMove';
import type { CopyRecoveryInput } from './conflictCopyRecovery';
import type { ConflictCopyRequest } from './conflictCopy';
import type { DesktopContextInput, DesktopRecentsInput } from './context';
import type {
  NativeInventoryEntry,
  NativeVaultInventoryInput,
  NativeVaultInventoryReply,
} from './inventoryProtocol';
import { invoke } from '@tauri-apps/api/core';
import type {
  SnapshotInput,
  RecoveryInventory,
  SnapshotWritten,
  RecoverySnapshot,
} from './recovery';
import type { NativeDocument } from './workspace';
import type { NativeSourceObservation } from './nativeObservation';
import type {
  AttachmentAction,
  AttachmentBytesRequest,
  VaultAttachmentNote,
} from './vaultAttachments';
function matchesSaveConflict(value: unknown, id: string, revision: string) {
  if (
    !value ||
    typeof value !== 'object' ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
    Reflect.ownKeys(value).length !== 3
  )
    return false;
  return (
    Object.getOwnPropertyDescriptor(value, 'code')?.value ===
      'external-change' &&
    Object.getOwnPropertyDescriptor(value, 'id')?.value === id &&
    Object.getOwnPropertyDescriptor(value, 'revision')?.value === revision
  );
}
export interface NativeVaultInfo {
  vaultId: string;
  /** Display label only; the root may have moved since OS authorization. */
  displayPath: string;
  restorePath?: string;
}
export interface NativeVaultInventory {
  vaultId: string;
  entries: NativeInventoryEntry[];
}
export type {
  NativeVaultInventoryInput,
  NativeVaultInventoryReply,
} from './inventoryProtocol';
export interface NativeVaultDocuments {
  status: 'acquired';
  vaultId: string;
  documents: NativeDocument[];
}
export interface NativeVaultCreated {
  status: 'acquired';
  vaultId: string;
  document: NativeDocument;
}
export type NativeVaultRefusalCode = 'rejected' | 'io' | 'conflict';
export interface NativeVaultOpenRefused {
  status: 'refused';
  vaultId: string;
  paths: string[];
  code: NativeVaultRefusalCode;
}
export interface NativeVaultCreateRefused {
  status: 'refused';
  vaultId: string;
  path: string;
  code: NativeVaultRefusalCode;
}
export type NativeVaultOpenOutcome =
  NativeVaultDocuments | NativeVaultOpenRefused;
export type NativeVaultCreateOutcome =
  NativeVaultCreated | NativeVaultCreateRefused;
export interface NativeDirectoryInput {
  vaultId: string;
  operationId: string;
  path: string;
}
export type NativeDirectoryOutcome =
  | {
      status: 'created';
      vaultId: string;
      operationId: string;
      directory: { logicalPath: string; durabilityWarning: boolean };
    }
  | {
      status: 'refused';
      vaultId: string;
      operationId: string;
      path: string;
      code: NativeVaultRefusalCode;
    }
  | { status: 'uncertain'; vaultId: string; operationId: string; path: string };
export interface DirectoryCreationResult {
  logicalPath: string;
  durabilityWarning: boolean;
  /** True only after a complete current native inventory observes the directory. */
  observed: boolean;
}
export const nativeDocuments = {
  readVaultSources: (input: VaultContentRequest) =>
    invoke<unknown>('read_vault_sources', { input }),
  moveRecovery: (input: MoveRecoveryInput) =>
    invoke<unknown>('move_vault_file', { input }),
  moveVaultFile: (input: VaultMoveRequest) =>
    invoke<unknown>('move_vault_file', { input }),
  recentDocuments: (input: DesktopRecentsInput) =>
    invoke<unknown>('desktop_recents', { input }),
  contextRead: () => invoke<unknown>('desktop_context_read'),
  contextWrite: (input: DesktopContextInput) =>
    invoke<unknown>('desktop_context_write', { input }),
  createVaultDirectory: (input: NativeDirectoryInput) =>
    invoke<NativeDirectoryOutcome>('create_vault_directory', { input }),
  chooseVault: () => invoke<NativeVaultInfo | null>('choose_vault'),
  restoreLastVault: () =>
    invoke<NativeVaultInfo | null>('choose_vault', { restore: true }),
  importVaultSources: (vaultId: string, kind?: 'folder') =>
    invoke<unknown>('import_vault_sources', {
      input: { vaultId, ...(kind ? { kind } : {}) },
    }),
  chooseAttachments: (note: VaultAttachmentNote) =>
    invoke<unknown>('choose_attachments', { note }),
  attachmentBytes: (note: VaultAttachmentNote, input: AttachmentBytesRequest) =>
    invoke<unknown>('attachment_bytes', { note, input }),
  finishAttachments: (note: VaultAttachmentNote, input: AttachmentAction) =>
    invoke<unknown>('finish_attachments', { note, input }),
  exportAttachment: (note: VaultAttachmentNote, id: string, name: string) =>
    invoke<unknown>('export_attachment', { note, input: { id, name } }),
  vaultInventory: (input: NativeVaultInventoryInput) =>
    invoke<NativeVaultInventoryReply>('vault_inventory', { input }),
  openVaultSources: (vaultId: string, paths: string[]) =>
    invoke<NativeVaultOpenOutcome>('open_vault_sources', { vaultId, paths }),
  conflictCopyRecovery: (input: CopyRecoveryInput) =>
    invoke<unknown>('recovery_draft', {
      action: 'conflict-copy-recovery',
      input,
    }),
  conflictCopy: (input: ConflictCopyRequest) =>
    invoke<unknown>('create_vault_source', { ...input }),
  createVaultSource: (vaultId: string, path: string, source: string) =>
    invoke<NativeVaultCreateOutcome>('create_vault_source', {
      vaultId,
      path,
      source,
    }),
  snapshots: () =>
    invoke<RecoveryInventory>('recovery_draft', { action: 'list' }),
  snapshot: (input: SnapshotInput) =>
    invoke<SnapshotWritten>('recovery_draft', { action: 'append', input }),
  restoreSnapshot: (file: string) =>
    invoke<{ name: string; source: string }>('recovery_draft', {
      action: 'restore-version',
      file,
    }),
  deleteSnapshot: (file: string) =>
    invoke<void>('recovery_draft', { action: 'delete-version', file }),
  migrateRecovery: () =>
    invoke<RecoverySnapshot | null>('recovery_draft', { action: 'migrate' }),
  draft: (action: 'keep' | 'restore' | 'delete', source?: string) =>
    invoke<string | null>('recovery_draft', { action, source }),
  open: () => invoke<NativeDocument[]>('open_documents'),
  openFolder: () => invoke<NativeDocument[]>('open_notes_folder'),
  save: (id: string, revision: string, source: string) =>
    invoke<{ revision: string; durable: boolean }>('save_document', {
      id,
      revision,
      source,
    }).catch((error: unknown) => {
      if (matchesSaveConflict(error, id, revision))
        throw new DocumentWriteConflict();
      throw error;
    }),
  exportSource: (name: string, source: string) =>
    invoke<unknown>('export_note_source', { name, source }),
  saveAs: (name: string, source: string) =>
    invoke<NativeDocument | null>('save_document_as', { name, source }),
  reopen: (id: string, revision: string) =>
    invoke<NativeDocument>('reopen_document', { id, revision }),
  observe: (id: string, revision: string) =>
    invoke<NativeSourceObservation>('observe_document', { id, revision }),
  watch: (id: string, revision: string) =>
    invoke<string>('watch_document', { id, revision }),
  pollWatch: (id: string, watchId: string) =>
    invoke<boolean>('poll_document_watch', { id, watchId }),
  unwatch: (id: string, watchId: string) =>
    invoke<void>('unwatch_document', { id, watchId }),
  close: (id: string) => invoke<void>('close_document', { id }),
  confirmDiscard: () => invoke<boolean>('confirm_discard'),
  dirty: (dirty: boolean, busy: boolean) =>
    invoke<void>('set_documents_dirty', { dirty, busy }),
};

export type NativeInventoryEntry =
  | { kind: 'file'; logicalPath: string; bytes: number }
  | { kind: 'directory'; logicalPath: string };
export type NativeVaultInventoryInput =
  | { action: 'start'; vaultId: string }
  | { action: 'continue'; vaultId: string; sweepId: string; cursor: string }
  | { action: 'retire'; vaultId: string; sweepId: string };
export type NativeVaultInventoryReply =
  | {
      status: 'page';
      vaultId: string;
      sweepId: string;
      sequence: number;
      entries: NativeInventoryEntry[];
      nextCursor: string | null;
    }
  | { status: 'unstable' | 'retired'; vaultId: string; sweepId: string };
export const MAX_INVENTORY_PAGES = 370;

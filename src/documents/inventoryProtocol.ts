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
      entries: { logicalPath: string; bytes: number }[];
      nextCursor: string | null;
    }
  | { status: 'unstable' | 'retired'; vaultId: string; sweepId: string };
export const MAX_INVENTORY_PAGES = 370;

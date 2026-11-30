export type CopyRecoveryInput =
  | { action: 'list'; vaultId: string }
  | { action: 'inspect' | 'acknowledge'; vaultId: string; attemptId: string }
  | { action: 'ack-live'; vaultId: string; operationId: number };

export interface PendingCopy {
  readonly attemptId: string;
  readonly path: string;
}

export interface InspectedCopy extends PendingCopy {
  readonly contents:
    | 'match'
    | 'different'
    | 'absent'
    | 'unavailable'
    | 'refused'
    | 'not-dispatched';
  readonly source: string;
}

export interface PendingCopyInventory {
  readonly generation: number;
  readonly entries: readonly PendingCopy[];
  readonly status: 'ready' | 'loading' | 'unavailable';
}

export type CopyRecoveryPort = (input: CopyRecoveryInput) => Promise<unknown>;

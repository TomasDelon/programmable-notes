import type { MoveStatus } from './vaultMove';
export type MovePlacement =
  'matches' | 'absent' | 'different' | 'parentChanged' | 'unavailable';
export interface PendingMove {
  readonly operationId: string;
  readonly sourcePath: string;
  readonly destinationPath: string;
  readonly status: MoveStatus;
  readonly source: MovePlacement;
  readonly destination: MovePlacement;
}
export interface InspectedMove extends PendingMove {
  readonly observationId: string;
}
export interface PendingMoveInventory {
  readonly generation: number;
  readonly status: 'loading' | 'ready' | 'unavailable';
  readonly entries: readonly PendingMove[];
}
export type MoveRecoveryInput =
  | { action: 'list'; vaultId: string }
  | { action: 'inspect-pending'; vaultId: string; operationId: string }
  | {
      action: 'acknowledge-pending';
      vaultId: string;
      operationId: string;
      observationId: string;
    };
export type MoveRecoveryPort = (input: MoveRecoveryInput) => Promise<unknown>;

export function canAcknowledgeMove(entry: PendingMove) {
  return (
    (entry.source === 'matches' && entry.destination === 'absent') ||
    (entry.source === 'absent' && entry.destination === 'matches')
  );
}

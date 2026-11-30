import { useState } from 'react';
import {
  canAcknowledgeMove,
  type InspectedMove,
  type MovePlacement,
  type PendingMoveInventory,
} from '../documents/moveRecovery';
import type { ProductApplication } from './productApplication';

const placement: Record<MovePlacement, string> = {
  matches: 'matches the recorded contents and metadata',
  absent: 'is absent',
  different: 'contains a different file',
  parentChanged: 'has a changed parent folder',
  unavailable: 'could not be inspected',
};
export function PendingFileMoves({
  application,
  inventory,
  closing,
}: {
  application: ProductApplication;
  inventory: PendingMoveInventory;
  closing: boolean;
}) {
  const [review, setReview] = useState<InspectedMove | null>(null);
  const [busy, setBusy] = useState(false);
  const [warning, setWarning] = useState('');
  const [unconfirmed, setUnconfirmed] = useState(false);
  const disabled = closing || busy || inventory.status === 'loading';
  if (!inventory.entries.length && inventory.status !== 'unavailable')
    return null;
  async function inspect(operation: string) {
    if (disabled || !application.inspectPendingMove) return;
    setBusy(true);
    setReview(null);
    setWarning('');
    setUnconfirmed(false);
    try {
      setReview(
        await application.inspectPendingMove(inventory.generation, operation),
      );
    } catch {
      setWarning(
        'Inspection could not be confirmed. Refresh and inspect again.',
      );
    } finally {
      setBusy(false);
    }
  }
  async function acknowledge(entry: InspectedMove) {
    if (
      disabled ||
      !application.acknowledgePendingMove ||
      !canAcknowledgeMove(entry)
    )
      return;
    setBusy(true);
    setWarning('');
    try {
      await application.acknowledgePendingMove(inventory.generation, entry);
      setReview(null);
      setUnconfirmed(false);
    } catch {
      setUnconfirmed(true);
      setWarning(
        'Acknowledgement is unconfirmed. Retry this acknowledgement or refresh to inspect again.',
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-label="Pending file moves">
      <h3>Pending file moves</h3>
      {inventory.status === 'unavailable' && (
        <p role="status">Move recovery is unavailable for this vault.</p>
      )}
      {warning && <p role="status">{warning}</p>}
      <button
        className="web-button"
        disabled={disabled}
        onClick={() => {
          setReview(null);
          setWarning('');
          setUnconfirmed(false);
          void application
            .refreshPendingMoves?.()
            .catch(() => setWarning('Move recovery could not be refreshed.'));
        }}
      >
        Refresh move recovery
      </button>
      {inventory.entries.map((entry) => (
        <div key={entry.operationId}>
          <button
            className="web-button"
            disabled={disabled}
            onClick={() => void inspect(entry.operationId)}
          >
            Inspect {entry.sourcePath} → {entry.destinationPath}
          </button>
          {review?.operationId === entry.operationId && (
            <>
              <p>
                Original location {placement[review.source]}. Destination{' '}
                {placement[review.destination]}.
              </p>
              <p>
                These are the current locations observed on disk. Acknowledging
                removes the pending record and releases the guarded paths; it
                does not move or restore files. Preserved writing remains
                available in Recovery.
              </p>
              <button
                className="web-button"
                disabled={
                  disabled ||
                  inventory.status !== 'ready' ||
                  !canAcknowledgeMove(review)
                }
                onClick={() => void acknowledge(review)}
              >
                {unconfirmed
                  ? 'Retry acknowledgement'
                  : 'Acknowledge inspected locations'}
              </button>
            </>
          )}
        </div>
      ))}
    </section>
  );
}

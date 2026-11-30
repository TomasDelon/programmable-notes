import { useState } from 'react';
import type {
  InspectedCopy,
  PendingCopyInventory,
} from '../documents/conflictCopyRecovery';
import type { ProductApplication } from './productApplication';

const observations: Record<InspectedCopy['contents'], string> = {
  match: 'The destination currently contains the exact retained text.',
  different: 'The destination currently has different contents.',
  absent: 'The destination is currently absent.',
  unavailable:
    'The destination could not be inspected. The local text is retained.',
  refused: 'The native writer confirmed that it refused this attempt.',
  'not-dispatched':
    'The native writer retired this attempt before publication.',
};

export function PendingConflictCopies({
  inventory,
  application,
  closing,
}: {
  inventory: PendingCopyInventory;
  application: ProductApplication;
  closing: boolean;
}) {
  const [review, setReview] = useState<InspectedCopy | null>(null);
  const [busy, setBusy] = useState(false);
  const [warning, setWarning] = useState('');
  const { generation, entries, status } = inventory;
  if (!entries.length && status !== 'unavailable') return null;
  const disabled = closing || busy || status === 'loading';
  async function inspect(attemptId: string) {
    if (disabled || !application.inspectPendingCopy) return;
    setBusy(true);
    setWarning('');
    setReview((previous) =>
      previous?.attemptId === attemptId ? previous : null,
    );
    try {
      setReview(await application.inspectPendingCopy(generation, attemptId));
    } catch {
      setWarning(
        'The recovery entry could not be inspected. Refresh the list or inspect again.',
      );
    } finally {
      setBusy(false);
    }
  }
  async function dismiss(entry: InspectedCopy) {
    if (disabled || !application.acknowledgePendingCopy) return;
    setBusy(true);
    setWarning('');
    try {
      await application.acknowledgePendingCopy(generation, entry);
      setReview(null);
    } catch {
      setWarning(
        'Dismissal is unconfirmed. Refresh the list to check this entry.',
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-label="Pending conflict copies">
      <h3>Pending conflict copies</h3>
      {status === 'unavailable' && (
        <p role="status">Copy recovery is unavailable for this vault.</p>
      )}
      {warning && <p role="status">{warning}</p>}
      {(status === 'unavailable' || warning) && (
        <button
          type="button"
          className="web-button"
          disabled={disabled}
          onClick={() => {
            setReview(null);
            setWarning('');
            void application.refreshPendingCopies?.();
          }}
        >
          Retry copy recovery
        </button>
      )}
      {entries.map((item) => (
        <div key={item.attemptId}>
          <button
            type="button"
            className="web-button"
            disabled={disabled}
            onClick={() => void inspect(item.attemptId)}
          >
            Inspect {item.path}
          </button>
          {review?.attemptId === item.attemptId && (
            <>
              <p role="status">
                {busy || warning
                  ? 'Showing the last inspected local text.'
                  : observations[review.contents]}
              </p>
              <pre
                style={{
                  maxHeight: '18rem',
                  overflow: 'auto',
                  whiteSpace: 'pre-wrap',
                  overflowWrap: 'anywhere',
                }}
                tabIndex={0}
                aria-label="Retained local text"
              >
                {review.source}
              </pre>
              {review.contents !== 'unavailable' && (
                <>
                  <p>
                    Keep any text you need before dismissing. Dismissal removes
                    this retained recovery text.
                  </p>
                  <button
                    type="button"
                    className="web-button"
                    disabled={disabled || !!warning}
                    onClick={() => void dismiss(review)}
                  >
                    Dismiss recovery entry
                  </button>
                </>
              )}
            </>
          )}
        </div>
      ))}
    </section>
  );
}

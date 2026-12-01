import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import type { MoveWitness } from '../documents/vaultMove';
import { validContextPath } from '../documents/context';
import { ProductDialog } from '../ui/ProductDialog';
import type { MoveReferenceReview } from './productApplication';

const ReferenceOperationPreview = lazy(async () => ({
  default: (await import('./ReferenceOperationPreview'))
    .ReferenceOperationPreview,
}));

type ReviewState =
  | { phase: 'idle' | 'reading' | 'unavailable' }
  | { phase: 'ready'; result: MoveReferenceReview };

export function MoveDocumentDialog({
  expected,
  onMove,
  onClose,
  onReview,
}: {
  expected: MoveWitness;
  onMove(destination: string): void;
  onClose(): void;
  onReview?(signal: AbortSignal): Promise<MoveReferenceReview | null>;
}) {
  const [path, setPath] = useState(expected.logicalPath);
  const [acknowledged, setAcknowledged] = useState(false);
  const [review, setReview] = useState<ReviewState>({ phase: 'idle' });
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const hasDestination = !!path.trim() && path !== expected.logicalPath;
  const preview = useMemo(
    () =>
      review.phase === 'ready' ? (
        <ReferenceOperationPreview
          {...review.result}
          mappings={[{ from: expected.logicalPath, to: path }]}
          context="move-dialog"
        />
      ) : null,
    [expected.logicalPath, path, review],
  );
  async function reviewReferences() {
    if (!onReview) return;
    pending.current?.abort();
    const request = new AbortController();
    pending.current = request;
    setReview({ phase: 'reading' });
    try {
      const result = await onReview(request.signal);
      if (!request.signal.aborted)
        setReview(
          result ? { phase: 'ready', result } : { phase: 'unavailable' },
        );
    } catch {
      if (!request.signal.aborted) setReview({ phase: 'unavailable' });
    }
  }
  return (
    <ProductDialog title="Move or rename document" onClose={onClose}>
      <form
        className="web-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (acknowledged && hasDestination) onMove(path);
        }}
      >
        <p>{expected.logicalPath}</p>
        <p>
          The destination must be an unused filename inside this vault. Its
          parent folder must already exist.
        </p>
        <label>
          Destination filename
          <input
            data-autofocus
            aria-label="Destination filename"
            value={path}
            onChange={(event) => {
              pending.current?.abort();
              setReview({ phase: 'idle' });
              setAcknowledged(false);
              setPath(event.target.value);
            }}
          />
        </label>
        {onReview && (
          <>
            <div className="web-form-actions">
              <button
                type="button"
                className="web-button"
                disabled={
                  !hasDestination ||
                  !validContextPath(path) ||
                  review.phase === 'reading'
                }
                onClick={() => void reviewReferences()}
              >
                Review links and imports
              </button>
            </div>
            {review.phase === 'reading' && (
              <p role="status">Reading references…</p>
            )}
            {review.phase === 'unavailable' && (
              <p role="status">
                Reference review is unavailable. Try again after checking the
                vault.
              </p>
            )}
            {preview && (
              <Suspense
                fallback={<p role="status">Loading reference review…</p>}
              >
                {preview}
              </Suspense>
            )}
          </>
        )}
        <label className="web-move-confirmation">
          <input
            type="checkbox"
            checked={acknowledged}
            onChange={(event) => setAcknowledged(event.target.checked)}
          />
          I understand that links and imports are not updated by this move and
          may stop resolving.
        </label>
        <div className="web-form-actions">
          <button
            type="submit"
            className="web-button"
            disabled={!acknowledged || !hasDestination}
          >
            Move document
          </button>
        </div>
      </form>
    </ProductDialog>
  );
}

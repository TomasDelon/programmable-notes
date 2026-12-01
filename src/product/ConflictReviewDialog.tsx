import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { canAdoptReviewedDisk } from '../application/autosave';
import type { DocumentSessionState } from '../application/documentSessions';
import { sameSourceWitness } from '../editor/sourceWitness';
import { ProductDialog } from '../ui/ProductDialog';
import type {
  ConflictCopyResult,
  ConflictCopyWitness,
  ProductApplication,
  ProductSnapshot,
} from './productApplication';

function SourcePane({ label, source }: { label: string; source: string }) {
  return (
    <pre
      tabIndex={0}
      aria-label={label}
      style={{
        whiteSpace: 'pre-wrap',
        overflowWrap: 'anywhere',
        maxHeight: '25vh',
        overflow: 'auto',
      }}
    >
      {source}
    </pre>
  );
}

export function ConflictReviewDialog({
  application,
  snapshot,
  session,
  onClose,
  onUsedDisk,
  shouldRestoreFocus,
}: {
  application: ProductApplication;
  snapshot: ProductSnapshot;
  session: DocumentSessionState;
  onClose(): void;
  onUsedDisk(): void;
  shouldRestoreFocus(): boolean;
}) {
  const [choice, setChoice] = useState<ConflictCopyWitness | null>(null);
  const [path, setPath] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const diskChoice = useRef<AbortController | null>(null);
  useEffect(() => () => diskChoice.current?.abort(), []);
  function closeReview() {
    diskChoice.current?.abort();
    onClose();
  }
  const nameInput = useRef<HTMLInputElement>(null);
  const copyAction = useRef<HTMLButtonElement>(null);
  const inspectAction = useRef<HTMLButtonElement>(null);
  const copyControlsActive = useRef(false);
  const { witness, externalObservation } = session;
  const observed = externalObservation?.observed;
  const uncertain = snapshot.uncertainConflictCopy;
  const canReview =
    !!snapshot.vaultLabel &&
    !!observed &&
    !externalObservation?.issue &&
    !session.unapplied &&
    !session.retainedFailures.length &&
    !uncertain;
  const canChoose = !!application.saveConflictCopy && canReview;
  const canUseDisk =
    !!application.useDiskVersion &&
    canReview &&
    canAdoptReviewedDisk(session.autosave);
  if (
    choice &&
    (!canChoose ||
      choice.vaultLabel !== snapshot.vaultLabel ||
      choice.diskRevision !== observed?.diskRevision ||
      !sameSourceWitness(choice.local, witness))
  ) {
    setChoice(null);
    if (!uncertain)
      setMessage(
        'The reviewed versions changed. Choose the copy action again.',
      );
  }
  useLayoutEffect(() => {
    if (choice) {
      copyControlsActive.current = true;
      if (!busy) nameInput.current?.focus();
    } else if (copyControlsActive.current && !busy) {
      copyControlsActive.current = false;
      const next = uncertain ? inspectAction.current : copyAction.current;
      if (next && !next.disabled) next.focus();
      else
        copyAction.current
          ?.closest('[role="dialog"]')
          ?.querySelector<HTMLElement>('[aria-label="Your accepted text"]')
          ?.focus();
    }
  }, [choice, busy, uncertain]);

  async function run(action: () => Promise<ConflictCopyResult>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      const result = await action();
      setMessage(result.path + ' — ' + result.message);
      if (result.status !== 'refused') setChoice(null);
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : 'Copy request failed.',
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function chooseDiskVersion() {
    const accept = application.useDiskVersion;
    if (
      inFlight.current ||
      !canUseDisk ||
      !accept ||
      !observed ||
      !snapshot.vaultLabel
    )
      return;
    const choice = new AbortController();
    diskChoice.current = choice;
    inFlight.current = true;
    setBusy(true);
    setMessage('');
    try {
      await accept(
        {
          sessionId: witness.sessionId,
          local: witness,
          diskRevision: observed.diskRevision,
          vaultLabel: snapshot.vaultLabel,
        },
        choice.signal,
      );
      if (!choice.signal.aborted) onUsedDisk();
    } catch (error) {
      if (choice.signal.aborted) return;
      setMessage(
        error instanceof Error
          ? error.message
          : 'The disk version could not be used.',
      );
    } finally {
      diskChoice.current = null;
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <ProductDialog
      title="Review changes"
      onClose={closeReview}
      shouldRestoreFocus={shouldRestoreFocus}
    >
      <div className="web-form">
        {externalObservation?.issue === 'missing' ? (
          <p>
            The last check found no file at {session.logicalPath}. Saving is
            paused.
          </p>
        ) : externalObservation ? (
          <p>Saving is paused while these changes need review.</p>
        ) : (
          <p>The note has no external changes awaiting review.</p>
        )}
        {(session.unapplied || session.retainedFailures.length > 0) && (
          <p>Review your unapplied edits in the editor before saving a copy.</p>
        )}
        <h3>Your accepted text</h3>
        <SourcePane label="Your accepted text" source={witness.source} />
        {observed ? (
          <>
            <h3>Last observed on disk</h3>
            {externalObservation.issue && (
              <p>This text is from the last successful observation.</p>
            )}
            <SourcePane
              label="Last observed on disk"
              source={observed.source}
            />
          </>
        ) : externalObservation && externalObservation.issue !== 'missing' ? (
          <p>The file is unavailable. No disk text could be read.</p>
        ) : null}
        {canUseDisk && (
          <>
            <p>Your accepted text will be kept in Recovery.</p>
            <button
              type="button"
              className="web-button"
              disabled={busy || !!choice}
              onClick={() => void chooseDiskVersion()}
            >
              Use disk version
            </button>
          </>
        )}
        {application.saveConflictCopy && (
          <button
            ref={copyAction}
            type="button"
            className="web-button"
            disabled={!canChoose || busy || !!choice}
            onClick={() => {
              if (!canChoose || !snapshot.vaultLabel || !observed) return;
              setChoice({
                sessionId: witness.sessionId,
                local: witness,
                diskRevision: observed.diskRevision,
                vaultLabel: snapshot.vaultLabel,
              });
              setPath('');
              setMessage('');
            }}
          >
            Save my version as a copy
          </button>
        )}
        {choice && (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const save = application.saveConflictCopy;
              if (!save || !canChoose || !path || busy) return;
              void run(() => save(choice, path));
            }}
          >
            <label>
              New vault-relative filename
              <input
                ref={nameInput}
                value={path}
                disabled={busy}
                onChange={(event) => setPath(event.target.value)}
              />
            </label>
            <div className="web-form-actions">
              <button
                type="button"
                className="web-button"
                disabled={busy}
                onClick={() => {
                  setChoice(null);
                  setMessage('');
                }}
              >
                Cancel
              </button>
              <button
                className="web-button"
                disabled={busy || !path}
                type="submit"
              >
                Create copy
              </button>
            </div>
          </form>
        )}
        {uncertain && (
          <>
            <p>
              Inspect {uncertain.path} before trying to create another copy.
            </p>
            {application.inspectConflictCopy &&
              uncertain.sessionId === witness.sessionId && (
                <button
                  type="button"
                  ref={inspectAction}
                  className="web-button"
                  disabled={busy}
                  onClick={() => {
                    const inspect = application.inspectConflictCopy;
                    if (!inspect) return;
                    copyControlsActive.current = true;
                    void run(inspect);
                  }}
                >
                  Inspect copy
                </button>
              )}
          </>
        )}
        {message && <p role="status">{message}</p>}
      </div>
    </ProductDialog>
  );
}

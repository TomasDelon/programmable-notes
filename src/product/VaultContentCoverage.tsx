import type { VaultContentState } from '../application/vaultContent';

export function VaultContentCoverage({
  content,
  onContinue,
  onRefresh,
}: {
  content?: VaultContentState;
  onContinue: () => void;
  onRefresh: () => void;
}) {
  const phase = content?.phase;
  return (
    <section aria-label="Vault scan coverage">
      <p className="web-detail-path" role="status">
        {content && phase !== 'idle' ? (
          <>
            Checked {content.checked} of {content.total} files.{' '}
            {phase === 'reading' && 'Scanning… '}
            {phase === 'paused' && 'Scan paused. '}
            {phase === 'done' && 'Results reflect this scan. '}
            {phase === 'unavailable' && 'Scan unavailable. '}
            {!!content.unavailable && `${content.unavailable} unreadable. `}
            {!!content.limited && `${content.limited} with limited analysis. `}
            {content.truncated && 'Result limit reached.'}
          </>
        ) : (
          'Waiting to scan…'
        )}
      </p>
      {phase === 'paused' && (
        <button className="web-button" onClick={onContinue}>
          Continue scan
        </button>
      )}
      {phase && phase !== 'reading' && (
        <button className="web-button" onClick={onRefresh}>
          Refresh scan
        </button>
      )}
    </section>
  );
}

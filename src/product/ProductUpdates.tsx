import type { ProductUpdateState } from './productApplication';

/** Presentation only; the application owns tickets, admission and update outcomes. */
export function ProductUpdates({
  state,
  onCheck,
  onInstall,
}: {
  state: ProductUpdateState;
  onCheck(): void;
  onInstall(): void;
}) {
  const working = ['checking', 'preparing', 'installing'].includes(state.phase);
  const restartRequired =
    state.phase === 'installed' || state.phase === 'unconfirmed';
  const available =
    state.phase === 'available' && state.availableVersion !== null;
  const fallback =
    state.phase === 'checking'
      ? 'Checking for updates…'
      : state.phase === 'preparing' || state.phase === 'installing'
        ? 'Preparing the update…'
        : state.phase === 'installed'
          ? 'Update installed. Close and reopen Programmable Notes to use it.'
          : state.phase === 'unconfirmed'
            ? 'The update result is unconfirmed. Check the system installer before reopening Programmable Notes.'
            : state.phase === 'cancelled'
              ? 'Update cancelled. Check again to get a new update offer.'
              : state.phase === 'current'
                ? 'This version is up to date.'
                : 'A signed update channel is unavailable.';
  return (
    <section aria-labelledby="product-update-settings">
      <h3 id="product-update-settings">Updates</h3>
      {state.installedVersion !== null && (
        <p>Running version {state.installedVersion}</p>
      )}
      <button
        type="button"
        className="web-button"
        disabled={working || restartRequired}
        onClick={() => onCheck()}
      >
        Check for updates
      </button>
      {available && (
        <>
          <p>Version {state.availableVersion} is available.</p>
          {state.message && <p>{state.message}</p>}
          {!state.canInstall && (
            <p>Save all sources and finish pending edits before installing.</p>
          )}
          <button
            type="button"
            className="web-button"
            disabled={!state.canInstall || working}
            onClick={() => onInstall()}
          >
            Download and install
          </button>
        </>
      )}
      {state.phase === 'error' ? (
        <p role="alert">{state.message || 'The update could not finish.'}</p>
      ) : (
        !available &&
        state.phase !== 'idle' && (
          <p role="status">{state.message || fallback}</p>
        )
      )}
    </section>
  );
}

/** Scheduling only; the workspace owns transport coalescing and metadata state. */
export function createInventoryObserver(
  reconcile: (signal: AbortSignal) => Promise<void>,
) {
  const controller = new AbortController();
  const { signal } = controller;
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function poll() {
    if (signal.aborted) return;
    try {
      await reconcile(signal);
    } catch {
      // Metadata failures belong to the workspace, never source/autosave state.
    }
    if (!signal.aborted)
      timer = setTimeout(() => {
        timer = undefined;
        void poll();
      }, 2000);
  }

  // Let the caller establish its owner before any metadata request is captured.
  void Promise.resolve().then(poll);
  return {
    async reconcile(): Promise<void> {
      if (!signal.aborted) await reconcile(signal);
    },
    stop(): void {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      // Logical retirement is immediate; uncancellable native IPC may still run.
      controller.abort();
    },
  };
}

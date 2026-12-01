/** The compiler can request source text through this port. It cannot run it here. */
export interface LocalModule {
  path: string;
  source: string;
}

export interface LocalModuleGraph {
  resolve(specifier: string, importer: string): Promise<LocalModule>;
  current(): Promise<boolean>;
}

export type LocalModuleFactory = (
  entry: string,
  files: Record<string, string>,
  signal?: AbortSignal,
) => LocalModuleGraph;

/** Serve only this compiler's lifetime. Messages contain no native authority. */
export function serveLocalModules(
  port: MessagePort,
  graph: LocalModuleGraph,
  signal: AbortSignal,
) {
  let lane: Promise<void> = Promise.resolve();
  let requests = 0;
  port.onmessage = ({ data }) => {
    const { id, specifier, importer } = data ?? {};
    if (
      signal.aborted ||
      !Number.isSafeInteger(id) ||
      id < 1 ||
      typeof specifier !== 'string' ||
      specifier.length > 1024 ||
      typeof importer !== 'string' ||
      importer.length > 1024 ||
      ++requests > 128
    ) {
      port.close();
      return;
    }
    lane = lane.then(async () => {
      if (signal.aborted) return;
      try {
        const module = await graph.resolve(specifier, importer);
        if (!signal.aborted) port.postMessage({ id, module });
      } catch (reason) {
        if (!signal.aborted)
          port.postMessage({ id, error: String(reason).slice(0, 2000) });
      }
    });
  };
}

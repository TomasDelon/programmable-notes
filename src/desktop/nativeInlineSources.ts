import type { createNativeWorkspace } from '../application/nativeWorkspace';
import type { VaultContentScope } from '../application/vaultContent';
import type { LocalModuleFactory } from '../compiler/localModules';
import { moduleCandidates } from '../compiler/resolve';
import { validContextPath } from '../documents/context';
import {
  CONTENT_BATCH_PATHS,
  decodeVaultContent,
  vaultSourceDigestsMatch,
} from '../documents/vaultContent';
import { validateFiles } from '../documents/workspace';
import { isSupportedSource } from '../sourceTypes';

type SourcePorts = Pick<
  ReturnType<typeof createNativeWorkspace>,
  'contentScope' | 'contentLive' | 'readVaultSources'
>;

const maxResolutions = 128;

export function createNativeInlineSources(
  ports: SourcePorts,
): LocalModuleFactory {
  const { contentScope, contentLive, readVaultSources } = ports;
  const catalogs = new WeakMap<VaultContentScope, ReadonlySet<string>>();
  function catalog(scope: VaultContentScope) {
    let paths = catalogs.get(scope);
    if (!paths) {
      paths = new Set(scope.paths);
      catalogs.set(scope, paths);
    }
    return paths;
  }
  return (entry, initial, signal) => {
    const vaultId = contentScope()?.vaultId;
    const files = Object.assign(
      Object.create(null) as Record<string, string>,
      initial,
    );
    const resolutions = new Map<
      string,
      { candidates: string[]; path: string }
    >();
    let authority: VaultContentScope | undefined;
    function selected(candidates: string[], scope: VaultContentScope) {
      const paths = catalog(scope);
      return candidates.find(
        (path) => Object.hasOwn(initial, path) || paths.has(path),
      );
    }
    function requireScope(scope?: VaultContentScope | null) {
      if (signal?.aborted || (scope && contentScope() !== scope))
        throw Error('Preview source scope changed.');
    }
    async function read(scope: VaultContentScope, paths: string[]) {
      const request = { vaultId: scope.vaultId, paths };
      const raw = await readVaultSources(request);
      requireScope(scope);
      const rows = decodeVaultContent(request, raw);
      const verified = await vaultSourceDigestsMatch(rows);
      requireScope(scope);
      if (!verified) throw Error('Vault source digest did not match.');
      return rows;
    }
    return {
      async resolve(specifier, importer) {
        requireScope(authority);
        if (!Object.hasOwn(files, importer) || specifier.length > 1024)
          throw Error('Invalid preview import.');
        const candidates = moduleCandidates(specifier, importer).filter(
          validContextPath,
        );
        if (!candidates.length) throw Error('Invalid preview import path.');
        const scope = contentScope();
        if (scope?.vaultId !== vaultId)
          throw Error('Preview source scope changed.');
        if (!scope || scope.inventoryStale)
          throw Error('Finish indexing the vault before using local imports.');
        authority ??= scope;
        requireScope(authority);
        const key = JSON.stringify([importer, specifier]);
        if (!resolutions.has(key) && resolutions.size >= maxResolutions)
          throw Error('Preview has too many import references.');
        const path = selected(candidates, scope);
        if (!path || !isSupportedSource(path))
          throw Error(`Missing workspace module: ${candidates[0]}`);
        if (!Object.hasOwn(files, path)) {
          const live = contentLive(path);
          const source = live?.source ?? (await read(scope, [path]))[0];
          if (typeof source !== 'string' && source?.status !== 'read')
            throw Error(`Preview module is unavailable: ${path}`);
          const text = typeof source === 'string' ? source : source.source;
          const accepted = contentLive(path);
          if (accepted && accepted.source !== text)
            throw Error('Preview source changed during compilation.');
          validateFiles({ ...files, [path]: text });
          files[path] = text;
        }
        resolutions.set(key, { candidates, path });
        return { path, source: files[path]! };
      },
      async current() {
        if (signal?.aborted) return false;
        if (!authority) return true;
        const scope = contentScope();
        if (
          !scope ||
          scope.inventoryStale ||
          scope.vaultId !== authority.vaultId
        )
          return false;
        for (const { candidates, path } of resolutions.values())
          if (selected(candidates, scope) !== path) return false;
        const closed: string[] = [];
        const wasLive = new Set<string>();
        for (const path of Object.keys(files)) {
          if (path === entry || Object.hasOwn(initial, path)) continue;
          const live = contentLive(path);
          if (live) {
            wasLive.add(path);
            if (live.source !== files[path]) return false;
          } else closed.push(path);
        }
        while (closed.length) {
          const rows = await read(scope, closed.slice(0, CONTENT_BATCH_PATHS));
          if (
            rows.some(
              (row) => row.status !== 'read' || row.source !== files[row.path],
            )
          )
            return false;
          closed.splice(0, rows.length);
        }
        requireScope(scope);
        // An open module can change while its siblings are being read.
        return Object.keys(files).every((path) => {
          const live = path === entry ? null : contentLive(path);
          return live ? live.source === files[path] : !wasLive.has(path);
        });
      },
    };
  };
}

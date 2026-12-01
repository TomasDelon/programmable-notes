import { useEffect, useMemo, useState } from 'react';
import {
  MAX_ASSETS,
  MAX_ASSET_TOTAL_BYTES,
  type AssetCatalog,
  type StoredAsset,
} from '../assets/catalog';
import { attachmentReferences } from '../web/previewAssets';
import type { ProductApplication } from './productApplication';

/** Load exact bytes only when the current note actually references an asset. */
export function useNoteAttachments(
  application: ProductApplication,
  sessionId: string | null,
  scope: string | null | undefined,
  source: string,
  path: string | undefined,
  refresh: number,
) {
  const reads = application.readAttachment;
  const references = useMemo(() => {
    if (!reads || !path) return [];
    return attachmentReferences(source, path);
  }, [reads, source, path]);
  // Typing elsewhere in the note does not unload or refetch the same assets.
  const request = JSON.stringify(
    [
      ...new Map(references.map(({ id, label }) => [id, label])).entries(),
    ].slice(0, MAX_ASSETS),
  );
  const [catalog, setCatalog] = useState<{
    application: ProductApplication;
    sessionId: string;
    scope: typeof scope;
    request: string;
    refresh: number;
    assets: AssetCatalog;
  }>();
  const assets =
    catalog?.application === application &&
    catalog.sessionId === sessionId &&
    catalog.scope === scope &&
    catalog.refresh === refresh &&
    catalog.request === request
      ? catalog.assets
      : undefined;
  useEffect(() => {
    if (!reads || !sessionId || !scope || request === '[]') return;
    let active = true;
    async function load() {
      const selected: Record<string, StoredAsset> = {};
      let totalBytes = 0;
      const candidates = JSON.parse(request) as [string, string][];
      for (const [id, label] of candidates) {
        if (!active || application.snapshot().selectedSessionId !== sessionId)
          return;
        try {
          const asset = await reads!(
            application.session(sessionId!).witness,
            id,
            label,
          );
          if (!active) return;
          if (asset && totalBytes + asset.byteLength <= MAX_ASSET_TOTAL_BYTES) {
            selected[id] = asset;
            totalBytes += asset.byteLength;
          }
        } catch {
          // A missing/unverified digest stays visible in the inspector.
        }
      }
      if (active)
        setCatalog({
          application,
          sessionId: sessionId!,
          scope,
          request,
          refresh,
          assets: selected,
        });
    }
    void load();
    return () => {
      active = false;
    };
  }, [application, reads, refresh, request, scope, sessionId]);
  return {
    ids: [...new Set(references.map(({ id }) => id))].slice(0, MAX_ASSETS),
    assets,
  };
}

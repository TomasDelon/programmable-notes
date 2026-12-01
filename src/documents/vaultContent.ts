import { validContextPath } from './context';
import { MAX_FILE_BYTES } from './workspace';
import { recoveryDigest } from './recovery';

export interface VaultContentRequest {
  readonly vaultId: string;
  readonly paths: readonly string[];
}
export type VaultContentEntry =
  | { path: string; status: 'unavailable' }
  | { path: string; status: 'read'; source: string; revision: string };

export const CONTENT_BATCH_PATHS = 8;
export const CONTENT_BATCH_BYTES = 1024 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function record(
  value: unknown,
  keys: string[],
): value is Record<string, unknown> {
  if (!value || typeof value !== 'object') return false;
  return (
    [Object.prototype, null].includes(Object.getPrototypeOf(value)) &&
    Reflect.ownKeys(value).length === keys.length &&
    keys.every((key) => {
      const field = Object.getOwnPropertyDescriptor(value, key);
      return field !== undefined && 'value' in field;
    })
  );
}

/** Check the whole returned prefix before exposing any of its sources. */
export function decodeVaultContent(
  request: VaultContentRequest,
  raw: unknown,
): readonly VaultContentEntry[] {
  const fail = () => {
    throw new Error('Invalid vault content response.');
  };
  if (
    !request.paths.length ||
    request.paths.length > CONTENT_BATCH_PATHS ||
    !request.paths.every(validContextPath) ||
    new Set(request.paths).size !== request.paths.length ||
    !record(raw, ['vaultId', 'entries', 'consumed']) ||
    raw.vaultId !== request.vaultId ||
    !Array.isArray(raw.entries) ||
    !raw.entries.length ||
    raw.entries.length > request.paths.length ||
    raw.entries.length !== raw.consumed
  )
    return fail();
  let total = 0;
  const result: VaultContentEntry[] = [];
  for (const [i, path] of request.paths
    .slice(0, raw.entries.length)
    .entries()) {
    const row: unknown = Object.getOwnPropertyDescriptor(raw.entries, i)?.value;
    if (
      record(row, ['path', 'status']) &&
      row.path === path &&
      row.status === 'unavailable'
    ) {
      result.push({ path, status: 'unavailable' });
      continue;
    }
    if (
      !record(row, ['path', 'status', 'source', 'revision']) ||
      row.path !== path ||
      row.status !== 'read' ||
      typeof row.source !== 'string' ||
      row.source.length > MAX_FILE_BYTES ||
      typeof row.revision !== 'string' ||
      row.revision.length !== 64 ||
      !/^[0-9a-f]{64}$/.test(row.revision)
    )
      return fail();
    const bytes = encoder.encode(row.source);
    total += bytes.length;
    if (
      bytes.length > MAX_FILE_BYTES ||
      total > CONTENT_BATCH_BYTES ||
      decoder.decode(bytes) !== row.source
    )
      return fail();
    result.push({
      path,
      status: 'read',
      source: row.source,
      revision: row.revision,
    });
  }
  return result;
}

export async function vaultSourceDigestsMatch(
  entries: readonly VaultContentEntry[],
) {
  const matches = await Promise.all(
    entries.map(
      async (entry) =>
        entry.status === 'unavailable' ||
        (await recoveryDigest(entry.source)) === entry.revision,
    ),
  );
  return matches.every(Boolean);
}

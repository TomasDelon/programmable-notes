import type {
  RecoverySnapshot,
  RecoveryCatalog,
  RecoveryReconciliation,
} from '../documents/recovery';
import { isSupportedSource } from '../sourceTypes';

const hex = (value: unknown, length: number): value is string =>
  typeof value === 'string' && new RegExp(`^[a-f0-9]{${length}}$`).test(value);
const closed = (value: unknown, keys: readonly string[]) =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.keys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key));
const metadataKeys = [
  'schema',
  'documentId',
  'name',
  'baseline',
  'parent',
  'generation',
  'createdAtMs',
  'sourceBytes',
];
function decodeReconciliation(
  m: RecoverySnapshot['metadata'],
): RecoveryReconciliation | null {
  const r = m.reconciliation;
  if (!closed(r, ['manifest', 'role']) || !r) return null;
  const manifest = r.manifest;
  if (
    !['base', 'local', 'external'].includes(r.role) ||
    !closed(manifest, [
      'setId',
      'name',
      'createdAtMs',
      'base',
      'local',
      'external',
    ]) ||
    !hex(manifest.setId, 32) ||
    manifest.name !== m.name ||
    manifest.createdAtMs !== m.createdAtMs ||
    m.generation !== 1 ||
    m.parent !== null
  )
    return null;
  for (const source of [manifest.base, manifest.local, manifest.external]) {
    if (
      !closed(source, ['sha256', 'sourceBytes']) ||
      !hex(source.sha256, 64) ||
      !Number.isSafeInteger(source.sourceBytes) ||
      source.sourceBytes < 0 ||
      source.sourceBytes > 500_000
    )
      return null;
  }
  if (
    m.sourceBytes !== manifest[r.role].sourceBytes ||
    m.baseline !== manifest.base.sha256
  )
    return null;
  return Object.freeze({
    role: r.role,
    manifest: Object.freeze({
      setId: manifest.setId,
      name: manifest.name,
      createdAtMs: manifest.createdAtMs,
      base: Object.freeze({ ...manifest.base }),
      local: Object.freeze({ ...manifest.local }),
      external: Object.freeze({ ...manifest.external }),
    }),
  });
}
export function decodeRecoveryVersion(value: unknown): RecoverySnapshot | null {
  try {
    const record = value as RecoverySnapshot;
    const m = record.metadata;
    const reconciliation = m.schema === 2 ? decodeReconciliation(m) : null;
    if (
      !closed(record, ['file', 'id', 'metadata']) ||
      !closed(
        m,
        m.schema === 2 ? [...metadataKeys, 'reconciliation'] : metadataKeys,
      ) ||
      !hex(record.id, 64) ||
      !hex(m.documentId, 32) ||
      !(m.schema === 1 || (m.schema === 2 && reconciliation)) ||
      !Number.isSafeInteger(m.generation) ||
      m.generation < 1 ||
      !Number.isSafeInteger(m.createdAtMs) ||
      m.createdAtMs < 0 ||
      m.createdAtMs > 8_640_000_000_000_000 ||
      !Number.isSafeInteger(m.sourceBytes) ||
      m.sourceBytes < 0 ||
      m.sourceBytes > 500_000 ||
      !(m.baseline === null || hex(m.baseline, 64)) ||
      !(m.parent === null || hex(m.parent, 64)) ||
      typeof m.name !== 'string' ||
      !isSupportedSource(m.name) ||
      m.name.lastIndexOf('.') < 1 ||
      new TextEncoder().encode(m.name).length > 255 ||
      m.name.includes('/') ||
      m.name.includes('\\') ||
      [...m.name].some(
        (char) =>
          char.charCodeAt(0) < 32 ||
          (char.charCodeAt(0) >= 127 && char.charCodeAt(0) <= 159),
      ) ||
      record.file !==
        `${m.documentId}-${String(m.generation).padStart(20, '0')}-${record.id}.pnrec`
    )
      return null;
    return Object.freeze({
      file: record.file,
      id: record.id,
      metadata: Object.freeze({
        schema: m.schema,
        documentId: m.documentId,
        name: m.name,
        baseline: m.baseline,
        parent: m.parent,
        generation: m.generation,
        createdAtMs: m.createdAtMs,
        sourceBytes: m.sourceBytes,
        ...(reconciliation ? { reconciliation } : {}),
      }),
    });
  } catch {
    return null;
  }
}
export function decodeRecoveryCatalog(value: unknown): RecoveryCatalog {
  const input = value as {
    snapshots?: unknown;
    errors?: unknown;
    capacityExceeded?: unknown;
  } | null;
  if (!input || !Array.isArray(input.snapshots))
    throw Error('Recovery inventory could not be read.');
  let warning =
    input.capacityExceeded !== false ||
    !Array.isArray(input.errors) ||
    input.errors.length > 0 ||
    input.snapshots.length > 65;
  const versions: RecoverySnapshot[] = [];
  const files = new Set<string>();
  for (const item of input.snapshots.slice(0, 65)) {
    const record = decodeRecoveryVersion(item);
    if (!record || files.has(record.file)) {
      warning = true;
      continue;
    }
    files.add(record.file);
    versions.push(record);
  }
  const sets = new Map<string, { manifest: string; roles: Set<string> }>();
  for (const version of versions) {
    const r = version.metadata.reconciliation;
    if (!r) continue;
    const encoded = JSON.stringify(r.manifest);
    const set = sets.get(r.manifest.setId);
    if (!set)
      sets.set(r.manifest.setId, {
        manifest: encoded,
        roles: new Set([r.role]),
      });
    else {
      if (set.manifest !== encoded || set.roles.has(r.role)) warning = true;
      set.roles.add(r.role);
    }
  }
  if ([...sets.values()].some((set) => set.roles.size !== 3)) warning = true;
  return Object.freeze({ versions: Object.freeze(versions), warning });
}

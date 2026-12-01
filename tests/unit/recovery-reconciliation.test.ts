import { describe, expect, it } from 'vitest';
import {
  decodeRecoveryCatalog,
  decodeRecoveryVersion,
} from '../../src/desktop/nativeRecoveryCatalog';

const manifest = {
  setId: 'b'.repeat(32),
  name: 'note.mdx',
  createdAtMs: 1,
  base: { sha256: '1'.repeat(64), sourceBytes: 10 },
  local: { sha256: '2'.repeat(64), sourceBytes: 11 },
  external: { sha256: '3'.repeat(64), sourceBytes: 12 },
};
function version(role: 'base' | 'local' | 'external' = 'local') {
  const documentId = (
    role === 'local' ? 'a' : role === 'base' ? 'c' : 'd'
  ).repeat(32);
  return {
    file: `${documentId}-00000000000000000001-${'e'.repeat(64)}.pnrec`,
    id: 'e'.repeat(64),
    metadata: {
      schema: 2,
      documentId,
      name: manifest.name,
      baseline: manifest.base.sha256,
      parent: null,
      generation: 1,
      createdAtMs: 1,
      sourceBytes: manifest[role].sourceBytes,
      reconciliation: { manifest: structuredClone(manifest), role },
    },
  };
}
describe('reconciliation recovery catalog', () => {
  it('retains complete captured inputs as immutable historical records', () => {
    const versions = ['base', 'local', 'external'].map((r) =>
      version(r as 'base'),
    );
    const catalog = decodeRecoveryCatalog({
      snapshots: versions,
      errors: [],
      capacityExceeded: false,
    });
    expect(catalog.versions).toEqual(versions);
    expect(catalog.warning).toBe(false);
    const decoded = decodeRecoveryVersion(versions[0]);
    expect(decoded).not.toBeNull();
    expect(
      Object.isFrozen(decoded!.metadata.reconciliation!.manifest.base),
    ).toBe(true);
  });
  it('shows a partial set with a warning rather than hiding valid local text', () => {
    const local = version();
    const catalog = decodeRecoveryCatalog({
      snapshots: [local],
      errors: [],
      capacityExceeded: false,
    });
    expect(catalog.versions).toEqual([local]);
    expect(catalog.warning).toBe(true);
  });
  it.each([
    [
      'missing extension',
      (m: Record<string, unknown>) => {
        delete m.reconciliation;
      },
    ],
    [
      'legacy extension',
      (m: Record<string, unknown>) => {
        m.schema = 1;
      },
    ],
    [
      'null extension',
      (m: Record<string, unknown>) => {
        m.reconciliation = null;
      },
    ],
    [
      'unknown fields',
      (m: Record<string, unknown>) => {
        m.path = '/etc/passwd';
      },
    ],
    [
      'wrong baseline',
      (m: Record<string, unknown>) => {
        m.baseline = '9'.repeat(64);
      },
    ],
    [
      'noninitial generation',
      (m: Record<string, unknown>) => {
        m.generation = 2;
      },
    ],
    [
      'wrong byte length',
      (m: Record<string, unknown>) => {
        m.sourceBytes = 10;
      },
    ],
    [
      'wrong clock',
      (m: Record<string, unknown>) => {
        m.createdAtMs = 2;
      },
    ],
    [
      'wrong name',
      (m: Record<string, unknown>) => {
        m.name = 'other.mdx';
      },
    ],
  ])('rejects %s', (_label, alter) => {
    const input = version();
    alter(input.metadata);
    expect(decodeRecoveryVersion(input)).toBeNull();
  });
  it('warns on inconsistent manifests or duplicate roles', () => {
    const local = version(),
      external = version('external');
    external.metadata.reconciliation.manifest.local.sha256 = '9'.repeat(64);
    expect(
      decodeRecoveryCatalog({
        snapshots: [local, external],
        errors: [],
        capacityExceeded: false,
      }).warning,
    ).toBe(true);
    const duplicate = version();
    duplicate.id = 'f'.repeat(64);
    duplicate.file = duplicate.file.replace('e'.repeat(64), duplicate.id);
    expect(
      decodeRecoveryCatalog({
        snapshots: [local, duplicate, version('base'), version('external')],
        errors: [],
        capacityExceeded: false,
      }).warning,
    ).toBe(true);
  });
});

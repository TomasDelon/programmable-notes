import {
  decodeRecoveryCatalog,
  decodeRecoveryVersion,
} from './nativeRecoveryCatalog';
import {
  createNativeWorkspace,
  type NativeWorkspacePorts,
} from '../application/nativeWorkspace';
import { nativeDocuments } from '../documents/native';
import { desktopUpdates } from './updates';
import { recoveryDigest, type RecoverySnapshot } from '../documents/recovery';
import { validSourceWitness } from '../editor/sourceWitness';
import {
  negotiateNativeCloseGuard,
  type NativeClosePorts,
} from './nativeClose';
import type { NativeProductServices } from '../product/productApplication';

type RecoveryPorts = Pick<
  typeof nativeDocuments,
  'dirty' | 'snapshot' | 'restoreSnapshot'
> &
  Partial<
    Pick<
      typeof nativeDocuments,
      | 'snapshots'
      | 'contextRead'
      | 'contextWrite'
      | 'recentDocuments'
      | 'exportSource'
    >
  >;
// A schema-1 snapshot's immutable fields, in wire-independent order.
function recoveryHeadIdentity({ id, file, metadata }: RecoverySnapshot) {
  return JSON.stringify([
    id,
    file,
    metadata.schema,
    metadata.documentId,
    metadata.name,
    metadata.baseline,
    metadata.parent,
    metadata.generation,
    metadata.createdAtMs,
    metadata.sourceBytes,
  ]);
}
/** Capture privileged bindings once, keeping grants and private identities out of product chrome. */
export function createNativeProductServices(
  ports: RecoveryPorts = nativeDocuments,
  newIdentity: () => string = () => crypto.randomUUID(),
  updatePorts: NonNullable<NativeProductServices['updates']> = desktopUpdates,
): NativeProductServices {
  const { dirty, snapshot, restoreSnapshot, snapshots, exportSource } = ports;
  const { check, install } = updatePorts;
  const runId = newIdentity();
  const heads = new Map<
    string,
    { id: string; identity: string; sourceDigest: string }
  >();
  let recovery = Promise.resolve();
  return {
    exportSource,
    updates: { check: () => check(), install: (id) => install(id) },
    recovery: snapshots
      ? {
          list: async () => decodeRecoveryCatalog(await snapshots()),
          async read(version) {
            const captured = decodeRecoveryVersion(version);
            if (!captured) throw Error('Recovery version is invalid.');
            const reply = await restoreSnapshot(captured.file);
            const receipt = reply as typeof reply & { snapshot?: unknown };
            const echoed = decodeRecoveryVersion(receipt.snapshot);
            if (
              !echoed ||
              JSON.stringify(echoed) !== JSON.stringify(captured) ||
              reply.name !== captured.metadata.name ||
              typeof reply.source !== 'string' ||
              new TextEncoder().encode(reply.source).length !==
                captured.metadata.sourceBytes
            )
              throw Error(
                'Recovery readback does not match the selected version.',
              );
            return reply.source;
          },
        }
      : undefined,
    setCloseState: ({ dirty: unsaved, busy }) => dirty(unsaved, busy),
    preserveAttempt(input) {
      const { sessionId, logicalPath } = input;
      const batch = {
        expected: { ...input.batch.expected },
        source: input.batch.source,
      };
      if (
        !validSourceWitness(batch.expected) ||
        batch.expected.sessionId !== sessionId ||
        typeof batch.source !== 'string' ||
        !logicalPath ||
        logicalPath.startsWith('/') ||
        logicalPath
          .split('/')
          .some((part) => !part || part === '.' || part === '..')
      )
        return Promise.reject(Error('Recovery attempt identity is invalid.'));
      const task = recovery.then(async () => {
        const documentId = (
          await recoveryDigest(`product:${runId}:${sessionId}:${logicalPath}`)
        ).slice(0, 32);
        const name = logicalPath.split('/').at(-1)!;
        const [baseline, sourceDigest] = await Promise.all([
          recoveryDigest(batch.expected.source),
          recoveryDigest(batch.source),
        ]);
        const head = heads.get(documentId);
        const parent = head?.id ?? null;
        const receipt = await snapshot({
          documentId,
          name,
          baseline,
          parent,
          source: batch.source,
        });
        const record = receipt.snapshot;
        const metadata = record?.metadata;
        if (
          receipt.durable !== true ||
          receipt.warning !== null ||
          !record?.id ||
          !record.file ||
          metadata?.schema !== 1 ||
          metadata.documentId !== documentId ||
          metadata.name !== name ||
          metadata.baseline !== baseline ||
          metadata.reconciliation !== undefined ||
          metadata.sourceBytes !==
            new TextEncoder().encode(batch.source).byteLength ||
          !Number.isSafeInteger(metadata.generation) ||
          metadata.generation < 1 ||
          !Number.isFinite(metadata.createdAtMs) ||
          metadata.createdAtMs < 0
        )
          throw Error(
            'Native recovery acknowledgement does not match the captured attempt.',
          );
        // Native append may return the current head unchanged. That record still
        // names its original predecessor, even though we requested its own id as parent.
        const identity = recoveryHeadIdentity(record);
        const id = record.id;
        const matchesLineage =
          head && id === head.id
            ? identity === head.identity && sourceDigest === head.sourceDigest
            : metadata.parent === parent;
        if (!matchesLineage)
          throw Error(
            'Native recovery acknowledgement does not match the captured attempt.',
          );
        const restored = await restoreSnapshot(record.file);
        if (restored.name !== name || restored.source !== batch.source)
          throw Error(
            'Native recovery readback differs from the captured attempt.',
          );
        heads.set(documentId, { id, identity, sourceDigest });
        return { durable: true };
      });
      recovery = task.then(
        () => {},
        () => {},
      );
      return task;
    },
  };
}
/** Controlled legacy/test composition only. No close negotiation: not safe for native activation. */
export function createNativeProductHost(
  ports: NativeWorkspacePorts & RecoveryPorts = nativeDocuments,
) {
  const captured = { ...ports };
  return {
    workspace: createNativeWorkspace(captured, () => crypto.randomUUID()),
    services: createNativeProductServices(captured),
  };
}

/** Negotiated bootstrap only: construct the application model after awaiting this factory. */
export async function createGuardedNativeProductHost(
  ports: NativeWorkspacePorts & RecoveryPorts = nativeDocuments,
  closePorts?: NativeClosePorts,
): Promise<ReturnType<typeof createNativeProductHost>> {
  const captured = { ...ports };
  const closeGuard = await negotiateNativeCloseGuard(closePorts);
  const host = createNativeProductHost(captured);
  return {
    workspace: host.workspace,
    services: { ...host.services, closeGuard },
  };
}

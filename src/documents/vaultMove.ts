import type { SourceWitness } from '../editor/sourceWitness';
import { validNativeRevision } from './nativeObservation';

export interface MoveWitness extends SourceWitness {
  readonly logicalPath: string;
  readonly diskRevision: string;
}
export interface VaultMoveRequest {
  readonly action: 'move' | 'inspect' | 'acknowledge' | 'retain-and-close';
  readonly operationId: string;
  readonly vaultId: string;
  readonly grantId: string;
  readonly revision: string;
  readonly sourcePath: string;
  readonly destinationPath: string;
}
export type MoveStatus = 'confirmed' | 'refused' | 'uncertain';
export type MoveResult =
  | { status: 'confirmed'; revision: string }
  | { status: 'refused' | 'uncertain' | 'acknowledged' | 'released' };

export function decodeVaultMove(
  request: VaultMoveRequest,
  raw: unknown,
): MoveResult {
  const unknown = { status: 'uncertain' } as const;
  if (
    !raw ||
    typeof raw !== 'object' ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(raw))
  )
    return unknown;
  const keys = [
    'status',
    'operationId',
    'vaultId',
    'grantId',
    'sourcePath',
    'destinationPath',
  ];
  const own = (key: string) => Object.getOwnPropertyDescriptor(raw, key)?.value;
  const status = own('status');
  if (status === 'confirmed') keys.push('revision');
  if (
    Reflect.ownKeys(raw).length !== keys.length ||
    keys.some((k) => !Object.hasOwn(raw, k))
  )
    return unknown;
  for (const field of [
    'operationId',
    'vaultId',
    'grantId',
    'sourcePath',
    'destinationPath',
  ] as const) {
    if (own(field) !== request[field]) return unknown;
  }
  if (request.action === 'retain-and-close')
    return status === 'released' ? { status } : unknown;
  if (request.action === 'acknowledge')
    return status === 'acknowledged' ? { status } : unknown;
  if (status === 'refused') return { status };
  const revision: unknown = own('revision');
  if (
    status === 'confirmed' &&
    validNativeRevision(revision) &&
    revision !== request.revision
  )
    return { status, revision };
  return unknown;
}

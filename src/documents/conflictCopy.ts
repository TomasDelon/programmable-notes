import type { SourceWitness } from '../editor/sourceWitness';

export interface ConflictCopyWitness {
  readonly sessionId: string;
  readonly local: SourceWitness;
  readonly diskRevision: string;
  readonly vaultLabel: string;
}

export interface ConflictCopyResult {
  readonly durabilityWarning?: boolean;
  readonly status:
    'created' | 'refused' | 'uncertain' | 'matching' | 'different' | 'absent';
  readonly path: string;
  readonly message: string;
}

export interface ConflictCopyRequest {
  vaultId: string;
  path: string;
  source: string;
  copy: { action: 'publish' | 'inspect'; operationId: number };
}

export function decodeConflictCopy(
  input: ConflictCopyRequest,
  reply: unknown,
): ConflictCopyResult {
  const { path, vaultId, copy } = input;
  const uncertain: ConflictCopyResult = {
    status: 'uncertain',
    path,
    message:
      'Copy creation is unconfirmed. Inspect the destination before trying again.',
  };
  if (!reply || typeof reply !== 'object') return uncertain;
  const proto = Object.getPrototypeOf(reply);
  if (proto !== null && proto !== Object.prototype) return uncertain;
  const r = Object.getOwnPropertyDescriptors(reply);
  const read = (key: string) => r[key]?.value;
  if (
    read('vaultId') !== vaultId ||
    read('path') !== path ||
    read('operationId') !== copy.operationId
  )
    return uncertain;
  if (Reflect.ownKeys(reply).length !== 5) return uncertain;
  if (
    copy.action === 'publish' &&
    read('status') === 'created' &&
    typeof read('durabilityWarning') === 'boolean'
  ) {
    return {
      status: 'created',
      durabilityWarning: read('durabilityWarning'),
      path,
      message: read('durabilityWarning')
        ? 'Copy created. Its directory could not be synced.'
        : 'Copy created.',
    };
  }
  if (
    copy.action === 'publish' &&
    read('status') === 'refused' &&
    ['conflict', 'rejected', 'io'].includes(read('code'))
  ) {
    return {
      status: 'refused',
      path,
      message:
        read('code') === 'conflict'
          ? 'The destination is occupied. Choose an unused name.'
          : 'Copy creation was refused.',
    };
  }
  if (copy.action === 'inspect' && read('status') === 'inspected') {
    switch (read('contents')) {
      case 'not-dispatched':
        return {
          status: 'refused',
          path,
          message:
            'The native writer retired this attempt before publication. You can start a new copy attempt.',
        };
      case 'refused':
        return {
          status: 'refused',
          path,
          message:
            'The native writer confirmed the earlier copy was refused. Choose an unused filename.',
        };
      case 'match':
        return {
          status: 'matching',
          path,
          message:
            'The destination currently contains the exact text from this attempt.',
        };
      case 'different':
        return {
          status: 'different',
          path,
          message:
            'The destination currently has different contents. Choose an unused name.',
        };
      case 'absent':
        return {
          status: 'absent',
          path,
          message:
            'The destination is currently absent. You can start a new copy attempt.',
        };
    }
  }
  return uncertain;
}

import { describe, expect, it } from 'vitest';
import {
  decodeVaultMove,
  type VaultMoveRequest,
} from '../../src/documents/vaultMove';

describe('native move receipts', () => {
  const request: VaultMoveRequest = {
    action: 'move',
    vaultId: '1'.repeat(32),
    operationId: '1'.repeat(16) + '0'.repeat(15) + '1',
    grantId: 'grant',
    revision: 'before',
    sourcePath: 'a.md',
    destinationPath: 'new.md',
  };
  const { vaultId, operationId, grantId, sourcePath, destinationPath } =
    request;
  const echoed = { vaultId, operationId, grantId, sourcePath, destinationPath };
  it('accepts only exact terminal replies for the issued action and operation', () => {
    expect(
      decodeVaultMove(request, {
        ...echoed,
        status: 'confirmed',
        revision: 'after',
      }),
    ).toEqual({ status: 'confirmed', revision: 'after' });
    expect(decodeVaultMove(request, { ...echoed, status: 'refused' })).toEqual({
      status: 'refused',
    });
    for (const bad of [
      { revision: request.revision },
      { grantId: 'another' },
      { sourcePath: 'different.md' },
      { destinationPath: 'wrong.md' },
      { vaultId: 'foreign' },
      { operationId: 'previous' },
      { extra: true },
      { status: 'acknowledged' },
    ]) {
      expect(
        decodeVaultMove(request, {
          ...echoed,
          status: 'confirmed',
          revision: 'after',
          ...bad,
        }),
      ).toEqual({ status: 'uncertain' });
    }
    const ack = { ...request, action: 'acknowledge' } as const;
    expect(decodeVaultMove(ack, { ...echoed, status: 'acknowledged' })).toEqual(
      { status: 'acknowledged' },
    );
    expect(decodeVaultMove(ack, { ...echoed, status: 'refused' })).toEqual({
      status: 'uncertain',
    });
  });
});

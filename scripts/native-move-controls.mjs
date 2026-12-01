import assert from 'node:assert/strict';

/** Correctly shaped requests with no authority; never touches a real vault. */
export const moveRegistrationRequests = [
  { action: 'list', vaultId: 'forged-vault' },
  {
    action: 'inspect-pending',
    vaultId: 'forged-vault',
    operationId: '1'.repeat(32),
  },
  {
    action: 'acknowledge-pending',
    vaultId: 'forged-vault',
    operationId: '1'.repeat(32),
    observationId: '2'.repeat(32),
  },
  ...['move', 'inspect', 'acknowledge', 'retain-and-close'].map((action) => ({
    action,
    vaultId: 'forged-vault',
    operationId: '1'.repeat(32),
    grantId: '1'.repeat(32),
    revision: '2'.repeat(32),
    sourcePath: 'source.md',
    destinationPath: 'destination.md',
  })),
];

export async function verifyMoveRegistration(invoke, preview) {
  for (const input of moveRegistrationRequests) {
    const reply = await invoke('move_vault_file', { input });
    if (!preview) {
      assert.deepEqual(reply, {
        ok: false,
        error: 'Unknown or replaced vault session; select a vault again',
      });
    } else {
      assert.deepEqual(Object.keys(reply).sort(), ['error', 'ok']);
      assert.equal(reply.ok, false);
      assert.equal(typeof reply.error, 'string');
      assert.match(
        reply.error,
        /not allowed|not permitted|denied|no host capabilities/i,
      );
    }
  }
  return moveRegistrationRequests.length;
}

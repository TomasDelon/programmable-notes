import assert from 'node:assert/strict';
import test from 'node:test';
import {
  moveRegistrationRequests,
  verifyMoveRegistration,
} from '../../scripts/native-move-controls.mjs';

test('all move actions distinguish actual editor scope refusal from preview denial', async () => {
  const calls = [];
  assert.equal(
    await verifyMoveRegistration(async (command, args) => {
      calls.push({ command, args });
      return {
        ok: false,
        error: 'Unknown or replaced vault session; select a vault again',
      };
    }, false),
    7,
  );
  assert.deepEqual(
    calls.map((c) => c.args.input),
    moveRegistrationRequests,
  );
  assert(calls.every((c) => c.command === 'move_vault_file'));
  assert.equal(
    await verifyMoveRegistration(
      async () => ({ ok: false, error: 'not allowed' }),
      true,
    ),
    7,
  );
});

test('missing commands, malformed replies and a successful preview are never accepted as denial', async () => {
  for (const preview of [false, true]) {
    for (const reply of [
      { ok: false, error: 'Command not found' },
      { ok: true, value: {} },
      { ok: false, error: null },
      { ok: false, error: 'not allowed', extra: true },
    ]) {
      await assert.rejects(verifyMoveRegistration(async () => reply, preview));
    }
  }
  await assert.rejects(
    verifyMoveRegistration(
      async () => ({ ok: false, error: 'not allowed' }),
      false,
    ),
  );
  await assert.rejects(
    verifyMoveRegistration(
      async () => ({
        ok: false,
        error: 'Unknown or replaced vault session; select a vault again',
      }),
      true,
    ),
  );
});

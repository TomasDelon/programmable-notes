import assert from 'node:assert/strict';
import test from 'node:test';
import { runObservationRegistration } from '../../scripts/native-observation-registration.mjs';

function fixture(failPreview = false) {
  const calls = [];
  let preview = false;
  const ports = {
    launch: async (args) => {
      calls.push(['launch', args]);
      preview = args[0] === '--security-probe';
    },
    close: async () => {
      calls.push(['close']);
    },
    invoke: async (command, args) => {
      calls.push(['invoke', command, args]);
      if (preview)
        return failPreview
          ? { ok: true, value: 'unexpected authority' }
          : { ok: false, error: 'not allowed on window preview' };
      if (command === 'host_probe')
        return { ok: true, value: 'editor-host-only' };
      if (command === 'desktop_context_read')
        return {
          ok: true,
          value: {
            status: 'missing',
            context: {
              schema: 1,
              display: {
                mode: 'source',
                theme: 'dark',
                showComponentSource: false,
                corePlugins: { math: true, react: true },
              },
              lastVaultHint: null,
            },
            warning: null,
            writable: true,
          },
        };
      if (
        command === 'desktop_context_write' ||
        command === 'create_vault_directory'
      )
        return {
          ok: false,
          error: 'Unknown or replaced vault session; select a vault again',
        };
      if (command === 'observe_document')
        return {
          ok: true,
          value: { status: 'unavailable', reason: 'retired' },
        };
      return { ok: false, error: 'Unknown document authorization' };
    },
  };
  return { ports, calls };
}

test('registration-only journey uses both real-shell arguments and exact command probes without starting a payload or service', async () => {
  const f = fixture();
  const result = await runObservationRegistration(f.ports);
  assert.deepEqual(result, {
    editorCommands: 7,
    previewDenials: 7,
    sessionsClosed: 2,
  });
  assert.deepEqual(
    f.calls.filter((c) => c[0] === 'launch'),
    [
      ['launch', ['--security-editor']],
      ['launch', ['--security-probe']],
    ],
  );
  assert.equal(f.calls.filter((c) => c[0] === 'close').length, 2);
  for (const name of [
    'observe_document',
    'watch_document',
    'poll_document_watch',
    'unwatch_document',
    'desktop_context_read',
    'desktop_context_write',
    'create_vault_directory',
  ])
    assert.equal(
      f.calls.filter((c) => c[0] === 'invoke' && c[1] === name).length,
      2,
    );
  const commands = f.calls.filter((c) => c[0] === 'invoke').map((c) => c[1]);
  assert(
    !commands.some((c) =>
      [
        'start_preview',
        'save_document',
        'choose_vault',
        'open_documents',
        'recovery_draft',
      ].includes(c),
    ),
  );
  assert.deepEqual(
    f.calls.filter(
      (c) => c[0] === 'invoke' && c[1] === 'create_vault_directory',
    ),
    [false, true].map(() => [
      'invoke',
      'create_vault_directory',
      {
        input: {
          vaultId: 'forged-vault',
          operationId: '0123456789abcdef0123456789abcdef',
          path: 'registration-only-folder',
        },
      },
    ]),
  );
});

for (const preview of [false, true]) {
  test(`directory registration rejects missing, malformed or wrong-authority ${preview ? 'preview' : 'editor'} replies and closes the session`, async () => {
    for (const reply of [
      { ok: true, value: { status: 'created' } },
      { ok: false, error: 'Command not found' },
      {
        ok: false,
        error: 'invalid args input for command create_vault_directory',
      },
      {
        ok: false,
        error: preview
          ? 'Unknown or replaced vault session; select a vault again'
          : 'not allowed',
      },
      {
        ok: false,
        error: preview
          ? 'not allowed'
          : 'Unknown or replaced vault session; select a vault again',
        extra: true,
      },
      { ok: false, error: null },
    ]) {
      const f = fixture();
      const invoke = f.ports.invoke;
      let activePreview = false;
      const launch = f.ports.launch;
      f.ports.launch = async (args) => {
        activePreview = args[0] === '--security-probe';
        await launch(args);
      };
      f.ports.invoke = async (command, args) => {
        const value = await invoke(command, args);
        return command === 'create_vault_directory' && activePreview === preview
          ? reply
          : value;
      };
      await assert.rejects(runObservationRegistration(f.ports), {
        code: 'ERR_ASSERTION',
      });
      assert.equal(
        f.calls.filter((c) => c[0] === 'close').length,
        preview ? 2 : 1,
      );
    }
  });
}

test('registration-only journey refuses an authorized preview call and still closes its session', async () => {
  const f = fixture(true);
  await assert.rejects(runObservationRegistration(f.ports));
  assert.equal(f.calls.filter((c) => c[0] === 'close').length, 2);
});

test('registration-only journey rejects a nonfresh context receipt before preview launch', async () => {
  for (const status of ['ready', 'unavailable']) {
    const f = fixture();
    const invoke = f.ports.invoke;
    f.ports.invoke = async (command, args) => {
      const result = await invoke(command, args);
      if (command === 'desktop_context_read') {
        result.value.status = status;
        if (status === 'unavailable') {
          result.value.warning =
            'Saved workspace preferences could not be read safely. Existing state was retained.';
          result.value.writable = false;
        }
      }
      return result;
    };
    await assert.rejects(runObservationRegistration(f.ports), {
      code: 'ERR_ASSERTION',
    });
    assert.equal(f.calls.filter((c) => c[0] === 'launch').length, 1);
    assert.equal(f.calls.filter((c) => c[0] === 'close').length, 1);
  }
});

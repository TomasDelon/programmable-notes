/** Narrow real registered-IPC witness; no authored payload, service or workload. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstat, readFile, readlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  verifyEditorObservationCommands,
  verifyEditorContextCommands,
  verifyPreviewContextCommands,
  verifyPreviewObservationCommands,
} from './native-observation-controls.mjs';
import { admitInstalledProfile } from './native-shared-profile.mjs';

async function verifyDirectoryRegistration(invoke, preview) {
  // This well-shaped request has no selected vault authority. The editor must
  // reach scope refusal before filesystem work; the preview must fail its ACL.
  const result = await invoke('create_vault_directory', {
    input: {
      vaultId: 'forged-vault',
      operationId: '0123456789abcdef0123456789abcdef',
      path: 'registration-only-folder',
    },
  });
  if (!preview) {
    assert.deepEqual(result, {
      ok: false,
      error: 'Unknown or replaced vault session; select a vault again',
    });
    return;
  }
  assert.deepEqual(Object.keys(result).sort(), ['error', 'ok']);
  assert.equal(result.ok, false);
  assert.equal(typeof result.error, 'string');
  assert.match(
    result.error,
    /not allowed|not permitted|denied|no host capabilities/i,
  );
}

export async function runObservationRegistration(ports) {
  let sessionsClosed = 0;
  for (const preview of [false, true]) {
    try {
      await ports.launch([preview ? '--security-probe' : '--security-editor']);
      const role = await ports.invoke('host_probe');
      if (preview) {
        assert.equal(role.ok, false);
        assert.equal(typeof role.error, 'string');
        assert.match(
          role.error,
          /not allowed|not permitted|denied|no host capabilities/i,
        );
        await verifyPreviewObservationCommands(ports.invoke);
        await verifyPreviewContextCommands(ports.invoke);
        await verifyDirectoryRegistration(ports.invoke, true);
      } else {
        assert.deepEqual(role, { ok: true, value: 'editor-host-only' });
        await verifyEditorObservationCommands(ports.invoke);
        const context = await verifyEditorContextCommands(ports.invoke);
        assert.equal(
          context.status,
          'missing',
          'Fresh admitted context must remain absent',
        );
        await verifyDirectoryRegistration(ports.invoke, false);
      }
    } finally {
      await ports.close();
      sessionsClosed++;
    }
  }
  return { editorCommands: 7, previewDenials: 7, sessionsClosed };
}

async function main() {
  assert.equal(process.argv.length, 2);
  assert.equal(process.getuid(), 1001);
  assert.equal(process.geteuid(), 1001);
  assert.equal(process.env.HOME, '/home/pn-local-20261128');
  assert.equal(process.env.NATIVE_DISPOSABLE_PROFILE, '1');
  assert.equal(process.env.NATIVE_SHARED_JOURNEY, 'registration');
  const payload = dirname(dirname(process.execPath));
  assert.match(payload, /^\/tmp\/pn-shared-observer-[A-Za-z0-9]{6}$/);
  const binary = join(payload, 'bin/registration-app');
  const metadata = await lstat(binary);
  assert(
    metadata.isFile() &&
      !metadata.isSymbolicLink() &&
      metadata.uid === 1000 &&
      metadata.nlink === 1 &&
      !(metadata.mode & 0o6022),
  );
  const output = resolve(
    dirname(process.env.NATIVE_SHARED_EVIDENCE),
    'native-observation-registration.json',
  );
  assert.match(
    output,
    /^\/home\/pn-local-20261128\/evidence-[A-Za-z0-9]{6}\/native-observation-registration\.json$/,
  );
  const profile = await admitInstalledProfile();
  const retained = profile.retained;
  // The admitted profile fixes this XDG root. Never inspect the account's default
  // config. The empty shell has no product bootstrap/late close negotiation;
  // these calls may reserve native authority without racing guard negotiation.
  const contextDirectory = join(
    process.env.XDG_CONFIG_HOME,
    'dev.programmablenotes.app',
  );
  await assert.rejects(lstat(contextDirectory), { code: 'ENOENT' });
  const wrapper = join(dirname(output), 'registration-driver');
  const pidFile = join(dirname(output), 'registration.pid');
  await writeFile(
    wrapper,
    `#!/bin/sh\nprintf '%s\\n' "$$" > '${pidFile}'\nexec '${binary}' "$@"\n`,
    { flag: 'wx', mode: 0o700 },
  );
  const result = {
    schema: 1,
    result: 'failed',
    failure: 'unfinished',
    diagnosticBinarySha256: createHash('sha256')
      .update(await readFile(binary))
      .digest('hex'),
    editorCommands: 0,
    previewDenials: 0,
    sessionsClosed: 0,
    retainedEntries: retained.entries,
    retainedPreserved: false,
    defaultRetainedEntries: profile.defaultRetainedEntries,
    defaultRetainedPreserved: false,
    contextConfigAbsent: false,
    scope:
      'Test-feature empty-shell registered editor/preview IPC; no authored code, process isolation or production runtime acceptance',
  };
  let protocol;
  try {
    process.env.NATIVE_BINARY = wrapper;
    protocol = await import('./native-webdriver-lib.mjs');
    await protocol.preflight();
    Object.assign(
      result,
      await runObservationRegistration({
        invoke: protocol.invoke,
        close: protocol.close,
        async launch(args) {
          await profile.beforeLaunch();
          await protocol.launch(args);
          const pid = Number(await readFile(pidFile, 'utf8'));
          assert(Number.isSafeInteger(pid) && pid > 0);
          assert.equal(await readlink(`/proc/${pid}/exe`), binary);
          const stat = await readFile(`/proc/${pid}/stat`, 'utf8');
          await profile.assertProcess(
            pid,
            stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19],
          );
        },
      }),
    );
    result.result = 'passed';
    result.failure = 'none';
  } catch {
    result.failure = 'registered-ipc-or-driver';
    process.exitCode = 1;
  } finally {
    try {
      await protocol?.close();
    } catch {
      result.result = 'failed';
      result.failure = 'driver-close';
      process.exitCode = 1;
    }
    try {
      await profile.assertPreserved();
      await assert.rejects(lstat(contextDirectory), { code: 'ENOENT' });
      result.contextConfigAbsent = true;
      result.retainedPreserved = true;
      result.defaultRetainedPreserved = true;
    } catch {
      result.result = 'failed';
      result.failure = 'retained-data';
      process.exitCode = 1;
    }
    await writeFile(output, JSON.stringify(result, null, 2) + '\n', {
      flag: 'wx',
      mode: 0o600,
    });
  }
  console.log(
    result.result === 'passed'
      ? 'NATIVE_OBSERVATION_REGISTRATION_PASS'
      : 'NATIVE_OBSERVATION_REGISTRATION_FAILED',
  );
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await main().catch(() => {
    console.error('NATIVE_OBSERVATION_REGISTRATION_REFUSED');
    process.exitCode = 1;
  });
}

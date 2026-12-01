import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import test from 'node:test';

test('every authored native view installs termination and browser refusals before publication', async () => {
  const child = await readFile('src-tauri/src/inline_child.rs', 'utf8');
  const guard = child.indexOf('preview_browser_guards::install(&webkit)');
  const termination = child.indexOf('connect_web_process_terminated');
  const publication = child.indexOf('webview.load_html(html)');
  assert.ok(guard > 0 && termination > guard && publication > termination);
  assert.doesNotMatch(
    child,
    /with_ipc_handler|with_initialization_script|with_custom_protocol/,
  );
});

test('authored inline commands stay out of the default desktop capability', async () => {
  const base = JSON.parse(await readFile('src-tauri/tauri.conf.json', 'utf8'));
  const runtime = JSON.parse(
    await readFile('src-tauri/tauri.inline-runtime.conf.json', 'utf8'),
  );
  const editor = JSON.parse(
    await readFile('src-tauri/capabilities/editor.json', 'utf8'),
  );
  assert.deepEqual(base.app.security.capabilities, ['editor']);
  assert.ok(
    editor.permissions.every(
      (p) => !JSON.stringify(p).includes('native-runtime-'),
    ),
  );
  assert.equal(runtime.bundle.active, false);
  assert.deepEqual(runtime.app.security.capabilities[1].windows, ['editor']);
  assert.deepEqual(runtime.app.security.capabilities[1].webviews, ['editor']);
});

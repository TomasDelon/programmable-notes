import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
const read = (path) => readFile(path, 'utf8');
test('fixed local proof needs both an explicit build feature and separate editor-only diagnostic ACL', async () => {
  const normal = JSON.parse(await read('src-tauri/tauri.conf.json'));
  const diagnostic = JSON.parse(
    await read('src-tauri/tauri.inline-fixture.conf.json'),
  );
  assert.deepEqual(normal.app.security.capabilities, ['editor']);
  assert.equal(diagnostic.app.security.capabilities[0], 'editor');
  assert.equal(diagnostic.app.security.capabilities.length, 2);
  const capability = diagnostic.app.security.capabilities[1];
  assert.equal(capability.identifier, 'local-inline-fixture');
  assert.deepEqual(capability.windows, ['editor']);
  assert.deepEqual(capability.webviews, ['editor']);
  assert.deepEqual(capability.permissions, [
    'allow-native-inline-start',
    'allow-native-inline-layout',
    'allow-native-inline-stop',
  ]);
  const cargo = await read('src-tauri/Cargo.toml');
  assert.match(cargo, /required-features = \["local-inline-fixture"\]/);
  assert.doesNotMatch(cargo, /default\s*=\s*\[.*local-inline-fixture/);
  const main = await read('src-tauri/src/main.rs');
  for (const command of ['start', 'layout', 'stop']) {
    assert.match(
      main,
      new RegExp(
        `#\\[cfg\\(all\\(target_os = "linux", feature = "local-inline-fixture"\\)\\)\\]\\s+local_inline::native_inline_${command}`,
      ),
    );
  }
  const editor = JSON.parse(await read('src-tauri/capabilities/editor.json'));
  assert.equal(
    editor.permissions.some((permission) =>
      permission.includes('native-inline'),
    ),
    false,
  );
});
test('child retains native admission and stdin barrier before GTK; local helper supplies no author inputs', async () => {
  const helper = await read('src-tauri/src/bin/local_inline_fixture.rs');
  assert.ok(
    helper.indexOf('admission::verify()?') <
      helper.indexOf('fixed_child::child()'),
  );
  assert.match(helper, /uid == 0/);
  assert.match(helper, /geteuid\(\).*!= uid/);
  const child = await read(
    'scripts/native-inline-react-v1/host/src/fixed_child.rs',
  );
  assert.ok(child.indexOf('stdin().take(65)') < child.indexOf('gtk::init()'));
  assert.match(child, /with_focused\(false\)/);
  assert.doesNotMatch(
    child,
    /with_ipc_handler|evaluate_script|native_documents/,
  );
  const host = await read('src-tauri/src/local_inline.rs');
  assert.match(host, /supervisor.start\(&executable, &xid.to_string\(\)\)/);
  assert.doesNotMatch(host, /Command::new|std::env::set_var|native_documents/);
  const product = await read('src/product/ProductRoot.tsx');
  assert.match(product, /enabled: false/);
});

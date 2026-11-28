import assert from 'node:assert/strict';
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readFile,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import test from 'node:test';
import ts from 'typescript';

const source = await readFile(
  'scripts/run-native-shared-editor-local.sh',
  'utf8',
);
const scripts = [
  'native-shared-editor.mjs',
  'native-shared-recovery.mjs',
  'native-shared-external.mjs',
  'native-observation-registration.mjs',
  'native-observation-controls.mjs',
  'native-recovery-record.mjs',
  'native-shared-profile.mjs',
  'native-webdriver-lib.mjs',
  'native-ui-lib.mjs',
  'native-dialog.py',
  'native-close-window.py',
];
async function fixture() {
  const root = await mkdtemp('/tmp/pn-launch-admission-');
  await chmod(root, 0o755);
  for (const dir of ['bin', 'scripts']) {
    await mkdir(join(root, dir));
    await chmod(join(root, dir), 0o755);
  }
  for (const name of ['node', 'tauri-driver']) {
    await writeFile(join(root, 'bin', name), 'Synthetic, never executed.');
    await chmod(join(root, 'bin', name), 0o755);
  }
  for (const name of scripts) {
    await writeFile(join(root, 'scripts', name), 'Synthetic, never executed.');
    await chmod(join(root, 'scripts', name), 0o644);
  }
  return root;
}
function admission(root, extra = '', journey = 'external') {
  const match = source.match(/<<'ADMISSION'\n([\s\S]*?)\nADMISSION/);
  assert.ok(match, 'Versioned payload metadata admission required');
  const functions = match[1].split('\n# Admit fixed production executable')[0];
  return spawnSync(
    '/usr/bin/python3',
    [
      '-I',
      '-c',
      `${functions}\n${extra}\nadmit_payload(sys.argv[1],sys.argv[2],int(sys.argv[3]))`,
      root,
      journey,
      String(process.getuid()),
    ],
    { encoding: 'utf8' },
  );
}
test('metadata admission accepts only the complete ordinary byte-only payload', async () => {
  const root = await fixture();
  const result = admission(root);
  assert.equal(result.status, 0, result.stderr);
});
for (const mode of [0o4755, 0o2755, 0o777, 0o700])
  test(`metadata admission refuses executable mode ${mode.toString(8)}`, async () => {
    const root = await fixture();
    await chmod(join(root, 'bin/node'), mode);
    assert.notEqual(admission(root).status, 0);
  });
test('metadata admission refuses a hard-linked executable', async () => {
  const root = await fixture();
  await link(
    join(root, 'bin/node'),
    join(await mkdtemp('/tmp/pn-launch-alias-'), 'alias'),
  );
  assert.notEqual(admission(root).status, 0);
});
test('metadata admission refuses a symlinked unexpected module', async () => {
  const root = await fixture();
  await symlink('/dev/null', join(root, 'scripts/json.py'));
  assert.notEqual(admission(root).status, 0);
});
test('metadata admission refuses capability metadata and metadata-read failures', async () => {
  const root = await fixture();
  for (const extra of [
    "real_listxattr=os.listxattr\nos.listxattr=lambda path,**k:['security.capability'] if path.endswith('/bin/node') else real_listxattr(path,**k)",
    "real_listxattr=os.listxattr\ndef denied(path,**k):\n    if path.endswith('/bin/node'): raise PermissionError('Synthetic capability-read refusal')\n    return real_listxattr(path,**k)\nos.listxattr=denied",
  ])
    assert.notEqual(admission(root, extra).status, 0);
});
test('registration payload must be explicit and has the same privilege metadata gate', async () => {
  const root = await fixture();
  assert.notEqual(admission(root, '', 'registration').status, 0);
  await writeFile(
    join(root, 'bin/registration-app'),
    'Synthetic, never executed.',
  );
  await chmod(join(root, 'bin/registration-app'), 0o755);
  assert.equal(admission(root, '', 'registration').status, 0);
  assert.notEqual(admission(root).status, 0);
  await chmod(join(root, 'bin/registration-app'), 0o4755);
  assert.notEqual(admission(root, '', 'registration').status, 0);
});
test('all administrative Python starts in isolated mode', () => {
  for (const call of source.matchAll(/\/usr\/bin\/python3([^\n]*)/g))
    assert.match(call[1], /^ -I(?: |$)/);
});
test('the retained role must keep its exact primary group and locked password', () => {
  assert.match(source, /id -g "\$pn_role"\) == "\$pn_uid"/);
  assert.match(source, /id -G "\$pn_role"\) == "\$pn_uid"/);
  assert.match(source, /passwd -S "\$pn_role"/);
  assert.match(source, /unlocked-account/);
});

test('actual chooser and close invocations use the absolute isolated Python interpreter', async () => {
  for (const [path, count] of [
    ['scripts/native-ui-lib.mjs', 1],
    ['scripts/native-shared-editor.mjs', 3],
  ]) {
    const ast = ts.createSourceFile(
      path,
      await readFile(path, 'utf8'),
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.JS,
    );
    let found = 0;
    function visit(node) {
      if (
        ts.isCallExpression(node) &&
        node.expression.getText(ast) === 'execFileSync'
      ) {
        const command = node.arguments[0],
          args = node.arguments[1];
        if (
          command &&
          ts.isStringLiteral(command) &&
          command.text.endsWith('python3')
        ) {
          found++;
          assert.equal(command.text, '/usr/bin/python3');
          assert(args && ts.isArrayLiteralExpression(args));
          assert.equal(args.elements[0].text, '-I');
        }
      }
      ts.forEachChild(node, visit);
    }
    if (path === 'scripts/native-ui-lib.mjs') {
      const dialog = ast.statements.find(
        (node) =>
          ts.isFunctionDeclaration(node) && node.name?.text === 'dialog',
      );
      assert(dialog && dialog.body, 'Actual dialog helper inspected');
      visit(dialog.body);
    } else visit(ast);
    assert.equal(found, count, 'All exercised Python callsites inspected');
  }
});

test('isolated Python refuses a controlled user-site startup payload', async () => {
  const version = spawnSync(
    '/usr/bin/python3',
    [
      '-I',
      '-c',
      "import sys; print('python'+str(sys.version_info.major)+'.'+str(sys.version_info.minor))",
    ],
    { encoding: 'utf8' },
  );
  assert.equal(version.status, 0, version.stderr);
  for (const isolated of [false, true]) {
    const root = await mkdtemp('/tmp/pn-python-site-control-');
    const home = join(root, 'home'),
      base = join(root, 'userbase'),
      marker = join(root, 'startup-marker');
    await mkdir(home, { mode: 0o700 });
    const site = join(base, 'lib', version.stdout.trim(), 'site-packages');
    await mkdir(site, { recursive: true, mode: 0o700 });
    await writeFile(
      join(site, 'controlled.pth'),
      `import pathlib; pathlib.Path(${JSON.stringify(marker)}).write_text('loaded',encoding='utf8')\n`,
      { flag: 'wx', mode: 0o600 },
    );
    const run = spawnSync(
      '/usr/bin/python3',
      [...(isolated ? ['-I'] : []), '-c', 'pass'],
      {
        cwd: home,
        env: {
          HOME: home,
          PYTHONUSERBASE: base,
          PATH: '/usr/bin:/bin',
          LANG: 'C.UTF-8',
        },
        encoding: 'utf8',
      },
    );
    assert.equal(run.status, 0, run.stderr);
    if (isolated) await assert.rejects(readFile(marker), { code: 'ENOENT' });
    else assert.equal(await readFile(marker, 'utf8'), 'loaded');
  }
});

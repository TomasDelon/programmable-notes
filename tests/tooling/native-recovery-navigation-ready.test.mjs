import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import ts from 'typescript';
const source = readFileSync(
  new URL('../../scripts/native-shared-recovery.mjs', import.meta.url),
  'utf8',
);
const ast = ts.createSourceFile(
    'recovery.mjs',
    source,
    ts.ScriptTarget.Latest,
    true,
  ),
  functions = new Map();
function visit(node) {
  if (ts.isFunctionDeclaration(node) && node.name)
    functions.set(node.name.text, node.getText(ast));
  ts.forEachChild(node, visit);
}
visit(ast);
function deferred() {
  let resolve;
  const promise = new Promise((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}
function runner(sandbox) {
  return runInNewContext(
    [...functions]
      .filter(([name]) =>
        [
          'recoveryNavigationTrace',
          'observeRecoveryDialog',
          'closedRecoveryDialogObservation',
          'recoveryDialog',
        ].includes(name),
      )
      .map(([, body]) => body)
      .join('\n') + '\nrecoveryDialog',
    sandbox,
  );
}
function fixture({ closedForever = false } = {}) {
  const gate = deferred(),
    waiting = deferred(),
    actions = [],
    logs = [],
    phases = [];
  const original = Error('Original navigation acknowledgement failure');
  let expanded = false,
    reads = 0;
  const run = runner({
    assert,
    stage: async (value) => phases.push(value),
    console: { error: (line) => logs.push(line) },
    sync: async (script) => {
      if (script.includes('recoveryNavigationTrace'))
        return script.includes("('install')")
          ? { open: false, target: null }
          : null;
      if (script.includes('observeRecoveryDialog')) return null;
      if (script.includes('MDX source')) return true;
      if (script.includes('Recovery version')) return true;
      assert(script.includes('Close navigation'));
      reads++;
      return expanded;
    },
    chord: async (key) => {
      assert.equal(key, '\\');
      actions.push('chord:' + key);
    },
    clickButton: async (label) => {
      actions.push(label);
      if (label === 'Recover a copy')
        assert(
          expanded,
          'Recover action must await actual expanded acknowledgement',
        );
      else assert.equal(label, 'Open navigation');
    },
    waitFor: async (observe) => {
      if (await observe()) return;
      waiting.resolve('waiting');
      if (closedForever) throw original;
      await gate.promise;
      assert.equal(await observe(), true);
    },
  });
  return {
    run,
    gate,
    waiting,
    actions,
    logs,
    phases,
    original,
    get reads() {
      return reads;
    },
    expand() {
      expanded = true;
    },
  };
}
test('Recovery waits for public navigation commit after the one Open click before invoking Recover', async () => {
  const f = fixture(),
    execution = f.run();
  const first = await Promise.race([
    f.waiting.promise,
    execution.then(
      () => 'finished',
      () => 'failed',
    ),
  ]);
  assert.equal(first, 'waiting');
  assert.deepEqual(f.actions, ['chord:\\']);
  assert(f.reads >= 2);
  f.expand();
  f.gate.resolve();
  await execution;
  assert.deepEqual(f.actions, ['chord:\\', 'Recover a copy']);
  assert.equal(f.logs.length, 0);
  assert(
    f.phases.indexOf('recovery_dialog_navigation_ready') <
      f.phases.indexOf('recovery_dialog_action'),
  );
});
test('closed navigation fails after one Open click and preserves the exact acknowledgement error', async () => {
  const f = fixture({ closedForever: true });
  await assert.rejects(f.run(), (error) => error === f.original);
  assert.deepEqual(f.actions, ['chord:\\']);
  assert.equal(f.phases.at(-1), 'recovery_dialog_navigation_ready');
  assert.equal(f.logs.length, 1);
  assert(f.logs[0].startsWith('NATIVE_RECOVERY_DIALOG_OBSERVATION '));
});
test('normal Recovery has no temporary event hook, expando, success logging, focus repair or alternate wait budget', () => {
  assert(
    !/recoveryNavigationTrace|__pnRecovery|addEventListener|removeEventListener|NATIVE_RECOVERY_NAVIGATION_TRACE/.test(
      source,
    ),
  );
  const dialog = functions.get('recoveryDialog');
  assert(dialog);
  assert(!/\b(focus|setTimeout|requestAnimationFrame)\s*\(/.test(dialog));
  const tree = ts.createSourceFile(
    'dialog.mjs',
    dialog,
    ts.ScriptTarget.Latest,
    true,
  );
  function check(node) {
    if (
      ts.isCallExpression(node) &&
      ['sync', 'waitFor'].includes(node.expression.getText(tree))
    )
      assert.equal(node.arguments.length, 1);
    ts.forEachChild(node, check);
  }
  check(tree);
});

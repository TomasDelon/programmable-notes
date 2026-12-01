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
function fixture(patch = {}) {
  const state = {
      expanded: false,
      focused: true,
      windowFocused: true,
      source: true,
      title: 'primary.mdx',
      visible: true,
      opacity: '1',
      occluded: false,
      rect: { left: 10, top: 20, width: 200, height: 100 },
      ...patch,
    },
    actions = [],
    logs = [],
    phases = [];
  const line = {},
    other = {},
    parent = { parentElement: null },
    field = {
      parentElement: parent,
      contains: (value) => value === line || value === field,
      getBoundingClientRect: () => state.rect,
    };
  const document = {
    get activeElement() {
      return state.focused ? field : other;
    },
    hasFocus: () => state.windowFocused,
    querySelectorAll: () => [],
    elementFromPoint: () => (state.occluded ? other : line),
    querySelector(selector) {
      if (selector === '[aria-label="MDX source"]')
        return state.source ? field : null;
      if (selector === '[aria-label="Document title"]')
        return { textContent: state.title };
      if (selector === '[aria-label="Close navigation"]')
        return state.expanded ? { getAttribute: () => 'true' } : null;
      if (selector === '[aria-label="Recovery version"]:not(:disabled)')
        return {};
      return null;
    },
  };
  const sandbox = {
    assert,
    console: { error: (line) => logs.push(line) },
    stage: async (value) => phases.push(value),
    sync: async (script) =>
      runInNewContext(`(function(){${script}})()`, {
        document,
        innerWidth: 800,
        innerHeight: 600,
        getComputedStyle: () => ({
          display: state.visible ? 'block' : 'none',
          visibility: 'visible',
          opacity: state.opacity,
          color: 'rgb(1,1,1)',
        }),
      }),
    chord: async (key) => {
      assert.equal(key, '\\');
      actions.push('chord:' + key);
      state.expanded = true;
    },
    clickButton: async (label) => {
      assert.equal(
        label,
        'Recover a copy',
        'No pointer alternative for keyboard journey',
      );
      assert(state.expanded);
      actions.push(label);
    },
    waitFor: async (observe) => assert.equal(await observe(), true),
  };
  const declarations = [
    'observeRecoveryDialog',
    'closedRecoveryDialogObservation',
    'recoveryDialog',
  ]
    .map((name) => functions.get(name))
    .join('\n');
  return {
    state,
    actions,
    logs,
    phases,
    sandbox,
    run: () => runInNewContext(declarations + '\nrecoveryDialog', sandbox)(),
  };
}
test('closed navigation uses exactly one ordinary keyboard chord before unchanged acknowledgement/Recovery controls', async () => {
  const f = fixture();
  await f.run();
  assert.deepEqual(f.actions, ['chord:\\', 'Recover a copy']);
  assert.equal(f.logs.length, 0);
  assert.deepEqual(f.phases, [
    'recovery_dialog_navigation_state',
    'recovery_dialog_navigation_open',
    'recovery_dialog_navigation_ready',
    'recovery_dialog_action',
    'recovery_dialog_version_ready',
  ]);
});
for (const [name, patch] of [
  ['unknown focus', { focused: false }],
  ['window not focused', { windowFocused: false }],
  ['missing Source', { source: false }],
  ['wrong title', { title: 'other.mdx' }],
  ['hidden Source', { visible: false }],
  ['transparent Source', { opacity: '0' }],
  ['covered Source', { occluded: true }],
  [
    'offscreen Source',
    { rect: { left: -100, top: 20, width: 200, height: 100 } },
  ],
])
  test('keypress refuses ' + name + ' with no input or fallback', async () => {
    const f = fixture(patch);
    await assert.rejects(f.run(), /Current painted Source owner required/);
    assert.deepEqual(f.actions, []);
    assert.equal(f.logs.length, 1);
    assert.equal(f.phases.at(-1), 'recovery_dialog_navigation_open');
  });
test('already-open navigation sends no keyboard/pointer input and preserves Recovery/version checks', async () => {
  const f = fixture({ expanded: true, focused: false, source: false });
  await f.run();
  assert.deepEqual(f.actions, ['Recover a copy']);
  assert.equal(f.logs.length, 0);
});
test('keyboard acknowledgement still waits for the public commit and never sends a second chord', async () => {
  const f = fixture(),
    gate = deferred(),
    waiting = deferred();
  f.sandbox.chord = async (key) => {
    assert.equal(key, '\\');
    f.actions.push('chord:' + key);
  };
  f.sandbox.waitFor = async (observe) => {
    if (await observe()) return;
    waiting.resolve();
    await gate.promise;
    assert.equal(await observe(), true);
  };
  const execution = f.run();
  const first = await Promise.race([
    waiting.promise.then(() => 'waiting'),
    execution.then(
      () => 'finished',
      () => 'failed',
    ),
  ]);
  assert.equal(first, 'waiting');
  assert.deepEqual(f.actions, ['chord:\\']);
  f.state.expanded = true;
  gate.resolve();
  await execution;
  assert.deepEqual(f.actions, ['chord:\\', 'Recover a copy']);
});
test('chord refusal or acknowledgement failure preserves the first error without alternate input', async () => {
  for (const failure of ['chord', 'ack']) {
    const f = fixture(),
      original = Error('first');
    f.sandbox.chord = async (key) => {
      f.actions.push('chord:' + key);
      if (failure === 'chord') throw original;
    };
    f.sandbox.waitFor = async () => {
      throw original;
    };
    await assert.rejects(f.run(), (error) => error === original);
    assert.deepEqual(f.actions, ['chord:\\']);
    assert.equal(f.logs.length, 1);
  }
});
test('keyboard journey has no pointer fallback, DOM hooks/focus repair or new wait budgets', () => {
  const dialog = functions.get('recoveryDialog');
  assert(dialog.includes("await chord('\\\\')"));
  assert(
    !/clickButton\('Open navigation'\)|openNavigationPointer|\.focus\(|addEventListener|setTimeout/.test(
      dialog,
    ),
  );
  const tree = ts.createSourceFile(
    'dialog.mjs',
    dialog,
    ts.ScriptTarget.Latest,
    true,
  );
  let chords = 0;
  function check(node) {
    if (ts.isCallExpression(node)) {
      const name = node.expression.getText(tree);
      if (name === 'chord') chords++;
      if (['sync', 'waitFor'].includes(name))
        assert.equal(node.arguments.length, 1);
    }
    ts.forEachChild(node, check);
  }
  check(tree);
  assert.equal(chords, 1);
});

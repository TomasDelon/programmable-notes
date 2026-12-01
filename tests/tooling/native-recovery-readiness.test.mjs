import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import ts from 'typescript';

const source = readFileSync(
  new URL('../../scripts/native-shared-recovery.mjs', import.meta.url),
  'utf8',
);
const start = source.indexOf(
  "        await stage('recovery_restart_discovery');",
);
const end = source.indexOf('        await exactInventory(retained);', start);
assert(start > 0 && end > start);
const restart = source.slice(start, end);
const ast = ts.createSourceFile(
  'recovery.mjs',
  source,
  ts.ScriptTarget.Latest,
  true,
);
let dialog;
const functions = new Map();
function find(node) {
  if (ts.isFunctionDeclaration(node) && node.name)
    functions.set(node.name.text, node.getText(ast));
  if (ts.isFunctionDeclaration(node) && node.name?.text === 'recoveryDialog')
    dialog = node.getText(ast);
  ts.forEachChild(node, find);
}
find(ast);
assert(dialog);
function deferred() {
  let resolve;
  const promise = new Promise((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}
function dom(state) {
  const field = {
    contains: (element) => element === field,
    parentElement: null,
    getBoundingClientRect: () => ({
      left: 10,
      top: 20,
      width: 200,
      height: 100,
    }),
  };
  const toggle = {
    getAttribute: (name) =>
      name === 'aria-label'
        ? state.closed
          ? 'Open navigation'
          : 'Close navigation'
        : String(!state.closed),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  return {
    hasFocus: () => true,
    elementFromPoint: () => field,
    get activeElement() {
      return state.focused ? field : {};
    },
    querySelector(selector) {
      if (selector === 'button[aria-controls="notes-navigation"]')
        return toggle;
      if (selector === '[aria-label="MDX source"]')
        return state.source ? field : null;
      if (selector === '[aria-label="Document title"]')
        return { textContent: state.title };
      if (selector === '[aria-label="Open navigation"]')
        return state.closed ? { getAttribute: () => 'false' } : null;
      if (selector === '[aria-label="Close navigation"]')
        return !state.closed ? { getAttribute: () => 'true' } : null;
      if (selector === '[aria-label="Recovery version"]:not(:disabled)')
        return state.recovery ? { disabled: false } : null;
      throw Error('Unexpected public observation selector');
    },
  };
}

test('actual Recovery restart waits for natural Source ownership before its unchanged navigation/dialog actions', async () => {
  const gate = deferred(),
    waiting = deferred();
  const state = {
    source: false,
    focused: false,
    closed: true,
    title: 'primary.mdx',
    recovery: false,
    owner: false,
  };
  const actions = [];
  const document = dom(state);
  const sandbox = {
    assert,
    first: 1,
    original: 'Exact original',
    stage: async (name) => actions.push(name),
    start: async () => 2,
    chooseAndOpen: async () => {
      state.source = true;
    },
    sourceShows: async (expected) => {
      assert.equal(expected, 'Exact original');
      assert.equal(state.source, true);
    },
    sync: async (script, args = []) =>
      runInNewContext(`(function(){${script}}).apply(null,args)`, {
        document,
        args,
        innerWidth: 800,
        innerHeight: 600,
        getComputedStyle: () => ({
          display: 'block',
          visibility: 'visible',
          opacity: '1',
          color: 'rgb(0,0,0)',
        }),
      }),
    waitFor: async (observe) => {
      if (await observe()) return;
      actions.push('owner-wait');
      waiting.resolve();
      await gate.promise;
      assert.equal(
        await observe(),
        true,
        'Natural owner and closed navigation required',
      );
    },
    chord: async (key) => {
      assert.equal(key, '\\');
      assert.equal(state.owner, true);
      actions.push('chord:' + key);
      state.closed = false;
    },
    clickButton: async (name) => {
      actions.push('click:' + name);
      assert.equal(
        state.owner,
        true,
        'Recovery navigation opened before the Source owner settled',
      );
      if (name === 'Open navigation') state.closed = false;
      else if (name === 'Recover a copy') state.recovery = true;
      else assert.fail('Unexpected public action');
    },
  };
  const execution = runInNewContext(
    `${dialog}\n(async()=>{${restart}})()`,
    sandbox,
  );
  const reached = await Promise.race([
    waiting.promise.then(() => 'waiting'),
    execution.then(
      () => 'opened',
      () => 'opened',
    ),
  ]);
  assert.equal(
    reached,
    'waiting',
    'Source DOM/text alone must not admit Recovery navigation',
  );
  assert.equal(state.source, true);
  assert.equal(state.owner, false);
  assert(!actions.some((action) => action.startsWith('click:')));
  state.owner = true;
  state.focused = true;
  state.closed = true;
  gate.resolve();
  await execution;
  assert.deepEqual(
    actions.filter(
      (action) => action.startsWith('click:') || action.startsWith('chord:'),
    ),
    ['chord:\\', 'click:Recover a copy'],
  );
  assert(
    actions.indexOf('recovery_restart_source_owner') <
      actions.indexOf('recovery_restart_dialog'),
  );
  assert.equal(state.recovery, true);
});

function ownerObservation() {
  const from = source.indexOf(
      "        await stage('recovery_restart_source_owner');",
    ),
    to = source.indexOf(
      "        await stage('recovery_restart_dialog');",
      from,
    );
  assert(from > 0 && to > from);
  const fragment = source.slice(from, to);
  const tree = ts.createSourceFile(
    'owner.mjs',
    fragment,
    ts.ScriptTarget.Latest,
    true,
  );
  const templates = [];
  function visit(node) {
    if (ts.isNoSubstitutionTemplateLiteral(node)) templates.push(node.text);
    ts.forEachChild(node, visit);
  }
  visit(tree);
  assert.equal(templates.length, 1);
  return { fragment, tree, script: templates[0] };
}
for (const [name, patch, expected] of [
  ['confirmed joint owner', {}, true],
  ['Source DOM without focus', { focused: false }, false],
  ['another note title', { title: 'other.mdx' }, false],
  ['navigation still open', { closed: false }, false],
  ['missing Source', { source: false }, false],
])
  test(
    'Recovery owner observation rejects ' +
      name +
      ' unless all public conditions match',
    () => {
      const { script } = ownerObservation();
      const state = {
        source: true,
        focused: true,
        closed: true,
        title: 'primary.mdx',
        ...patch,
      };
      assert.equal(
        runInNewContext(`(function(){${script}})()`, { document: dom(state) }),
        expected,
      );
    },
  );

test('new owner stage is observation only and keeps the existing wait budget and Recovery controls', () => {
  const { fragment, tree, script } = ownerObservation();
  const calls = [];
  function visit(node) {
    if (ts.isCallExpression(node)) {
      const name = node.expression.getText(tree);
      calls.push(name);
      if (name === 'waitFor' || name === 'sync')
        assert.equal(node.arguments.length, 1, 'Existing default wait budget');
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  assert.deepEqual(calls, ['stage', 'waitFor', 'sync']);
  assert(
    !/\b(focus|click|keys|invoke|setTimeout|requestAnimationFrame)\s*\(/.test(
      fragment,
    ),
  );
  const predicate = ts.createSourceFile(
    'observation.mjs',
    script,
    ts.ScriptTarget.Latest,
    true,
  );
  function readOnly(node) {
    if (ts.isCallExpression(node)) {
      const name = ts.isIdentifier(node.expression)
        ? node.expression.text
        : ts.isPropertyAccessExpression(node.expression)
          ? node.expression.name.text
          : null;
      assert(
        ['Boolean', 'querySelector', 'contains', 'getAttribute'].includes(name),
        'Only public read-only observations',
      );
    }
    if (ts.isBinaryExpression(node))
      assert(
        !(
          node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
          node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
        ),
      );
    ts.forEachChild(node, readOnly);
  }
  readOnly(predicate);
  const navigationBranch = ts.createSourceFile(
    'dialog.mjs',
    dialog,
    ts.ScriptTarget.Latest,
    true,
  );
  let guardedOpen = false;
  function branch(node) {
    if (
      ts.isIfStatement(node) &&
      node.expression.getText(navigationBranch) === '!open'
    )
      guardedOpen = node.thenStatement
        .getText(navigationBranch)
        .includes("await chord('\\\\')");
    ts.forEachChild(node, branch);
  }
  branch(navigationBranch);
  assert(guardedOpen);
  assert(dialog.includes("await clickButton('Recover a copy')"));
  assert(dialog.includes('[aria-label="Recovery version"]:not(:disabled)'));
});

for (const step of [
  'navigation_state',
  'navigation_open',
  'navigation_ready',
  'action',
  'version_ready',
])
  test(
    'Recovery failure records only closed diagnostics at ' +
      step +
      ' and rethrows the exact first error',
    async () => {
      const error = Error('PRIVATE source /outside/path identity'),
        logs = [],
        actions = [];
      let phase = 'recovery_restart_dialog',
        snapshotReads = 0,
        navigationReads = 0;
      const sample = {
        formPresent: false,
        versionPresent: false,
        versionEnabled: false,
        navExpanded: false,
        sourceFocused: false,
        recoverButtonPresent: true,
        recoverButtonDisabled: false,
        optionCount: 0,
        private: 'PRIVATE',
      };
      const sandbox = {
        assert,
        console: { error: (line) => logs.push(line) },
        stage: async (value) => {
          phase = value;
        },
        sync: async (script) => {
          if (script.includes('observeRecoveryDialog')) {
            snapshotReads++;
            return sample;
          }
          if (script.includes('MDX source')) return true;
          if (script.includes('Close navigation')) {
            if (step === 'navigation_state') throw error;
            return navigationReads++ > 0;
          }
          return true;
        },
        chord: async (key) => {
          assert.equal(key, '\\');
          actions.push('chord:' + key);
          if (step === 'navigation_open') throw error;
        },
        clickButton: async (label) => {
          actions.push(label);
          if (
            (step === 'navigation_open' && label === 'Open navigation') ||
            (step === 'action' && label === 'Recover a copy')
          )
            throw error;
        },
        waitFor: async (observe) => {
          if (phase === 'recovery_dialog_' + step) throw error;
          assert.equal(await observe(), true);
        },
      };
      const declarations = [
        'observeRecoveryDialog',
        'closedRecoveryDialogObservation',
      ]
        .map((name) => functions.get(name) ?? '')
        .join('\n');
      const run = runInNewContext(
        `${declarations}\n${dialog}\nrecoveryDialog`,
        sandbox,
      );
      await assert.rejects(run(), (reason) => reason === error);
      assert.equal(phase, 'recovery_dialog_' + step);
      assert.equal(snapshotReads, 1);
      const failureLogs = logs.filter((line) =>
        line.startsWith('NATIVE_RECOVERY_DIALOG_OBSERVATION '),
      );
      assert.equal(failureLogs.length, 1);
      logs.splice(0, logs.length, ...failureLogs);
      assert(!logs[0].includes('PRIVATE'));
      assert(!logs[0].includes('/outside'));
      assert(logs[0].startsWith('NATIVE_RECOVERY_DIALOG_OBSERVATION '));
      const value = JSON.parse(
        logs[0].slice('NATIVE_RECOVERY_DIALOG_OBSERVATION '.length),
      );
      assert.equal(value.phase, phase);
      assert.equal(value.status, 'observed');
      assert.equal(value.optionCount, 0);
      assert(!('private' in value));
      assert.deepEqual(
        actions,
        step === 'navigation_state'
          ? []
          : ['navigation_open', 'navigation_ready'].includes(step)
            ? ['chord:\\']
            : ['chord:\\', 'Recover a copy'],
      );
    },
  );

test('Recovery diagnostic failure or console failure never replaces the original action error', async () => {
  for (const broken of ['snapshot', 'console']) {
    const original = Error('original'),
      logs = [];
    const sandbox = {
      assert,
      stage: async () => {},
      sync: async (script) => {
        if (script.includes('observeRecoveryDialog')) {
          if (broken === 'snapshot') throw Error('secondary');
          return {
            formPresent: false,
            versionPresent: false,
            versionEnabled: false,
            navExpanded: false,
            sourceFocused: false,
            recoverButtonPresent: true,
            recoverButtonDisabled: false,
            optionCount: 0,
          };
        }
        return script.includes('MDX source');
      },
      chord: async () => {
        throw original;
      },
      clickButton: async () => {
        throw original;
      },
      waitFor: async () => {},
      console: {
        error: (line) => {
          logs.push(line);
          if (broken === 'console') throw Error('tertiary');
        },
      },
    };
    const declarations = [
      'observeRecoveryDialog',
      'closedRecoveryDialogObservation',
    ]
      .map((name) => functions.get(name) ?? '')
      .join('\n');
    const run = runInNewContext(
      `${declarations}\n${dialog}\nrecoveryDialog`,
      sandbox,
    );
    await assert.rejects(run(), (error) => error === original);
    const failureLogs = logs.filter((line) =>
      line.startsWith('NATIVE_RECOVERY_DIALOG_OBSERVATION '),
    );
    assert.equal(failureLogs.length, 1);
    const value = JSON.parse(
      failureLogs[0].slice('NATIVE_RECOVERY_DIALOG_OBSERVATION '.length),
    );
    assert.equal(
      value.status,
      broken === 'snapshot' ? 'unavailable' : 'observed',
    );
    assert.equal(value.phase, 'recovery_dialog_navigation_open');
  }
});

test('Recovery failure projection returns fixed booleans and bounded option count without content or identities', () => {
  const field = { contains: (active) => active === field };
  const document = {
    activeElement: field,
    querySelectorAll: () => [
      { textContent: 'PRIVATE unrelated /path' },
      { textContent: 'Recover a copy', disabled: true },
    ],
    querySelector: (selector) => {
      if (selector === '[role="dialog"][aria-label="Recover a copy"]')
        return { private: 'PRIVATE' };
      if (selector === '[aria-label="Recovery version"]')
        return {
          disabled: false,
          options: { length: 5000 },
          value: 'PRIVATE_ID',
        };
      if (selector === '[aria-label="MDX source"]') return field;
      if (selector === '[aria-label="Close navigation"]')
        return { getAttribute: () => 'true' };
      throw Error('Unexpected fixed selector');
    },
  };
  const project = runInNewContext(
    `${functions.get('observeRecoveryDialog')}\nobserveRecoveryDialog`,
    { document },
  );
  const value = project();
  assert.deepEqual(JSON.parse(JSON.stringify(value)), {
    formPresent: true,
    versionPresent: true,
    versionEnabled: true,
    navExpanded: true,
    sourceFocused: true,
    recoverButtonPresent: true,
    recoverButtonDisabled: true,
    optionCount: 66,
  });
  assert(!JSON.stringify(value).includes('PRIVATE'));
  const close = runInNewContext(
    `${functions.get('closedRecoveryDialogObservation')}\nclosedRecoveryDialogObservation`,
  );
  assert.equal(
    close({ ...value, source: 'PRIVATE', path: '/private', id: 'PRIVATE_ID' })
      .status,
    'observed',
  );
  assert(
    !JSON.stringify(
      close({
        ...value,
        source: 'PRIVATE',
        path: '/private',
        id: 'PRIVATE_ID',
      }),
    ).includes('PRIVATE'),
  );
  for (const invalid of [
    null,
    [],
    {},
    { ...value, formPresent: 1 },
    ...[-1, 67, 1.5, NaN, '4'].map((optionCount) => ({
      ...value,
      optionCount,
    })),
  ])
    assert.deepEqual(JSON.parse(JSON.stringify(close(invalid))), {
      status: 'unavailable',
    });
});

for (const expanded of [false, true])
  test(
    'successful Recovery navigation emits no failure diagnostics and preserves conditional opening: ' +
      expanded,
    async () => {
      const actions = [],
        phases = [];
      let observations = 0,
        navigationOpen = expanded;
      const sandbox = {
        assert,
        stage: async (value) => phases.push(value),
        chord: async (key) => {
          assert.equal(key, '\\');
          actions.push('chord:' + key);
          navigationOpen = true;
        },
        clickButton: async (label) => {
          actions.push(label);
          if (label === 'Open navigation') navigationOpen = true;
        },
        waitFor: async (observe) => assert.equal(await observe(), true),
        sync: async (script) => {
          assert(!script.includes('observeRecoveryDialog'));
          return script.includes('Close navigation') ? navigationOpen : true;
        },
        console: {
          error: (line) => {
            if (line.startsWith('NATIVE_RECOVERY_DIALOG_OBSERVATION '))
              observations++;
          },
        },
      };
      const run = runInNewContext(`${dialog}\nrecoveryDialog`, sandbox);
      await run();
      assert.deepEqual(
        actions,
        expanded ? ['Recover a copy'] : ['chord:\\', 'Recover a copy'],
      );
      assert.equal(observations, 0);
      assert.deepEqual(
        phases,
        expanded
          ? [
              'recovery_dialog_navigation_state',
              'recovery_dialog_navigation_ready',
              'recovery_dialog_action',
              'recovery_dialog_version_ready',
            ]
          : [
              'recovery_dialog_navigation_state',
              'recovery_dialog_navigation_open',
              'recovery_dialog_navigation_ready',
              'recovery_dialog_action',
              'recovery_dialog_version_ready',
            ],
      );
    },
  );

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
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
);
function declaration(name) {
  const found = [];
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === name)
      found.push(node);
    ts.forEachChild(node, visit);
  }
  visit(ast);
  assert.equal(found.length, 1, 'One actual nested observer helper required');
  return found[0].getText(ast);
}
function fixture({ open = false, available = true, versionReady = true } = {}) {
  const calls = [];
  let recoveryClicked = false;
  // Translated-offscreen sidebar content still has layout rectangles and is not
  // necessarily inert. Neither property establishes public navigation readiness.
  const recover = {
    textContent: 'Recover a copy',
    closest: () => null,
    getClientRects: () => [{ left: -1000, top: 0, width: 280, height: 40 }],
  };
  const document = {
    querySelectorAll: () => (available ? [recover] : []),
    querySelector(selector) {
      if (selector === '[aria-label="Close navigation"]')
        return open ? { getAttribute: () => 'true' } : null;
      if (selector === '[aria-label="Recovery version"]:not(:disabled)')
        return recoveryClicked && versionReady ? {} : null;
      return null;
    },
  };
  const sync = async (script) =>
    script.includes('MDX source')
      ? true
      : runInNewContext(`(()=>{${script}})()`, { document });
  const clickButton = async (label) => {
    calls.push('click:' + label);
    if (label === 'Open navigation') {
      assert.equal(open, false, 'Do not toggle already open navigation');
      open = true;
      return;
    }
    assert.equal(label, 'Recover a copy');
    if (!available) throw Error('recovery_action_unavailable');
    if (!open) throw Error('offscreen_recovery_action');
    recoveryClicked = true;
  };
  const waitFor = async (observe) => {
    calls.push(recoveryClicked ? 'wait:version' : 'wait:navigation');
    if (!(await observe())) throw Error('recovery_version_unavailable');
  };
  const run = runInNewContext(
    `${declaration('observeRecoveryDialog')}\n${declaration('closedRecoveryDialogObservation')}\n(${declaration('recoveryDialog')})`,
    {
      assert,
      sync,
      chord: async (key) => {
        assert.equal(key, '\\');
        calls.push('chord:' + key);
        assert.equal(open, false);
        open = true;
      },
      clickButton,
      waitFor,
      stage: async () => {},
      console: { error: () => {} },
    },
  );
  return { calls, run, recover };
}

test('actual recovery helper opens public navigation before an offscreen nonzero-rect recovery action', async () => {
  const f = fixture();
  assert.equal(f.recover.getClientRects().length, 1);
  assert.equal(f.recover.closest('[inert]'), null);
  await f.run();
  assert.deepEqual(f.calls, [
    'chord:\\',
    'wait:navigation',
    'click:Recover a copy',
    'wait:version',
  ]);
});

test('actual recovery helper does not toggle navigation that is already publicly open', async () => {
  const f = fixture({ open: true });
  await f.run();
  assert.deepEqual(f.calls, [
    'wait:navigation',
    'click:Recover a copy',
    'wait:version',
  ]);
});

test('actual recovery helper preserves failure when the public recovery action is unavailable', async () => {
  const f = fixture({ available: false });
  await assert.rejects(f.run(), /recovery_action_unavailable/);
  assert.deepEqual(f.calls, [
    'chord:\\',
    'wait:navigation',
    'click:Recover a copy',
  ]);
});

test('actual recovery helper still requires the enabled recovery version control', async () => {
  const f = fixture({ open: true, versionReady: false });
  await assert.rejects(f.run(), /recovery_version_unavailable/);
  assert.deepEqual(f.calls, [
    'wait:navigation',
    'click:Recover a copy',
    'wait:version',
  ]);
});

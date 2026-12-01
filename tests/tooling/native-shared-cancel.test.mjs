import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
const source = readFileSync(
  new URL('../../scripts/native-shared-editor.mjs', import.meta.url),
  'utf8',
);
function declaration(name) {
  const match = source.match(
    new RegExp(`(?:async )?function ${name}\\([^]*?^}`, 'm'),
  );
  assert(match, `${name} exists`);
  return match[0];
}
test('initial cancellation uses real existing chooser cancel before unchanged reselect and editor journey', async () => {
  const events = [];
  const view = {
    chooseReady: true,
    sourceAbsent: true,
    titleAbsent: true,
    previewAbsent: true,
    noteRowsAbsent: true,
    grantUiAbsent: true,
  };
  const sandbox = {
    assert,
    Buffer,
    actionableButton: runInNewContext(
      `${declaration('actionableButton')}\nactionableButton`,
    ),
    stage: 'startup',
    file: 'synthetic',
    original: '\uFEFF# Original\r\n',
    clickButton: async (label) => events.push(['click', label]),
    rootPid: async () => 123,
    dialog: (...args) => events.push(['dialog', ...args]),
    sync: async () => view,
    waitFor: async (observe) => assert.equal(await observe(), true),
    readFile: async () => Buffer.from('\uFEFF# Original\r\n'),
    checkpoint: async (name) => events.push(['checkpoint', name]),
  };
  const check = runInNewContext(
    `${declaration('verifyInitialChooserCancellation')}\nverifyInitialChooserCancellation`,
    sandbox,
  );
  const result = await check();
  assert.deepEqual(events, [
    ['click', 'Choose local vault'],
    ['dialog', 123, 'cancel', 'Choose local vault', ''],
    ['checkpoint', 'actual-initial-os-chooser-cancelled-empty'],
  ]);
  assert.equal(
    Object.values(result).every((value) => value === true),
    true,
  );
  assert.equal(Object.keys(result).length, 8);
  const insertion = source.indexOf(
    'cancellationResult = await verifyInitialChooserCancellation();',
  );
  assert(insertion > 0);
  assert(
    source
      .slice(insertion - 55, insertion)
      .includes("if (journey === 'editor')"),
  );
  assert(source.indexOf('await chooseAndOpen();', insertion) > insertion);
});
test('cancelled chooser requires actionable public Choose and rejects leaked document or vault UI', async () => {
  for (const bad of [
    'chooseReady',
    'sourceAbsent',
    'titleAbsent',
    'previewAbsent',
    'noteRowsAbsent',
    'grantUiAbsent',
  ]) {
    const view = {
      chooseReady: true,
      sourceAbsent: true,
      titleAbsent: true,
      previewAbsent: true,
      noteRowsAbsent: true,
      grantUiAbsent: true,
      [bad]: false,
    };
    let read = false,
      checkpoint = false;
    const sandbox = {
      assert,
      Buffer,
      actionableButton: runInNewContext(
        `${declaration('actionableButton')}\nactionableButton`,
      ),
      stage: 'startup',
      file: 'synthetic',
      original: 'Exact',
      clickButton: async () => {},
      rootPid: async () => 123,
      dialog: () => {},
      sync: async () => view,
      waitFor: async (observe) => {
        if (!(await observe())) throw Error('observation_deadline');
      },
      readFile: async () => {
        read = true;
        return Buffer.from('Exact');
      },
      checkpoint: async () => {
        checkpoint = true;
      },
    };
    const check = runInNewContext(
      `${declaration('verifyInitialChooserCancellation')}\nverifyInitialChooserCancellation`,
      sandbox,
    );
    await assert.rejects(check(), /observation_deadline/);
    assert.equal(read, false);
    assert.equal(checkpoint, false);
  }
});

test('initial cancellation rejects a changed fixture before its checkpoint', async () => {
  let checkpoint = false;
  const sandbox = {
    assert,
    Buffer,
    stage: 'startup',
    file: 'synthetic',
    original: 'Exact',
    actionableButton: runInNewContext(
      `${declaration('actionableButton')}\nactionableButton`,
    ),
    clickButton: async () => {},
    rootPid: async () => 123,
    dialog: () => {},
    sync: async () => ({
      chooseReady: true,
      sourceAbsent: true,
      titleAbsent: true,
      previewAbsent: true,
      noteRowsAbsent: true,
      grantUiAbsent: true,
    }),
    waitFor: async (observe) => assert.equal(await observe(), true),
    readFile: async () => Buffer.from('Changed'),
    checkpoint: async () => {
      checkpoint = true;
    },
  };
  const check = runInNewContext(
    `${declaration('verifyInitialChooserCancellation')}\nverifyInitialChooserCancellation`,
    sandbox,
  );
  await assert.rejects(check(), { code: 'ERR_ASSERTION' });
  assert.equal(checkpoint, false);
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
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
  assert.ok(match, `${name} is defined`);
  return match[0];
}

test('failure classification accepts only closed diagnostic categories', () => {
  const classify = runInNewContext(
    `${declaration('classifyFailure')}\nclassifyFailure`,
  );
  const webdriver = (error) =>
    new Error(
      JSON.stringify({ value: { error, message: 'PRIVATE RAW DIAGNOSTIC' } }),
    );
  for (const [kind, expected] of [
    ['session not created', 'webdriver_session_not_created'],
    ['unknown error', 'webdriver_unknown_error'],
    ['invalid session id', 'webdriver_invalid_session_id'],
    ['no such window', 'webdriver_no_such_window'],
    ['timeout', 'webdriver_timeout'],
    ['invalid argument', 'webdriver_invalid_argument'],
    ['no such element', 'webdriver_other'],
    ['element click intercepted', 'webdriver_element_click_intercepted'],
    ['element not interactable', 'webdriver_element_not_interactable'],
    ['stale element reference', 'webdriver_stale_element_reference'],
    ['javascript error', 'webdriver_javascript_error'],
    ['PRIVATE RAW DIAGNOSTIC', 'other'],
    ['constructor', 'other'],
    [{ toString: 'unknown error' }, 'other'],
  ])
    assert.equal(classify(webdriver(kind)), expected);
  assert.equal(
    classify(new Error('observation_deadline')),
    'observation_deadline',
  );
  assert.equal(
    classify(Object.assign(new Error('PRIVATE'), { code: 'ERR_ASSERTION' })),
    'assertion',
  );
  for (const error of [
    new Error('PRIVATE'),
    null,
    undefined,
    {},
    new Error('{'),
    new Error('x'.repeat(65_537)),
  ]) {
    assert.equal(classify(error), 'other');
  }
});

test('startup phase advances immediately before each existing observation', async () => {
  for (const failAt of [
    'driver_session',
    'pid_identity',
    'executable_identity',
    'process_capture',
    'product_ready',
    null,
  ]) {
    const seen = [];
    const context = {
      startupPhase: 'not_started',
      installed: '/usr/bin/programmable-notes',
      profile: null,
      assert,
      protocol: { launch: async () => observe('driver_session') },
      rootPid: async () => {
        observe('pid_identity');
        return 123;
      },
      readlink: async () => {
        observe('executable_identity');
        return '/usr/bin/programmable-notes';
      },
      capture: async () => observe('process_capture'),
      waitFor: async (observeReady) => {
        observe('product_ready');
        assert.equal(await observeReady(), true);
      },
      sync: async () => true,
    };
    function observe(phase) {
      assert.equal(context.startupPhase, phase);
      seen.push(phase);
      if (failAt === phase) throw new Error('controlled failure');
    }
    const start = runInNewContext(`${declaration('start')}\nstart`, context);
    if (failAt) {
      await assert.rejects(start(), /controlled failure/);
      assert.equal(context.startupPhase, failAt);
    } else {
      assert.equal(await start(), 123);
      assert.equal(context.startupPhase, 'complete');
      assert.deepEqual(seen, [
        'driver_session',
        'pid_identity',
        'executable_identity',
        'process_capture',
        'product_ready',
      ]);
    }
  }
});

test('OS failures expose only exact closed errno categories', () => {
  const classify = runInNewContext(
    `${declaration('classifyFailure')}\nclassifyFailure`,
  );
  for (const [code, expected] of [
    ['EPERM', 'os_eperm'],
    ['EACCES', 'os_eacces'],
    ['ENOENT', 'os_enoent'],
    ['ESRCH', 'os_esrch'],
  ]) {
    assert.equal(
      classify(Object.assign(new Error('PRIVATE RAW DIAGNOSTIC'), { code })),
      expected,
    );
  }
  for (const code of ['PRIVATE', 'eperm', 'constructor', 1, {}]) {
    assert.equal(
      classify(Object.assign(new Error('PRIVATE RAW DIAGNOSTIC'), { code })),
      'other',
    );
  }
});

test('local profile admission and actual process checks precede product readiness', async () => {
  for (const failAt of ['admission', 'identity', null]) {
    const seen = [];
    const owned = new Map();
    const observe = (name) => {
      seen.push(name);
      if (name === failAt) throw Error('profile refused');
    };
    const context = {
      startupPhase: 'not_started',
      installed: '/usr/bin/programmable-notes',
      owned,
      assert,
      profile: {
        beforeLaunch: async () => observe('admission'),
        assertProcess: async (pid, start) => {
          assert.equal(pid, 123);
          assert.equal(start, 'exact-start');
          observe('identity');
        },
      },
      protocol: { launch: async () => observe('launch') },
      rootPid: async () => 123,
      readlink: async () => '/usr/bin/programmable-notes',
      capture: async () => {
        owned.set(123, 'exact-start');
        observe('capture');
      },
      waitFor: async () => observe('ready'),
      sync: async () => true,
    };
    const start = runInNewContext(`${declaration('start')}\nstart`, context);
    if (failAt) await assert.rejects(start(), /profile refused/);
    else assert.equal(await start(), 123);
    assert.deepEqual(
      seen,
      failAt === 'admission'
        ? ['admission']
        : failAt === 'identity'
          ? ['admission', 'launch', 'capture', 'identity']
          : ['admission', 'launch', 'capture', 'identity', 'ready'],
    );
  }
});

test('failure catch records a safe category and receipt exposes only derived fields', () => {
  const catchBody = source.match(
    /} catch \(error\) {\n {2}\/\/ Never expose[^\n]*\n([^]*?)\n} finally {/,
  );
  assert.ok(catchBody, 'main failure handler is inspected');
  const context = {
    error: new Error('PRIVATE RAW DIAGNOSTIC'),
    failureKind: 'none',
    stage: 'installed_startup',
    console: { error: () => {} },
    process: {},
  };
  runInNewContext(
    `${declaration('classifyFailure')}\n${declaration('classifyAssertion')}\n${catchBody[1]}`,
    context,
  );
  assert.equal(context.failureKind, 'other');
  assert.equal(context.process.exitCode, 1);
  const receipt = source.match(/JSON\.stringify\(\s*({[^]*?}),\s*null,\s*2,/);
  assert.ok(receipt);
  const record = runInNewContext(`(${receipt[1]})`, {
    passed: false,
    stage: 'installed_startup',
    startupPhase: 'driver_session',
    failureKind: context.failureKind,
    assertionKind: context.assertionKind,
    sourcePhase: 'not_started',
    fixtureId: 'pn-native-shared-TEST01',
    journey: 'editor',
    recoveryResult: null,
    externalResult: null,
    profileResult: null,
    readabilityResult: null,
    interruptionState: 'not_started',
    binarySha256: 'a'.repeat(64),
    checkpoints: [],
    cleanupVerified: true,
    forcedCleanup: false,
  });
  assert.equal(record.startupPhase, 'driver_session');
  assert.equal(record.failureKind, 'other');
  assert.equal(record.assertionKind, 'none');
  assert.equal(record.sourcePhase, 'not_started');
  assert.equal(record.journey, 'editor');
  assert.equal(record.fixtureId, 'pn-native-shared-TEST01');
  assert.equal(record.interruptionState, 'not_started');
  assert.equal(record.recovery, null);
  assert.ok(!JSON.stringify(record).includes('PRIVATE'));
});

test('assertion diagnostics never expose arbitrary error text', () => {
  const classify = runInNewContext(
    `${declaration('classifyAssertion')}\nclassifyAssertion`,
  );
  for (const [message, expected] of [
    [
      'Expected real WebDriver element\nPRIVATE actual',
      'element_reference_missing',
    ],
    ['Original mode preserved\nPRIVATE actual', 'original_mode_mismatch'],
    ['PRIVATE source/path', 'assertion_other'],
    ['Expected real WebDriver element PRIVATE', 'assertion_other'],
  ])
    assert.equal(classify({ code: 'ERR_ASSERTION', message }), expected);
  for (const error of [null, {}, new Error('PRIVATE')])
    assert.equal(classify(error), 'none');
});

test('real strict assertion messages classify without publishing actual values', () => {
  const classify = runInNewContext(
    `${declaration('classifyAssertion')}\nclassifyAssertion`,
  );
  for (const [actual, expected, label, kind] of [
    [
      'undefined',
      'string',
      'Expected real WebDriver element',
      'element_reference_missing',
    ],
    [384, 416, 'Original mode preserved', 'original_mode_mismatch'],
  ]) {
    let error;
    try {
      assert.equal(actual, expected, label);
    } catch (caught) {
      error = caught;
    }
    assert.ok(error);
    assert.equal(classify(error), kind);
  }
});

test('synthetic original starts at exact 0640 even under private launcher umask', () => {
  const start = source.indexOf('await writeFile(file, original,');
  const end = source.indexOf('const wrapper =', start);
  assert.ok(start > 0 && end > start);
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import assert from 'node:assert/strict';
    import { chmod, mkdtemp, writeFile, stat } from 'node:fs/promises';
    process.umask(0o077);
    const directory = await mkdtemp('/tmp/pn-fixture-mode-regression-');
    const file = directory + '/primary.mdx', original = 'synthetic';
    ${source.slice(start, end)}
    assert.equal((await stat(file)).mode & 0o777, 0o640);
    assert.equal((await stat(directory)).mode & 0o777, 0o700);
  `,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(result.status, 0, result.stderr);
});

test('background failure observation returns only exact match, closed save state and focus', async () => {
  const field = {
    querySelectorAll: () => [
      { textContent: '\uFEFF# Synthetic' },
      { textContent: 'Line' },
      { textContent: '' },
    ],
    contains: () => true,
  };
  let status = 'Saved to file';
  const observe = runInNewContext(
    `${declaration('observeSource')}\nobserveSource`,
    {
      sync: (script, args) =>
        runInNewContext(`(function(){${script}}).apply(null,args)`, {
          args,
          document: {
            activeElement: {},
            querySelector: (selector) =>
              selector.includes('MDX source') ? field : { textContent: status },
          },
        }),
    },
  );
  const result = await observe('\uFEFF# Synthetic\r\nLine\n');
  assert.deepEqual(JSON.parse(JSON.stringify(result)), {
    sourceMatches: true,
    saveState: 'Saved to file',
    focused: true,
  });
  status = 'PRIVATE SOURCE OR ERROR';
  const unknown = await observe('different');
  assert.deepEqual(JSON.parse(JSON.stringify(unknown)), {
    sourceMatches: false,
    saveState: 'unknown',
    focused: true,
  });
  assert(!JSON.stringify(unknown).includes('PRIVATE'));
});

test('native button click waits for on-screen, painted, uniquely hit-tested target before pointer input', async () => {
  let frame = -1,
    clickedAt = -1;
  const ancestor = { parentElement: null };
  const child = {};
  const button = {
    disabled: false,
    textContent: 'other.mdx',
    parentElement: ancestor,
    getAttribute: () => 'Open other.mdx',
    closest: () => null,
    getClientRects: () => [{}],
    getBoundingClientRect: () => ({
      left: frame === 0 ? -110 : 100,
      right: frame === 0 ? -10 : 200,
      top: 100,
      bottom: 130,
      width: 100,
      height: 30,
    }),
    contains: (element) => element === child,
  };
  const document = {
    querySelectorAll: () => [button],
    elementFromPoint: () => (frame === 3 ? child : {}),
  };
  const locate = runInNewContext(
    `${declaration('actionableButton')}\nactionableButton`,
  );
  const clickButton = runInNewContext(
    `${declaration('clickButton')}\nclickButton`,
    {
      actionableButton: locate,
      waitFor: async (predicate) => {
        for (frame = 0; frame < 4; frame++) if (await predicate()) return;
        throw Error('No actionable target');
      },
      sync: (script, args) =>
        runInNewContext(`(function(){${script}}).apply(null,args)`, {
          args,
          document,
          innerWidth: 800,
          innerHeight: 600,
          getComputedStyle: (element) => ({
            display: 'block',
            visibility: 'visible',
            opacity: element === ancestor && frame === 1 ? '0' : '1',
          }),
        }),
      click: async (element) => {
        assert.equal(element, button);
        clickedAt = frame;
      },
    },
  );
  await clickButton('Open other.mdx');
  assert.equal(clickedAt, 3);
});

test('readable text requires every glyph to be painted, in viewport and unobstructed', () => {
  let kind = 'valid';
  const ancestor = { parentElement: null };
  const node = { textContent: 'Short note' };
  const span = { parentElement: null };
  const target = {
    textContent: 'Short note',
    parentElement: ancestor,
    closest: () => null,
    contains: (hit) => hit === target,
  };
  span.parentElement = target;
  node.parentElement = span;
  let offset = 0;
  const context = {
    innerWidth: 800,
    innerHeight: 600,
    NodeFilter: { SHOW_TEXT: 4 },
    getComputedStyle: (element) => ({
      display: 'block',
      visibility: 'visible',
      opacity:
        kind === 'transparent-ancestor' && element === ancestor ? '0' : '1',
      color:
        kind === 'transparent-text' ||
        (kind === 'transparent-descendant' && element === span)
          ? 'rgba(0, 0, 0, 0)'
          : 'rgb(0, 0, 0)',
    }),
    document: {
      querySelectorAll: () =>
        kind === 'missing'
          ? []
          : kind === 'duplicate'
            ? [target, target]
            : [target],
      createTreeWalker: () => {
        let visited = false;
        return { nextNode: () => (visited ? null : ((visited = true), node)) };
      },
      createRange: () => ({
        setStart: (_node, value) => {
          offset = value;
        },
        setEnd: () => {},
        getBoundingClientRect: () => ({
          left: kind === 'offscreen' && offset === 4 ? -2 : 100 + offset * 10,
          right: 110 + offset * 10,
          top: 100,
          bottom: kind === 'clipped' && offset === 4 ? 601 : 120,
          width: kind === 'zero-range' ? 0 : 10,
          height: 20,
        }),
      }),
      elementFromPoint: () =>
        kind === 'null-hit'
          ? null
          : kind === 'overlay' && offset === 4
            ? {}
            : target,
    },
  };
  const readable = runInNewContext(
    `${declaration('readableText')}\nreadableText`,
    context,
  );
  for (kind of [
    'missing',
    'duplicate',
    'transparent-ancestor',
    'transparent-text',
    'transparent-descendant',
    'offscreen',
    'clipped',
    'zero-range',
    'null-hit',
    'overlay',
  ])
    assert.equal(readable('.fixture', 'Short note'), false, kind);
  kind = 'valid';
  assert.equal(readable('.fixture', 'Different text'), false);
  node.textContent = target.textContent = '   ';
  assert.equal(readable('.fixture', '   '), false);
  node.textContent = target.textContent = 'Short note';
  assert.equal(readable('.fixture', 'Short note'), true);
});

test('editor viewport observes inner dimensions and bounds window adjustments', async () => {
  const resize = declaration('editorViewport');
  const requested = [];
  const sizes = [
    { width: 800, height: 560 },
    { width: 800, height: 600 },
  ];
  const resizeViewport = runInNewContext(`${resize}\neditorViewport`, {
    assert,
    protocol: {
      session: 'fixed-session',
      wd: async (path, dimensions) => {
        assert.equal(path, '/session/fixed-session/window/rect');
        requested.push(dimensions);
      },
    },
    sync: async () => sizes.shift(),
  });
  await resizeViewport();
  assert.deepEqual(JSON.parse(JSON.stringify(requested)), [
    { width: 800, height: 600 },
    { width: 800, height: 640 },
  ]);
  for (const actual of [
    { width: 0, height: 0 },
    { width: 801, height: 600 },
  ]) {
    let calls = 0;
    const refused = runInNewContext(`${resize}\neditorViewport`, {
      assert,
      protocol: {
        session: 'fixed-session',
        wd: async () => {
          calls++;
        },
      },
      sync: async () => actual,
    });
    await assert.rejects(refused());
    assert(calls <= 3);
  }
});

test('editor acquisition uses the actual row and Enter while other journeys retain pointer selection', async () => {
  for (const journey of ['editor', 'external', 'recovery']) {
    const actions = [];
    const row = { opaqueElement: 'fixed-row' };
    const acquire = runInNewContext(
      `${declaration('chooseAndOpen')}\nchooseAndOpen`,
      {
        journey,
        assert,
        vault: '/synthetic/vault',
        rootPid: async () => 123,
        dialog: (...args) => actions.push(['dialog', ...args]),
        clickButton: async (name) => actions.push(['click', name]),
        waitFor: async (observe) =>
          assert.equal(Boolean(await observe()), true),
        actionableButton: () => {},
        sync: async (script, args) => {
          if (script.includes('return (')) return row;
          if (script === 'arguments[0].focus()') {
            assert.equal(args[0], row);
            actions.push(['row-focus']);
            return;
          }
          return true;
        },
        down: (value) => ({ type: 'keyDown', value }),
        up: (value) => ({ type: 'keyUp', value }),
        keys: async (values) =>
          actions.push(['keys', JSON.parse(JSON.stringify(values))]),
      },
    );
    await acquire();
    assert.deepEqual(actions.slice(0, 2), [
      ['click', 'Choose local vault'],
      [
        'dialog',
        123,
        'choose-folder',
        'Choose local vault',
        '/synthetic/vault',
      ],
    ]);
    assert.deepEqual(
      actions.slice(2),
      journey === 'editor'
        ? [
            ['row-focus'],
            [
              'keys',
              [
                { type: 'keyDown', value: '\uE007' },
                { type: 'keyUp', value: '\uE007' },
              ],
            ],
          ]
        : [['click', 'Open primary.mdx']],
    );
  }
  const firstEdit = source.slice(
    source.indexOf("stage = 'source_autosave';"),
    source.indexOf("stage = 'undo_redo';"),
  );
  assert(
    !firstEdit.includes('await source()'),
    'Initial click must not mask keyboard focus',
  );
  assert(
    firstEdit.indexOf('field?.contains(document.activeElement)') <
      firstEdit.indexOf('await type(appended)'),
    'Observe keyboard focus before typing',
  );
});

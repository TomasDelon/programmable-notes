import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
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

test('failure catch records a safe category and receipt exposes only derived fields', async () => {
  const catchBody = source.match(
    /} catch \(error\) {\n {2}\/\/ Never expose[^\n]*\n([^]*?)\n} finally {/,
  );
  assert.ok(catchBody, 'main failure handler is inspected');
  const context = {
    error: new Error('PRIVATE RAW DIAGNOSTIC'),
    failureKind: 'none',
    stage: 'installed_startup',
    primaryFailure: null,
    failureObservation: null,
    captureFailureObservation: async () => ({ status: 'unavailable' }),
    console: { error: () => {} },
    process: {},
  };
  await runInNewContext(
    `(async()=>{${declaration('classifyFailure')}\n${declaration('classifyAssertion')}\n${catchBody[1]}})()`,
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
    primaryFailure: context.primaryFailure,
    failureObservation: context.failureObservation,
    preservationFailures: [],
    sourcePhase: 'not_started',
    fixtureId: 'pn-native-shared-TEST01',
    journey: 'editor',
    recoveryResult: null,
    externalResult: null,
    directoryResult: null,
    profileResult: null,
    readabilityResult: null,
    cancellationResult: null,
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
  assert.equal(record.initialChooserCancellation, undefined);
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
    ['Actionable note row required\nPRIVATE actual', 'note_row_missing'],
    ['Note row owns keyboard focus\nPRIVATE actual', 'note_row_focus_missing'],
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
          if (script.includes('Document title'))
            return { opened: false, navigable: true };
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

test('OS reauthorization accepts only the exact already restored note without reopening a row', async () => {
  for (const kind of ['restored', 'wrong-title', 'missing-source']) {
    const actions = [];
    let authorized = false;
    const row = {
      getAttribute: () => 'Open primary.mdx',
      closest: () => ({}),
      getClientRects: () => [1],
    };
    const document = {
      querySelector(selector) {
        if (!authorized) return null;
        if (selector === '[aria-label="Document title"]')
          return {
            textContent: kind === 'wrong-title' ? 'other.mdx' : 'primary.mdx',
          };
        if (selector === '[aria-label="MDX source"]')
          return kind === 'missing-source' ? null : {};
        return null;
      },
      querySelectorAll: () => [row],
    };
    const acquire = runInNewContext(
      `${declaration('chooseAndOpen')}\nchooseAndOpen`,
      {
        journey: 'external',
        assert,
        vault: '/synthetic/vault',
        rootPid: async () => 123,
        dialog: (...args) => {
          actions.push(['dialog', ...args]);
          authorized = true;
        },
        clickButton: async (name) => actions.push(['click', name]),
        waitFor: async (observe) => {
          if (!(await observe()))
            throw Error('controlled observation deadline');
        },
        sync: async (script, args = []) =>
          runInNewContext(`(function(){${script}}).apply(null,inputArgs)`, {
            document,
            inputArgs: args,
          }),
      },
    );
    if (kind === 'restored') await acquire();
    else await assert.rejects(acquire(), /controlled observation deadline/);
    assert.deepEqual(actions, [
      ['click', 'Choose local vault'],
      [
        'dialog',
        123,
        'choose-folder',
        'Choose local vault',
        '/synthetic/vault',
      ],
    ]);
  }
});

function contextRestartHarness(kind = 'valid') {
  const base = '\uFEFF# Shared editor\r\n\r\nExact synthetic.\r\n';
  const actions = [];
  const state = {
    phase: 'first',
    theme: 'dark',
    showSource: false,
    mode: 'source',
    selected: true,
    settings: false,
    focus: 'source',
    disk: base,
    history: [base],
    cursor: 0,
    palette: false,
    query: '',
  };
  const searchField = {
    get value() {
      return state.query;
    },
  };
  const selectedCommand = {
    disabled: false,
    getClientRects: () => [1],
    closest: () => null,
    querySelector: () => ({
      firstChild: {
        textContent:
          kind === 'palette-wrong-selection' ? 'Close document' : 'Settings',
      },
    }),
  };
  const sourceField = { contains: () => state.focus === 'source' };
  const preview = { contains: () => state.focus === 'preview' };
  const option = {
    get checked() {
      return state.showSource;
    },
  };
  const settings = {
    getClientRects: () => [1],
    closest: () => null,
    querySelectorAll: () => [
      {
        textContent: 'Show component source in Preview',
        querySelector: () => option,
      },
    ],
  };
  const document = {
    documentElement: {
      get dataset() {
        return { theme: state.theme };
      },
    },
    get activeElement() {
      return state.focus === 'search'
        ? searchField
        : state.focus === 'preview'
          ? preview
          : state.focus === 'source'
            ? sourceField
            : {};
    },
    querySelector(selector) {
      if (selector === '[aria-label="Search commands and notes"]')
        return state.palette ? searchField : null;
      if (selector === '[aria-label="Command palette"]')
        return state.palette ? {} : null;
      if (
        selector === '[aria-label="Settings"]' ||
        selector === '[role="dialog"][aria-label="Settings"]'
      )
        return state.settings ? settings : null;
      if (selector === '[data-editor-mode]')
        return { dataset: { editorMode: state.mode } };
      if (selector === '[aria-label="Document title"]')
        return state.selected ||
          (kind === 'startup-title' && state.phase === 'fresh')
          ? {
              textContent:
                kind === 'wrong-note' && state.phase === 'reauthorized'
                  ? 'other.mdx'
                  : 'primary.mdx',
            }
          : null;
      if (selector === '[aria-label="MDX source"]')
        return state.selected ||
          (kind === 'startup-source' && state.phase === 'fresh')
          ? sourceField
          : null;
      if (selector === '[aria-label="Editable document"]')
        return (state.selected ||
          (kind === 'startup-preview' && state.phase === 'fresh')) &&
          state.mode === 'preview' &&
          !(kind === 'missing-preview' && state.phase === 'reauthorized')
          ? preview
          : null;
      return null;
    },
    querySelectorAll(selector) {
      if (selector === '.web-command-dialog .cmd-result.keyboard-selected')
        return state.palette ? [selectedCommand] : [];
      return selector === '[aria-label="Settings"] label' && state.settings
        ? settings.querySelectorAll()
        : [];
    },
  };
  const context = {
    assert,
    Buffer,
    createHash,
    vault: '/synthetic/vault',
    profile: {},
    contextResult: null,
    first: 123,
    stage: 'before_restart',
    directoryWitness: undefined,
    visualSaved: base,
    file: '/synthetic/primary.mdx',
    owned: new Map(),
    checkpoints: [],
    capture: async () => {},
    rootPid: async () => 456,
    identity: async () => null,
    closeSession: async () => {},
    liveOwned: async () => [],
    editorViewport: async () => {},
    execFileSync: () => {
      actions.push('normal-close');
      state.phase = 'closed';
    },
    readFile: async () => Buffer.from(state.disk),
    start: async () => {
      actions.push('fresh-process');
      state.phase = 'fresh';
      state.selected = false;
      state.focus = 'body';
      if (kind === 'wrong-theme') state.theme = 'dark';
      if (kind === 'wrong-checkbox') state.showSource = false;
      return 456;
    },
    chooseAndOpen: async () => {
      actions.push('forbidden-row-fallback');
      state.selected = true;
      state.mode = 'source';
      state.focus = 'source';
    },
    checkpoint: async (name) => actions.push(name),
    clickButton: async (name) => {
      actions.push(name);
      if (name === 'Open settings') {
        if (kind === 'hidden-quick-access')
          throw Error('controlled hidden quick access');
        state.settings = true;
      }
      if (name === 'Close Settings') state.settings = false;
      if (name === 'Light') state.theme = 'light';
    },
    dialog: () => {
      actions.push('real-os-authorization');
      state.phase = 'reauthorized';
      state.selected = true;
      state.mode = 'preview';
      state.focus = kind === 'no-preview-focus' ? 'body' : 'preview';
    },
    click: async (reference) => {
      assert.equal(reference, option);
      state.showSource = !state.showSource;
    },
    mode: async (name) => {
      actions.push(`mode-${name}`);
      state.mode = name.toLowerCase();
      state.focus =
        kind === 'no-source-focus' && state.phase === 'reauthorized'
          ? 'body'
          : state.mode;
    },
    waitFor: async (observe) => {
      if (!(await observe()))
        throw Error('controlled context observation refused');
    },
    sync: async (script, args = []) =>
      runInNewContext(`(function(){${script}}).apply(null,inputArgs)`, {
        document,
        inputArgs: args,
        __readable: kind !== 'unreadable-preview',
      }),
    readableText: function readableText() {
      return globalThis.__readable;
    },
    sourceShows: async (expected) => assert.equal(state.disk, expected),
    bytes: async (expected) => {
      assert.equal(state.disk, expected);
      actions.push('exact-0640-bytes');
    },
    keys: async (values) => {
      actions.push('palette-Enter');
      assert.equal(state.focus, 'search');
      assert.equal(values[0].value, '\uE007');
      state.palette = false;
      state.settings = true;
      state.focus = 'body';
    },
    down: (value) => ({ type: 'keyDown', value }),
    up: (value) => ({ type: 'keyUp', value }),
    chord: async (key, shift) => {
      if (key === 'k') {
        actions.push('palette-CtrlK');
        if (kind !== 'palette-unavailable') {
          state.palette = true;
          state.query = '';
          state.focus = 'search';
        }
      }
      if (key === 'z') {
        state.cursor += shift ? 1 : -1;
        state.disk = state.history[state.cursor];
      }
    },
    type: async (text) => {
      actions.push(`typed-${state.focus}`);
      if (state.focus === 'search') {
        state.query += text;
        return;
      }
      state.disk += text;
      state.history = [...state.history.slice(0, state.cursor + 1), state.disk];
      state.cursor++;
    },
  };
  const start = source.indexOf(
    "    await checkpoint('document-close-reopen-exact-disk');",
  );
  const end = source.indexOf("    stage = 'final_os_close';", start);
  assert(start > 0 && end > start);
  const definitions = [
    'observeContext',
    'openContextSettings',
    'prepareContextRestart',
    'verifyContextRestart',
  ]
    .map(
      (name) =>
        source.match(
          new RegExp(`(?:async )?function ${name}\\([^]*?^}`, 'm'),
        )?.[0] ?? '',
    )
    .join('\n');
  const run = runInNewContext(
    `(async()=>{${definitions}\n${source.slice(start, end)}})()`,
    context,
  );
  return { run, context, state, actions };
}

test('installed editor context requires Settings and a fresh empty process followed only by real authorization', async () => {
  const h = contextRestartHarness();
  await h.run;
  assert(!h.actions.includes('forbidden-row-fallback'));
  assert(h.actions.indexOf('Light') < h.actions.indexOf('normal-close'));
  assert(
    h.actions.indexOf('fresh-process') <
      h.actions.indexOf('real-os-authorization'),
  );
  assert.equal(
    h.state.disk,
    '\uFEFF# Shared editor\r\n\r\nExact synthetic.\r\n',
  );
  assert.deepEqual(JSON.parse(JSON.stringify(h.context.contextResult)), {
    settingsChanged: true,
    displayRestored: true,
    startupEmpty: true,
    explicitReauthorization: true,
    previewRestored: true,
    previewReadable: true,
    previewFocused: true,
    sourceFocused: true,
    exactHistory: true,
    sourceSha256: createHash('sha256')
      .update(Buffer.from(h.state.disk))
      .digest('hex'),
  });
});
for (const kind of [
  'startup-source',
  'startup-title',
  'startup-preview',
  'wrong-theme',
  'wrong-checkbox',
  'wrong-note',
  'missing-preview',
  'unreadable-preview',
  'no-preview-focus',
  'no-source-focus',
])
  test(`installed editor context rejects ${kind}`, async () => {
    const h = contextRestartHarness(kind);
    await assert.rejects(
      h.run,
      /controlled context observation refused|context/i,
    );
  });

test('optional context progress merges after the ordinary retained-profile guard without replacing its evidence', async () => {
  const block = source.match(
    /if \(profile\) {\n\s+const target = await profile\.assertPreserved\(\);[^]*?\n\s+profileResult = {[^]*?\n\s+};\n\s+assert\([^]*?\n\s+\);\n\s+}/,
  );
  assert(block);
  for (const progress of [
    null,
    { settingsChanged: true, displayRestored: false, sourceSha256: null },
  ]) {
    let checked = false;
    const sandbox = {
      assert,
      profile: {
        defaultRetainedEntries: 56,
        assertPreserved: async (options) => {
          assert.equal(options, undefined);
          checked = true;
          return { targetEntries: 6, targetValidRecords: 5 };
        },
      },
      contextResult: progress,
      profileResult: null,
    };
    await runInNewContext(`(async()=>{${block[0]}})()`, sandbox);
    assert(checked);
    assert.deepEqual(JSON.parse(JSON.stringify(sandbox.profileResult)), {
      kind: 'run-private-xdg-v1',
      defaultRetainedEntries: 56,
      defaultPreserved: true,
      targetEntries: 6,
      targetValidRecords: 5,
      ...(progress ? { context: progress } : {}),
    });
  }
});

function primaryDiagnosticHarness({
  primary = true,
  preservation = 'empty',
  snapshot = 'valid',
} = {}) {
  const mainCatch = source.match(
    /} catch \(error\) {\n {2}\/\/ Never expose[^\n]*\n([^]*?)\n} finally {/,
  )[1];
  const begin = source.indexOf(
    '  try {\n    if (profile) {',
    source.indexOf('// Never expose'),
  );
  const end = source.indexOf('  clearTimeout(deadline);', begin);
  assert(begin > 0 && end > begin);
  const events = [];
  const sandbox = {
    assert,
    passed: !primary,
    stage: 'authorized_vault_chooser',
    failureKind: 'none',
    assertionKind: 'none',
    primaryFailure: null,
    failureObservation: null,
    preservationFailures: [],
    profileResult: null,
    contextResult: null,
    error: Error('PRIVATE PRIMARY RAW'),
    process: {},
    console: { error() {} },
    sync: async () => {
      events.push('primary-dom-before-preservation');
      if (snapshot === 'reject') throw Error('PRIVATE TRANSPORT RAW');
      return snapshot === 'malformed'
        ? { source: 'PRIVATE SOURCE RAW' }
        : {
            noteOpened: false,
            titlePresent: false,
            sourcePresent: false,
            navExpanded: true,
            requestedRowActive: true,
            requestedRowSelected: false,
            documentFocused: false,
            activeRole: 'button',
            activeLabel: 'Open primary.mdx',
          };
    },
    profile: {
      defaultRetainedEntries: 56,
      async assertPreserved(options = {}) {
        events.push('preservation-guard');
        if (preservation === 'guard')
          throw Object.assign(Error('PRIVATE PRESERVATION RAW'), {
            code: 'EACCES',
          });
        if (options.requireRecords)
          assert(
            false,
            'Application-generated recovery exists in the admitted profile',
          );
        return { targetEntries: 0, targetValidRecords: 0 };
      },
    },
  };
  const optional = [
    'observeFailureDOM',
    'captureFailureObservation',
    'recordPreservationFailure',
  ]
    .map(
      (name) =>
        source.match(
          new RegExp(`(?:async )?function ${name}\\([^]*?^}`, 'm'),
        )?.[0] ?? '',
    )
    .join('\n');
  const run = runInNewContext(
    `(async()=>{${declaration('classifyFailure')}\n${declaration('classifyAssertion')}\n${optional}\n${primary ? mainCatch : ''}\n${source.slice(begin, end)}})()`,
    sandbox,
  );
  return { run, sandbox, events };
}

test('a later empty-Recovery postcondition cannot erase the primary failure or completed preservation proof', async () => {
  const h = primaryDiagnosticHarness();
  await h.run;
  assert.equal(h.sandbox.stage, 'authorized_vault_chooser');
  assert.deepEqual(JSON.parse(JSON.stringify(h.sandbox.primaryFailure)), {
    stage: 'authorized_vault_chooser',
    failureKind: 'other',
    assertionKind: 'none',
  });
  assert.equal(h.sandbox.profileResult.defaultPreserved, true);
  assert.equal(h.sandbox.profileResult.defaultRetainedEntries, 56);
  assert.equal(h.sandbox.profileResult.targetEntries, 0);
  assert.equal(h.sandbox.profileResult.targetValidRecords, 0);
  assert.equal(h.sandbox.preservationFailures.length, 1);
  assert.equal(
    h.sandbox.preservationFailures[0].stage,
    'profile_retained_store_preservation',
  );
  assert.equal(h.sandbox.passed, false);
  assert.equal(h.sandbox.process.exitCode, 1);
  assert.deepEqual(h.events, [
    'primary-dom-before-preservation',
    'preservation-guard',
  ]);
  assert.equal(h.sandbox.failureObservation.activeLabel, 'Open primary.mdx');
  assert.equal(h.sandbox.failureObservation.documentFocused, false);
  assert(
    !JSON.stringify({
      primary: h.sandbox.primaryFailure,
      dom: h.sandbox.failureObservation,
      profile: h.sandbox.profileResult,
      preservation: h.sandbox.preservationFailures,
    }).includes('PRIVATE'),
  );
});
for (const primary of [true, false])
  test(`preservation guard refusal still fails with primary=${primary}`, async () => {
    const h = primaryDiagnosticHarness({ primary, preservation: 'guard' });
    await h.run;
    assert.equal(h.sandbox.passed, false);
    assert.equal(h.sandbox.process.exitCode, 1);
    assert.equal(h.sandbox.preservationFailures[0].failureKind, 'os_eacces');
    assert.equal(h.sandbox.profileResult, null);
    if (primary) assert.equal(h.sandbox.stage, 'authorized_vault_chooser');
    else assert.equal(h.sandbox.stage, 'profile_retained_store_preservation');
  });
for (const snapshot of ['reject', 'malformed'])
  test(`primary diagnostic ${snapshot} returns only unavailable fixed fields`, async () => {
    const h = primaryDiagnosticHarness({ snapshot });
    await h.run;
    assert.equal(h.sandbox.failureObservation.status, 'unavailable');
    assert.equal(h.sandbox.stage, 'authorized_vault_chooser');
    assert(!JSON.stringify(h.sandbox.failureObservation).includes('PRIVATE'));
  });

test('primary DOM observation returns only fixed booleans and allowlisted role/label values', () => {
  const active = {
    tagName: 'BUTTON',
    textContent: 'PRIVATE SOURCE/PATH',
    getAttribute: () => 'PRIVATE FRAMEWORK VALUE',
    closest: () => null,
  };
  const document = {
    activeElement: active,
    body: {},
    hasFocus: () => false,
    querySelector(selector) {
      if (selector === '[aria-label="Document title"]')
        return { textContent: 'primary.mdx' };
      if (selector === '[aria-label="MDX source"]') return {};
      if (selector === '[aria-label="Open primary.mdx"]')
        return { getAttribute: () => 'page' };
      return null;
    },
  };
  const observe = runInNewContext(
    `${declaration('observeFailureDOM')}\nobserveFailureDOM`,
    { document },
  );
  const result = JSON.parse(JSON.stringify(observe()));
  assert.deepEqual(result, {
    noteOpened: true,
    titlePresent: true,
    sourcePresent: true,
    navExpanded: false,
    requestedRowActive: false,
    requestedRowSelected: true,
    documentFocused: false,
    activeRole: 'other',
    activeLabel: 'other',
  });
  assert(!JSON.stringify(result).includes('PRIVATE'));
});

test('failure observation distinguishes an active unselected row from actual document selection and native focus', () => {
  const row = {
    tagName: 'BUTTON',
    getAttribute(name) {
      return name === 'aria-label' ? 'Open primary.mdx' : null;
    },
    closest: () => null,
  };
  const document = {
    activeElement: row,
    body: {},
    hasFocus: () => false,
    querySelector(selector) {
      return selector === '[aria-label="Open primary.mdx"]' ? row : null;
    },
  };
  const observe = runInNewContext(
    `${declaration('observeFailureDOM')}\nobserveFailureDOM`,
    { document },
  );
  const result = JSON.parse(JSON.stringify(observe()));
  assert.equal(result.requestedRowActive, true);
  assert.equal(result.requestedRowSelected, false);
  assert.equal(result.titlePresent, false);
  assert.equal(result.sourcePresent, false);
  assert.equal(result.documentFocused, false);
  assert.equal(result.activeLabel, 'Open primary.mdx');
  document.activeElement = null;
  document.querySelector = () => null;
  assert.equal(observe().requestedRowActive, false);
});

test('editor waits for the same full actionable row predicate before focus and Enter, and refuses persistent cover', async () => {
  for (const persistent of [false, true]) {
    const actions = [];
    let queries = 0,
      focused = false,
      opened = false;
    const row = { opaqueElement: 'same-requested-row' };
    const acquire = runInNewContext(
      `${declaration('chooseAndOpen')}\nchooseAndOpen`,
      {
        journey: 'editor',
        assert,
        vault: '/synthetic/vault',
        rootPid: async () => 123,
        dialog: () => actions.push('real-os-choose'),
        clickButton: async (name) => actions.push(name),
        actionableButton: function actionableButton() {},
        waitFor: async (observe) => {
          for (let attempt = 0; attempt < 3; attempt++)
            if (await observe()) return;
          throw Error('controlled actionable observation deadline');
        },
        sync: async (script, args) => {
          if (script.includes('Document title'))
            return { opened: false, navigable: true };
          if (script.includes('return (')) {
            queries++;
            actions.push(`full-predicate-${queries}`);
            return persistent || queries === 1 ? null : row;
          }
          if (script === 'arguments[0].focus()') {
            assert.equal(args[0], row);
            assert(queries >= 2);
            focused = true;
            actions.push('row-focus');
            return;
          }
          if (script === 'return document.activeElement === arguments[0]')
            return focused && args[0] === row;
          if (script.includes('Boolean(document.querySelector')) return opened;
          throw Error('Unexpected observation');
        },
        down: (value) => ({ type: 'keyDown', value }),
        up: (value) => ({ type: 'keyUp', value }),
        keys: async (values) => {
          assert(focused);
          assert.equal(values[0].value, '\uE007');
          actions.push('Enter');
          opened = true;
        },
      },
    );
    if (persistent) {
      await assert.rejects(
        acquire(),
        /controlled actionable observation deadline/,
      );
      assert(!actions.includes('Enter'));
      assert(!actions.includes('row-focus'));
    } else {
      await acquire();
      assert.deepEqual(actions, [
        'Choose local vault',
        'real-os-choose',
        'full-predicate-1',
        'full-predicate-2',
        'row-focus',
        'Enter',
      ]);
    }
  }
});

test('installed context Settings uses the public focused palette when edge quick access is hidden', async () => {
  const h = contextRestartHarness('hidden-quick-access');
  await h.run;
  assert(!h.actions.includes('Open settings'));
  assert.equal(
    h.actions.filter((action) => action === 'palette-CtrlK').length,
    2,
  );
  assert.equal(
    h.actions.filter((action) => action === 'palette-Enter').length,
    2,
  );
  assert.equal(
    h.state.disk,
    '\uFEFF# Shared editor\r\n\r\nExact synthetic.\r\n',
  );
});
for (const kind of ['palette-unavailable', 'palette-wrong-selection'])
  test(`context palette refuses ${kind} before unsafe text or Enter`, async () => {
    const h = contextRestartHarness(kind);
    await assert.rejects(h.run, /controlled context observation refused/);
    assert.equal(
      h.state.disk,
      '\uFEFF# Shared editor\r\n\r\nExact synthetic.\r\n',
    );
    assert(!h.actions.includes('palette-Enter'));
    if (kind === 'palette-unavailable')
      assert(!h.actions.some((action) => action.startsWith('typed-')));
    else
      assert.deepEqual(
        h.actions.filter((action) => action.startsWith('typed-')),
        ['typed-search'],
      );
  });

test('scale progress projection excludes arbitrary data and bounds every admitted count', () => {
  const project = runInNewContext(
    `${declaration('projectScaleProgress')}\nprojectScaleProgress`,
  );
  const value = project('external_inventory_scale_create', {
    createdCount: 4094,
    writtenCount: 4097,
    retainedCount: -1,
    writerPeakFds: 5,
    expectedCount: 4096,
    fullObserved: true,
    sourceFocused: 'PRIVATE',
    source: 'PRIVATE',
    path: 'PRIVATE',
    error: 'PRIVATE',
    nativeGrantCounts: 'PRIVATE',
    profile: { private: true },
  });
  assert.deepEqual(JSON.parse(JSON.stringify(value)), {
    phase: 'external_inventory_scale_create',
    expectedCount: 4096,
    createdCount: 4094,
    fullObserved: true,
  });
  assert.equal(project('PRIVATE', {}), null);
  assert.equal(project('constructor', {}), null);
  for (const bad of [NaN, Infinity, 1.5, -1, 4097, '4094', null])
    assert.equal(
      'createdCount' in
        project('external_inventory_scale_create', { createdCount: bad }),
      false,
    );
});

test('scale progress emits only phase and 512-count transitions with one forced deadline snapshot', () => {
  const lines = [];
  const create = runInNewContext(
    `${declaration('projectScaleProgress')}\n${declaration('createScaleProgress')}\ncreateScaleProgress`,
  );
  const emit = create((line) => lines.push(line));
  emit('PRIVATE', { source: 'PRIVATE' });
  for (let i = 0; i <= 4094; i++)
    emit('external_inventory_scale_create', {
      createdCount: i,
      writtenCount: i,
      retainedCount: 0,
    });
  assert.equal(lines.length, 8);
  emit('external_inventory_scale_complete', {
    createdCount: 4094,
    writtenCount: 4094,
    retainedCount: 0,
    fullObserved: true,
  });
  assert.equal(lines.length, 9);
  for (let i = 0; i < 500; i++)
    emit('external_inventory_scale_retain', { createdCount: i % 2 ? 4094 : 0 });
  assert.equal(lines.length, 49);
  emit('external_inventory_scale_retain', { createdCount: 4094 }, true);
  emit('external_inventory_scale_retain', { createdCount: 4094 }, true);
  assert.equal(lines.length, 50);
  for (const line of lines) {
    assert(line.startsWith('NATIVE_SHARED_SCALE_PROGRESS '));
    assert(!line.includes('PRIVATE'));
    const value = JSON.parse(
      line.slice('NATIVE_SHARED_SCALE_PROGRESS '.length),
    );
    assert(
      Object.values(value).every(
        (v) =>
          typeof v !== 'number' || (Number.isInteger(v) && v >= 0 && v <= 4096),
      ),
    );
  }
});

test('actual external callbacks and unchanged deadline publish bounded scale snapshots before killing', async () => {
  const events = [];
  const sandbox = {
    stage: 'preflight',
    externalResult: null,
    first: 1,
    console: { error: (line) => events.push(line) },
  };
  const emit = runInNewContext(
    `${declaration('projectScaleProgress')}\n${declaration('createScaleProgress')}\ncreateScaleProgress`,
    sandbox,
  );
  sandbox.emitScaleProgress = emit((line) => events.push(line));
  for (const name of [
    'source',
    'sourceShows',
    'observeSource',
    'sync',
    'waitFor',
    'readableText',
    'chord',
    'type',
    'bytes',
    'pause',
    'clickButton',
    'start',
    'chooseAndOpen',
    'normalClose',
    'checkpoint',
    'screenshot',
  ])
    sandbox[name] = () => assert.fail('No UI calls in diagnostic control');
  sandbox.external = {
    run: async (ctx) => {
      ctx.setStage('external_inventory_scale_create');
      ctx.onEvidence({
        inventoryScale: { createdCount: 513, source: 'PRIVATE' },
      });
      return sandbox.externalResult;
    },
  };
  const start = source.indexOf('    externalResult = await external.run({');
  const end = source.indexOf('\n  } else if (recovery)', start);
  assert(start > 0 && end > start);
  await runInNewContext(`(async()=>{${source.slice(start, end)}})()`, sandbox);
  assert.equal(events.length, 2);
  assert.equal(
    JSON.parse(events.at(-1).split('NATIVE_SHARED_SCALE_PROGRESS ')[1])
      .createdCount,
    513,
  );
  sandbox.owned = new Map([[123, 'owned-start']]);
  sandbox.execFileSync = () =>
    ') ' + [...Array(19).fill('x'), 'owned-start'].join(' ');
  sandbox.process = {
    kill: () => events.push('kill'),
    exit: (code) => events.push('exit' + code),
  };
  sandbox.setTimeout = (callback, millis) => {
    assert.equal(millis, 180000);
    callback();
  };
  const deadlineStart = source.indexOf('const deadline = setTimeout(');
  const deadlineEnd = source.indexOf('\nasync function sync(', deadlineStart);
  runInNewContext(source.slice(deadlineStart, deadlineEnd), sandbox);
  const kill = events.indexOf('kill');
  assert(kill > 0);
  assert(events[kill - 1].startsWith('NATIVE_SHARED_SCALE_PROGRESS '));
  assert.equal(events.at(-2), 'NATIVE_SHARED_EDITOR_FAILED stage=deadline');
  assert.equal(events.at(-1), 'exit1');
});

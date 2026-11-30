/** Actual installed shared editor, synthetic vault only. No React/security acceptance. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { admitInstalledProfile } from './native-shared-profile.mjs';

assert.equal(process.platform, 'linux', 'Linux required');
assert.equal(
  process.env.NATIVE_DISPOSABLE_PROFILE,
  '1',
  'Disposable profile required',
);
assert.equal(process.getuid(), process.geteuid(), 'No elevated test identity');
assert.notEqual(
  process.getuid(),
  0,
  'Run as an ordinary disposable desktop user',
);
assert.equal(process.argv.length, 2, 'No command-line options');
const journey = process.env.NATIVE_SHARED_JOURNEY ?? 'editor';
assert(
  ['editor', 'recovery', 'external', 'review'].includes(journey),
  'Fixed installed journey required',
);
const installed = '/usr/bin/programmable-notes';
const evidence = resolve(
  process.env.NATIVE_SHARED_EVIDENCE ?? '.cache/native-shared-editor.json',
);
const fixture = await mkdtemp('/tmp/pn-native-shared-');
const fixtureId = fixture.slice(fixture.lastIndexOf('/') + 1);
await chmod(fixture, 0o700);
const vault = join(fixture, 'vault');
await mkdir(vault, { mode: 0o700 });
const file = join(vault, 'primary.mdx');
const pluginWitness =
  journey === 'editor' &&
  process.env.NATIVE_LOCAL_PROFILE === 'run-private-xdg-v1';
const body = pluginWitness ? 'Body. Value $x^2$.' : 'Body.';
const original =
  '\uFEFFimport React from "react"\r\n\r\n{/* synthetic retained comment */}\n<NeverExecute value={{ text: "Café 😀" }} />\r\n\r\n# Shared editor\r\n\r\n' +
  body +
  '\r\n';
const appended = 'Appended.';
const saved = original + appended;
const visualSaved = saved.replace('Appended.', 'Appended.&#32;Visual.');
const invalid = '$unfinished <Broken';
await writeFile(file, original, { mode: 0o640, flag: 'wx' });
// Creation modes are filtered by the launcher's private umask. Establish the
// synthetic original's intended mode before the application can observe it.
await chmod(file, 0o640);
assert.equal(
  (await stat(file)).mode & 0o777,
  0o640,
  'Fixture mode established',
);
const wrapper = join(fixture, 'editor-driver');
const pidFile = join(fixture, 'editor.pid');
await writeFile(
  wrapper,
  `#!/bin/sh\nprintf '%s\\n' "$$" > '${pidFile}'\nexec ${installed} "$@"\n`,
  { mode: 0o700 },
);
// Import after binding the existing protocol harness to this fixed installed binary.
process.env.NATIVE_BINARY = wrapper;
process.env.NATIVE_PID_FILE = pidFile;
const protocol = await import('./native-webdriver-lib.mjs');
const { dialog, pause, rootPid } = await import('./native-ui-lib.mjs');
const owned = new Map();
const checkpoints = [];
let stage = 'preflight';
let startupPhase = 'not_started';
let failureKind = 'none';
let assertionKind = 'none';
let primaryFailure = null;
let failureObservation = null;
const preservationFailures = [];
let sourcePhase = 'not_started';
let passed = false;
let forcedCleanup = false;
let cleanupVerified = false;
let binarySha256;
let recoveryResult = null;
let externalResult = null;
let directoryWitness;
let directoryResult = null;
let external;
let profile;
let profileResult = null;
let contextResult = null;
let readabilityResult = null;
let cancellationResult = null;
let interruptionState = 'not_started';
const absence = (error) => error.code === 'ENOENT' || error.code === 'ESRCH';
function projectScaleProgress(phase, value) {
  if (
    ![
      'external_inventory_scale_preflight',
      'external_inventory_scale_create',
      'external_inventory_scale_complete',
      'external_inventory_scale_retain',
      'external_inventory_scale_original_membership',
      'external_inventory_scale_existing_history',
    ].includes(phase)
  )
    return null;
  const result = { phase };
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return result;
  for (const [key, maximum] of [
    ['expectedCount', 4096],
    ['createdCount', 4096],
    ['writtenCount', 4096],
    ['retainedCount', 4096],
    ['writerFdLimit', 4],
    ['writerPeakFds', 4],
    ['unidentifiedCreations', 4096],
    ['primaryNoEchoChecks', 2],
  ]) {
    if (
      Number.isInteger(value[key]) &&
      value[key] >= 0 &&
      value[key] <= maximum
    )
      result[key] = value[key];
  }
  for (const key of [
    'navigationVisible',
    'fullObserved',
    'originalMembershipRestored',
    'uniqueNames',
    'exactNames',
    'sameSourceDom',
    'sourceFocused',
    'titlePreserved',
    'sourcePreserved',
    'historyPreserved',
    'retainedModesPreserved',
    'cleanupComplete',
  ])
    if (typeof value[key] === 'boolean') result[key] = value[key];
  return result;
}
function createScaleProgress(write) {
  let lastPhase,
    lastBuckets,
    lastSnapshot,
    lines = 0,
    forced = false;
  return (phase, value, force = false) => {
    const snapshot =
      projectScaleProgress(phase, value) ?? (force ? lastSnapshot : null);
    if (!snapshot || (force && forced)) return;
    const buckets = ['createdCount', 'writtenCount', 'retainedCount']
      .map((key) =>
        snapshot[key] === undefined ? null : Math.floor(snapshot[key] / 512),
      )
      .join(',');
    const changed = snapshot.phase !== lastPhase || buckets !== lastBuckets;
    lastSnapshot = snapshot;
    if (!force && (!changed || lines >= 49)) return;
    if (force) forced = true;
    else lines++;
    lastPhase = snapshot.phase;
    lastBuckets = buckets;
    write('NATIVE_SHARED_SCALE_PROGRESS ' + JSON.stringify(snapshot));
  };
}
const emitScaleProgress = createScaleProgress((line) => console.error(line));
function classifyAssertion(error) {
  if (error?.code !== 'ERR_ASSERTION') return 'none';
  const label =
    typeof error.message === 'string' ? error.message.split('\n', 1)[0] : '';
  if (label === 'Expected real WebDriver element')
    return 'element_reference_missing';
  if (label === 'Original mode preserved') return 'original_mode_mismatch';
  if (label === 'Actionable note row required') return 'note_row_missing';
  if (label === 'Note row owns keyboard focus') return 'note_row_focus_missing';
  return 'assertion_other';
}
function classifyFailure(error) {
  if (error?.code === 'ERR_ASSERTION') return 'assertion';
  if (error?.message === 'observation_deadline') return 'observation_deadline';
  switch (error?.code) {
    case 'EPERM':
      return 'os_eperm';
    case 'EACCES':
      return 'os_eacces';
    case 'ENOENT':
      return 'os_enoent';
    case 'ESRCH':
      return 'os_esrch';
  }
  if (typeof error?.message !== 'string' || error.message.length > 65_536)
    return 'other';
  try {
    const kind = JSON.parse(error?.message)?.value?.error;
    if (typeof kind !== 'string') return 'other';
    const specific = {
      'session not created': 'webdriver_session_not_created',
      'unknown error': 'webdriver_unknown_error',
      'invalid session id': 'webdriver_invalid_session_id',
      'no such window': 'webdriver_no_such_window',
      timeout: 'webdriver_timeout',
      'invalid argument': 'webdriver_invalid_argument',
      'element click intercepted': 'webdriver_element_click_intercepted',
      'element not interactable': 'webdriver_element_not_interactable',
      'stale element reference': 'webdriver_stale_element_reference',
      'javascript error': 'webdriver_javascript_error',
    };
    if (Object.hasOwn(specific, kind)) return specific[kind];
    if (
      [
        'element click intercepted',
        'element not interactable',
        'insecure certificate',
        'invalid cookie domain',
        'invalid element state',
        'invalid selector',
        'javascript error',
        'move target out of bounds',
        'no such alert',
        'no such cookie',
        'no such element',
        'no such frame',
        'no such shadow root',
        'detached shadow root',
        'script timeout',
        'stale element reference',
        'unable to capture screen',
        'unable to set cookie',
        'unexpected alert open',
        'unknown command',
        'unknown method',
        'unsupported operation',
      ].includes(kind)
    )
      return 'webdriver_other';
  } catch {
    /* Unknown diagnostics stay closed; never preserve arbitrary response text. */
  }
  return 'other';
}
async function identity(pid) {
  try {
    const text = await readFile(`/proc/${pid}/stat`, 'utf8');
    const fields = text.slice(text.lastIndexOf(')') + 2).split(' ');
    return { parent: Number(fields[1]), start: fields[19] };
  } catch (error) {
    if (absence(error)) return null;
    throw error;
  }
}
async function capture(pid) {
  const root = await identity(pid);
  if (!root) return;
  if (owned.has(pid) && owned.get(pid) !== root.start) return;
  if (!owned.has(pid))
    assert.equal(await readlink(`/proc/${pid}/exe`), installed);
  owned.set(pid, root.start);
  const all = new Map();
  for (const name of await readdir('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    const id = Number(name);
    const value = await identity(id);
    if (value) all.set(id, value);
  }
  let changed;
  do {
    changed = false;
    for (const [id, value] of all) {
      const parent = all.get(value.parent);
      if (
        !owned.has(id) &&
        parent &&
        owned.get(value.parent) === parent.start
      ) {
        owned.set(id, value.start);
        changed = true;
      }
    }
  } while (changed);
}
async function liveOwned() {
  const live = [];
  for (const [pid, start] of owned) {
    if ((await identity(pid))?.start === start) live.push(pid);
  }
  return live;
}
async function teardown() {
  try {
    await capture(await rootPid());
  } catch (error) {
    if (!absence(error)) throw error;
  }
  for (const pid of await liveOwned()) {
    forcedCleanup = true;
    try {
      process.kill(pid, 'SIGTERM');
    } catch (error) {
      if (!absence(error)) throw error;
    }
  }
  await pause(500);
  for (const pid of await liveOwned()) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch (error) {
      if (!absence(error)) throw error;
    }
  }
  await protocol.close().catch(() => {});
  await waitFor(async () => (await liveOwned()).length === 0, 5);
  cleanupVerified = true;
}
async function waitFor(observe, seconds = 15) {
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    if (await observe()) return;
    await pause(100);
  }
  throw Error('observation_deadline');
}
const deadline = setTimeout(() => {
  emitScaleProgress(stage, externalResult?.inventoryScale, true);
  for (const [pid, start] of owned) {
    try {
      const text = execFileSync('/bin/cat', [`/proc/${pid}/stat`], {
        encoding: 'utf8',
        timeout: 1000,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      if (text.slice(text.lastIndexOf(')') + 2).split(' ')[19] === start)
        process.kill(pid, 'SIGKILL');
    } catch {
      /* Deadline cannot extend for an already absent process. */
    }
  }
  console.error('NATIVE_SHARED_EDITOR_FAILED stage=deadline');
  process.exit(1);
}, 180_000);
async function sync(script, args = []) {
  return protocol.wd(`/session/${protocol.session}/execute/sync`, {
    script,
    args,
  });
}
async function click(reference) {
  const id = reference?.['element-6066-11e4-a52e-4f735466cecf'];
  assert.equal(typeof id, 'string', 'Expected real WebDriver element');
  await protocol.wd(`/session/${protocol.session}/element/${id}/click`, {});
}
function actionableButton(name) {
  const { document, innerWidth, innerHeight, getComputedStyle } = globalThis;
  const candidates = [...document.querySelectorAll('button')].filter(
    (button) => {
      if (
        button.disabled ||
        button.closest('[inert]') ||
        !button.getClientRects().length ||
        (button.textContent.trim() !== name &&
          button.getAttribute('aria-label') !== name)
      )
        return false;
      const rect = button.getBoundingClientRect();
      if (
        rect.width <= 0 ||
        rect.height <= 0 ||
        rect.left < 0 ||
        rect.top < 0 ||
        rect.right > innerWidth ||
        rect.bottom > innerHeight
      )
        return false;
      for (let element = button; element; element = element.parentElement) {
        const style = getComputedStyle(element);
        if (
          style.display === 'none' ||
          style.visibility !== 'visible' ||
          Number(style.opacity) === 0
        )
          return false;
      }
      const hit = document.elementFromPoint(
        rect.left + rect.width / 2,
        rect.top + rect.height / 2,
      );
      return hit === button || button.contains(hit);
    },
  );
  return candidates.length === 1 ? candidates[0] : null;
}
// Fixed read-only observation, never source or filesystem authority.
function readableText(selector, expected) {
  const { document, innerWidth, innerHeight, getComputedStyle, NodeFilter } =
    globalThis;
  const targets = [...document.querySelectorAll(selector)].filter(
    (element) => element.textContent === expected,
  );
  if (targets.length !== 1) return false;
  const target = targets[0];
  if (target.closest('[inert]')) return false;
  for (let element = target; element; element = element.parentElement) {
    const style = getComputedStyle(element);
    if (
      style.display === 'none' ||
      style.visibility !== 'visible' ||
      Number(style.opacity) === 0 ||
      style.color === 'transparent' ||
      /^rgba\([^)]*,\s*0(?:\.0+)?\)$/.test(style.color)
    )
      return false;
  }
  const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
  let glyphs = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    for (
      let element = node.parentElement;
      element && element !== target;
      element = element.parentElement
    ) {
      const style = getComputedStyle(element);
      if (
        style.display === 'none' ||
        style.visibility !== 'visible' ||
        Number(style.opacity) === 0 ||
        style.color === 'transparent' ||
        /^rgba\([^)]*,\s*0(?:\.0+)?\)$/.test(style.color)
      )
        return false;
    }
    let offset = 0;
    for (const glyph of node.textContent ?? '') {
      const start = offset;
      offset += glyph.length;
      if (!glyph.trim()) continue;
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, offset);
      const rect = range.getBoundingClientRect();
      if (
        rect.width <= 0 ||
        rect.height <= 0 ||
        rect.left < 0 ||
        rect.top < 0 ||
        rect.right > innerWidth ||
        rect.bottom > innerHeight
      )
        return false;
      const hit = document.elementFromPoint(
        rect.left + rect.width / 2,
        rect.top + rect.height / 2,
      );
      if (!hit || (hit !== target && !target.contains(hit))) return false;
      glyphs++;
    }
  }
  return glyphs > 0;
}
async function editorViewport() {
  let width = 800,
    height = 600;
  for (let attempt = 0; attempt < 3; attempt++) {
    await protocol.wd(`/session/${protocol.session}/window/rect`, {
      width,
      height,
    });
    const actual = await sync('return {width:innerWidth,height:innerHeight}');
    assert(
      Number.isSafeInteger(actual?.width) &&
        Number.isSafeInteger(actual?.height),
      'Actual viewport required',
    );
    if (actual.width === 800 && actual.height === 600) return;
    width += 800 - actual.width;
    height += 600 - actual.height;
    assert(
      width >= 640 && width <= 1600 && height >= 480 && height <= 1200,
      'Viewport adjustment bounded',
    );
  }
  assert.fail('Actual 800x600 viewport required');
}
async function clickButton(name) {
  let reference;
  await waitFor(async () => {
    reference = await sync(
      `return (${actionableButton.toString()})(arguments[0])`,
      [name],
    );
    return reference !== null;
  });
  await click(reference);
}
async function keys(values) {
  await protocol.wd(`/session/${protocol.session}/actions`, {
    actions: [{ type: 'key', id: 'shared-editor-keyboard', actions: values }],
  });
}
const down = (value) => ({ type: 'keyDown', value });
const up = (value) => ({ type: 'keyUp', value });
const control = '\uE009';
async function chord(key, shift = false) {
  await keys([
    down(control),
    ...(shift ? [down('\uE008')] : []),
    down(key),
    up(key),
    ...(shift ? [up('\uE008')] : []),
    up(control),
  ]);
}
async function type(text) {
  await keys(
    [...text].flatMap((character) => [down(character), up(character)]),
  );
}
async function source() {
  const reference = await sync(
    `return document.querySelector('[aria-label="MDX source"]')`,
  );
  await click(reference);
}
async function bytes(expected) {
  if (stage === 'source_autosave') sourcePhase = 'disk';
  await waitFor(async () =>
    (await readFile(file)).equals(Buffer.from(expected)),
  );
  assert.equal(
    (await stat(file)).mode & 0o777,
    0o640,
    'Original mode preserved',
  );
  if (stage === 'source_autosave') sourcePhase = 'status';
  await waitFor(() =>
    sync(
      `return document.querySelector('[aria-label="Document save status"]')?.textContent === 'Saved to file'`,
    ),
  );
}
async function sourceShows(expected) {
  await waitFor(() =>
    sync(
      `return [...document.querySelectorAll('[aria-label="MDX source"] .cm-line')].map(line => line.textContent).join('\\n') === arguments[0]`,
      [expected.replaceAll('\r\n', '\n')],
    ),
  );
}
async function observeSource(expected) {
  return sync(
    `const field=document.querySelector('[aria-label="MDX source"]');const text=field?[...field.querySelectorAll('.cm-line')].map(line=>line.textContent).join('\\n'):null;const status=document.querySelector('[aria-label="Document save status"]')?.textContent;return {sourceMatches:text===arguments[0],saveState:['Saved to file','Saving…','Not saved','Not saved · Recovery confirmed','File changed · Saving paused','File unavailable · Saving paused'].includes(status)?status:'unknown',focused:Boolean(field?.contains(document.activeElement))};`,
    [expected.replaceAll('\r\n', '\n')],
  );
}
async function closeSession() {
  try {
    await protocol.close();
  } catch (error) {
    let kind;
    try {
      kind = JSON.parse(error.message)?.value?.error;
    } catch {
      /* Not a known closed-session response. */
    }
    if (kind !== 'invalid session id' && kind !== 'no such window') throw error;
  }
}
async function checkpoint(name) {
  checkpoints.push(name);
  await capture(await rootPid());
}
async function screenshot(name) {
  const encoded = await protocol.wd(
    `/session/${protocol.session}/screenshot`,
    undefined,
    'GET',
  );
  assert.equal(typeof encoded, 'string');
  assert(encoded.length <= 7_000_000, 'Screenshot bounded');
  const png = Buffer.from(encoded, 'base64');
  assert(png.length <= 5 * 1024 * 1024, 'Screenshot bounded');
  assert(
    png.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
    'PNG required',
  );
  await mkdir(dirname(evidence), { recursive: true });
  await writeFile(join(dirname(evidence), name), png, {
    mode: 0o600,
    flag: 'wx',
  });
}
async function verifyInitialChooserCancellation() {
  stage = 'initial_os_chooser_cancellation';
  await clickButton('Choose local vault');
  dialog(await rootPid(), 'cancel', 'Choose local vault', '');
  let view;
  await waitFor(async () => {
    view = await sync(`return {
      chooseReady: (${actionableButton.toString()})('Choose local vault') !== null,
      sourceAbsent: !document.querySelector('[aria-label="MDX source"]'),
      titleAbsent: !document.querySelector('[aria-label="Document title"]'),
      previewAbsent: !document.querySelector('[aria-label="Editable document"]'),
      noteRowsAbsent: !document.querySelector('[aria-label="Vault documents"] button'),
      grantUiAbsent: !document.querySelector('#notes-navigation .web-detail-path') && ![...document.querySelectorAll('button')].some(button => button.textContent.trim() === 'New document')
    }`);
    return (
      view &&
      Object.keys(view).length === 6 &&
      Object.values(view).every((value) => value === true)
    );
  });
  assert.deepEqual(await readFile(file), Buffer.from(original));
  await checkpoint('actual-initial-os-chooser-cancelled-empty');
  return { ...view, osChooserDismissed: true, fixtureBytesUnchanged: true };
}
async function chooseAndOpen(name = 'primary.mdx') {
  await clickButton('Choose local vault');
  dialog(await rootPid(), 'choose-folder', 'Choose local vault', vault);
  // Fresh authorization may restore the exact saved note and dismiss navigation.
  // Otherwise retain the ordinary row activation; never acquire the same note twice.
  let opened = false;
  await waitFor(async () => {
    const state = await sync(
      `return { opened: document.querySelector('[aria-label="Document title"]')?.textContent === arguments[0].split('/').at(-1) && Boolean(document.querySelector('[aria-label="MDX source"]')), navigable: document.querySelector('[aria-label="Close navigation"]')?.getAttribute('aria-expanded') === 'true' && [...document.querySelectorAll('button')].some(button => button.getAttribute('aria-label') === 'Open ' + arguments[0] && !button.closest('[inert]') && button.getClientRects().length > 0) }`,
      [name],
    );
    opened = state.opened === true;
    return opened || state.navigable === true;
  });
  if (!opened) {
    if (journey === 'editor') {
      let row;
      await waitFor(async () => {
        row = await sync(
          `return (${actionableButton.toString()})(arguments[0])`,
          ['Open ' + name],
        );
        return row !== null;
      });
      assert(row, 'Actionable note row required');
      await sync('arguments[0].focus()', [row]);
      assert.equal(
        await sync('return document.activeElement === arguments[0]', [row]),
        true,
        'Note row owns keyboard focus',
      );
      await keys([down('\uE007'), up('\uE007')]);
    } else {
      await clickButton('Open ' + name);
    }
  }
  await waitFor(() =>
    sync(`return Boolean(document.querySelector('[aria-label="MDX source"]'))`),
  );
}
// Fixed diagnostic projection only; never source text, paths, or arbitrary DOM labels.
function observeFailureDOM() {
  const { document } = globalThis;
  const active = document.activeElement;
  const roles = [
    'button',
    'textbox',
    'combobox',
    'dialog',
    'document',
    'none',
    'other',
  ];
  const labels = [
    'Choose local vault',
    'Open primary.mdx',
    'MDX source',
    'Editable document',
    'Search documents',
    'Search commands and notes',
    'Open navigation',
    'Close navigation',
    'Open settings',
    'Source',
    'Preview',
    'none',
    'other',
  ];
  const role = !active
    ? 'none'
    : active === document.body
      ? 'document'
      : (active.getAttribute('role') ??
        (active.tagName === 'BUTTON'
          ? 'button'
          : active.tagName === 'INPUT'
            ? 'textbox'
            : 'other'));
  const label = !active
    ? 'none'
    : (active.getAttribute('aria-label') ??
      active
        .closest('[aria-label="MDX source"], [aria-label="Editable document"]')
        ?.getAttribute('aria-label') ??
      (active === document.body ? 'none' : active.textContent?.trim()));
  return {
    noteOpened:
      document.querySelector('[aria-label="Document title"]')?.textContent ===
      'primary.mdx',
    titlePresent: Boolean(
      document.querySelector('[aria-label="Document title"]'),
    ),
    sourcePresent: Boolean(document.querySelector('[aria-label="MDX source"]')),
    navExpanded:
      document
        .querySelector('[aria-label="Close navigation"]')
        ?.getAttribute('aria-expanded') === 'true',
    requestedRowActive: Boolean(
      active &&
      active === document.querySelector('[aria-label="Open primary.mdx"]'),
    ),
    requestedRowSelected:
      document
        .querySelector('[aria-label="Open primary.mdx"]')
        ?.getAttribute('aria-current') === 'page',
    documentFocused: document.hasFocus(),
    activeRole: roles.includes(role) ? role : 'other',
    activeLabel: labels.includes(label) ? label : 'other',
  };
}
async function captureFailureObservation() {
  const unavailable = (reason) => ({
    status: 'unavailable',
    unavailableReason: reason,
    noteOpened: null,
    titlePresent: null,
    sourcePresent: null,
    navExpanded: null,
    requestedRowActive: null,
    requestedRowSelected: null,
    documentFocused: null,
    activeRole: 'not_observed',
    activeLabel: 'not_observed',
  });
  let observed;
  try {
    observed = await sync(`return (${observeFailureDOM.toString()})()`);
  } catch {
    return unavailable('transport');
  }
  const booleans = [
    'noteOpened',
    'titlePresent',
    'sourcePresent',
    'navExpanded',
    'requestedRowActive',
    'requestedRowSelected',
    'documentFocused',
  ];
  const roles = [
    'button',
    'textbox',
    'combobox',
    'dialog',
    'document',
    'none',
    'other',
  ];
  const labels = [
    'Choose local vault',
    'Open primary.mdx',
    'MDX source',
    'Editable document',
    'Search documents',
    'Search commands and notes',
    'Open navigation',
    'Close navigation',
    'Open settings',
    'Source',
    'Preview',
    'none',
    'other',
  ];
  if (
    !observed ||
    typeof observed !== 'object' ||
    Object.keys(observed).length !== 9 ||
    !booleans.every((key) => typeof observed[key] === 'boolean') ||
    !roles.includes(observed.activeRole) ||
    !labels.includes(observed.activeLabel)
  )
    return unavailable('invalid_response');
  return {
    status: 'observed',
    unavailableReason: 'none',
    noteOpened: observed.noteOpened,
    titlePresent: observed.titlePresent,
    sourcePresent: observed.sourcePresent,
    navExpanded: observed.navExpanded,
    requestedRowActive: observed.requestedRowActive,
    requestedRowSelected: observed.requestedRowSelected,
    documentFocused: observed.documentFocused,
    activeRole: observed.activeRole,
    activeLabel: observed.activeLabel,
  };
}
function recordPreservationFailure(failedStage, error) {
  assert(
    [
      'external_retained_store_preservation',
      'directory_retained_store_preservation',
      'profile_retained_store_preservation',
    ].includes(failedStage),
  );
  assert(preservationFailures.length < 2, 'Preservation diagnostics bounded');
  passed = false;
  process.exitCode = 1;
  const failure = {
    stage: failedStage,
    failureKind: classifyFailure(error),
    assertionKind: classifyAssertion(error),
  };
  preservationFailures.push(failure);
  if (!primaryFailure && preservationFailures.length === 1) {
    stage = failure.stage;
    failureKind = failure.failureKind;
    assertionKind = failure.assertionKind;
  }
}
// Fixed read-only UI observations; no native invocation or preference-store access.
function observeContext() {
  const { document } = globalThis;
  const settings = document.querySelector('[aria-label="Settings"]');
  const labels = [...(settings?.querySelectorAll('label') ?? [])].filter(
    (label) => label.textContent.includes('Show component source in Preview'),
  );
  const source = document.querySelector('[aria-label="MDX source"]');
  const preview = document.querySelector('[aria-label="Editable document"]');
  return {
    light: document.documentElement.dataset.theme === 'light',
    showSource:
      labels.length === 1 &&
      labels[0].querySelector('input[type="checkbox"]')?.checked === true,
    title:
      document.querySelector('[aria-label="Document title"]')?.textContent ===
      'primary.mdx',
    titlePresent: Boolean(
      document.querySelector('[aria-label="Document title"]'),
    ),
    sourcePresent: Boolean(source),
    previewPresent: Boolean(preview),
    previewMode:
      document.querySelector('[data-editor-mode]')?.dataset.editorMode ===
      'preview',
    previewFocused: Boolean(preview?.contains(document.activeElement)),
    sourceFocused: Boolean(source?.contains(document.activeElement)),
  };
}
async function openContextSettings() {
  const before = stage;
  stage = before + '_palette_search';
  await chord('k');
  await waitFor(() =>
    sync(
      `const search = document.querySelector('[aria-label="Search commands and notes"]'); return Boolean(document.querySelector('[aria-label="Command palette"]') && search && document.activeElement === search && search.value === '')`,
    ),
  );
  // Only the focused command search may receive text; never type into Source.
  await type('Settings');
  stage = before + '_palette_selection';
  await waitFor(() =>
    sync(
      `const search = document.querySelector('[aria-label="Search commands and notes"]'); const selected = [...document.querySelectorAll('.web-command-dialog .cmd-result.keyboard-selected')]; return Boolean(search && document.activeElement === search && search.value === 'Settings' && selected.length === 1 && !selected[0].disabled && !selected[0].closest('[inert]') && selected[0].getClientRects().length > 0 && selected[0].querySelector('span')?.firstChild?.textContent.trim() === 'Settings')`,
    ),
  );
  await keys([down('\uE007'), up('\uE007')]);
  stage = before + '_palette_dialog';
  await waitFor(() =>
    sync(
      `const settings = document.querySelector('[role="dialog"][aria-label="Settings"]'); return Boolean(settings && settings.getClientRects().length > 0 && !settings.closest('[inert]'))`,
    ),
  );
  stage = before;
}
async function pluginCheckbox(name) {
  const checkbox = await sync(
    `const labels = [...document.querySelectorAll('[role="dialog"][aria-label="Settings"] label')];
     return labels.find(label => label.querySelector('strong')?.textContent === arguments[0])
       ?.querySelector('input[type="checkbox"]') ?? null`,
    [name],
  );
  assert(checkbox, 'Core plugin setting required');
  return checkbox;
}
async function requirePluginSettings(mathEnabled) {
  const math = await pluginCheckbox('Mathematics');
  const react = await pluginCheckbox('React components');
  assert.equal(await sync('return arguments[0].checked', [math]), mathEnabled);
  assert.equal(await sync('return arguments[0].checked', [react]), true);
  return math;
}
async function requireMathPresentation(enabled) {
  await waitFor(() =>
    sync(
      `const host = document.querySelector('[aria-label="Editable document"] .rendered-math-host');
       const raw = host?.querySelector('.rendered-math-source');
       const rendered = host?.querySelector('.rendered-math-render');
       return raw?.textContent === '$x^2$' && raw.hidden === arguments[0] &&
         rendered?.hidden === !arguments[0] && Boolean(rendered?.querySelector('.katex')) === arguments[0]`,
      [enabled],
    ),
  );
}
// WebDriver supplies ordinary keyboard and pointer input on the installed editor.
// The page-side observations below only read the focused surface and selection.
async function verifyMathCorrection() {
  stage = 'math_baseline';
  const errorNotices = () =>
    sync(
      `return [...document.querySelectorAll('.pn-notice[data-tone="error"]')].map(n => n.innerText)`,
    );
  const previousErrors = await errorNotices();
  async function noNewMathErrors() {
    assert.deepEqual(
      await errorNotices(),
      previousErrors,
      'Math typing must not raise an application error',
    );
  }
  const preview = '[aria-label="Editable document"]';
  const formulas = () =>
    sync(
      `return [...document.querySelectorAll(arguments[0] + ' .rendered-math-host .rendered-math-source')].map(raw => raw.textContent)`,
      [preview],
    );
  const baseline = await formulas();
  assert.deepEqual(baseline, ['$x^2$']);
  const tail = await sync(
    `return [...document.querySelectorAll(arguments[0] + ' p')].at(-1) ?? null`,
    [preview],
  );
  await click(tail);
  await chord('\uE010');
  async function requireDocumentCaret() {
    await waitFor(() =>
      sync(
        `const editor = document.querySelector(arguments[0]), selection = document.getSelection();
         return editor && editor === document.activeElement && selection?.isCollapsed &&
           editor.contains(selection.anchorNode) && !editor.querySelector('textarea,input,.cm-editor,[contenteditable="true"]');`,
        [preview],
      ),
    );
  }
  stage = 'math_unfinished_dollar';
  await type('$');
  stage = 'math_unfinished_caret';
  await requireDocumentCaret();
  stage = 'math_unfinished_presentation';
  await waitFor(() =>
    sync(
      `const p = [...document.querySelectorAll(arguments[0] + ' p')].at(-1);
       return p?.textContent.endsWith('Visual.$');`,
      [preview],
    ),
  );
  assert.deepEqual(
    await formulas(),
    baseline,
    'Unfinished dollar stays ordinary prose',
  );
  // Ordinary typed dollars are escaped in Markdown until a closing delimiter pairs them.
  await noNewMathErrors();
  stage = 'math_unfinished_disk';
  await bytes(visualSaved + '\\$');
  stage = 'math_invalid_closed';
  await type('x^$');
  stage = 'math_invalid_disk';
  await bytes(visualSaved + '$x^$');
  await noNewMathErrors();
  stage = 'math_invalid_caret';
  await requireDocumentCaret();
  stage = 'math_invalid_presentation';
  assert.deepEqual(await formulas(), [...baseline, '$x^$']);
  const invalidRaw = preview + ' .rendered-math-invalid .rendered-math-source';
  await waitFor(() =>
    sync(
      `const raw = document.querySelector(arguments[0]);
       return raw?.textContent === '$x^$' && !raw.hidden && raw.getClientRects().length > 0 &&
         getComputedStyle(raw).color !== getComputedStyle(raw.closest('p')).color;`,
      [invalidRaw],
    ),
  );
  // Place the caret before the closing dollar with real arrows from the clicked offset.
  stage = 'math_correct_in_document';
  const raw = await sync('return document.querySelector(arguments[0])', [
    invalidRaw,
  ]);
  await click(raw);
  const caretOffset = () =>
    sync(
      `const raw = document.querySelector(arguments[0]), selection = document.getSelection();
     if (!raw || !selection?.rangeCount || !selection.isCollapsed || !raw.contains(selection.anchorNode)) return null;
     const range = selection.getRangeAt(0).cloneRange();
     range.setStart(raw, 0);
     return range.toString().length;`,
      [invalidRaw],
    );
  const offset = await caretOffset();
  assert(
    Number.isInteger(offset) && offset >= 0 && offset <= 4,
    'Pointer placed the caret in the formula',
  );
  const target = '$x^'.length;
  const arrow = offset < target ? '\uE014' : '\uE012';
  for (let step = 0; step < Math.abs(target - offset); step++)
    await keys([down(arrow), up(arrow)]);
  assert.equal(await caretOffset(), target);
  await type('3');
  await noNewMathErrors();
  stage = 'math_corrected_caret';
  await requireDocumentCaret();
  stage = 'math_corrected_disk';
  await bytes(visualSaved + '$x^3$');
  await click(
    await sync('return document.querySelector(arguments[0] + " h1")', [
      preview,
    ]),
  );
  stage = 'math_corrected_presentation';
  await waitFor(() =>
    sync(
      `const p = [...document.querySelectorAll(arguments[0] + ' p')].at(-1);
       const host = [...(p?.querySelectorAll('.rendered-math-host') ?? [])].at(-1);
       return host?.querySelector('.rendered-math-source[hidden]')?.textContent === '$x^3$' &&
         Boolean(host.querySelector('.rendered-math-render:not([hidden]) .katex')) &&
         !host.classList.contains('rendered-math-invalid');`,
      [preview],
    ),
  );
  assert.deepEqual(await formulas(), [...baseline, '$x^3$']);
  stage = 'math_undo_to_original';
  // Keystroke grouping may vary. Each undo must reach an earlier exact authored
  // state, including the unchanged mixed line endings and opaque JSX elsewhere.
  const states = ['', '\\$', '\\$x', '\\$x^', '$x^$', '$x^3$'].map(
    (suffix) => visualSaved + suffix,
  );
  let position = states.length - 1;
  while (position > 0) {
    await chord('z');
    let previous;
    await waitFor(async () => {
      previous = states.indexOf(await readFile(file, 'utf8'));
      return previous >= 0 && previous < position;
    });
    position = previous;
    await bytes(states[position]);
  }
  assert.deepEqual(await formulas(), baseline);
  await checkpoint(
    'actual-preview-unfinished-invalid-corrected-math-undo-exact-file',
  );
  for (const [caseNumber, typed] of [
    '$\\forr$',
    '$$x$',
    ' $\\frac{1}{2}$',
  ].entries()) {
    stage = 'math_draft_' + caseNumber;
    await click(
      await sync(
        `return [...document.querySelectorAll(arguments[0] + ' p')].at(-1)`,
        [preview],
      ),
    );
    await chord('\uE010');
    let step = 0;
    for (const character of typed) {
      stage = 'math_draft_' + caseNumber + '_key_' + step++;
      if (character === '\n') await keys([down('\uE007'), up('\uE007')]);
      else await type(character);
      await requireDocumentCaret();
      await noNewMathErrors();
    }
    stage = 'math_draft_' + caseNumber + '_save';
    try {
      if (caseNumber === 0 || caseNumber === 2)
        await bytes(visualSaved + typed);
      else
        await waitFor(() =>
          sync(
            `return document.querySelector('[aria-label="Document save status"]')?.textContent === 'Saved to file'`,
          ),
        );
    } catch (error) {
      await clickButton('Source');
      const details = await sync(
        `return [...document.querySelectorAll('.pn-notice button')].find(b=>b.textContent.trim()==='Details') ?? null`,
      );
      if (details) await click(details);
      await screenshot('screenshot-source.png');
      throw error;
    }
    if (caseNumber === 0) {
      stage = 'math_invalid_command_red';
      await waitFor(() =>
        sync(
          `return [...document.querySelectorAll('.rendered-math-invalid .rendered-math-source')].some(n => n.textContent === arguments[0])`,
          [typed],
        ),
      );
    }
    stage = 'math_draft_' + caseNumber + '_undo';
    for (
      let count = 0;
      count < 30 && (await readFile(file, 'utf8')) !== visualSaved;
      count++
    ) {
      const before = await readFile(file, 'utf8');
      await chord('z');
      await waitFor(async () => (await readFile(file, 'utf8')) !== before);
    }
    await bytes(visualSaved);
    await noNewMathErrors();
  }
  await checkpoint(
    'actual-preview-invalid-command-incomplete-dollars-fraction-typing-undo-exact-file',
  );
}
async function verifyPluginHistory() {
  stage = 'plugin_toggle';
  await requireMathPresentation(true);
  const before = await stat(file, { bigint: true });
  await openContextSettings();
  await click(await requirePluginSettings(true));
  await requirePluginSettings(false);
  await clickButton('Close Settings');
  await requireMathPresentation(false);
  await bytes(visualSaved);
  const after = await stat(file, { bigint: true });
  for (const key of ['dev', 'ino', 'mtimeNs'])
    assert.equal(after[key], before[key]);

  stage = 'plugin_preview_history';
  await click(
    await sync(
      `return [...document.querySelectorAll('[aria-label="Editable document"] p')].at(-1) ?? null`,
    ),
  );
  await chord('\uE010');
  await type('Z');
  await bytes(visualSaved + 'Z');
  await chord('z');
  await bytes(visualSaved);
  await chord('z');
  await bytes(saved);
  await chord('z', true);
  await bytes(visualSaved);
  await requireMathPresentation(false);
  await checkpoint(
    'actual-math-toggle-exact-file-preview-edit-and-history-across-settings',
  );
}
async function verifyPluginReopened() {
  stage = 'plugin_fresh_process';
  await mode('Preview');
  await requireMathPresentation(false);
  await openContextSettings();
  await requirePluginSettings(false);
  await clickButton('Close Settings');
  await bytes(visualSaved);
  await checkpoint(
    'actual-math-disabled-after-fresh-authorization-react-enabled-exact-file',
  );
}
async function prepareContextRestart() {
  contextResult = {
    settingsChanged: false,
    displayRestored: false,
    startupEmpty: false,
    explicitReauthorization: false,
    previewRestored: false,
    previewReadable: false,
    previewFocused: false,
    sourceFocused: false,
    exactHistory: false,
    sourceSha256: null,
  };
  stage = 'context_settings_before_restart';
  await openContextSettings();
  await clickButton('Light');
  const option = await sync(
    `return [...document.querySelectorAll('[aria-label="Settings"] label')].find(label => label.textContent.includes('Show component source in Preview'))?.querySelector('input[type="checkbox"]') ?? null`,
  );
  assert(option, 'Context preference checkbox required');
  if (!(await sync('return arguments[0].checked === true', [option])))
    await click(option);
  await waitFor(async () => {
    const view = await sync(`return (${observeContext.toString()})()`);
    return view.light && view.showSource;
  });
  await clickButton('Close Settings');
  await mode('Preview');
  await bytes(visualSaved);
  contextResult.settingsChanged = true;
  await checkpoint('actual-context-settings-before-normal-close');
}
async function verifyContextRestart() {
  stage = 'context_fresh_process_preferences';
  await openContextSettings();
  await waitFor(async () => {
    const view = await sync(`return (${observeContext.toString()})()`);
    return (
      view.light &&
      view.showSource &&
      !view.titlePresent &&
      !view.sourcePresent &&
      !view.previewPresent
    );
  });
  contextResult.displayRestored = true;
  contextResult.startupEmpty = true;
  await clickButton('Close Settings');
  stage = 'context_explicit_os_reauthorization';
  await clickButton('Choose local vault');
  dialog(await rootPid(), 'choose-folder', 'Choose local vault', vault);
  contextResult.explicitReauthorization = true;
  // No ordinary row fallback: a missing hint must fail this restoration witness.
  await waitFor(async () => {
    const view = await sync(`return (${observeContext.toString()})()`);
    return view.title && view.previewMode && view.previewPresent;
  });
  contextResult.previewRestored = true;
  await waitFor(() =>
    sync(`return (${readableText.toString()})(arguments[0],arguments[1])`, [
      '[aria-label="Editable document"] h1',
      'Shared editor',
    ]),
  );
  contextResult.previewReadable = true;
  await waitFor(
    async () =>
      (await sync(`return (${observeContext.toString()})()`)).previewFocused,
  );
  contextResult.previewFocused = true;
  await checkpoint('actual-context-preview-restored-after-os-authorization');
  stage = 'context_restored_source_history';
  await mode('Source');
  await waitFor(async () => {
    const view = await sync(`return (${observeContext.toString()})()`);
    return view.sourcePresent && view.sourceFocused;
  });
  contextResult.sourceFocused = true;
  await sourceShows(visualSaved);
  await bytes(visualSaved);
  await chord('\uE010');
  const appendedContext = visualSaved + ' Context restart.';
  await type(' Context restart.');
  await bytes(appendedContext);
  await chord('z');
  await bytes(visualSaved);
  await chord('z', true);
  await bytes(appendedContext);
  await chord('z');
  await bytes(visualSaved);
  await sourceShows(visualSaved);
  contextResult.exactHistory = true;
  contextResult.sourceSha256 = createHash('sha256')
    .update(await readFile(file))
    .digest('hex');
  await checkpoint('actual-context-source-focus-exact-keyboard-history');
}
async function start() {
  if (profile) {
    startupPhase = 'profile_admission';
    await profile.beforeLaunch();
  }
  startupPhase = 'driver_session';
  await protocol.launch();
  startupPhase = 'pid_identity';
  const pid = await rootPid();
  startupPhase = 'executable_identity';
  assert.equal(await readlink(`/proc/${pid}/exe`), installed);
  startupPhase = 'process_capture';
  await capture(pid);
  if (profile) {
    startupPhase = 'profile_identity';
    await profile.assertProcess(pid, owned.get(pid));
  }
  startupPhase = 'product_ready';
  await waitFor(() =>
    sync(
      `return document.documentElement.dataset.runtime === 'native' && Boolean(document.querySelector('[aria-label="Document workspace"]'))`,
    ),
  );
  startupPhase = 'complete';
  return pid;
}
async function interrupt(pid) {
  await capture(pid);
  assert.equal(
    (await identity(pid))?.start,
    owned.get(pid),
    'Captured interruption identity',
  );
  interruptionState = 'requested';
  for (const child of await liveOwned()) {
    if ((await identity(child))?.start === owned.get(child)) {
      try {
        process.kill(child, 'SIGKILL');
      } catch (error) {
        if (!absence(error)) throw error;
      }
    }
  }
  await waitFor(async () => (await liveOwned()).length === 0);
  await closeSession();
  interruptionState = 'confirmed';
}
async function normalClose(pid) {
  await capture(pid);
  execFileSync(
    '/usr/bin/python3',
    ['-I', 'scripts/native-close-window.py', String(pid)],
    {
      timeout: 10_000,
      stdio: 'ignore',
    },
  );
  await waitFor(async () => !(await identity(pid)));
  await closeSession();
  await waitFor(async () => (await liveOwned()).length === 0);
}
async function mode(name) {
  const expanded = await sync(
    `return document.querySelector('[aria-label="Show document modes"]')?.getAttribute('aria-expanded') === 'true'`,
  );
  if (!expanded) await clickButton('Show document modes');
  await clickButton(name);
  await waitFor(() =>
    sync(
      `return document.querySelector('[aria-label="Document mode"] button[aria-pressed="true"]')?.textContent === arguments[0]`,
      [name],
    ),
  );
}
try {
  binarySha256 = createHash('sha256')
    .update(await readFile(installed))
    .digest('hex');
  assert(
    process.env.DISPLAY || process.env.WAYLAND_DISPLAY,
    'Graphical display required',
  );
  assert(
    (
      await fetch(
        `${process.env.WEBDRIVER_URL ?? 'http://127.0.0.1:4444'}/status`,
        { signal: AbortSignal.timeout(3000) },
      )
    ).ok,
    'WebDriver required',
  );
  let recovery;
  if (
    journey !== 'editor' ||
    process.env.HOME === '/home/pn-local-20261128' ||
    process.env.NATIVE_LOCAL_PROFILE !== undefined
  ) {
    stage = 'profile_preflight';
    profile = await admitInstalledProfile();
  }
  if (journey === 'external') {
    stage = 'external_preflight';
    const { prepareInstalledExternal } =
      await import('./native-shared-external.mjs');
    external = await prepareInstalledExternal({ fixture, original, profile });
    externalResult = external.evidence;
  }
  if (journey === 'recovery') {
    stage = 'recovery_preflight';
    const { prepareInstalledRecovery } =
      await import('./native-shared-recovery.mjs');
    recovery = await prepareInstalledRecovery({
      fixture,
      vault,
      file,
      original,
      evidence,
      profile,
    });
  }
  stage = 'installed_startup';
  const first = await start();
  if (journey === 'editor') {
    await editorViewport();
    readabilityResult = {
      viewport800x600: true,
      keyboardSourceFocus: false,
      title: false,
      source: false,
      preview: false,
    };
  }
  await screenshot('screenshot-startup.png');
  if (journey === 'editor')
    cancellationResult = await verifyInitialChooserCancellation();
  stage = 'authorized_vault_chooser';
  await chooseAndOpen();
  await sourceShows(original);
  await checkpoint('actual-vault-chooser-and-shared-source');
  if (journey === 'editor') {
    stage = 'directory_preflight';
    const { prepareInstalledDirectories } =
      await import('./native-shared-external.mjs');
    directoryWitness = await prepareInstalledDirectories({
      fixture,
      original,
      ctx: {
        setStage: (value) => {
          stage = value;
        },
        sync,
        waitFor,
        chord,
        type,
        keys,
        down,
        up,
        clickButton,
        click,
        sourceShows,
        checkpoint,
      },
      onEvidence: (value) => {
        directoryResult = value;
      },
    });
    directoryResult = await directoryWitness.run();
  }
  if (journey === 'review') {
    const { verifyInstalledConflictReview } =
      await import('./native-shared-external.mjs');
    const verifyCopy = await verifyInstalledConflictReview({
      fixture,
      original,
      clickButton,
      source,
      sync,
      waitFor,
      chord,
      type,
      press: (key) => keys([down(key), up(key)]),
      setStage: (value) => {
        stage = value;
      },
      checkpoint,
    });
    // The writer deliberately left a pending conflict in this disposable profile.
    await interrupt(first);
    stage = 'review_copy_restart';
    const reopened = await start();
    await chooseAndOpen();
    if (
      !(await sync(
        `return document.querySelector('[aria-label="Close navigation"]')?.getAttribute('aria-expanded') === 'true'`,
      ))
    ) {
      await chord('\\');
    }
    await clickButton('Open ' + verifyCopy.name);
    await waitFor(() =>
      sync(
        `return document.querySelector('[aria-label="Document title"]')?.textContent === arguments[0]`,
        [verifyCopy.name],
      ),
    );
    await verifyCopy.afterRestart();
    await normalClose(reopened);
  } else if (external) {
    externalResult = await external.run({
      first,
      setStage: (value) => {
        stage = value;
        emitScaleProgress(stage, externalResult?.inventoryScale);
      },
      source,
      sourceShows,
      observeSource,
      sync,
      waitFor,
      readableText,
      chord,
      type,
      bytes,
      pause,
      clickButton,
      start,
      chooseAndOpen,
      normalClose,
      checkpoint,
      screenshot,
      onEvidence: (value) => {
        externalResult = value;
        emitScaleProgress(stage, externalResult?.inventoryScale);
      },
    });
  } else if (recovery) {
    recoveryResult = await recovery.run({
      first,
      setStage: (value) => {
        stage = value;
      },
      source,
      sourceShows,
      chord,
      type,
      waitFor,
      sync,
      click,
      clickButton,
      keys,
      down,
      up,
      start,
      chooseAndOpen,
      interrupt,
      normalClose,
      checkpoint,
      screenshot,
      onEvidence: (value) => {
        recoveryResult = value;
      },
    });
  } else {
    stage = 'source_autosave';
    sourcePhase = 'focus';
    await waitFor(() =>
      sync(
        `const field=document.querySelector('[aria-label="MDX source"]');return Boolean(field?.contains(document.activeElement));`,
      ),
    );
    readabilityResult.keyboardSourceFocus = true;
    for (const [key, selector, expected] of [
      ['title', '[aria-label="Document title"]', 'primary.mdx'],
      ['source', '[aria-label="MDX source"] .cm-line', '# Shared editor'],
    ]) {
      await waitFor(() =>
        sync(`return (${readableText.toString()})(arguments[0],arguments[1])`, [
          selector,
          expected,
        ]),
      );
      readabilityResult[key] = true;
    }
    await checkpoint('actual-800x600-readable-title-source-keyboard-open');
    await screenshot('screenshot-readable-source-800.png');
    sourcePhase = 'end';
    await chord('\uE010');
    sourcePhase = 'type';
    await type(appended);
    await bytes(saved);
    sourcePhase = 'complete';
    await checkpoint('automatic-exact-bom-mixed-ending-jsx-bytes');
    stage = 'undo_redo';
    await chord('z');
    await bytes(original);
    await chord('z', true);
    await bytes(saved);
    await checkpoint('actual-source-keyboard-undo-redo-autosave');
    stage = 'invalid_source_autosave';
    await chord('\uE010');
    await type(invalid);
    await bytes(saved + invalid);
    await chord('z');
    await bytes(saved);
    await checkpoint('invalid-source-autosave-and-undo-to-valid');
    stage = 'source_preview_switch';
    await mode('Preview');
    await waitFor(() =>
      sync(
        `return Boolean(document.querySelector('[aria-label="Editable document"]'))`,
      ),
    );
    await waitFor(() =>
      sync(`return (${readableText.toString()})(arguments[0],arguments[1])`, [
        '[aria-label="Editable document"] h1',
        'Shared editor',
      ]),
    );
    readabilityResult.preview = true;
    await checkpoint('actual-800x600-readable-preview');
    await screenshot('screenshot-readable-preview-800.png');
    stage = 'preview_caret_autosave';
    await click(
      await sync(
        `return [...document.querySelectorAll('[aria-label="Editable document"] p')].at(-1) ?? null`,
      ),
    );
    await chord('\uE010');
    await type(' Visual.');
    await bytes(visualSaved);
    await waitFor(() =>
      sync(
        `return document.querySelector('[aria-label="Editable document"]')?.textContent.includes('Appended. Visual.') === true`,
      ),
    );
    await checkpoint('actual-preview-paragraph-caret-autosave-exact-bytes');
    stage = 'preview_undo_redo';
    await chord('z');
    await bytes(saved);
    await chord('z', true);
    await bytes(visualSaved);
    await checkpoint('actual-preview-keyboard-undo-redo-autosave');
    await screenshot('screenshot-preview.png');
    if (pluginWitness) {
      await verifyMathCorrection();
      await verifyPluginHistory();
    }
    await mode('Source');
    await sourceShows(visualSaved);
    await bytes(visualSaved);
    await screenshot('screenshot-source.png');
    await checkpoint('source-preview-switch-preserves-real-file');
    stage = 'document_close_reopen';
    await chord('k');
    await click(
      await sync(
        `return document.querySelector('[aria-label="Search commands and notes"]')`,
      ),
    );
    await type('Close document');
    await keys([down('\uE007'), up('\uE007')]);
    await waitFor(() =>
      sync(`return !document.querySelector('[aria-label="MDX source"]')`),
    );
    await clickButton('Open navigation');
    await clickButton('Open primary.mdx');
    await sourceShows(visualSaved);
    await bytes(visualSaved);
    await checkpoint('document-close-reopen-exact-disk');
    if (profile) await prepareContextRestart();
    stage = 'os_close';
    await capture(first);
    execFileSync(
      '/usr/bin/python3',
      ['-I', 'scripts/native-close-window.py', String(first)],
      {
        timeout: 10_000,
        stdio: 'ignore',
      },
    );
    await waitFor(async () => !(await identity(first)));
    await closeSession();
    await waitFor(async () => (await liveOwned()).length === 0);
    assert.deepEqual(await readFile(file), Buffer.from(visualSaved));
    checkpoints.push('actual-wm-close-and-observed-process-exit');
    stage = 'fresh_launch_reopen';
    const second = await start();
    assert.notEqual(second, first);
    await editorViewport();
    if (profile) await verifyContextRestart();
    else await chooseAndOpen();
    await sourceShows(visualSaved);
    await bytes(visualSaved);
    await directoryWitness?.restart();
    await checkpoint('fresh-process-chooser-reopen-exact-file');
    stage = 'final_os_close';
    if (pluginWitness) {
      await verifyPluginReopened();
      stage = 'final_os_close';
    }
    execFileSync(
      '/usr/bin/python3',
      ['-I', 'scripts/native-close-window.py', String(second)],
      {
        timeout: 10_000,
        stdio: 'ignore',
      },
    );
    await waitFor(async () => !(await identity(second)));
    await closeSession();
    await waitFor(async () => (await liveOwned()).length === 0);
  }
  if (contextResult)
    assert.deepEqual(
      contextResult,
      {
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
          .update(Buffer.from(visualSaved))
          .digest('hex'),
      },
      'Complete context evidence required',
    );
  if (directoryResult) {
    assert.deepEqual(
      directoryResult,
      {
        schema: 1,
        cancelled: true,
        foldersCreated: true,
        collisionGuards: true,
        primaryPreserved: true,
        passiveFolders: true,
        noteWritten: true,
        primaryReturned: true,
        restartObserved: true,
        retained: false,
      },
      'Complete directory evidence required before final retention',
    );
  }
  passed = true;
} catch (error) {
  // Never expose arbitrary page source, framework replies, file contents or paths.
  failureKind = classifyFailure(error);
  assertionKind = classifyAssertion(error);
  primaryFailure = { stage, failureKind, assertionKind };
  failureObservation = await captureFailureObservation();
  console.error(`NATIVE_SHARED_EDITOR_FAILED stage=${stage}`);
  process.exitCode = 1;
} finally {
  try {
    await teardown();
  } catch {
    process.exitCode = 1;
  }
  try {
    await directoryWitness?.verify();
  } catch (error) {
    recordPreservationFailure('directory_retained_store_preservation', error);
  }
  try {
    await external?.verify();
  } catch (error) {
    recordPreservationFailure('external_retained_store_preservation', error);
  }
  try {
    if (profile) {
      const target = await profile.assertPreserved();
      profileResult = {
        kind: 'run-private-xdg-v1',
        defaultRetainedEntries: profile.defaultRetainedEntries,
        defaultPreserved: true,
        ...target,
        ...(contextResult ? { context: contextResult } : {}),
      };
      assert(
        target.targetValidRecords > 0,
        'Application-generated recovery exists in the admitted profile',
      );
    }
  } catch (error) {
    recordPreservationFailure('profile_retained_store_preservation', error);
  }
  clearTimeout(deadline);
  if (forcedCleanup || !cleanupVerified) {
    passed = false;
    process.exitCode = 1;
  }
  await mkdir(dirname(evidence), { recursive: true });
  await writeFile(
    evidence,
    JSON.stringify(
      {
        schema: 1,
        result: passed ? 'passed' : 'failed',
        stage,
        startupPhase,
        failureKind,
        assertionKind,
        ...(primaryFailure ? { primaryFailure, failureObservation } : {}),
        ...(preservationFailures.length ? { preservationFailures } : {}),
        sourcePhase,
        fixtureId,
        journey,
        interruptionState,
        recovery: recoveryResult,
        external: externalResult,
        directory: directoryResult,
        profile: profileResult,
        readability: readabilityResult,
        ...(cancellationResult
          ? { initialChooserCancellation: cancellationResult }
          : {}),
        binarySha256,
        checkpoints,
        cleanupVerified,
        forcedCleanup,
        scope:
          journey === 'review'
            ? 'Installed conflict inspection, keyboard history and independent disk readback'
            : journey === 'external'
              ? 'Installed external direct/rename writer, exact source/history/autosave/restart and sampled latency; no React or containment acceptance'
              : journey === 'recovery'
                ? 'Installed shared editor save failure, interruption and explicit new-copy recovery; no React or containment acceptance'
                : 'Installed shared editor, real chooser/keyboard/autosave/close/reopen; no React or containment acceptance',
      },
      null,
      2,
    ) + '\n',
    { mode: 0o600 },
  );
  if (journey === 'editor' && !profile)
    await rm(fixture, { recursive: true, force: true });
}
if (passed) console.log('NATIVE_SHARED_EDITOR_PASS');

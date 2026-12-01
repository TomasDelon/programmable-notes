import assert from 'node:assert/strict';
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import * as observer from '../../scripts/native-shared-external.mjs';

async function fixture() {
  const root = await mkdtemp('/tmp/pn-native-shared-');
  await chmod(root, 0o700);
  await mkdir(join(root, 'vault'), { mode: 0o700 });
  const original = '\uFEFF# Directory witness\r\nExact.\n';
  await writeFile(join(root, 'vault', 'primary.mdx'), original, {
    mode: 0o640,
    flag: 'wx',
  });
  await chmod(join(root, 'vault', 'primary.mdx'), 0o640);
  return { root, original };
}

test('directory witness export must execute actual independent filesystem preconditions', async () => {
  assert.equal(typeof observer.prepareInstalledDirectories, 'function');
  await assert.rejects(
    observer.prepareInstalledDirectories({
      fixture: '/tmp',
      original: '',
      ctx: {},
    }),
  );
});

test('preexisting positive destination is refused and retained before any UI action', async () => {
  const f = await fixture();
  await writeFile(
    join(f.root, 'vault', 'app-created-folder.mdx'),
    'outside canary',
    { flag: 'wx' },
  );
  let actions = 0;
  await assert.rejects(
    observer.prepareInstalledDirectories({
      fixture: f.root,
      original: f.original,
      ctx: {
        sync: async () => {
          actions++;
        },
      },
    }),
  );
  assert.equal(actions, 0);
  assert.equal(
    await readFile(join(f.root, 'vault', 'app-created-folder.mdx'), 'utf8'),
    'outside canary',
  );
});

test('wrong Source focus refuses before any command or synthetic creation', async () => {
  const f = await fixture();
  let commands = 0;
  const ctx = {
    setStage: () => {},
    sync: async () => ({
      sameSourceDom: true,
      sourceFocused: false,
      sourcePreserved: true,
    }),
    chord: async () => {
      commands++;
    },
  };
  const witness = await observer.prepareInstalledDirectories({
    fixture: f.root,
    original: f.original,
    ctx,
  });
  await assert.rejects(witness.run(), /Source focus/);
  assert.equal(commands, 0);
  assert.deepEqual(await readdir(join(f.root, 'vault')), ['primary.mdx']);
});

function model(
  f,
  {
    missingUi = false,
    missingFilesystem = false,
    missingRows = false,
    loseFocusOn = null,
    wrongDetail = false,
    ambiguousAlert = false,
    heldCollision = false,
    hiddenPart = null,
    hiddenStyle = { opacity: '0' },
    closeFallback = true,
    wrongReturnedSource = false,
    missingReturnedSource = false,
    wrongReturnedDisk = false,
    hiddenReturnedSource = false,
  } = {},
) {
  const calls = [];
  // SourceEditor.contentAttributes labels CodeMirror's content element itself.
  // Real selector lookup is required here; returning a field for every selector
  // hid the nonexistent descendant used by the original observer predicate.
  const sourceDocument = new JSDOM(
    '<div class="cm-editor"><div class="cm-scroller"><div class="cm-content" aria-label="MDX source" contenteditable="true"></div></div></div>',
  ).window.document;
  const editor = sourceDocument.querySelector('[aria-label="MDX source"]');
  editor.getBoundingClientRect = () => ({
    left: 100,
    top: 100,
    right: 500,
    bottom: 400,
    width: 400,
    height: 300,
  });
  let focused = true;
  let collisionBusy = false;
  let returned = false;
  let palette = false,
    command = '',
    input = null,
    value = '',
    collision = false,
    detailsOpen = false,
    nav = false,
    title = 'primary.mdx',
    note = '',
    notePath = '';
  const operationDetails = {
    textContent: 'Details',
    disabled: false,
    closest: () => null,
    getClientRects: () => [{}],
    getBoundingClientRect: () => ({
      left: 10,
      top: 10,
      right: 110,
      bottom: 40,
      width: 100,
      height: 30,
    }),
    contains: () => false,
  };
  const workspaceDetails = { ...operationDetails };
  const operationAlert = {
    querySelector: () => ({ textContent: 'The operation could not finish.' }),
    querySelectorAll: () => [operationDetails],
  };
  const workspaceAlert = {
    querySelector: () => ({ textContent: 'Workspace needs attention' }),
    querySelectorAll: () => [workspaceDetails],
  };
  const detailDialog = {
    closest: () => null,
    getClientRects: () => [{}],
    getBoundingClientRect: () => ({
      left: 20,
      top: 20,
      right: 420,
      bottom: 220,
      width: 400,
      height: 200,
    }),
    contains: () => true,
    querySelector: () => ({
      textContent: wrongDetail
        ? 'Other detail'
        : 'Folder creation refused (conflict). No directory was created.',
    }),
  };
  const detailsAncestor = {},
    modalAncestor = {};
  operationDetails.parentElement = operationAlert;
  operationAlert.parentElement = detailsAncestor;
  detailDialog.parentElement = modalAncestor;
  const detailPre = detailDialog.querySelector();
  detailPre.parentElement = detailDialog;
  detailDialog.querySelector = () => detailPre;
  const getComputedStyle = (element) => ({
    display: 'block',
    visibility: 'visible',
    opacity: '1',
    ...((hiddenPart === 'details' && element === detailsAncestor) ||
    (hiddenPart === 'modal' && element === modalAncestor)
      ? hiddenStyle
      : {}),
  });
  const notificationDocument = {
    querySelectorAll: () =>
      collision
        ? [
            workspaceAlert,
            operationAlert,
            ...(ambiguousAlert ? [operationAlert] : []),
          ]
        : [workspaceAlert],
    querySelector: () => (detailsOpen ? detailDialog : null),
    elementFromPoint: () => (detailsOpen ? detailDialog : operationDetails),
  };
  const ctx = {
    setStage: (value) => calls.push('stage:' + value),
    checkpoint: async (value) => calls.push('checkpoint:' + value),
    waitFor: async (observe) => {
      const ready = await observe();
      if (!ready && collisionBusy && heldCollision) {
        calls.push('settle:collision');
        collisionBusy = false;
        assert(
          await observe(),
          'Public UI condition not ready after controlled settlement',
        );
      } else assert(ready, 'Public UI condition not ready');
    },
    sync: async (script, args = []) => {
      if (
        script === `return document.querySelector('[aria-label="MDX source"]')`
      )
        return editor;
      if (script.includes('const dialog=') && script.includes('New folder')) {
        calls.push('observe:folder completion');
        const dialog = {
          querySelector: () => ({ value }),
          querySelectorAll: () => [
            { textContent: 'Create folder', disabled: collisionBusy },
          ],
        };
        return runInNewContext(`(()=>{${script}})()`, {
          document: {
            querySelector: () => (input === 'folder' ? dialog : null),
          },
          arguments: args,
        });
      }
      if (
        script.includes('const field=') &&
        script.includes('getBoundingClientRect')
      ) {
        return runInNewContext(`(()=>{${script}})()`, {
          document: {
            querySelector: (selector) =>
              missingReturnedSource
                ? null
                : sourceDocument.querySelector(selector),
            elementFromPoint: () => editor,
          },
          innerWidth: 800,
          innerHeight: 600,
          getComputedStyle: () => ({
            display: 'block',
            visibility: 'visible',
            opacity: hiddenReturnedSource ? '0' : '1',
          }),
        });
      }
      if (script.includes('sameSourceDom'))
        return {
          sameSourceDom: true,
          sourceFocused: focused,
          sourcePreserved: true,
        };
      if (script.includes('field?.contains(document.activeElement)'))
        return focused;
      if (script.includes('Search commands and notes'))
        return palette && !missingUi;
      if (script.includes('field.value===arguments[1]'))
        return value === args[1];
      if (script.includes('field.getClientRects')) return input !== null;
      if (script.includes('body.textContent.includes'))
        return collision && detailsOpen;
      if (
        script.includes('[role="alert"]') ||
        script.includes('Notification details')
      )
        return runInNewContext(`(()=>{${script}})()`, {
          document: notificationDocument,
          getComputedStyle,
          innerWidth: 800,
          innerHeight: 600,
          arguments: args,
        });
      if (script.includes('New folder"]\')')) return input !== 'folder';
      if (script.includes('every(path=>')) return !missingRows;
      if (script.includes('Close navigation')) return nav;
      if (script.includes("textContent==='primary.mdx'"))
        return script.includes('||')
          ? title === null || title === 'primary.mdx'
          : title === 'primary.mdx';
      return true;
    },
    chord: async (key) => {
      calls.push('chord:' + key);
      if (key === 'k') {
        palette = true;
        command = '';
      }
      if (key === 'a') value = '';
    },
    type: async (text) => {
      calls.push('type');
      if (palette) command += text;
      else if (input) value += text;
      else {
        note += text;
        if (!missingFilesystem)
          await writeFile(join(f.root, 'vault', notePath), note);
      }
    },
    down: (value) => ({ type: 'keyDown', value }),
    up: (value) => ({ type: 'keyUp', value }),
    keys: async () => {
      assert(palette, 'Only a real selected command may receive Enter');
      palette = false;
      if (command === 'New folder') {
        input = 'folder';
        value = 'Untitled';
      } else if (command === 'New document') {
        input = 'note';
        value = 'Untitled.md';
      } else {
        assert.equal(command, 'Close document');
        title = closeFallback ? 'primary.mdx' : null;
        returned = true;
        focused = false;
        if (wrongReturnedDisk)
          await writeFile(
            join(f.root, 'vault', 'primary.mdx'),
            'wrong returned disk',
          );
      }
    },
    click: async (reference) => {
      if (reference === editor) {
        assert(calls.includes('stage:directory_return_preflight'));
        assert(calls.includes('sourceShows:primary'));
        assert.equal(title, 'primary.mdx');
        focused = true;
        calls.push('click:Source preflight');
        return;
      }
      assert.equal(
        reference,
        operationDetails,
        'Never click Workspace needs attention Details',
      );
      assert(collision);
      assert(
        !collisionBusy,
        'Collision Details must not be read before the current submission settles',
      );
      detailsOpen = true;
      calls.push('click:operation Details');
    },
    clickButton: async (name) => {
      calls.push('click:' + name);
      if (name === loseFocusOn) focused = false;
      if (name === 'Close details') {
        assert(detailsOpen);
        detailsOpen = false;
      } else if (name === 'Cancel') {
        input = null;
        collision = false;
      } else if (name === 'Create folder') {
        assert.equal(input, 'folder');
        const entries = await readdir(join(f.root, 'vault'));
        collision = entries.includes(value);
        collisionBusy = collision && heldCollision;
        if (!collision) {
          if (!missingFilesystem)
            await mkdir(join(f.root, 'vault', value), { mode: 0o700 });
          input = null;
        }
      } else if (name === 'Create document') {
        assert.equal(input, 'note');
        notePath = value;
        if (!missingFilesystem)
          await writeFile(join(f.root, 'vault', notePath), '', {
            flag: 'wx',
            mode: 0o600,
          });
        input = null;
        title = 'folder-note.mdx';
      } else if (name === 'Open navigation') nav = true;
      else if (name === 'Close navigation') nav = false;
      else {
        assert.equal(name, 'Open primary.mdx');
        title = 'primary.mdx';
        nav = false;
        focused = true;
      }
    },
    sourceShows: async (expected) => {
      if (title === 'primary.mdx') calls.push('sourceShows:primary');
      assert.equal(
        title === 'primary.mdx'
          ? returned && missingReturnedSource
            ? null
            : returned && wrongReturnedSource
              ? 'wrong returned Source'
              : f.original
          : note,
        expected,
      );
    },
  };
  return { ctx, calls, sourceDocument };
}

test('actual helper requires public UI and independently refuses a DOM-only fake creation', async () => {
  for (const options of [{ missingUi: true }, { missingFilesystem: true }]) {
    const f = await fixture(),
      m = model(f, options);
    const witness = await observer.prepareInstalledDirectories({
      fixture: f.root,
      original: f.original,
      ctx: m.ctx,
    });
    await assert.rejects(witness.run());
    assert.deepEqual(
      await readFile(join(f.root, 'vault', 'primary.mdx')),
      Buffer.from(f.original),
    );
    assert.deepEqual(await readdir(join(f.root, 'vault')), ['primary.mdx']);
  }
});

test('real directories alone cannot substitute for observed passive public folder rows', async () => {
  const f = await fixture(),
    m = model(f, { missingRows: true });
  const witness = await observer.prepareInstalledDirectories({
    fixture: f.root,
    original: f.original,
    ctx: m.ctx,
  });
  await assert.rejects(witness.run(), /Public UI condition/);
  assert.deepEqual((await readdir(join(f.root, 'vault'))).sort(), [
    'app-created-empty',
    'app-created-folder.mdx',
    'primary.mdx',
  ]);
  await witness.verify();
});

test('complete synthetic UI model creates real private artifacts and exact note, collision checks retain them through restart', async () => {
  const f = await fixture(),
    m = model(f);
  let evidence;
  const witness = await observer.prepareInstalledDirectories({
    fixture: f.root,
    original: f.original,
    ctx: m.ctx,
    onEvidence: (value) => {
      evidence = value;
    },
  });
  await witness.run();
  await witness.restart();
  await witness.verify();
  assert.deepEqual(evidence, {
    schema: 1,
    cancelled: true,
    foldersCreated: true,
    collisionGuards: true,
    primaryPreserved: true,
    passiveFolders: true,
    noteWritten: true,
    primaryReturned: true,
    restartObserved: true,
    retained: true,
  });
  assert.equal(
    m.calls.filter((call) => call === 'click:Create folder').length,
    4,
    'Exactly two creation submissions and two explicit collisions; no harness retry',
  );
  assert.equal(m.calls.filter((call) => call === 'click:Cancel').length, 3);
  assert.equal(
    m.calls.filter((call) => call === 'click:operation Details').length,
    2,
  );
  assert.equal(
    m.calls.filter((call) => call === 'click:Close details').length,
    2,
  );
  for (const [index, call] of m.calls.entries())
    if (call === 'click:operation Details')
      assert.deepEqual(m.calls.slice(index, index + 3), [
        'click:operation Details',
        'click:Close details',
        'click:Cancel',
      ]);
  assert.deepEqual(
    await readFile(join(f.root, 'vault', 'primary.mdx')),
    Buffer.from(f.original),
  );
  assert.equal(
    await readFile(
      join(f.root, 'vault', 'app-created-folder.mdx', 'folder-note.mdx'),
      'utf8',
    ),
    '# App-created folder note Café 😀.',
  );
});

test('lost Source focus after folder Cancel or Submit fails before navigation or any repair', async () => {
  for (const loseFocusOn of ['Cancel', 'Create folder']) {
    const f = await fixture(),
      m = model(f, { loseFocusOn });
    const witness = await observer.prepareInstalledDirectories({
      fixture: f.root,
      original: f.original,
      ctx: m.ctx,
    });
    await assert.rejects(witness.run(), /Public UI condition/);
    assert(!m.calls.includes('click:Open navigation'));
    assert(!m.calls.includes('click:Source preflight'));
    assert(!m.calls.includes('stage:directory_return_preflight'));
    assert.deepEqual(
      await readFile(join(f.root, 'vault', 'primary.mdx')),
      Buffer.from(f.original),
    );
    assert.deepEqual(
      (await readdir(join(f.root, 'vault'))).sort(),
      loseFocusOn === 'Cancel'
        ? ['primary.mdx']
        : ['app-created-folder.mdx', 'primary.mdx'],
    );
  }
});

test('installed directory witness cannot manufacture its positive filesystem artifacts or repair Source focus', () => {
  const source = readFileSync(
    new URL('../../scripts/native-shared-external.mjs', import.meta.url),
    'utf8',
  );
  const ast = ts.createSourceFile(
    'external.mjs',
    source,
    ts.ScriptTarget.Latest,
    true,
  );
  const helper = ast.statements.find(
    (node) =>
      ts.isFunctionDeclaration(node) &&
      node.name?.text === 'prepareInstalledDirectories',
  );
  assert(helper, 'Actual public witness function required');
  const fsBindings = new Set();
  for (const node of ast.statements) {
    if (
      ts.isImportDeclaration(node) &&
      node.moduleSpecifier.text === 'node:fs/promises'
    ) {
      for (const binding of node.importClause.namedBindings.elements)
        fsBindings.add(binding.name.text);
    }
  }
  const observed = new Set();
  function visit(node) {
    if (ts.isCallExpression(node)) {
      if (
        ts.isIdentifier(node.expression) &&
        fsBindings.has(node.expression.text)
      )
        observed.add(node.expression.text);
      if (ts.isPropertyAccessExpression(node.expression)) {
        assert(
          !['focus', 'source'].includes(node.expression.name.text),
          'No focus repair may hide failed folder-action restoration',
        );
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(helper);
  assert.deepEqual([...observed].sort(), ['lstat', 'readFile', 'readdir']);
});

for (const options of [{ wrongDetail: true }, { ambiguousAlert: true }]) {
  test(`collision witness refuses ${options.wrongDetail ? 'wrong notification detail' : 'ambiguous operation alerts'} without selecting workspace detail or dismissing the folder`, async () => {
    const f = await fixture(),
      m = model(f, options);
    const witness = await observer.prepareInstalledDirectories({
      fixture: f.root,
      original: f.original,
      ctx: m.ctx,
    });
    await assert.rejects(witness.run(), /Public UI condition/);
    assert.equal(
      m.calls.filter((call) => call === 'click:Cancel').length,
      1,
      'Only initial typed cancellation completed',
    );
    assert(!m.calls.includes('click:Close details'));
    assert.equal(
      m.calls.filter((call) => call === 'click:operation Details').length,
      options.wrongDetail ? 1 : 0,
    );
    assert.deepEqual(
      await readFile(join(f.root, 'vault', 'primary.mdx')),
      Buffer.from(f.original),
    );
    assert.deepEqual((await readdir(join(f.root, 'vault'))).sort(), [
      'app-created-empty',
      'app-created-folder.mdx',
      'primary.mdx',
    ]);
  });
}

test('collision details wait for the exact current folder submission to leave its held busy state', async () => {
  const f = await fixture(),
    m = model(f, { heldCollision: true });
  const witness = await observer.prepareInstalledDirectories({
    fixture: f.root,
    original: f.original,
    ctx: m.ctx,
  });
  await witness.run();
  assert.equal(m.calls.filter((call) => call === 'settle:collision').length, 2);
  for (const [index, call] of m.calls.entries())
    if (call === 'click:operation Details') {
      assert(m.calls.slice(0, index).includes('observe:folder completion'));
      assert.equal(
        m.calls.slice(0, index).filter((call) => call === 'settle:collision')
          .length,
        m.calls
          .slice(0, index)
          .filter((call) => call === 'click:operation Details').length + 1,
      );
    }
});

for (const hiddenPart of ['details', 'modal']) {
  for (const hiddenStyle of [
    { opacity: '0' },
    { display: 'none' },
    { visibility: 'hidden' },
  ]) {
    test(`notification ${hiddenPart} refuses ancestor ${JSON.stringify(hiddenStyle)} despite positive bounds and hit testing`, async () => {
      const f = await fixture(),
        m = model(f, { hiddenPart, hiddenStyle });
      const witness = await observer.prepareInstalledDirectories({
        fixture: f.root,
        original: f.original,
        ctx: m.ctx,
      });
      await assert.rejects(witness.run(), /Public UI condition/);
      assert.equal(
        m.calls.filter((call) => call === 'click:operation Details').length,
        hiddenPart === 'details' ? 0 : 1,
      );
      assert(!m.calls.includes('click:Close details'));
      assert.equal(m.calls.filter((call) => call === 'click:Cancel').length, 1);
      assert.deepEqual(
        await readFile(join(f.root, 'vault', 'primary.mdx')),
        Buffer.from(f.original),
      );
    });
  }
}

test('close fallback retains primary Source with body focus until one next-case pointer preflight', async () => {
  const f = await fixture(),
    m = model(f);
  const witness = await observer.prepareInstalledDirectories({
    fixture: f.root,
    original: f.original,
    ctx: m.ctx,
  });
  await witness.run();
  assert.equal(
    m.calls.filter((call) => call === 'click:Source preflight').length,
    1,
  );
  const click = m.calls.indexOf('click:Source preflight');
  assert(
    m.calls.indexOf('stage:directory_return_close') <
      m.calls.indexOf('stage:directory_return_source'),
  );
  assert(
    m.calls.indexOf('stage:directory_return_source') <
      m.calls.indexOf('sourceShows:primary'),
  );
  assert(
    m.calls.indexOf('sourceShows:primary') <
      m.calls.indexOf('stage:directory_return_preflight'),
  );
  assert(m.calls.indexOf('stage:directory_return_preflight') < click);
});

for (const options of [
  { missingReturnedSource: true },
  { wrongReturnedSource: true },
  { wrongReturnedDisk: true },
  { hiddenReturnedSource: true },
]) {
  test(`return preflight cannot mask ${Object.keys(options)[0]}`, async () => {
    const f = await fixture(),
      m = model(f, options);
    const witness = await observer.prepareInstalledDirectories({
      fixture: f.root,
      original: f.original,
      ctx: m.ctx,
    });
    await assert.rejects(witness.run());
    assert(m.calls.includes('stage:directory_return_source'));
    assert(!m.calls.includes('click:Source preflight'));
    if (!options.hiddenReturnedSource)
      assert(!m.calls.includes('stage:directory_return_preflight'));
  });
}

test('explicit primary row navigation also receives exactly one unconditional next-case pointer preflight', async () => {
  const f = await fixture(),
    m = model(f, { closeFallback: false });
  const witness = await observer.prepareInstalledDirectories({
    fixture: f.root,
    original: f.original,
    ctx: m.ctx,
  });
  await witness.run();
  assert.equal(
    m.calls.filter((call) => call === 'click:Source preflight').length,
    1,
  );
  assert(
    m.calls.indexOf('click:Open primary.mdx') <
      m.calls.indexOf('click:Source preflight'),
  );
});

test('actual return predicate selects the directly labelled CodeMirror content owner, never a nonexistent descendant', async () => {
  const f = await fixture(),
    m = model(f);
  const owner = m.sourceDocument.querySelector('[aria-label="MDX source"]');
  assert(owner.classList.contains('cm-content'));
  assert.equal(
    m.sourceDocument.querySelector('[aria-label="MDX source"] .cm-content'),
    null,
  );
  const witness = await observer.prepareInstalledDirectories({
    fixture: f.root,
    original: f.original,
    ctx: m.ctx,
  });
  await witness.run();
  assert.equal(
    m.calls.filter((call) => call === 'click:Source preflight').length,
    1,
  );
});

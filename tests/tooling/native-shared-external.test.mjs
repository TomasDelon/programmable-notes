import assert from 'node:assert/strict';
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import * as externalWriter from '../../scripts/native-shared-external.mjs';
const { publishExternalSource } = externalWriter;

async function fixture() {
  const root = await mkdtemp('/tmp/pn-native-shared-');
  await chmod(root, 0o700);
  await mkdir(join(root, 'vault'), { mode: 0o700 });
  const file = join(root, 'vault', 'primary.mdx');
  const original = '\uFEFF# Original\r\nCafé 🌱\n<Opaque />\r\n';
  await writeFile(file, original, { flag: 'wx', mode: 0o640 });
  await chmod(file, 0o640);
  return { root, file, original };
}

test('independent writer changes exact source directly and by rename while preserving fixture mode', async () => {
  const f = await fixture();
  const direct = f.original.replace('Original', 'External');
  const before = await lstat(f.file);
  const one = await publishExternalSource(f.root, f.original, direct, 'direct');
  assert.deepEqual(await readFile(f.file), Buffer.from(direct));
  assert.equal((await lstat(f.file)).ino, before.ino);
  assert.equal(one.mode, 0o640);
  const atomic = direct + '\r\n{/* independent atomic 🌱 */}\n';
  const two = await publishExternalSource(f.root, direct, atomic, 'rename');
  assert.deepEqual(await readFile(f.file), Buffer.from(atomic));
  assert.notEqual((await lstat(f.file)).ino, before.ino);
  assert.equal(two.mode, 0o640);
  assert.equal(two.sourceSha256.length, 64);
  assert.equal(two.kind, 'rename');
});

test('writer refuses a stale source, unequal-length direct write and foreign fixture scope before modifying bytes', async () => {
  const f = await fixture();
  await assert.rejects(
    publishExternalSource(f.root, 'stale', f.original, 'rename'),
  );
  await assert.rejects(
    publishExternalSource(f.root, f.original, 'short', 'direct'),
  );
  await assert.rejects(
    publishExternalSource('/tmp', f.original, f.original, 'rename'),
  );
  assert.deepEqual(await readFile(f.file), Buffer.from(f.original));
});

test('writer refuses symlink redirection and leaves its unrelated target unchanged', async () => {
  const root = await mkdtemp('/tmp/pn-native-shared-');
  await chmod(root, 0o700);
  await mkdir(join(root, 'vault'), { mode: 0o700 });
  const target = join(root, 'unrelated.md');
  await writeFile(target, 'unchanged', { flag: 'wx', mode: 0o600 });
  await symlink(target, join(root, 'vault', 'primary.mdx'));
  await assert.rejects(
    publishExternalSource(root, 'unchanged', 'new bytes', 'rename'),
  );
  assert.equal(await readFile(target, 'utf8'), 'unchanged');
});

test('no-echo witness detects a same-byte app rewrite before visible-source acknowledgement', async () => {
  const f = await fixture();
  const source = f.original.replace('Original', 'External');
  const publication = await publishExternalSource(
    f.root,
    f.original,
    source,
    'direct',
  );
  await externalWriter.assertExternalPublication(f.root, source, publication);
  await publishExternalSource(f.root, source, source, 'rename');
  await assert.rejects(
    externalWriter.assertExternalPublication(f.root, source, publication),
  );
  assert.deepEqual(await readFile(f.file), Buffer.from(source));
});

for (const scenario of ['ordered', 'collapsed', 'cross-document'])
  test(`background installed witness verifies ${scenario} history behavior`, async () => {
    const collapsed = scenario === 'collapsed';
    const f = await fixture();
    const previous = '\uFEFF# Writer editor\r\nBody 🌱.\n';
    const base = previous + 'Typed.';
    const other = '# Background witness\n';
    await writeFile(f.file, base);
    await writeFile(join(f.root, 'vault', 'other.mdx'), other, {
      flag: 'wx',
      mode: 0o640,
    });
    await chmod(join(f.root, 'vault', 'other.mdx'), 0o640);
    let selected = 'primary',
      index = 1,
      navigationOpen = false;
    const navigationActions = [];
    let history = [previous, base];
    const ctx = {
      setStage: () => {},
      checkpoint: async () => {},
      screenshot: async () => {},
      source: async () => {},
      sync: async () => navigationOpen,
      clickButton: async (name) => {
        navigationActions.push(name);
        if (name === 'Open navigation') navigationOpen = true;
        if (name === 'Close navigation') navigationOpen = false;
        if (name === 'Open other.mdx') {
          assert(
            navigationOpen,
            'Open navigation before selecting another note',
          );
          selected = 'other';
          navigationOpen = false;
        }
        if (name === 'Open primary.mdx') {
          assert(
            navigationOpen,
            'Reopen navigation before returning to primary',
          );
          navigationOpen = false;
          selected = 'primary';
          if (collapsed) {
            history = [previous, base, history.at(-1)];
            index = history.length - 1;
          }
        }
      },
      sourceShows: async (expected) =>
        assert.equal(selected === 'other' ? other : history[index], expected),
      pause: async () => {
        assert.equal(selected, 'other');
        history.push(await readFile(f.file, 'utf8'));
        index++;
      },
      chord: async (key, redo) => {
        assert.equal(key, 'z');
        index += redo ? 1 : -1;
        await writeFile(f.file, history[index]);
        if (
          scenario === 'cross-document' &&
          redo &&
          index === history.length - 1
        )
          await writeFile(
            join(f.root, 'vault', 'other.mdx'),
            'accidental unrelated write',
          );
      },
      bytes: async (expected) =>
        assert.deepEqual(await readFile(f.file), Buffer.from(expected)),
    };
    const job = externalWriter.verifyBackgroundExternalHistory({
      fixture: f.root,
      base,
      previous,
      ctx,
    });
    if (collapsed) await assert.rejects(job);
    else if (scenario === 'cross-document')
      await assert.rejects(job, {
        code: 'ERR_ASSERTION',
        message: /Other document bytes preserved/,
      });
    else {
      const result = await job;
      assert.equal(result.checkpoints, 3);
      assert.equal(result.noEchoChecks, 3);
      assert.equal(result.observations.length, 3);
      assert.deepEqual(navigationActions, [
        'Open navigation',
        'Open other.mdx',
        'Open navigation',
        'Open primary.mdx',
      ]);
    }
  });

async function inventoryContext(f, scenario = 'valid') {
  let field = {
    querySelectorAll: () =>
      f.original
        .replaceAll('\r\n', '\n')
        .split('\n')
        .map((textContent) => ({ textContent })),
    contains: (element) => element === field,
  };
  let calls = 0,
    changed = false,
    stage = '';
  const checkpoints = [],
    screenshots = [];
  return {
    checkpoints,
    screenshots,
    ctx: {
      setStage: (value) => {
        stage = value;
      },
      checkpoint: async (name) => checkpoints.push(name),
      screenshot: async (name) => screenshots.push(name),
      waitFor: async (observe) => {
        for (let attempt = 0; attempt < 2; attempt++)
          if (await observe()) return;
        throw Error('Synthetic observation deadline');
      },
      sync: async (script, args = []) => {
        calls++;
        if (calls > 1 && !changed) {
          changed = true;
          if (scenario === 'lost-dom') field = { ...field };
          if (scenario === 'same-byte-primary-rewrite')
            await publishExternalSource(
              f.root,
              f.original,
              f.original,
              'rename',
            );
        }
        const files = await readdir(join(f.root, 'vault'));
        if (
          scenario === 'retained-bytes-loss' &&
          stage === 'external_inventory_move_out' &&
          !files.includes('inventory-added.mdx') &&
          !files.includes('inventory-renamed.mdx')
        )
          await writeFile(join(f.root, 'inventory-retained.mdx'), 'lost bytes');
        const names = scenario === 'stale-inventory' ? ['primary.mdx'] : files;
        const document = {
          activeElement: scenario === 'lost-focus' ? {} : field,
          querySelector: (selector) => {
            if (selector.includes('MDX source')) return field;
            if (selector.includes('Document title'))
              return {
                textContent:
                  scenario === 'wrong-title' ? 'other.mdx' : 'primary.mdx',
              };
            if (selector === '#notes-navigation')
              return {
                getAttribute: () => 'true',
                querySelectorAll: () =>
                  names.map((name) => ({ getAttribute: () => 'Open ' + name })),
              };
            return null;
          },
        };
        return runInNewContext(`(function(){${script}}).apply(null,args)`, {
          document,
          args,
        });
      },
    },
  };
}

test('installed inventory witness retains the independently created note and primary source without UI actions', async () => {
  assert.equal(typeof externalWriter.verifyInventoryObservation, 'function');
  const f = await fixture();
  const before = await lstat(f.file, { bigint: true });
  const view = await inventoryContext(f);
  const previousUmask = process.umask(0o077);
  let result;
  try {
    result = await externalWriter.verifyInventoryObservation({
      fixture: f.root,
      expectedSource: f.original,
      ctx: view.ctx,
    });
  } finally {
    process.umask(previousUmask);
  }
  assert.equal(result.created, true);
  assert.equal(result.renamed, true);
  assert.equal(result.movedOut, true);
  assert.equal(result.sameSourceDom, true);
  assert.equal(result.sourceFocused, true);
  assert.equal(result.titlePreserved, true);
  assert.equal(result.sourcePreserved, true);
  assert.equal(result.primaryNoEchoChecks, 3);
  assert.equal(result.noteRetained, true);
  assert.equal(result.nativeGrantCounts, 'not_observed');
  assert.match(result.noteSha256, /^[a-f0-9]{64}$/);
  assert.equal((await lstat(f.file, { bigint: true })).ino, before.ino);
  assert.deepEqual(await readFile(f.file), Buffer.from(f.original));
  assert.deepEqual(
    await readFile(join(f.root, 'inventory-retained.mdx')),
    Buffer.from('\uFEFF# Unopened inventory witness\r\n'),
  );
  assert.equal(
    (await lstat(join(f.root, 'inventory-retained.mdx'))).mode & 0o777,
    0o640,
  );
  assert.deepEqual(await readdir(join(f.root, 'vault')), ['primary.mdx']);
  assert.equal(view.checkpoints.length, 3);
  assert.deepEqual(view.screenshots, ['screenshot-source.png']);
  assert(JSON.stringify(result).length < 1024);
});

for (const scenario of [
  'stale-inventory',
  'lost-focus',
  'lost-dom',
  'wrong-title',
  'same-byte-primary-rewrite',
  'retained-bytes-loss',
])
  test(`installed inventory witness refuses ${scenario}`, async () => {
    assert.equal(typeof externalWriter.verifyInventoryObservation, 'function');
    const f = await fixture();
    const view = await inventoryContext(f, scenario);
    await assert.rejects(
      externalWriter.verifyInventoryObservation({
        fixture: f.root,
        expectedSource: f.original,
        ctx: view.ctx,
      }),
      scenario === 'same-byte-primary-rewrite'
        ? { code: 'ERR_ASSERTION', message: /No app rewrite inode replacement/ }
        : scenario === 'retained-bytes-loss'
          ? { code: 'ERR_ASSERTION' }
          : /Synthetic observation deadline/,
    );
  });

for (const collision of [
  'vault/inventory-added.mdx',
  'vault/inventory-renamed.mdx',
  'inventory-retained.mdx',
])
  test(`installed inventory witness refuses preexisting ${collision} without changing it`, async () => {
    assert.equal(typeof externalWriter.verifyInventoryObservation, 'function');
    const f = await fixture();
    const path = join(f.root, collision);
    await writeFile(path, 'Keep collision bytes', { flag: 'wx', mode: 0o640 });
    const view = await inventoryContext(f);
    await assert.rejects(
      externalWriter.verifyInventoryObservation({
        fixture: f.root,
        expectedSource: f.original,
        ctx: view.ctx,
      }),
      {
        code: 'ERR_ASSERTION',
        message: /Inventory witness destination already exists/,
      },
    );
    assert.equal(await readFile(path, 'utf8'), 'Keep collision bytes');
    assert.deepEqual(await readFile(f.file), Buffer.from(f.original));
    if (collision !== 'vault/inventory-added.mdx')
      assert(
        !(await readdir(join(f.root, 'vault'))).includes('inventory-added.mdx'),
      );
  });

async function negativeInventoryContext(f, scenario = 'valid') {
  let navigationOpen = false,
    focused = false,
    lastGood = [],
    stage = '',
    changed = false,
    current = f.original;
  const editor = {
    contains: (element) => focused && element === editor,
    getClientRects: () => [1],
    getBoundingClientRect: () => ({
      left: 350,
      top: 100,
      width: 300,
      height: 250,
    }),
    parentElement: null,
    closest: () => null,
  };
  const checkpoints = [];
  let directoryLinkObserved = false;
  async function inventory() {
    const paths = [];
    let stale = false;
    async function walk(path, prefix = '') {
      for (const name of await readdir(path)) {
        const child = join(path, name),
          metadata = await lstat(child);
        if (metadata.isSymbolicLink()) {
          stale = true;
          continue;
        }
        if (metadata.isDirectory()) {
          if ((metadata.mode & 0o777) === 0) {
            stale = true;
            continue;
          }
          await walk(child, prefix + name + '/');
        } else if (metadata.isFile()) paths.push(prefix + name);
      }
    }
    await walk(join(f.root, 'vault'));
    if (!stale) lastGood = paths.map((path) => 'Open ' + path).sort();
    return {
      stale,
      names:
        scenario === 'partial-published' && stale
          ? paths.map((path) => 'Open ' + path).sort()
          : lastGood,
    };
  }
  return {
    checkpoints,
    ctx: {
      setStage(value) {
        stage = value;
      },
      checkpoint: async (name) => checkpoints.push(name),
      clickButton: async (name) => {
        assert.equal(name, 'Open navigation');
        navigationOpen = true;
      },
      source: async () => {
        focused = true;
      },
      waitFor: async (observe) => {
        for (let i = 0; i < 3; i++) if (await observe()) return;
        throw Error('Negative inventory observation deadline');
      },
      readableText: function readableText() {
        return globalThis.__warningReadable;
      },
      sync: async (script, args = []) => {
        const { stale, names } = await inventory();
        if (
          stage === 'external_inventory_negative_symlink' &&
          (
            await lstat(join(f.root, 'vault', 'inventory-negative'))
          ).isSymbolicLink()
        )
          directoryLinkObserved = true;
        if (stale && !changed) {
          changed = true;
          if (scenario === 'same-byte-rewrite')
            await publishExternalSource(
              f.root,
              f.original,
              f.original,
              'rename',
            );
        }
        const field = scenario === 'lost-dom' && stale ? { ...editor } : editor;
        const active =
          (scenario === 'lost-focus' && stale) ||
          (scenario === 'symlink-lost-focus' &&
            stale &&
            stage === 'external_inventory_negative_symlink')
            ? {}
            : focused
              ? field
              : {};
        const navigation = {
          getAttribute: () => (navigationOpen ? 'false' : 'true'),
          closest: () => null,
          querySelectorAll: () =>
            names.map((label) => ({ getAttribute: () => label })),
        };
        const document = {
          activeElement: active,
          querySelector(selector) {
            if (selector === '[aria-label="MDX source"]') return field;
            if (selector === '[aria-label="Document title"]')
              return {
                textContent:
                  scenario === 'wrong-title' && stale
                    ? 'other.mdx'
                    : 'primary.mdx',
              };
            if (selector === '#notes-navigation') return navigation;
            if (selector === '[aria-label="Navigation freshness"]')
              return stale && scenario !== 'missing-status' ? {} : null;
            if (selector === '[aria-label="Document save status"]')
              return {
                textContent:
                  scenario === 'source-paused' && stale
                    ? 'File unavailable · Saving paused'
                    : 'Saved to file',
              };
            return null;
          },
          elementFromPoint: () => (scenario === 'covered-source' ? {} : field),
        };
        field.querySelectorAll = () =>
          current
            .replaceAll('\r\n', '\n')
            .split('\n')
            .map((textContent) => ({ textContent }));
        return runInNewContext(`(function(){${script}}).apply(null,args)`, {
          document,
          args,
          innerWidth: 800,
          innerHeight: 600,
          getComputedStyle: () => ({
            display: 'block',
            visibility: 'visible',
            opacity: '1',
          }),
          __warningReadable: stale && scenario !== 'covered-status',
        });
      },
      chord: async (key, redo) => {
        assert.equal(key, 'z');
        if (scenario === 'lost-history') return;
        current = redo ? f.original : '\uFEFF# Before inventory\r\n';
        await writeFile(f.file, current);
      },
      bytes: async (expected) =>
        assert.deepEqual(await readFile(f.file), Buffer.from(expected)),
    },
    get stage() {
      return stage;
    },
    get directoryLinkObserved() {
      return directoryLinkObserved;
    },
  };
}

test('negative installed inventory helper retains faults, recovers twice and preserves exact Source/history', async () => {
  assert.equal(
    typeof externalWriter.verifyNegativeInventoryObservation,
    'function',
  );
  const f = await fixture(),
    view = await negativeInventoryContext(f);
  const result = await externalWriter.verifyNegativeInventoryObservation({
    fixture: f.root,
    expectedSource: f.original,
    previousSource: '\uFEFF# Before inventory\r\n',
    ctx: view.ctx,
  });
  for (const field of [
    'deniedSubtree',
    'deniedRecovered',
    'symlinkRefused',
    'symlinkRecovered',
    'lastGoodPreserved',
    'sameSourceDom',
    'sourceFocused',
    'titlePreserved',
    'sourcePreserved',
    'historyPreserved',
    'retained',
    'cleanupRestored',
  ])
    assert.equal(result[field], true, field);
  assert.equal(result.primaryNoEchoChecks, 4);
  assert.equal(result.canaryRead, 'not_observed');
  assert.equal(result.nativeGrantCounts, 'not_observed');
  assert.equal(
    (await lstat(join(f.root, 'vault', 'inventory-negative'))).mode & 0o777,
    0o700,
  );
  assert.equal(
    (
      await lstat(join(f.root, 'inventory-negative-link-retained'))
    ).isSymbolicLink(),
    true,
  );
  assert.deepEqual(await readFile(f.file), Buffer.from(f.original));
  assert.equal(view.checkpoints.length, 4);
  assert(JSON.stringify(result).length < 1500);
});
for (const scenario of [
  'partial-published',
  'lost-dom',
  'lost-focus',
  'wrong-title',
  'same-byte-rewrite',
  'missing-status',
  'covered-status',
  'covered-source',
  'source-paused',
  'lost-history',
])
  test(`negative inventory witness rejects ${scenario} and restores directory permissions`, async () => {
    assert.equal(
      typeof externalWriter.verifyNegativeInventoryObservation,
      'function',
    );
    const f = await fixture(),
      view = await negativeInventoryContext(f, scenario);
    await assert.rejects(
      externalWriter.verifyNegativeInventoryObservation({
        fixture: f.root,
        expectedSource: f.original,
        previousSource: '\uFEFF# Before inventory\r\n',
        ctx: view.ctx,
      }),
    );
    try {
      assert.equal(
        (await lstat(join(f.root, 'vault', 'inventory-negative'))).mode & 0o777,
        0o700,
      );
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  });

test('symlink-phase refusal cleanup retains the link and restores the original directory entry', async () => {
  const f = await fixture(),
    view = await negativeInventoryContext(f, 'symlink-lost-focus');
  await assert.rejects(
    externalWriter.verifyNegativeInventoryObservation({
      fixture: f.root,
      expectedSource: f.original,
      previousSource: '\uFEFF# Before inventory\r\n',
      ctx: view.ctx,
    }),
  );
  const restored = join(f.root, 'vault', 'inventory-negative', 'retained.mdx');
  assert.equal((await lstat(restored)).isSymbolicLink(), false);
  assert.deepEqual(
    await readFile(restored),
    Buffer.from('\uFEFF# Unopened negative inventory\r\n'),
  );
  assert.equal(
    (
      await lstat(join(f.root, 'inventory-negative-link-retained'))
    ).isSymbolicLink(),
    true,
  );
  assert.equal(
    (await lstat(join(f.root, 'vault', 'inventory-negative'))).mode & 0o777,
    0o700,
  );
});
for (const collision of [
  'vault/inventory-negative',
  'inventory-negative-canary',
  'inventory-negative-original-retained',
  'inventory-negative-link-retained',
  'vault/inventory-negative-marker-one.mdx',
  'vault/inventory-negative-marker-two.mdx',
])
  test(`negative inventory refuses preexisting ${collision} before mutation`, async () => {
    const f = await fixture(),
      path = join(f.root, collision);
    await writeFile(path, 'Keep exact collision bytes', {
      flag: 'wx',
      mode: 0o640,
    });
    const view = await negativeInventoryContext(f);
    await assert.rejects(
      externalWriter.verifyNegativeInventoryObservation({
        fixture: f.root,
        expectedSource: f.original,
        previousSource: '\uFEFF# Before inventory\r\n',
        ctx: view.ctx,
      }),
      /Negative inventory destination already exists/,
    );
    assert.equal(await readFile(path, 'utf8'), 'Keep exact collision bytes');
    assert.deepEqual(await readFile(f.file), Buffer.from(f.original));
    if (collision !== 'vault/inventory-negative')
      await assert.rejects(lstat(join(f.root, 'vault', 'inventory-negative')), {
        code: 'ENOENT',
      });
  });

test('negative inventory replaces the directory itself and retains a link to an outside canary directory', async () => {
  const f = await fixture(),
    view = await negativeInventoryContext(f);
  await externalWriter.verifyNegativeInventoryObservation({
    fixture: f.root,
    expectedSource: f.original,
    previousSource: '\uFEFF# Before inventory\r\n',
    ctx: view.ctx,
  });
  assert.equal(view.directoryLinkObserved, true);
  const target = await readlink(
    join(f.root, 'inventory-negative-link-retained'),
  );
  assert.equal((await lstat(target)).isDirectory(), true);
  assert(
    target.startsWith(f.root + '/') &&
      !target.startsWith(join(f.root, 'vault') + '/'),
  );
  assert.equal(
    (await lstat(join(f.root, 'vault', 'inventory-negative'))).isDirectory(),
    true,
  );
});

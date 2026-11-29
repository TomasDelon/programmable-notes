import assert from 'node:assert/strict';
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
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

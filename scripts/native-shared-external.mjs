/** Independent installed-app writer/witness. Never imported by application code. */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import {
  chmod,
  lstat,
  open,
  readFile,
  realpath,
  rename,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { installedProfilePaths } from './native-shared-profile.mjs';
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function scopedFile(fixture) {
  assert.match(fixture, /^\/tmp\/pn-native-shared-[A-Za-z0-9]{6}$/);
  const vault = join(fixture, 'vault');
  for (const path of [fixture, vault]) {
    const metadata = await lstat(path);
    assert(
      metadata.isDirectory() &&
        !metadata.isSymbolicLink() &&
        metadata.uid === process.getuid(),
    );
    assert.equal(metadata.mode & 0o777, 0o700);
    assert.equal(await realpath(path), path);
  }
  const file = join(vault, 'primary.mdx');
  const metadata = await lstat(file);
  assert(
    metadata.isFile() &&
      !metadata.isSymbolicLink() &&
      metadata.nlink === 1 &&
      metadata.uid === process.getuid(),
  );
  assert.equal(metadata.mode & 0o777, 0o640);
  return { file, metadata };
}

export async function publishExternalSource(fixture, expected, source, kind) {
  assert(['direct', 'rename'].includes(kind));
  assert.equal(typeof source, 'string');
  const bytes = Buffer.from(source);
  assert(bytes.length <= 500_000 && bytes.toString('utf8') === source);
  const { file, metadata } = await scopedFile(fixture);
  const before = await readFile(file);
  assert.deepEqual(
    before,
    Buffer.from(expected),
    'Independent writer captured exact current bytes',
  );
  if (kind === 'direct')
    assert.equal(
      bytes.length,
      before.length,
      'Direct witness uses one same-length overwrite',
    );
  let published;
  let publicationIdentity;
  if (kind === 'direct') {
    const handle = await open(file, constants.O_RDWR | constants.O_NOFOLLOW);
    try {
      const opened = await handle.stat();
      assert.equal(opened.ino, metadata.ino);
      assert.equal(opened.dev, metadata.dev);
      await handle.writeFile(bytes);
      await handle.sync();
      const identity = await handle.stat({ bigint: true });
      publicationIdentity = {
        dev: String(identity.dev),
        ino: String(identity.ino),
        mtimeNs: String(identity.mtimeNs),
      };
    } finally {
      await handle.close();
    }
    published = metadata;
  } else {
    const pending = join(fixture, 'vault', `.external-${randomUUID()}`);
    const handle = await open(
      pending,
      constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_EXCL |
        constants.O_NOFOLLOW,
      0o640,
    );
    try {
      await handle.writeFile(bytes);
      await handle.chmod(0o640);
      await handle.sync();
      published = await handle.stat();
      const identity = await handle.stat({ bigint: true });
      publicationIdentity = {
        dev: String(identity.dev),
        ino: String(identity.ino),
        mtimeNs: String(identity.mtimeNs),
      };
    } finally {
      await handle.close();
    }
    assert.deepEqual(
      await readFile(file),
      before,
      'Original unchanged before independent rename',
    );
    await rename(pending, file);
  }
  const writeCompletedAtMs = performance.now();
  const after = (await scopedFile(fixture)).metadata;
  assert.equal(after.ino, published.ino);
  assert.equal(after.dev, published.dev);
  assert.deepEqual(await readFile(file), bytes);
  return {
    kind,
    sourceSha256: hash(bytes),
    mode: after.mode & 0o777,
    writeCompletedAtMs,
    publicationIdentity,
  };
}

/** Compare against the independent writer's descriptor identity, never a later baseline. */
export async function assertExternalPublication(fixture, source, publication) {
  const { file } = await scopedFile(fixture);
  const metadata = await lstat(file, { bigint: true });
  assert.equal(
    String(metadata.dev),
    publication.publicationIdentity.dev,
    'Independent publication device retained',
  );
  assert.equal(
    String(metadata.ino),
    publication.publicationIdentity.ino,
    'No app rewrite inode replacement after external publication',
  );
  assert.equal(
    String(metadata.mtimeNs),
    publication.publicationIdentity.mtimeNs,
    'No app rewrite modification after external publication',
  );
  assert.deepEqual(await readFile(file), Buffer.from(source));
}

// This observes UI metadata and one existing editor; it authorizes no file access.
function inventoryState(editor, expectedSource, present, absent) {
  const { document } = globalThis;
  const field = document.querySelector('[aria-label="MDX source"]');
  const navigation = document.querySelector('#notes-navigation');
  const names = [...(navigation?.querySelectorAll('button') ?? [])].map(
    (button) => button.getAttribute('aria-label'),
  );
  return {
    sameSourceDom: field === editor,
    sourceFocused: Boolean(field?.contains(document.activeElement)),
    titlePreserved:
      document.querySelector('[aria-label="Document title"]')?.textContent ===
      'primary.mdx',
    sourcePreserved: field
      ? [...field.querySelectorAll('.cm-line')]
          .map((line) => line.textContent)
          .join('\n') === expectedSource
      : false,
    navigationHidden: navigation?.getAttribute('aria-hidden') === 'true',
    membershipMatches:
      present.every(
        (name) =>
          names.filter((label) => label === 'Open ' + name).length === 1,
      ) && absent.every((name) => !names.includes('Open ' + name)),
  };
}

/** Controlled independent fixture moves, not an atomic product publication protocol. */
export async function verifyInventoryObservation({
  fixture,
  expectedSource,
  ctx,
  onProgress = () => {},
}) {
  ctx.setStage('external_inventory_preflight');
  const { file } = await scopedFile(fixture);
  const added = join(fixture, 'vault', 'inventory-added.mdx');
  const renamed = join(fixture, 'vault', 'inventory-renamed.mdx');
  const retained = join(fixture, 'inventory-retained.mdx');
  async function vacant(path) {
    try {
      await lstat(path);
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    assert.fail('Inventory witness destination already exists');
  }
  // Refuse all known collisions before creating any note. These checks do not
  // claim atomic no-replace semantics against a competing same-account writer.
  for (const path of [added, renamed, retained]) await vacant(path);
  const primary = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  let primaryIdentity;
  try {
    const metadata = await primary.stat({ bigint: true });
    assert.deepEqual(await primary.readFile(), Buffer.from(expectedSource));
    primaryIdentity = {
      dev: String(metadata.dev),
      ino: String(metadata.ino),
      mtimeNs: String(metadata.mtimeNs),
    };
  } finally {
    await primary.close();
  }
  const editor = await ctx.sync(
    `return document.querySelector('[aria-label="MDX source"]')`,
  );
  assert(editor, 'Existing source editor required');
  const note = Buffer.from('\uFEFF# Unopened inventory witness\r\n');
  const result = {
    schema: 1,
    created: false,
    renamed: false,
    movedOut: false,
    sameSourceDom: false,
    sourceFocused: false,
    titlePreserved: false,
    sourcePreserved: false,
    primaryNoEchoChecks: 0,
    noteRetained: false,
    noteSha256: hash(note),
    nativeGrantCounts: 'not_observed',
  };
  onProgress(result);
  let noteIdentity;
  async function exactNote(path) {
    const metadata = await lstat(path, { bigint: true });
    assert(
      metadata.isFile() &&
        !metadata.isSymbolicLink() &&
        metadata.nlink === 1n &&
        metadata.uid === BigInt(process.getuid()),
    );
    assert.equal(Number(metadata.mode & 0o777n), 0o640);
    assert.equal(metadata.dev, noteIdentity.dev);
    assert.equal(metadata.ino, noteIdentity.ino);
    assert.equal(metadata.mtimeNs, noteIdentity.mtimeNs);
    assert.deepEqual(await readFile(path), note);
  }
  async function observe(key, present, absent, path) {
    let state;
    await ctx.waitFor(async () => {
      state = await ctx.sync(
        `return (${inventoryState.toString()})(...arguments)`,
        [editor, expectedSource.replaceAll('\r\n', '\n'), present, absent],
      );
      return [
        'sameSourceDom',
        'sourceFocused',
        'titlePreserved',
        'sourcePreserved',
        'navigationHidden',
        'membershipMatches',
      ].every((key) => state?.[key] === true);
    });
    await assertExternalPublication(fixture, expectedSource, {
      publicationIdentity: primaryIdentity,
    });
    await exactNote(path);
    result[key] = true;
    for (const name of [
      'sameSourceDom',
      'sourceFocused',
      'titlePreserved',
      'sourcePreserved',
    ])
      result[name] = state[name];
    result.primaryNoEchoChecks++;
    onProgress(result);
    await ctx.checkpoint(
      'external-inventory-' + key + '-hidden-source-preserved',
    );
  }
  ctx.setStage('external_inventory_create');
  const handle = await open(
    added,
    constants.O_WRONLY |
      constants.O_CREAT |
      constants.O_EXCL |
      constants.O_NOFOLLOW,
    0o640,
  );
  try {
    await handle.writeFile(note);
    await handle.chmod(0o640);
    await handle.sync();
    noteIdentity = await handle.stat({ bigint: true });
  } finally {
    await handle.close();
  }
  await observe(
    'created',
    ['inventory-added.mdx'],
    ['inventory-renamed.mdx'],
    added,
  );
  ctx.setStage('external_inventory_rename');
  await scopedFile(fixture);
  await vacant(renamed);
  await exactNote(added);
  await rename(added, renamed);
  await observe(
    'renamed',
    ['inventory-renamed.mdx'],
    ['inventory-added.mdx'],
    renamed,
  );
  ctx.setStage('external_inventory_move_out');
  await scopedFile(fixture);
  await vacant(retained);
  await exactNote(renamed);
  await rename(renamed, retained);
  await observe(
    'movedOut',
    [],
    ['inventory-added.mdx', 'inventory-renamed.mdx'],
    retained,
  );
  result.noteRetained = true;
  onProgress(result);
  await ctx.screenshot('screenshot-source.png');
  return result;
}

/** Independent witness: background revisions must remain separate real Undo steps. */
export async function verifyBackgroundExternalHistory({
  fixture,
  base,
  previous,
  ctx,
  onProgress = () => {},
}) {
  const progress = {
    publications: 0,
    historyChecks: 0,
    direction: 'none',
    step: 0,
    expectedSourceSha256: null,
    actualDiskSha256: null,
    editor: null,
  };
  onProgress(progress);
  const other = '# Background witness\n';
  const one = base.replace('Writer editor', 'Background one');
  const two = one.replace('\r\n', '\n');
  const three = two.replace('Background one', 'Background three 🌱');
  assert.notEqual(one, base);
  assert.notEqual(two, one);
  assert.notEqual(three, two);
  ctx.setStage('external_background_open_navigation');
  await ctx.clickButton('Open navigation');
  ctx.setStage('external_background_open_other');
  await ctx.clickButton('Open other.mdx');
  await ctx.sourceShows(other);
  const observations = [];
  let expected = base,
    last;
  for (const source of [one, two, three]) {
    ctx.setStage('external_background_observation');
    last = await publishExternalSource(fixture, expected, source, 'rename');
    // Keep the other document selected through a full reconciliation interval.
    // The later exact Undo chain proves all three intermediate adoptions occurred.
    await ctx.pause(2500);
    await ctx.sourceShows(other);
    await assertExternalPublication(fixture, source, last);
    observations.push({ sourceSha256: last.sourceSha256, mode: last.mode });
    progress.publications++;
    onProgress(progress);
    expected = source;
  }
  await ctx.clickButton('Open navigation');
  await ctx.clickButton('Open primary.mdx');
  await ctx.sourceShows(three);
  if (
    await ctx.sync(
      `return document.querySelector('[aria-label="Close navigation"]')?.getAttribute('aria-expanded') === 'true'`,
    )
  )
    await ctx.clickButton('Close navigation');
  await assertExternalPublication(fixture, three, last);
  await ctx.source();
  for (const [direction, sources] of [
    ['undo', [two, one, base, previous]],
    ['redo', [base, one, two, three]],
  ]) {
    for (const [index, source] of sources.entries()) {
      ctx.setStage(`external_background_${direction}_${index + 1}`);
      progress.direction = direction;
      progress.step = index + 1;
      progress.expectedSourceSha256 = hash(Buffer.from(source));
      onProgress(progress);
      try {
        await ctx.chord('z', direction === 'redo');
        await ctx.bytes(source);
        progress.historyChecks++;
      } catch (error) {
        try {
          progress.actualDiskSha256 = hash(
            await readFile((await scopedFile(fixture)).file),
          );
        } catch {
          progress.actualDiskSha256 = null;
        }
        if (ctx.observeSource) {
          try {
            progress.editor = await ctx.observeSource(source);
          } catch {
            progress.editor = null;
          }
        }
        onProgress(progress);
        try {
          await ctx.screenshot('screenshot-external-background-failed.png');
        } catch {
          /* Original failure remains authoritative. */
        }
        throw error;
      }
      onProgress(progress);
    }
  }
  const otherFile = join(fixture, 'vault', 'other.mdx');
  assert.deepEqual(
    await readFile(otherFile),
    Buffer.from(other),
    'Other document bytes preserved',
  );
  const otherMetadata = await lstat(otherFile);
  assert(
    otherMetadata.isFile() &&
      !otherMetadata.isSymbolicLink() &&
      otherMetadata.uid === process.getuid() &&
      otherMetadata.nlink === 1,
    'Other document identity remains owned/regular',
  );
  assert.equal(
    otherMetadata.mode & 0o777,
    0o640,
    'Other document mode preserved',
  );
  await ctx.checkpoint(
    'external-three-background-checkpoints-and-prior-local-history',
  );
  await ctx.screenshot('screenshot-external-background.png');
  return {
    source: three,
    checkpoints: 3,
    noEchoChecks: 3,
    otherDocumentPreserved: true,
    observations,
  };
}

export async function prepareInstalledExternal({ fixture, original, profile }) {
  assert.equal(
    process.getuid(),
    1001,
    'Retained external-writer account required',
  );
  assert.equal(process.env.HOME, '/home/pn-local-20261128');
  assert.equal(
    profile.store,
    installedProfilePaths(process.env, process.getuid(), process.geteuid())
      .store,
  );
  await profile.checkTarget();
  const retained = profile.retained;
  const { file } = await scopedFile(fixture);
  assert.deepEqual(await readFile(file), Buffer.from(original));
  const direct = original.replace('Shared editor', 'Writer editor');
  assert.notEqual(direct, original);
  assert.equal(Buffer.byteLength(direct), Buffer.byteLength(original));
  const atomic = direct.replace(
    'Body.',
    'External Café 🌱.\n{/* exact atomic comment */}',
  );
  const typed = atomic + 'Typed after external.';
  const otherFile = join(fixture, 'vault', 'other.mdx');
  await writeFile(otherFile, '# Background witness\n', {
    flag: 'wx',
    mode: 0o640,
  });
  await chmod(otherFile, 0o640);
  const result = {
    schema: 1,
    writer: 'independent-node-process',
    observations: [],
    idleEchoChecks: 0,
    backgroundHistoryCheckpoints: 0,
    otherDocumentPreserved: false,
    backgroundObservations: [],
    backgroundProgress: null,
    restarted: false,
    fixtureRetained: true,
    inventory: null,
    retainedRecovery: {
      initialEntries: retained.entries,
      invalidRecords: retained.invalidRecords,
      preserved: false,
    },
  };
  return {
    evidence: result,
    async verify() {
      await retained.assertPreserved();
      result.retainedRecovery.preserved = true;
    },
    async run(ctx) {
      const {
        setStage,
        sourceShows,
        checkpoint,
        screenshot,
        source,
        chord,
        type,
        bytes,
        pause,
        normalClose,
        start,
        chooseAndOpen,
        onEvidence,
      } = ctx;
      onEvidence(result);
      if (
        await ctx.sync(
          `return document.querySelector('[aria-label="Close navigation"]')?.getAttribute('aria-expanded') === 'true'`,
        )
      )
        await ctx.clickButton('Close navigation');
      await source();
      await chord('\uE010');
      result.inventory = await verifyInventoryObservation({
        fixture,
        expectedSource: original,
        ctx,
        onProgress: (value) => {
          result.inventory = value;
          onEvidence(result);
        },
      });
      for (const [kind, expected, next] of [
        ['direct', original, direct],
        ['rename', direct, atomic],
      ]) {
        setStage(`external_${kind}_publication`);
        const receipt = await publishExternalSource(
          fixture,
          expected,
          next,
          kind,
        );
        await sourceShows(next);
        const latencyMs =
          Math.ceil((performance.now() - receipt.writeCompletedAtMs) * 1000) /
          1000;
        assert(
          latencyMs >= 0 && latencyMs < 15_000,
          'Bounded external-write visible-update deadline',
        );
        result.observations.push({
          kind,
          sourceSha256: receipt.sourceSha256,
          mode: receipt.mode,
          writeCompletionToVisibleObservationMs: latencyMs,
        });
        await bytes(next);
        await assertExternalPublication(fixture, next, receipt);
        await checkpoint(`external-${kind}-exact-visible-source`);
        await screenshot(`screenshot-external-${kind}.png`);
        setStage(`external_${kind}_idle_no_echo`);
        await pause(2500);
        await assertExternalPublication(fixture, next, receipt);
        result.idleEchoChecks++;
        onEvidence(result);
      }
      setStage('external_next_keyboard_save');
      await source();
      await chord('\uE010');
      await type('Typed after external.');
      await bytes(typed);
      await checkpoint('external-next-keyboard-exact-save');
      setStage('external_separate_history');
      await chord('z');
      await bytes(atomic);
      await chord('z');
      await bytes(direct);
      await chord('z');
      await bytes(original);
      await chord('z', true);
      await bytes(direct);
      await chord('z', true);
      await bytes(atomic);
      await chord('z', true);
      await bytes(typed);
      await checkpoint('external-and-local-keyboard-undo-redo-exact');
      const background = await verifyBackgroundExternalHistory({
        fixture,
        base: typed,
        previous: atomic,
        ctx,
        onProgress: (value) => {
          result.backgroundProgress = value;
          onEvidence(result);
        },
      });
      result.backgroundHistoryCheckpoints = background.checkpoints;
      result.otherDocumentPreserved = background.otherDocumentPreserved;
      result.backgroundObservations = background.observations;
      result.idleEchoChecks += background.noEchoChecks;
      onEvidence(result);
      setStage('external_restart_reauthorization');
      await normalClose(ctx.first);
      const second = await start();
      assert.notEqual(second, ctx.first);
      await chooseAndOpen();
      await sourceShows(background.source);
      await bytes(background.source);
      await checkpoint('external-fresh-process-chooser-exact-reopen');
      result.restarted = true;
      onEvidence(result);
      await normalClose(second);
      return result;
    },
  };
}

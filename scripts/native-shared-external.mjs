/** Independent installed-app writer/witness. Never imported by application code. */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import {
  chmod,
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  readlink,
  symlink,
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

// Test-observer DOM projection only: never return the4096 labels over WebDriver.
function largeInventoryState(editor, expectedSource, phase) {
  const { document, innerWidth, innerHeight, getComputedStyle } = globalThis;
  const navigation = document.querySelector('#notes-navigation');
  const field = document.querySelector('[aria-label="MDX source"]');
  const labels = [
    ...(document
      .querySelector('#notes-navigation')
      ?.querySelectorAll('nav button') ?? []),
  ].map((button) => button.getAttribute('aria-label'));
  const names = new Set(labels);
  const expected = phase === 'full' ? 4096 : 2;
  let exact =
    labels.length === expected &&
    names.size === expected &&
    names.has('Open primary.mdx') &&
    names.has('Open other.mdx');
  if (phase === 'full')
    for (let index = 0; index < 4094; index++)
      if (
        !names.has(
          'Open inventory-scale-' + String(index).padStart(4, '0') + '.mdx',
        )
      )
        exact = false;
  function painted(element) {
    if (!element || element.closest('[inert]')) return false;
    for (let current = element; current; current = current.parentElement) {
      const style = getComputedStyle(current);
      if (
        style.display === 'none' ||
        style.visibility !== 'visible' ||
        Number(style.opacity) === 0
      )
        return false;
    }
    const box = element.getBoundingClientRect();
    return (
      box.width > 0 &&
      box.height > 0 &&
      box.left < innerWidth &&
      box.top < innerHeight &&
      box.left + box.width > 0 &&
      box.top + box.height > 0
    );
  }
  const box = field?.getBoundingClientRect(),
    x = box ? box.left + box.width / 2 : -1,
    y = box ? box.top + box.height / 2 : -1,
    hit =
      x >= 0 && y >= 0 && x < innerWidth && y < innerHeight
        ? document.elementFromPoint(x, y)
        : null;
  return {
    navigationVisible: Boolean(
      navigation?.getAttribute('aria-hidden') === 'false' &&
      painted(navigation),
    ),
    sourceActionable: Boolean(
      painted(field) && hit && (hit === field || field.contains(hit)),
    ),
    count: Math.min(labels.length, 4097),
    uniqueNames: names.size === labels.length,
    exactNames: exact,
    sameSourceDom: field === editor,
    sourceFocused: Boolean(field?.contains(document.activeElement)),
    titlePreserved:
      document.querySelector('[aria-label="Document title"]')?.textContent ===
      'primary.mdx',
    sourcePreserved: Boolean(
      field &&
      [...field.querySelectorAll('.cm-line')]
        .map((line) => line.textContent)
        .join('\n') === expectedSource,
    ),
    sourceSaved:
      document.querySelector('[aria-label="Document save status"]')
        ?.textContent === 'Saved to file',
    stale: Boolean(
      document.querySelector('[aria-label="Navigation freshness"]'),
    ),
  };
}

/** Fixed max-budget private fixture only; not a product scanner or atomic move protocol. */
export async function verifyLargeInventoryObservation({
  fixture,
  expectedSource,
  previousSource,
  ctx,
  onProgress = () => {},
}) {
  assert.equal(
    typeof previousSource,
    'string',
    'Existing exact prior history required',
  );
  assert.notEqual(previousSource, expectedSource);
  let phase;
  function setStage(value) {
    phase = value;
    ctx.setStage(value);
  }
  setStage('external_inventory_scale_preflight');
  const { file } = await scopedFile(fixture),
    vault = join(fixture, 'vault'),
    retained = join(fixture, 'inventory-scale-retained');
  const vaultIdentity = await lstat(vault, { bigint: true });
  assert.deepEqual(
    (await readdir(vault)).sort(),
    ['other.mdx', 'primary.mdx'],
    'Exactly two existing flat notes required',
  );
  for (const name of ['primary.mdx', 'other.mdx']) {
    const value = await lstat(join(vault, name), { bigint: true });
    assert(
      value.isFile() &&
        !value.isSymbolicLink() &&
        value.nlink === 1n &&
        value.uid === BigInt(process.getuid()),
      'Owned regular baseline notes required',
    );
    assert.equal(Number(value.mode & 0o777n), 0o640);
  }
  async function vacant(path) {
    try {
      await lstat(path);
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    assert.fail('Scale witness destination already exists');
  }
  await vacant(retained);
  const names = Array.from(
    { length: 4094 },
    (_, index) => 'inventory-scale-' + String(index).padStart(4, '0') + '.mdx',
  );
  const payload = Buffer.from('# Unopened scale metadata\n');
  const result = {
    schema: 1,
    expectedCount: 4096,
    createdCount: 0,
    writtenCount: 0,
    retainedCount: 0,
    writerFdLimit: 4,
    writerPeakFds: 0,
    unidentifiedCreations: 0,
    navigationVisible: false,
    fullObserved: false,
    originalMembershipRestored: false,
    uniqueNames: false,
    exactNames: false,
    sameSourceDom: false,
    sourceFocused: false,
    titlePreserved: false,
    sourcePreserved: false,
    historyPreserved: false,
    primaryNoEchoChecks: 0,
    retainedModesPreserved: false,
    cleanupComplete: false,
    sourceSha256: hash(Buffer.from(expectedSource)),
    expectedNamesSha256: hash(
      Buffer.from([...names, 'primary.mdx', 'other.mdx'].sort().join('\n')),
    ),
    expectedPayloadSha256: hash(payload),
    payloadReads: 'not_observed',
    nativeGrantCounts: 'not_observed',
  };
  let liveFds = 0;
  async function ownedOpen(path, flags, mode) {
    const handle = await open(path, flags, mode);
    liveFds++;
    result.writerPeakFds = Math.max(result.writerPeakFds, liveFds);
    assert(liveFds <= 4, 'Writer descriptor bound');
    return handle;
  }
  async function ownedClose(handle) {
    await handle.close();
    liveFds--;
  }
  const primary = await ownedOpen(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW,
  );
  let primaryIdentity;
  try {
    const value = await primary.stat({ bigint: true });
    assert.deepEqual(await primary.readFile(), Buffer.from(expectedSource));
    primaryIdentity = {
      dev: String(value.dev),
      ino: String(value.ino),
      mtimeNs: String(value.mtimeNs),
    };
  } finally {
    await ownedClose(primary);
  }
  if (
    !(await ctx.sync(
      `return document.querySelector('#notes-navigation')?.getAttribute('aria-hidden') === 'false'`,
    ))
  )
    await ctx.clickButton('Open navigation');
  const editor = await ctx.sync(
    `return document.querySelector('[aria-label="MDX source"]')`,
  );
  assert(editor, 'Existing Source required');
  const observe = (phase) =>
    ctx.sync(`return (${largeInventoryState.toString()})(...arguments)`, [
      editor,
      expectedSource.replaceAll('\r\n', '\n'),
      phase,
    ]);
  const accepts = (view) =>
    view.navigationVisible &&
    view.sameSourceDom &&
    view.sourceFocused &&
    view.titlePreserved &&
    view.sourcePreserved &&
    view.sourceSaved &&
    !view.stale &&
    view.uniqueNames &&
    view.exactNames;
  await ctx.waitFor(async () => {
    const view = await observe('original');
    return (
      view.navigationVisible &&
      view.sourceActionable &&
      view.sameSourceDom &&
      view.titlePreserved &&
      view.sourcePreserved &&
      view.sourceSaved &&
      view.exactNames &&
      !view.stale
    );
  });
  await ctx.source();
  await ctx.waitFor(async () => accepts(await observe('original')));
  onProgress(result);
  await mkdir(retained, { mode: 0o700 });
  const retainedIdentity = await lstat(retained, { bigint: true });
  const journal = [];
  let next = 0,
    stopping = false,
    primaryError,
    primaryFailurePhase;
  async function scope() {
    await scopedFile(fixture);
    for (const [path, before] of [
      [vault, vaultIdentity],
      [retained, retainedIdentity],
    ]) {
      const value = await lstat(path, { bigint: true });
      assert(
        value.isDirectory() &&
          !value.isSymbolicLink() &&
          value.uid === BigInt(process.getuid()) &&
          value.dev === before.dev &&
          value.ino === before.ino,
        'Scale directory identity required',
      );
      assert.equal(Number(value.mode & 0o777n), 0o700);
    }
  }
  function generated(value, record) {
    assert(
      value.isFile() &&
        !value.isSymbolicLink() &&
        value.uid === BigInt(process.getuid()) &&
        value.nlink === 1n &&
        String(value.dev) === record.dev &&
        String(value.ino) === record.ino,
      'Journaled scale inode required',
    );
    assert.equal(Number(value.mode & 0o777n), 0);
    assert(value.size <= BigInt(payload.length), 'Generated payload bound');
  }
  async function worker() {
    while (!stopping && next < 4094) {
      const name = names[next++];
      let handle, record, failure;
      try {
        await scope();
        handle = await ownedOpen(
          join(vault, name),
          constants.O_WRONLY |
            constants.O_CREAT |
            constants.O_EXCL |
            constants.O_NOFOLLOW,
          0,
        );
        const value = await handle.stat({ bigint: true });
        record = {
          name,
          dev: String(value.dev),
          ino: String(value.ino),
          written: false,
          retained: false,
        };
        journal.push(record);
        generated(value, record);
        result.createdCount = journal.length;
        onProgress(result);
        await handle.writeFile(payload);
        await handle.sync();
        const final = await handle.stat({ bigint: true });
        generated(final, record);
        assert.equal(Number(final.size), payload.length);
        record.written = true;
        result.writtenCount++;
        onProgress(result);
      } catch (error) {
        stopping = true;
        if (handle && !record) result.unidentifiedCreations++;
        failure = error;
      }
      if (handle) {
        try {
          await ownedClose(handle);
        } catch (error) {
          stopping = true;
          failure ??= error;
        }
      }
      if (failure) throw failure;
    }
  }
  try {
    setStage('external_inventory_scale_create');
    const work = await Promise.allSettled(
      Array.from({ length: 4 }, () => worker()),
    );
    const failed = work.find((value) => value.status === 'rejected');
    if (failed) throw failed.reason;
    assert.equal(liveFds, 0);
    assert.equal(result.createdCount, 4094);
    assert.equal(result.writtenCount, 4094);
    setStage('external_inventory_scale_complete');
    let view;
    await ctx.waitFor(async () => {
      view = await observe('full');
      return accepts(view) && view.count === 4096;
    });
    await assertExternalPublication(fixture, expectedSource, {
      publicationIdentity: primaryIdentity,
    });
    result.primaryNoEchoChecks++;
    result.fullObserved = true;
    for (const key of [
      'navigationVisible',
      'uniqueNames',
      'exactNames',
      'sameSourceDom',
      'sourceFocused',
      'titlePreserved',
      'sourcePreserved',
    ])
      result[key] = view[key];
    onProgress(result);
    await ctx.checkpoint('external-inventory-scale-exact4096');
  } catch (error) {
    primaryError = error;
    primaryFailurePhase = phase;
  }
  // Drain every writer before cleanup. Retain only recorded exact inodes; never
  // remove files or infer ownership from a matching filename prefix.
  try {
    assert.equal(liveFds, 0);
    setStage('external_inventory_scale_retain');
    await scope();
    for (const record of journal) {
      const source = join(vault, record.name),
        destination = join(retained, record.name);
      const before = await lstat(source, { bigint: true });
      generated(before, record);
      if (record.written) assert.equal(Number(before.size), payload.length);
      await vacant(destination);
      await rename(source, destination);
      record.retained = true;
      const after = await lstat(destination, { bigint: true });
      generated(after, record);
      assert.equal(after.size, before.size);
      assert.equal(after.mtimeNs, before.mtimeNs);
      result.retainedCount++;
      onProgress(result);
    }
    assert.equal(
      result.unidentifiedCreations,
      0,
      'Unidentified creations remain retained in the failed fixture',
    );
    assert.deepEqual((await readdir(vault)).sort(), [
      'other.mdx',
      'primary.mdx',
    ]);
    assert.equal((await readdir(retained)).length, journal.length);
    for (const record of journal) {
      assert(record.retained);
      generated(
        await lstat(join(retained, record.name), { bigint: true }),
        record,
      );
    }
    result.retainedModesPreserved = true;
    result.cleanupComplete = result.retainedCount === result.createdCount;
    setStage('external_inventory_scale_original_membership');
    await ctx.waitFor(async () => {
      const view = await observe('original');
      return accepts(view) && view.count === 2;
    });
    result.originalMembershipRestored = true;
    if (!primaryError) {
      await assertExternalPublication(fixture, expectedSource, {
        publicationIdentity: primaryIdentity,
      });
      result.primaryNoEchoChecks++;
      await ctx.checkpoint('external-inventory-scale-original-two-restored');
    }
  } catch (error) {
    if (!primaryError) {
      primaryError = error;
      primaryFailurePhase = phase;
    }
  }
  try {
    onProgress(result);
  } catch (error) {
    if (!primaryError) {
      primaryError = error;
      primaryFailurePhase = phase;
    }
  }
  if (primaryError) {
    setStage(primaryFailurePhase);
    throw primaryError;
  }
  // Intentional autosaves use the already established two→three chain. Never
  // compare their new source inode with the earlier idle no-echo baseline.
  setStage('external_inventory_scale_existing_history');
  await ctx.chord('z');
  await ctx.bytes(previousSource);
  await ctx.chord('z', true);
  await ctx.bytes(expectedSource);
  const final = await observe('original');
  assert(
    accepts(final) && final.count === 2,
    'Existing Source/history owner required',
  );
  result.historyPreserved = true;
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
    assert.equal(result[key], true, 'Complete scale evidence required');
  assert.equal(result.primaryNoEchoChecks, 2);
  assert.equal(result.createdCount, 4094);
  assert.equal(result.writtenCount, 4094);
  assert.equal(result.retainedCount, 4094);
  assert(result.writerPeakFds <= 4);
  onProgress(result);
  return result;
}

// Fixed metadata projection only; paths remain private fixture expectations, never grants.
function negativeInventoryState(editor, expectedSource, expectedLabels) {
  const { document, innerWidth, innerHeight, getComputedStyle } = globalThis;
  const field = document.querySelector('[aria-label="MDX source"]');
  const navigation = document.querySelector('#notes-navigation');
  const labels = [...(navigation?.querySelectorAll('nav button') ?? [])]
    .map((button) => button.getAttribute('aria-label'))
    .filter((label) => typeof label === 'string' && label.startsWith('Open '))
    .sort();
  const box = field?.getBoundingClientRect();
  const x = box ? box.left + box.width / 2 : -1,
    y = box ? box.top + box.height / 2 : -1;
  const hit =
    box && x >= 0 && y >= 0 && x < innerWidth && y < innerHeight
      ? document.elementFromPoint(x, y)
      : null;
  let painted = Boolean(field && !field.closest('[inert]'));
  for (let element = field; element; element = element.parentElement) {
    const style = getComputedStyle(element);
    if (
      style.display === 'none' ||
      style.visibility !== 'visible' ||
      Number(style.opacity) === 0
    )
      painted = false;
  }
  return {
    sameSourceDom: field === editor,
    sourceFocused: Boolean(field?.contains(document.activeElement)),
    sourceActionable: Boolean(
      painted &&
      box?.width > 0 &&
      box?.height > 0 &&
      hit &&
      (hit === field || field.contains(hit)),
    ),
    titlePreserved:
      document.querySelector('[aria-label="Document title"]')?.textContent ===
      'primary.mdx',
    sourcePreserved: Boolean(
      field &&
      [...field.querySelectorAll('.cm-line')]
        .map((line) => line.textContent)
        .join('\n') === expectedSource,
    ),
    sourceSaved:
      document.querySelector('[aria-label="Document save status"]')
        ?.textContent === 'Saved to file',
    navigationVisible: navigation?.getAttribute('aria-hidden') === 'false',
    stale: Boolean(
      document.querySelector('[aria-label="Navigation freshness"]'),
    ),
    membershipMatches:
      expectedLabels === null ||
      JSON.stringify(labels) === JSON.stringify(expectedLabels),
    labels,
  };
}

/** Independent private-fixture faults only; no atomic product-CAS or canary-read claim. */
export async function verifyNegativeInventoryObservation({
  fixture,
  expectedSource,
  previousSource,
  ctx,
  onProgress = () => {},
}) {
  assert.equal(
    typeof previousSource,
    'string',
    'Existing exact prior history required',
  );
  assert.notEqual(
    previousSource,
    expectedSource,
    'Distinct existing history required',
  );
  assert.equal(
    typeof ctx.readableText,
    'function',
    'Existing read-only glyph witness required',
  );
  ctx.setStage('external_inventory_negative_preflight');
  const { file } = await scopedFile(fixture);
  const directory = join(fixture, 'vault', 'inventory-negative');
  const note = join(directory, 'retained.mdx');
  const canaryDirectory = join(fixture, 'inventory-negative-canary');
  const canary = join(canaryDirectory, 'canary-unopened.mdx');
  const retainedOriginal = join(
    fixture,
    'inventory-negative-original-retained',
  );
  const retainedLink = join(fixture, 'inventory-negative-link-retained');
  const markerOne = join(fixture, 'vault', 'inventory-negative-marker-one.mdx');
  const markerTwo = join(fixture, 'vault', 'inventory-negative-marker-two.mdx');
  async function vacant(path) {
    try {
      await lstat(path);
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    assert.fail('Negative inventory destination already exists');
  }
  // Refuse known collisions before any mutation. This independent fixture is not
  // a no-replace protocol against a concurrent same-account writer.
  for (const path of [
    directory,
    canaryDirectory,
    retainedOriginal,
    retainedLink,
    markerOne,
    markerTwo,
  ])
    await vacant(path);
  const primary = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  let primaryIdentity;
  try {
    const value = await primary.stat({ bigint: true });
    assert.deepEqual(await primary.readFile(), Buffer.from(expectedSource));
    primaryIdentity = {
      dev: String(value.dev),
      ino: String(value.ino),
      mtimeNs: String(value.mtimeNs),
    };
  } finally {
    await primary.close();
  }
  const result = {
    schema: 1,
    deniedSubtree: false,
    deniedRecovered: false,
    symlinkRefused: false,
    symlinkRecovered: false,
    lastGoodPreserved: false,
    sameSourceDom: false,
    sourceFocused: false,
    titlePreserved: false,
    sourcePreserved: false,
    historyPreserved: false,
    primaryNoEchoChecks: 0,
    retained: false,
    cleanupRestored: false,
    replacementKind: 'directory_symlink',
    canaryRead: 'not_observed',
    nativeGrantCounts: 'not_observed',
    sourceSha256: hash(Buffer.from(expectedSource)),
    canarySha256: null,
  };
  onProgress(result);
  await mkdir(directory, { mode: 0o700 });
  const heldDirectory = await open(
    directory,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  );
  const directoryIdentity = await heldDirectory.stat({ bigint: true });
  let originalMoved = false,
    linkLive = false;
  const noteBytes = Buffer.from('\uFEFF# Unopened negative inventory\r\n');
  const canaryBytes = Buffer.from(
    '\uFEFF# Outside vault canary — never acquired\r\n',
  );
  async function currentDirectory(path = directory) {
    await scopedFile(fixture);
    const now = await lstat(path, { bigint: true });
    assert(
      now.isDirectory() &&
        !now.isSymbolicLink() &&
        now.uid === BigInt(process.getuid()) &&
        now.dev === directoryIdentity.dev &&
        now.ino === directoryIdentity.ino,
      'Owned negative directory identity required',
    );
  }
  async function liveDirectoryReplacement() {
    await currentDirectory(retainedOriginal);
    const link = await lstat(directory, { bigint: true });
    assert(
      link.isSymbolicLink() &&
        link.uid === BigInt(process.getuid()) &&
        link.nlink === 1n,
      'Known directory replacement link required',
    );
    assert.equal(await readlink(directory), canaryDirectory);
  }
  async function writeNote(path, bytes) {
    const handle = await open(
      path,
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
    } finally {
      await handle.close();
    }
  }
  try {
    await writeNote(note, noteBytes);
    await mkdir(canaryDirectory, { mode: 0o700 });
    const canaryDirectoryIdentity = await lstat(canaryDirectory, {
      bigint: true,
    });
    await writeNote(canary, canaryBytes);
    result.canarySha256 = hash(canaryBytes);
    const noteIdentity = await lstat(note, { bigint: true }),
      canaryIdentity = await lstat(canary, { bigint: true });
    async function retainedFile(path, bytes, identity) {
      const handle = await open(
        path,
        constants.O_RDONLY | constants.O_NOFOLLOW,
      );
      try {
        const value = await handle.stat({ bigint: true });
        assert(
          value.isFile() &&
            value.nlink === 1n &&
            value.uid === BigInt(process.getuid()) &&
            value.dev === identity.dev &&
            value.ino === identity.ino,
          'Retained synthetic note identity required',
        );
        assert.equal(Number(value.mode & 0o777n), 0o640);
        assert.deepEqual(await handle.readFile(), bytes);
      } finally {
        await handle.close();
      }
    }
    if (
      !(await ctx.sync(
        `return document.querySelector('#notes-navigation')?.getAttribute('aria-hidden') === 'false'`,
      ))
    )
      await ctx.clickButton('Open navigation');
    const editor = await ctx.sync(
      `return document.querySelector('[aria-label="MDX source"]')`,
    );
    assert(editor, 'Existing Source required');
    const observe = async (labels = null) =>
      ctx.sync(`return (${negativeInventoryState.toString()})(...arguments)`, [
        editor,
        expectedSource.replaceAll('\r\n', '\n'),
        labels,
      ]);
    await ctx.waitFor(async () => (await observe()).sourceActionable === true);
    // Existing normal WebDriver click only, after its real center is hit-testable.
    await ctx.source();
    let base;
    await ctx.waitFor(async () => {
      base = await observe();
      return (
        base.sameSourceDom &&
        base.sourceFocused &&
        base.sourcePreserved &&
        base.sourceSaved &&
        base.navigationVisible &&
        !base.stale &&
        base.labels.includes('Open inventory-negative/retained.mdx')
      );
    });
    assert(
      base.labels.length <= 4096 &&
        new Set(base.labels).size === base.labels.length &&
        base.labels.every(
          (label) => typeof label === 'string' && label.length <= 4101,
        ),
      'Inventory expectation bounded',
    );
    const initial = base.labels;
    async function phase(key, labels, stale) {
      let state;
      await ctx.waitFor(async () => {
        state = await observe(labels);
        const readable = stale
          ? await ctx.sync(
              `return (${ctx.readableText.toString()})(arguments[0],arguments[1])`,
              [
                '[aria-label="Navigation freshness"]',
                'Files may be out of date. Refresh to retry.',
              ],
            )
          : true;
        return (
          state.sameSourceDom &&
          state.sourceFocused &&
          state.titlePreserved &&
          state.sourcePreserved &&
          state.sourceSaved &&
          state.navigationVisible &&
          state.membershipMatches &&
          state.stale === stale &&
          readable === true
        );
      });
      await assertExternalPublication(fixture, expectedSource, {
        publicationIdentity: primaryIdentity,
      });
      result[key] = true;
      result.lastGoodPreserved = true;
      for (const name of [
        'sameSourceDom',
        'sourceFocused',
        'titlePreserved',
        'sourcePreserved',
      ])
        result[name] = state[name];
      result.primaryNoEchoChecks++;
      onProgress(result);
      await ctx.checkpoint('external-inventory-negative-' + key);
    }
    ctx.setStage('external_inventory_negative_denied');
    await currentDirectory();
    await heldDirectory.chmod(0);
    assert.equal(
      Number((await heldDirectory.stat({ bigint: true })).mode & 0o777n),
      0,
    );
    await writeNote(
      markerOne,
      Buffer.from('# New during denied inventory\r\n'),
    );
    await phase('deniedSubtree', initial, true);
    ctx.setStage('external_inventory_negative_denied_recovery');
    await heldDirectory.chmod(0o700);
    await currentDirectory();
    const recoveredOne = [
      ...initial,
      'Open inventory-negative-marker-one.mdx',
    ].sort();
    await phase('deniedRecovered', recoveredOne, false);
    ctx.setStage('external_inventory_negative_symlink');
    await currentDirectory();
    await vacant(retainedOriginal);
    await rename(directory, retainedOriginal);
    originalMoved = true;
    await symlink(canaryDirectory, directory);
    linkLive = true;
    await liveDirectoryReplacement();
    await writeNote(markerTwo, Buffer.from('# New during symlink refusal\r\n'));
    await phase('symlinkRefused', recoveredOne, true);
    ctx.setStage('external_inventory_negative_symlink_recovery');
    await liveDirectoryReplacement();
    await vacant(retainedLink);
    await rename(directory, retainedLink);
    linkLive = false;
    await currentDirectory(retainedOriginal);
    await vacant(directory);
    await rename(retainedOriginal, directory);
    originalMoved = false;
    await currentDirectory();
    await phase(
      'symlinkRecovered',
      [...recoveredOne, 'Open inventory-negative-marker-two.mdx'].sort(),
      false,
    );
    await retainedFile(note, noteBytes, noteIdentity);
    await retainedFile(canary, canaryBytes, canaryIdentity);
    const canaryNow = await lstat(canaryDirectory, { bigint: true });
    assert(
      canaryNow.isDirectory() &&
        !canaryNow.isSymbolicLink() &&
        canaryNow.uid === BigInt(process.getuid()) &&
        canaryNow.dev === canaryDirectoryIdentity.dev &&
        canaryNow.ino === canaryDirectoryIdentity.ino,
      'Canary directory retained',
    );
    assert.equal(Number(canaryNow.mode & 0o777n), 0o700);
    assert.equal((await lstat(retainedLink)).isSymbolicLink(), true);
    assert.equal(await readlink(retainedLink), canaryDirectory);
    result.retained = true;
    // These are intentional existing-history autosaves; never compare them with
    // the pre-fault no-echo inode baseline.
    ctx.setStage('external_inventory_negative_existing_history');
    await ctx.chord('z');
    await ctx.bytes(previousSource);
    await ctx.chord('z', true);
    await ctx.bytes(expectedSource);
    const final = await observe(
      [...recoveredOne, 'Open inventory-negative-marker-two.mdx'].sort(),
    );
    assert(
      final.sameSourceDom &&
        final.sourceFocused &&
        final.titlePreserved &&
        final.sourcePreserved,
      'Exact existing Source/history owner required',
    );
    result.historyPreserved = true;
  } finally {
    try {
      // Descriptor-based restoration cannot chmod an unexpected replacement link.
      await heldDirectory.chmod(0o700);
      if (linkLive) {
        await liveDirectoryReplacement();
        await vacant(retainedLink);
        await rename(directory, retainedLink);
        linkLive = false;
      }
      if (originalMoved) {
        await currentDirectory(retainedOriginal);
        await vacant(directory);
        await rename(retainedOriginal, directory);
        originalMoved = false;
      }
      await currentDirectory();
      assert.equal(
        Number((await heldDirectory.stat({ bigint: true })).mode & 0o777n),
        0o700,
      );
      result.cleanupRestored = true;
      onProgress(result);
    } finally {
      await heldDirectory.close();
    }
  }
  for (const key of [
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
    assert.equal(
      result[key],
      true,
      'Complete negative inventory evidence required',
    );
  assert.equal(result.primaryNoEchoChecks, 4);
  assert.equal(result.replacementKind, 'directory_symlink');
  assert.equal(result.canaryRead, 'not_observed');
  assert.equal(result.nativeGrantCounts, 'not_observed');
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
    previousSource: two,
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
      result.inventoryScale = await verifyLargeInventoryObservation({
        fixture,
        expectedSource: background.source,
        previousSource: background.previousSource,
        ctx,
        onProgress: (value) => {
          result.inventoryScale = value;
          onEvidence(result);
        },
      });
      result.inventoryNegative = await verifyNegativeInventoryObservation({
        fixture,
        expectedSource: background.source,
        previousSource: background.previousSource,
        ctx,
        onProgress: (value) => {
          result.inventoryNegative = value;
          onEvidence(result);
        },
      });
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

/** Public-UI directory creation witness. All filesystem access here is observational. */
export async function prepareInstalledDirectories({
  fixture,
  original,
  ctx,
  onEvidence = () => {},
}) {
  const { file } = await scopedFile(fixture);
  const root = join(fixture, 'vault');
  const folder = 'app-created-folder.mdx',
    empty = 'app-created-empty',
    cancelled = 'app-cancelled-folder';
  const note = folder + '/folder-note.mdx';
  const noteSource = '# App-created folder note Café 😀.';
  async function absent(path) {
    try {
      await lstat(join(root, path));
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    assert.fail('Directory witness destination already exists');
  }
  for (const name of [folder, empty, cancelled]) await absent(name);
  assert.deepEqual(
    (await readdir(root)).sort(),
    ['primary.mdx'],
    'Fresh directory witness fixture only',
  );
  const primary = await lstat(file, { bigint: true });
  assert.deepEqual(await readFile(file), Buffer.from(original));
  const editor = await ctx.sync(
    `return document.querySelector('[aria-label="MDX source"]')`,
  );
  const evidence = {
    schema: 1,
    cancelled: false,
    foldersCreated: false,
    collisionGuards: false,
    primaryPreserved: false,
    passiveFolders: false,
    noteWritten: false,
    primaryReturned: false,
    restartObserved: false,
    retained: false,
  };
  const identities = new Map();
  let noteIdentity;
  const emit = () => onEvidence({ ...evidence });
  const stage = (name) => {
    ctx.setStage(name);
    emit();
  };
  emit();
  async function primaryUnchanged() {
    const now = await lstat(file, { bigint: true });
    for (const key of ['dev', 'ino', 'mtimeNs', 'mode', 'uid', 'nlink'])
      assert.equal(
        now[key],
        primary[key],
        'Primary filesystem identity retained',
      );
    assert.deepEqual(await readFile(file), Buffer.from(original));
    const state = await ctx.sync(
      `const field=document.querySelector('[aria-label="MDX source"]');return {sameSourceDom:field===arguments[0],sourceFocused:Boolean(field?.contains(document.activeElement)),sourcePreserved:field?[...field.querySelectorAll('.cm-line')].map(line=>line.textContent).join('\\n')===arguments[1]:false}`,
      [editor, original.replaceAll('\r\n', '\n')],
    );
    assert.equal(
      state?.sameSourceDom,
      true,
      'Folder-only action retains actual Source DOM',
    );
    assert.equal(
      state?.sourceFocused,
      true,
      'Folder-only action returns existing Source focus',
    );
    assert.equal(
      state?.sourcePreserved,
      true,
      'Folder-only action retains exact Source',
    );
  }
  async function command(name) {
    await ctx.chord('k');
    await ctx.waitFor(() =>
      ctx.sync(
        `const search=document.querySelector('[aria-label="Search commands and notes"]');return Boolean(search&&document.activeElement===search&&search.value==='')`,
      ),
    );
    await ctx.type(name);
    await ctx.waitFor(() =>
      ctx.sync(
        `const search=document.querySelector('[aria-label="Search commands and notes"]');const rows=[...document.querySelectorAll('.web-command-dialog .cmd-result.keyboard-selected')];return Boolean(search&&document.activeElement===search&&search.value===arguments[0]&&rows.length===1&&!rows[0].disabled&&!rows[0].closest('[inert]')&&rows[0].getClientRects().length&&rows[0].querySelector('span')?.firstChild?.textContent.trim()===arguments[0])`,
        [name],
      ),
    );
    await ctx.keys([ctx.down('\uE007'), ctx.up('\uE007')]);
  }
  async function input(label, value) {
    await ctx.waitFor(() =>
      ctx.sync(
        `const field=document.querySelector('[aria-label="'+arguments[0]+'"]');return Boolean(field&&document.activeElement===field&&!field.disabled&&!field.closest('[inert]')&&field.getClientRects().length)`,
        [label],
      ),
    );
    await ctx.chord('a');
    assert.equal(
      await ctx.sync(
        `const field=document.querySelector('[aria-label="'+arguments[0]+'"]');return Boolean(field&&document.activeElement===field&&!field.disabled)`,
        [label],
      ),
      true,
      'Focused public input retained before typing',
    );
    await ctx.type(value);
    assert.equal(
      await ctx.sync(
        `const field=document.querySelector('[aria-label="'+arguments[0]+'"]');return Boolean(field&&document.activeElement===field&&field.value===arguments[1])`,
        [label, value],
      ),
      true,
      'Exact focused public input required',
    );
  }
  async function folderDialog(path, action) {
    await command('New folder');
    await input('Folder path', path);
    await ctx.clickButton(action);
    if (
      action === 'Create folder' &&
      (path === file.split('/').at(-1) ||
        (path === folder && identities.has(folder)))
    ) {
      // A persistent identical notice from the prior collision is not completion
      // evidence for this submission. First observe this dialog's public readiness.
      await ctx.waitFor(() =>
        ctx.sync(
          `const dialog=document.querySelector('[role="dialog"][aria-label="New folder"]');const field=dialog?.querySelector('[aria-label="Folder path"]');const buttons=dialog?[...dialog.querySelectorAll('button')].filter(button=>button.textContent.trim()==='Create folder'):[];return Boolean(field?.value===arguments[0]&&buttons.length===1&&!buttons[0].disabled)`,
          [path],
        ),
      );
      let details;
      await ctx.waitFor(async () => {
        details = await ctx.sync(
          `const alerts=[...document.querySelectorAll('[role="alert"]')].filter(alert=>alert.querySelector('p')?.textContent==='The operation could not finish.');if(alerts.length!==1)return null;const buttons=[...alerts[0].querySelectorAll('button')].filter(button=>button.textContent.trim()==='Details');if(buttons.length!==1)return null;const button=buttons[0];if(button.disabled||button.closest('[inert]'))return null;for(let element=button;element;element=element.parentElement){const style=getComputedStyle(element);if(style.display==='none'||style.visibility!=='visible'||Number(style.opacity)===0)return null;}const r=button.getBoundingClientRect();const hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return r.width>0&&r.height>0&&r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight&&(hit===button||button.contains(hit))?button:null`,
        );
        return details !== null;
      });
      await ctx.click(details);
      await ctx.waitFor(() =>
        ctx.sync(
          `const dialog=document.querySelector('dialog[aria-label="Notification details"][open]');const pre=dialog?.querySelector('pre');if(!dialog||dialog.closest('[inert]')||pre?.textContent!==arguments[0])return false;for(let element=pre;element;element=element.parentElement){const style=getComputedStyle(element);if(style.display==='none'||style.visibility!=='visible'||Number(style.opacity)===0)return false;}const r=dialog.getBoundingClientRect();const hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return r.width>0&&r.height>0&&r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight&&(hit===dialog||dialog.contains(hit))`,
          ['Folder creation refused (conflict). No directory was created.'],
        ),
      );
      await ctx.clickButton('Close details');
      await ctx.waitFor(() =>
        ctx.sync(
          `return !document.querySelector('dialog[aria-label="Notification details"][open]')`,
        ),
      );
      await ctx.clickButton('Cancel');
    }
    await ctx.waitFor(() =>
      ctx.sync(
        `return !document.querySelector('[role="dialog"][aria-label="New folder"]')`,
      ),
    );
    // Dialog focus restoration is awaited, never repaired by clicking Source.
    await ctx.waitFor(() =>
      ctx.sync(
        `const field=document.querySelector('[aria-label="MDX source"]');return Boolean(field?.contains(document.activeElement))`,
      ),
    );
    await primaryUnchanged();
  }
  async function directory(path, expected = identities.get(path)) {
    const metadata = await lstat(join(root, path), { bigint: true });
    assert(
      metadata.isDirectory() &&
        !metadata.isSymbolicLink() &&
        metadata.uid === BigInt(process.getuid()),
    );
    assert.equal(
      metadata.mode & 0o777n,
      0o700n,
      'App-created directory is private',
    );
    if (expected)
      for (const key of ['dev', 'ino', 'uid', 'mode'])
        assert.equal(metadata[key], expected[key], 'Created folder retained');
    return metadata;
  }
  async function foldersVisible() {
    const open = await ctx.sync(
      `return document.querySelector('[aria-label="Close navigation"]')?.getAttribute('aria-expanded')==='true'`,
    );
    if (!open) await ctx.clickButton('Open navigation');
    await ctx.waitFor(() =>
      ctx.sync(
        `return arguments[0].every(path=>{const label=document.querySelector('[aria-label="Folder '+path+'"]');if(!label||!label.textContent.includes(path)||label.matches('button,a,[role="button"]')||label.querySelector('button,a,[role="button"]')||label.closest('[inert]'))return false;const r=label.getBoundingClientRect();const hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return r.width>0&&r.height>0&&r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight&&(hit===label||label.contains(hit))&&!document.querySelector('button[aria-label="Open '+path+'"]')})`,
        [[folder, empty]],
      ),
    );
  }
  async function exactNote() {
    const metadata = await lstat(join(root, note), { bigint: true });
    assert(
      metadata.isFile() &&
        !metadata.isSymbolicLink() &&
        metadata.nlink === 1n &&
        metadata.uid === BigInt(process.getuid()),
    );
    assert.equal(metadata.mode & 0o777n, 0o600n);
    assert.deepEqual(await readFile(join(root, note)), Buffer.from(noteSource));
    if (noteIdentity)
      for (const key of ['dev', 'ino', 'mtimeNs', 'mode'])
        assert.equal(
          metadata[key],
          noteIdentity[key],
          'Saved new note retained without rewrite',
        );
    return metadata;
  }
  return {
    evidence,
    async run() {
      stage('directory_public_cancel');
      await primaryUnchanged();
      await folderDialog(cancelled, 'Cancel');
      await absent(cancelled);
      evidence.cancelled = true;
      emit();
      stage('directory_public_create');
      await folderDialog(folder, 'Create folder');
      identities.set(folder, await directory(folder));
      await folderDialog(empty, 'Create folder');
      identities.set(empty, await directory(empty));
      assert.deepEqual(await readdir(join(root, folder)), []);
      assert.deepEqual(await readdir(join(root, empty)), []);
      evidence.foldersCreated = true;
      emit();
      stage('directory_public_collisions');
      await folderDialog('primary.mdx', 'Create folder');
      await folderDialog(folder, 'Create folder');
      for (const path of [folder, empty]) {
        const metadata = await directory(path);
        assert.equal(
          metadata.mtimeNs,
          identities.get(path).mtimeNs,
          'Collision must not modify directory membership',
        );
        assert.deepEqual(await readdir(join(root, path)), []);
      }
      await absent(cancelled);
      evidence.collisionGuards = true;
      evidence.primaryPreserved = true;
      emit();
      await ctx.checkpoint(
        'actual-new-folder-cancel-private-create-collisions-primary-identity',
      );
      // A deliberate new-document navigation starts here, after all folder-only
      // Source DOM/focus/filesystem invariants were independently checked.
      stage('directory_public_note');
      await foldersVisible();
      evidence.passiveFolders = true;
      emit();
      await command('New document');
      await input('Vault-relative filename', note);
      await ctx.clickButton('Create document');
      await ctx.waitFor(() =>
        ctx.sync(
          `const field=document.querySelector('[aria-label="MDX source"]');return Boolean(!document.querySelector('[role="dialog"][aria-label="New document"]')&&document.querySelector('[aria-label="Document title"]')?.textContent==='folder-note.mdx'&&field?.contains(document.activeElement))`,
        ),
      );
      await ctx.type(noteSource);
      await ctx.sourceShows(noteSource);
      await ctx.waitFor(async () => {
        try {
          return (await readFile(join(root, note))).equals(
            Buffer.from(noteSource),
          );
        } catch (error) {
          if (error.code === 'ENOENT') return false;
          throw error;
        }
      });
      await ctx.waitFor(() =>
        ctx.sync(
          `return document.querySelector('[aria-label="Document save status"]')?.textContent==='Saved to file'`,
        ),
      );
      noteIdentity = await exactNote();
      evidence.noteWritten = true;
      emit();
      stage('directory_return_close');
      await command('Close document');
      await ctx.waitFor(() =>
        ctx.sync(
          `return !document.querySelector('[aria-label="MDX source"]')||document.querySelector('[aria-label="Document title"]')?.textContent==='primary.mdx'`,
        ),
      );
      const primaryOpen = await ctx.sync(
        `return document.querySelector('[aria-label="Document title"]')?.textContent==='primary.mdx'`,
      );
      if (!primaryOpen) {
        if (
          !(await ctx.sync(
            `return document.querySelector('[aria-label="Close navigation"]')?.getAttribute('aria-expanded')==='true'`,
          ))
        )
          await ctx.clickButton('Open navigation');
        await ctx.clickButton('Open primary.mdx');
      }
      stage('directory_return_source');
      await ctx.sourceShows(original);
      assert.deepEqual(await readFile(file), Buffer.from(original));
      const now = await lstat(file, { bigint: true });
      for (const key of ['dev', 'ino', 'mtimeNs', 'mode'])
        assert.equal(now[key], primary[key]);
      // Closing the intentional new-note navigation can select a surviving note
      // without autofocus. This one unconditional pointer action starts the next
      // editor case, after all folder-only focus guards and exact-source checks.
      stage('directory_return_preflight');
      let sourceTarget;
      await ctx.waitFor(async () => {
        sourceTarget = await ctx.sync(
          `const field=document.querySelector('[aria-label="MDX source"]');if(!field||field.closest('[inert]'))return null;for(let element=field;element;element=element.parentElement){const style=getComputedStyle(element);if(style.display==='none'||style.visibility!=='visible'||Number(style.opacity)===0)return null;}const r=field.getBoundingClientRect();const hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return r.width>0&&r.height>0&&r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight&&(hit===field||field.contains(hit))?field:null`,
        );
        return sourceTarget !== null;
      });
      await ctx.click(sourceTarget);
      await ctx.waitFor(() =>
        ctx.sync(
          `const field=document.querySelector('[aria-label="MDX source"]');return Boolean(field?.contains(document.activeElement))`,
        ),
      );
      evidence.primaryReturned = true;
      emit();
      await ctx.checkpoint(
        'actual-new-folder-note-keyboard-autosave-return-primary',
      );
      return { ...evidence };
    },
    async restart() {
      stage('directory_fresh_process_observation');
      await directory(folder);
      await directory(empty);
      await exactNote();
      await absent(cancelled);
      await foldersVisible();
      await ctx.waitFor(() =>
        ctx.sync(
          `return Boolean(document.querySelector('button[aria-label="Open app-created-folder.mdx/folder-note.mdx"]'))`,
        ),
      );
      await ctx.clickButton('Close navigation');
      evidence.restartObserved = true;
      emit();
      await ctx.checkpoint(
        'actual-new-folder-note-retained-after-fresh-os-authorization',
      );
    },
    async verify() {
      for (const path of identities.keys()) await directory(path);
      if (noteIdentity) await exactNote();
      await absent(cancelled);
      evidence.retained = true;
      emit();
    },
  };
}

/** Exercise an actual failed local save followed by an independent disk publication. */
export async function verifyInstalledConflictReview(ctx) {
  const { fixture, original, setStage, sync, waitFor, press, chord } = ctx;
  const { file } = await scopedFile(fixture);
  const vault = join(fixture, 'vault');
  const base = Array.from({ length: 120 }, (_, i) => 'Review line ' + i).join(
    '\r\n',
  );
  const local = base + 'x';
  const foreign = base.replace('Review line 0', '<External />!');

  setStage('review_base');
  await publishExternalSource(fixture, original, base, 'rename');
  await waitFor(() =>
    sync(
      `return [...document.querySelectorAll('[aria-label="MDX source"] .cm-line')].some(line => line.textContent === 'Review line 0')`,
    ),
  );
  await ctx.source();
  await chord('\uE010');
  setStage('review_pending_edit');
  await chmod(vault, 0o500);
  try {
    await ctx.type('x');
    await waitFor(() =>
      sync(
        `return [...document.querySelectorAll('[aria-label="MDX source"] .cm-line')].some(line => line.textContent === 'Review line 119x')`,
      ),
    );
    assert.deepEqual(await readFile(file), Buffer.from(base));
  } finally {
    await chmod(vault, 0o700);
  }

  setStage('review_external_publication');
  const receipt = await publishExternalSource(fixture, base, foreign, 'direct');
  setStage('review_pause_observed');
  const isPaused = () =>
    sync(
      `return document.querySelector('[aria-label="Document save status"]')?.textContent === 'File changed · Saving paused'`,
    );
  await waitFor(isPaused);
  setStage('review_keyboard_entry');
  const triggerFocused = () =>
    sync(
      `return document.activeElement?.tagName === 'BUTTON' && document.activeElement.textContent.trim() === 'Review changes'`,
    );
  async function reachTrigger() {
    for (let tabs = 0; tabs < 40 && !(await triggerFocused()); tabs++)
      await press('\uE004');
    assert(await triggerFocused(), 'Keyboard reaches review action');
  }
  await reachTrigger();
  async function open(expected) {
    await press('\uE007');
    await waitFor(() =>
      sync(
        `const dialog = document.querySelector('[role="dialog"][aria-label="Review changes"]');
       return dialog?.querySelector('[aria-label="Your accepted text"]')?.textContent === arguments[0] &&
              dialog?.querySelector('[aria-label="Last observed on disk"]')?.textContent === arguments[1]`,
        [expected, foreign],
      ),
    );
  }
  async function dismiss() {
    await press('\uE00C');
    await waitFor(triggerFocused);
    assert(await isPaused());
    await assertExternalPublication(fixture, foreign, receipt);
  }
  await open(local);
  for (const label of ['Your accepted text', 'Last observed on disk']) {
    await press('\uE004');
    assert(
      await sync(
        'return document.activeElement.getAttribute("aria-label") === arguments[0]',
        [label],
      ),
    );
    await press('\uE00F');
    await waitFor(() => sync('return document.activeElement.scrollTop > 0'));
  }
  await dismiss();
  setStage('review_retained_history');
  await chord('z');
  await open(base);
  await dismiss();
  await chord('z', true);
  await open(local);
  await dismiss();
  await ctx.source();
  await chord('\uE010');
  await ctx.type('?');
  await reachTrigger();
  await open(local + '?');
  await dismiss();
  await ctx.checkpoint(
    'conflict-both-panes-scroll-focus-undo-redo-external-bytes-retained',
  );

  setStage('review_copy_choices');
  const name = 'review-copy.mdx';
  const occupied = 'occupied.mdx';
  const occupiedText = 'Independent occupied destination.';
  await writeFile(join(vault, occupied), occupiedText, {
    flag: 'wx',
    mode: 0o600,
  });
  const before = (await readdir(vault)).sort();
  async function verifyExisting() {
    assert.deepEqual(
      await readFile(join(vault, occupied)),
      Buffer.from(occupiedText),
    );
    await assertExternalPublication(fixture, foreign, receipt);
  }
  async function activate(name) {
    const focused = () =>
      sync(
        `return document.activeElement?.tagName === 'BUTTON' && document.activeElement.textContent.trim() === arguments[0]`,
        [name],
      );
    for (let tabs = 0; tabs < 12 && !(await focused()); tabs++)
      await press('\uE004');
    assert(await focused(), 'Requested copy control reachable by keyboard');
    await press('\uE007');
  }
  async function filename(path) {
    const focused = () =>
      sync(
        `return document.activeElement?.tagName === 'INPUT' && document.activeElement.labels[0]?.textContent.includes('New vault-relative filename')`,
      );
    for (let tabs = 0; tabs < 12 && !(await focused()); tabs++)
      await press('\uE004');
    assert(await focused(), 'Copy filename reachable by keyboard');
    await chord('a');
    await ctx.type(path);
    assert(
      await sync('return document.activeElement.value === arguments[0]', [
        path,
      ]),
      'Copy filename entered exactly',
    );
  }
  await open(local + '?');
  setStage('review_copy_cancel');
  await activate('Save my version as a copy');
  await filename('cancelled.mdx');
  await activate('Cancel');
  assert.deepEqual((await readdir(vault)).sort(), before);
  await activate('Save my version as a copy');
  for (const [path, message] of [
    ['primary.mdx', 'Choose an unused'],
    [occupied, 'destination is occupied'],
  ]) {
    setStage(
      path === occupied ? 'review_copy_occupied' : 'review_copy_original',
    );
    await filename(path);
    await activate('Create copy');
    await waitFor(() =>
      sync(
        `return document.querySelector('[role="dialog"]')?.textContent.includes(arguments[0])`,
        [message],
      ),
    );
    await verifyExisting();
    assert.deepEqual((await readdir(vault)).sort(), before);
  }
  setStage('review_copy_unused');
  await filename(name);
  await activate('Create copy');
  await waitFor(() =>
    sync(
      `return document.querySelector('[role="dialog"]')?.textContent.includes('Copy created.')`,
    ),
  );
  assert(await isPaused());
  async function verifyCopy() {
    assert.deepEqual(
      await readFile(join(vault, name)),
      Buffer.from(local + '?'),
    );
    assert.equal((await lstat(join(vault, name))).mode & 0o777, 0o600);
    assert.deepEqual((await readdir(vault)).sort(), [...before, name].sort());
    await verifyExisting();
  }
  await verifyCopy();
  await dismiss();
  await ctx.checkpoint(
    'cancel-original-occupied-refused-and-only-new-private-copy-created',
  );
  return {
    name,
    async afterRestart() {
      await verifyCopy();
      await ctx.checkpoint('fresh-process-exact-copy-and-independent-original');
    },
  };
}

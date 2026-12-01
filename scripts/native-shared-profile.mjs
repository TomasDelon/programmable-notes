/** Fixed retained-account witness profile. No application or filesystem authority. */
import assert from 'node:assert/strict';
import { constants } from 'node:fs';
import { lstat, open, readFile, realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  guardRetainedRecoveryStore,
  preserveUnopenedRecoveryStore,
} from './native-recovery-record.mjs';

const home = '/home/pn-local-20261128';
const identifier = 'dev.programmablenotes.app';
export function installedProfilePaths(env, uid, euid) {
  assert(uid === 1001 && euid === 1001, 'Retained profile account required');
  assert.equal(env.HOME, home, 'Retained profile home required');
  assert.equal(
    env.NATIVE_DISPOSABLE_PROFILE,
    '1',
    'Disposable profile admission required',
  );
  assert.equal(
    env.NATIVE_LOCAL_PROFILE,
    'run-private-xdg-v1',
    'Run-private local profile required',
  );
  assert.match(
    env.NATIVE_SHARED_EVIDENCE ?? '',
    /^\/home\/pn-local-20261128\/evidence-[A-Za-z0-9]{6}\/native-shared-editor\.json$/,
  );
  const evidence = dirname(env.NATIVE_SHARED_EVIDENCE);
  const data = join(evidence, 'profile-data'),
    config = join(evidence, 'profile-config'),
    cache = join(evidence, 'profile-cache');
  assert.equal(
    env.XDG_DATA_HOME,
    data,
    'No default or relative data-directory fallback',
  );
  assert.equal(
    env.XDG_CONFIG_HOME,
    config,
    'No default or relative configuration fallback',
  );
  assert.equal(
    env.XDG_CACHE_HOME,
    cache,
    'No default or relative cache fallback',
  );
  return Object.freeze({
    evidence,
    data,
    config,
    cache,
    application: join(data, identifier),
    store: join(data, identifier, 'recovery'),
    defaultStore: join(home, '.local/share', identifier, 'recovery'),
  });
}
const identity = (m) =>
  Object.fromEntries(
    ['dev', 'ino', 'uid', 'gid', 'mode'].map((k) => [k, String(m[k])]),
  );
async function directory(path, privateMode = true) {
  const value = await lstat(path, { bigint: true });
  assert(
    value.isDirectory() &&
      !value.isSymbolicLink() &&
      value.uid === 1001n &&
      value.gid === 1001n,
    'Owned profile directory',
  );
  assert(
    privateMode ? (value.mode & 0o777n) === 0o700n : !(value.mode & 0o022n),
    'Profile directory permissions',
  );
  assert.equal(await realpath(path), path, 'No profile directory redirection');
  return identity(value);
}
async function absent(path) {
  try {
    await lstat(path);
  } catch (error) {
    if (error.code === 'ENOENT') return true;
    throw error;
  }
  return false;
}
export async function admitInstalledProfile() {
  const paths = installedProfilePaths(
    process.env,
    process.getuid(),
    process.geteuid(),
  );
  const roots = new Map();
  for (const path of [
    home,
    paths.evidence,
    paths.data,
    paths.config,
    paths.cache,
  ])
    roots.set(path, await directory(path));
  for (const path of [
    join(home, '.local'),
    join(home, '.local/share'),
    dirname(paths.defaultStore),
  ])
    await directory(path, false);
  // Only the application may initialize its new store. Discovery does not create
  // an app directory, a lock, a record, or a fixture masquerading as app output.
  assert(
    await absent(paths.application),
    'Fresh run-private application data required',
  );
  const unopened = await preserveUnopenedRecoveryStore(paths.defaultStore);
  const targetDirectories = new Map(),
    targetGuards = [];
  async function current() {
    assert.deepEqual(
      installedProfilePaths(process.env, process.getuid(), process.geteuid()),
      paths,
    );
    for (const [path, before] of roots)
      assert.deepEqual(
        await directory(path),
        before,
        'Profile root identity unchanged',
      );
    for (const path of [paths.application, paths.store]) {
      if (await absent(path)) {
        assert(
          !targetDirectories.has(path),
          'Initialized profile directory disappeared',
        );
        continue;
      }
      const now = await directory(path);
      if (targetDirectories.has(path))
        assert.deepEqual(
          now,
          targetDirectories.get(path),
          'Profile directory identity unchanged',
        );
      else targetDirectories.set(path, now);
    }
  }
  const retained = Object.freeze({
    entries: 0,
    invalidRecords: 0,
    usedBytes: 0,
    async assertPreserved() {
      await current();
      await unopened.assertPreserved();
      for (const guard of targetGuards) await guard.assertPreserved();
    },
  });
  await current();
  return Object.freeze({
    store: paths.store,
    retained,
    defaultRetainedEntries: unopened.entries,
    checkTarget: current,
    async beforeLaunch() {
      await retained.assertPreserved();
      if (!(await absent(paths.store)))
        targetGuards.push(await guardRetainedRecoveryStore(paths.store));
      // An absent target is an empty store; its planned 12-record/100000-byte
      // reservation is unchanged. Existing stores use the ordinary strict guard.
    },
    async assertProcess(pid, expectedStart) {
      assert(Number.isSafeInteger(pid) && pid > 0);
      const before = await readFile(`/proc/${pid}/stat`, 'utf8');
      const start = before.slice(before.lastIndexOf(')') + 2).split(' ')[19];
      assert.equal(
        start,
        expectedStart,
        'Admitted application process identity',
      );
      assert.equal((await lstat(`/proc/${pid}`, { bigint: true })).uid, 1001n);
      const handle = await open(
        `/proc/${pid}/environ`,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      let bytes;
      try {
        const buffer = Buffer.alloc(65537);
        let total = 0;
        while (total < buffer.length) {
          const read = await handle.read(
            buffer,
            total,
            buffer.length - total,
            total,
          );
          if (!read.bytesRead) break;
          total += read.bytesRead;
        }
        assert(total <= 65536, 'Application environment bounded');
        bytes = buffer.subarray(0, total);
      } finally {
        await handle.close();
      }
      const env = new Map(
        bytes
          .toString('utf8')
          .split('\0')
          .filter(Boolean)
          .map((entry) => {
            const split = entry.indexOf('=');
            return [entry.slice(0, split), entry.slice(split + 1)];
          }),
      );
      for (const [key, value] of [
        ['HOME', home],
        ['XDG_DATA_HOME', paths.data],
        ['XDG_CONFIG_HOME', paths.config],
        ['XDG_CACHE_HOME', paths.cache],
      ])
        assert.equal(
          env.get(key),
          value,
          'Actual application uses admitted profile',
        );
      const after = await readFile(`/proc/${pid}/stat`, 'utf8');
      assert.equal(
        after.slice(after.lastIndexOf(')') + 2).split(' ')[19],
        expectedStart,
        'Application identity remains current',
      );
      await current();
    },
    async assertPreserved({ requireRecords = false } = {}) {
      await retained.assertPreserved();
      let targetEntries = 0,
        targetValidRecords = 0;
      if (!(await absent(paths.store))) {
        const guard = await guardRetainedRecoveryStore(paths.store);
        await guard.assertPreserved();
        targetEntries = guard.entries;
        targetValidRecords = guard.validRecords;
      }
      if (requireRecords)
        assert(
          targetValidRecords > 0,
          'Application-generated recovery exists in the admitted profile',
        );
      return Object.freeze({ targetEntries, targetValidRecords });
    },
  });
}

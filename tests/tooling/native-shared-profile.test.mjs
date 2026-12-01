import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import {
  admitInstalledProfile,
  installedProfilePaths,
} from '../../scripts/native-shared-profile.mjs';

const evidence = '/home/pn-local-20261128/evidence-Ab12Cd';
const env = {
  HOME: '/home/pn-local-20261128',
  NATIVE_LOCAL_PROFILE: 'run-private-xdg-v1',
  NATIVE_DISPOSABLE_PROFILE: '1',
  NATIVE_SHARED_EVIDENCE: `${evidence}/native-shared-editor.json`,
  XDG_DATA_HOME: `${evidence}/profile-data`,
  XDG_CONFIG_HOME: `${evidence}/profile-config`,
  XDG_CACHE_HOME: `${evidence}/profile-cache`,
};
test('run-private profile paths are fixed absolute children of the admitted evidence root', () => {
  assert.deepEqual(installedProfilePaths(env, 1001, 1001), {
    evidence,
    data: env.XDG_DATA_HOME,
    config: env.XDG_CONFIG_HOME,
    cache: env.XDG_CACHE_HOME,
    application: `${env.XDG_DATA_HOME}/dev.programmablenotes.app`,
    store: `${env.XDG_DATA_HOME}/dev.programmablenotes.app/recovery`,
    defaultStore:
      '/home/pn-local-20261128/.local/share/dev.programmablenotes.app/recovery',
  });
});
for (const key of ['XDG_DATA_HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME']) {
  for (const value of [
    undefined,
    '',
    'relative',
    '/tmp/profile',
    '/home/pn-local-20261128/.local/share',
    `${evidence}/../profile-data`,
  ]) {
    test(`profile refuses ${key} fallback or escaped value ${String(value)}`, () => {
      assert.throws(() =>
        installedProfilePaths({ ...env, [key]: value }, 1001, 1001),
      );
    });
  }
}
for (const [uid, euid] of [
  [0, 0],
  [1000, 1000],
  [1001, 0],
  [0, 1001],
])
  test(`profile refuses UID/EUID ${uid}/${euid}`, () => {
    assert.throws(() => installedProfilePaths(env, uid, euid));
  });
test('profile refuses a forged evidence root, owner home or absent admission marker', () => {
  for (const bad of [
    { ...env, HOME: '/home/tomas' },
    { ...env, NATIVE_DISPOSABLE_PROFILE: undefined },
    { ...env, NATIVE_LOCAL_PROFILE: undefined },
    { ...env, NATIVE_LOCAL_PROFILE: 'default' },
    { ...env, NATIVE_SHARED_EVIDENCE: '/tmp/native-shared-editor.json' },
    {
      ...env,
      NATIVE_SHARED_EVIDENCE: `${evidence}/../native-shared-editor.json`,
    },
  ])
    assert.throws(() => installedProfilePaths(bad, 1001, 1001));
});
test('ordinary tooling process cannot enter installed-profile inspection', async () => {
  await assert.rejects(admitInstalledProfile());
});
test('launcher propagates all admitted XDG roots into the desktop and activation bus', async () => {
  const source = await readFile(
    'scripts/run-native-shared-editor-local.sh',
    'utf8',
  );
  const command = source
    .match(/^role env .*<<'DESKTOP'$/m)?.[0]
    .replace("<<'DESKTOP'", '');
  assert.ok(command);
  const launched = spawnSync(
    'bash',
    [
      '-c',
      `role(){ printf '%s\\0' "$@"; }; pn_evidence='${evidence}'; pn_payload=/tmp/pn-shared-observer-Ab12Cd; pn_journey=external; ${command}`,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(launched.status, 0, launched.stderr);
  const args = launched.stdout.split('\0');
  assert(args.includes('NATIVE_LOCAL_PROFILE=run-private-xdg-v1'));
  for (const key of ['XDG_DATA_HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME']) {
    assert(
      args.includes(`${key}=${env[key]}`),
      `${key} reaches desktop process`,
    );
    assert(
      source
        .match(/^timeout 10s dbus-update-activation-environment .*$/m)?.[0]
        .includes(key),
      `${key} reaches activation bus`,
    );
  }
  const launch = source.indexOf('role env DISPLAY');
  for (const name of ['profile-data', 'profile-config', 'profile-cache']) {
    const position = source.indexOf(`role mkdir -m 700 "$pn_evidence/${name}"`);
    assert(
      position > 0 && position < launch,
      'Private roots exist before desktop launch',
    );
  }
});

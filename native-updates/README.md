# Native Linux update transport

This crate provides bounded fixed-origin HTTPS downloads, version-bound Minisign
verification, opaque one-use grants and a GUI-only PackageKit 1 transaction.
The Tauri adapter in `src-tauri/src/updates.rs` additionally uses the official
`tauri-plugin-updater` 2.14.1 verifier with mandatory signed-version restoration.
It never invokes that plugin's password/terminal-fallback installer.

The signed channel requires an owner-authorized public key. Package installation also
requires a verified privileged handoff. The current build disables dispatch even with a key. No production signing key or public feed is configured.
Tests contain public keys/signatures for synthetic non-installer bytes, generated
with the repository's Tauri CLI 2.12.5. Their temporary private keys were discarded;
they are not production trust roots or an updater activation mechanism.

## Bounded local inspection

The private tool enum retains the three existing absolute executables, argument
shapes and cleared environment with only `PATH=/usr/bin:/bin`:

- `/usr/bin/dpkg-deb`: `--field`, the captured private package snapshot on /dev/stdin, `Package`,
  `Version`, `Architecture`.
- `/usr/bin/dpkg-query`: `--show`, the single
  `--showformat=${Status}\n${Version}\n${Architecture}\n` argument (containing
  actual newline characters), `programmable-notes`.
- `/usr/bin/dpkg`: `--compare-versions`, validated candidate version, `gt`,
  validated installed version.

Each invocation has a ten-second execution budget and at most 4 KiB captured
stdout. Package inspection receives a snapshot on stdin. The other tools have null stdin, and stderr is discarded. Nonblocking reads prevent a child
or helper holding stdout open from controlling the wait. Cleanup signals the
owned process group before reaping its leader, including on overflow, deadline,
error, cancellation or unwind, and after normal leader exit. Tests observe
ordinary fixture descendants terminate; the runner reaps only its direct child.
Escaping the group and uninterruptible kernel I/O are outside this guarantee: it
is neither hard OS containment nor a hard real-time deadline including cleanup.

A failed installed-version query after privileged dispatch retains the exact
staged package and pending intent. A later explicit check reconciles against
PackageKit and dpkg before clearing the intent. An uncertain result persists
across process death and prevents further installations. Ordinary editing and
preview remain available following a restart.

Synthetic evidence includes control-only .deb files, a private D-Bus service,
a child process exiting without destructors, and read-only Debian metadata
inspection after replacement of the staging directory. PackageKit InstallFiles
accepts a filename, so privileged dispatch is explicitly gated pending a
demonstrated immutable handoff. See the [activation and recovery requirements](../docs/INACTIVE_DESKTOP_UPDATES.md).

Run `cargo test --manifest-path native-updates/Cargo.toml --locked`.
These tests prove policy/signature/grant behavior, not real PackageKit/Polkit GUI
installation, native sandbox enforcement, full package rollback or power-loss
safety. Real desktop acceptance of the exact Debian package remains required.

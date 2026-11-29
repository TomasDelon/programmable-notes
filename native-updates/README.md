# Native Linux update transport

This crate provides bounded fixed-origin HTTPS downloads, version-bound Minisign
verification, opaque one-use grants and a GUI-only PackageKit 1 transaction.
The Tauri adapter in `src-tauri/src/updates.rs` additionally uses the official
`tauri-plugin-updater` 2.14.1 verifier with mandatory signed-version restoration.
It never invokes that plugin's password/terminal-fallback installer.

The channel is disabled unless a future owner-authorized build supplies
`PN_UPDATE_PUBLIC_KEY`. No production signing key or public feed is configured.
Tests contain public keys/signatures for synthetic non-installer bytes, generated
with the repository's Tauri CLI 2.12.5. Their temporary private keys were discarded;
they are not production trust roots or an updater activation mechanism.

## Bounded local inspection

The private tool enum retains the three existing absolute executables, argument
shapes and cleared environment with only `PATH=/usr/bin:/bin`:

- `/usr/bin/dpkg-deb`: `--field`, the internally staged package path, `Package`,
  `Version`, `Architecture`.
- `/usr/bin/dpkg-query`: `--show`, the single
  `--showformat=${Status}\n${Version}\n${Architecture}\n` argument (containing
  actual newline characters), `programmable-notes`.
- `/usr/bin/dpkg`: `--compare-versions`, validated candidate version, `gt`,
  validated installed version.

Each invocation has a ten-second execution budget and at most 4 KiB captured
stdout. Stdin is null and stderr is discarded. Nonblocking reads prevent a child
or helper holding stdout open from controlling the wait. Cleanup signals the
owned process group before reaping its leader, including on overflow, deadline,
error, cancellation or unwind, and after normal leader exit. Tests observe
ordinary fixture descendants terminate; the runner reaps only its direct child.
Escaping the group and uninterruptible kernel I/O are outside this guarantee: it
is neither hard OS containment nor a hard real-time deadline including cleanup.

A failed installed-version query after privileged dispatch remains Unconfirmed
and retains exact staged bytes. The existing shared product keeps editing
excluded after unconfirmed or rejected dispatched calls; a bounded failure is not
cancellation or permission to resume editing. No new input or installer authority
is exposed. The only dependency addition is a direct Linux dependency on the
already-locked `libc` 0.2.191; no dependency version or Tokio feature changed.

The scoped validation passed 28 tests (19 unit and nine policy), zero skips,
strict all-target Clippy with `-D warnings`, and Rust formatting. It uses owned
unprivileged child/group fixtures, a private mock DBus session, public signature
fixtures and existing read-only `dpkg --compare-versions` policy checks. It does
not contact the system bus, install a package, activate a feed/key or execute an
installed-update journey. The baseline stalled-child failure and intermediate
immediate-signal-observation failures remain retained; the final descendant
oracle rejects leader-only cleanup before its ten-second natural fixture exit.

Run `cargo test --manifest-path native-updates/Cargo.toml --locked`.
These tests prove policy/signature/grant behavior, not real PackageKit/Polkit GUI
installation, native sandbox enforcement, full package rollback or power-loss
safety. Real desktop acceptance of the exact Debian package remains required.

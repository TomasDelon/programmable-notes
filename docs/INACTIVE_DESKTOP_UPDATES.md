# Inactive shared desktop updates

This implements UPDATE-01's shared Settings integration while leaving A13's real
configured distribution and installed-upgrade acceptance pending. The native
configuration still has an empty signing public key. No key, feed, package release
or distribution service is provisioned by this work.

The native bootstrap captures the existing updater ports for the shared
NativeProduct application. ProductRoot's current Settings shows a controlled
Updates section; it does not restore the historical native shell. Opening the
application or Settings performs no update request. An explicit check asks the
native service for status; the existing no-key native branch returns disabled
before network access. The UI receives status and versions, never the opaque
installation ticket. Update arguments contain no document source or paths.

Installation uses the existing document-session reservation and close guard.
Pending input, composition, unapplied Preview changes, non-durable autosave,
Recovery work, external-observation uncertainty and competing operations prevent
admission. Clean editor detachment is followed synchronously by a reservation of
captured document identities. Preparation drains existing work and checks the
reservation again before native installation. It waits for the captured inventory
transport under that reservation; logical observation cancellation alone does not
establish native completion. A rejected captured read refuses preparation before
installation dispatch and permits a safe return to editing. A stale presentation owner or a
failed native window must not authorize a later privileged dispatch.

The reservation blocks source publication and document operations independently
of React's read-only presentation. Only a verified cancellation restores editing.
Installed, unconfirmed, malformed or lost post-dispatch replies retain exclusion
and consume the offer. A later guarded window close uses the same reservation;
cancelling that close must not reopen update-held documents. The native service
retains responsibility for signed version/artifact checks, PackageKit OS
authorization, cancellation and installation exclusion. No password passes through
the editor or chat.

## Bounded read-only package tools

Native package inspection now uses a private fixed tool enum for the same
`/usr/bin/dpkg-deb`, `/usr/bin/dpkg-query` and `/usr/bin/dpkg` executables, existing
arguments and cleared environment with only `PATH=/usr/bin:/bin`. No executable,
command or package path comes from document code. Each tool has a ten-second
execution budget and 4 KiB stdout cap. The package metadata reader receives an
anonymous snapshot on stdin. The other tools have null stdin, and all discard stderr.
Nonblocking output observation and owned-group cleanup prevent ordinary helper
descendants from keeping the inspection open indefinitely. Group termination is
requested before the leader is reaped. Ordinary fixture descendant termination is
observed in tests; only the direct leader is reaped by the runner. Group escape
and uninterruptible kernel I/O are not hard containment or a hard real-time
deadline guarantee.

Failure of the installed-version query after privileged dispatch stays
Unconfirmed and retains staged bytes. Existing editing exclusion remains in place;
an already-dispatched RPC rejection also remains unconfirmed. These failures do
not become cancellation or automatically restore editing. The direct Linux
`libc` 0.2.191 dependency was already locked; no dependency versions or Tokio
features changed.

The earlier bounded-tool validation passed 28 tests with zero skips (19 unit and nine policy),
strict all-target Clippy with `-D warnings`, and Rust formatting. This covers owned
unprivileged process fixtures, a private mock DBus session and read-only Debian
version comparisons. It does not exercise the system bus, real PackageKit/Polkit
installation, a configured feed or an installed upgrade. Updates remain inactive;
these controls do not satisfy A13.

The 30 November suite passed 30 tests. Two cases built scriptless temporary Debian packages and exercised the production metadata checks, version ordering, architecture and package identity. At that checkpoint the interrupted transaction had no durable attempt record. The restart protocol below supersedes this limitation.

## Free infrastructure options

Checked against official provider documentation on 29 November 2026; no service
was created or changed.

- Cloudflare Pages static files fit the existing fixed-origin policy. Static asset
  requests are free and unlimited when they do not invoke Functions, and each
  asset is limited to 25 MiB. The retained inventory candidate is 12,547,278 bytes;
  future artifacts must still satisfy the native 25 MiB bound. Keep metadata and
  the signed Debian artifact under the existing admitted origin/path without
  Functions, redirects or R2. This is a possible future configuration, not an
  activated channel. [Static pricing](https://developers.cloudflare.com/pages/functions/pricing/),
  [asset limits](https://developers.cloudflare.com/pages/platform/limits/).
- GitHub Releases can retain downloadable release assets; GitHub documents a
  per-file limit below 2 GiB and no total release-size or bandwidth limit. They
  are a future distribution alternative, not accepted updater URLs today: the
  native policy admits only its fixed Pages origin and refuses redirects.
  Changing that policy and publishing any release require separate authorization
  and verification. [Release storage limits](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases#storage-and-bandwidth-quotas).

## Remaining owner decisions and acceptance

Before activation, the owner must choose the distribution channel, signing-key
custodian and signing environment, encrypted backup/recovery ownership, and a
public-key replacement process. Private signing material must remain outside
repository, artifacts, note vaults and evidence payloads. A test fixture key is
never a production trust root. No private key is requested or generated here.

The concrete activation packet must identify the trusted public key, fixed feed
and package origins, signed version binding, exact inspected package and notices,
and how key replacement reaches an already installed build. It must be reviewed
before making any configuration change. Real configured upgrade, tamper,
downgrade, OS-authorization cancellation, uncertain completion and clean reopen
journeys remain separate required acceptance. Unit/browser fake transports and
headless native policy tests cannot establish those installed outcomes.

Historical backend rationale remains in [ADR023](decisions/ADR-023-linux-local-folders-and-updates.md).
The current shared product and owner contract govern presentation and automatic
writing; the historical manual-Save/Split shell is not the integration target.

## Interrupted installation and package handoff

The native installer records one private, bounded intent and package under the
application data directory before dispatch. A later Settings check can inspect
it without feed or key access. It checks the expected Debian identity and
ordering, the staged digest, the original system bus and PackageKit daemon
owner, transaction ID, UID and install-files role. It observes an active
transaction or queries up to 64 recent transactions within a five-second
observation window. A confirmed result must also agree with the installed
package and running application versions before cleanup. Missing history,
changed daemon identity, an ambiguous result or inconsistent bytes retain the
stage and exclude another installation. The user can check again and continue
working in open notes.

PackageKit's InstallFiles interface accepts filesystem paths. The local
metadata reader uses an inherited file descriptor containing the verified bytes.
The privileged installer still needs a handoff that binds those same bytes
through asynchronous dispatch and process death. The application explicitly
disables install offers and privileged dispatch until that handoff is proven,
including in a build supplied with a public key. Private-bus fixtures, synthetic
Debian archives and disposable process-exit tests cover the local mechanics.
Installed upgrade and cancellation remain A13 acceptance work.

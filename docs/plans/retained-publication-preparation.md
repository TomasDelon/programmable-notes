# Retained publication preparation — inactive library boundary

Requirements: DATA-01, EDIT-01; A04, A05 and A07; approved Phase4. This is an
engineering preparation step, not approval or activation of a publisher.

Outcome: exact base/local inputs and a bounded versioned intent can be retained
before any future publication attempt. Interrupted preparation remains identifiable
as unconfirmed evidence, without changing the original document or its revision.

Invariants: preserve source bytes, existing Recovery records and all incomplete
artifacts. No original-file read/write, exchange, rollback, deletion, resolution,
replay, IPC registration or application activation belongs to this packet.

Witness: native filesystem tests retain BOM/mixed-EOL/Unicode fixtures, refuse
capacity and identity violations before staging, and interrupt actual preparation
steps. Restart inspection must never turn partial files or mere existence into a
Saved acknowledgement or authority to replay an operation.

Done: focused RED-to-GREEN controls, independent source review, native library
formatting/tests/Clippy, repository checks and separately observed delivery. These
are backend preparation results, not installed editor, power-loss, safe-publication
or runtime-security acceptance.

## Boundary and authority

The store receives an already authorized, private owned directory descriptor.
It must not obtain authority from a persisted path, operation identity or file
stamp. An observed target-parent descriptor and its expected identity bind an
intent; no target filename is opened. Only a supported single-component source
name is retained, without an absolute path, grant or reusable disk token.
Reauthorization and live source/session/disk checks remain later obligations.
The supplied original stamp and base text are obligations, not observations that
the current on-disk original still matches them.

The journal reuses the existing Recovery source-identity representation. It does
not replace or duplicate immutable base/local/external Recovery sets. No external
version is invented before the actual displaced entry is known. Base/local raw
copies are preparation artifacts with a different role from a mutable retained
live inode or an immutable historical Recovery record.

The intent also records observed device/inode identities for the journal,
operation directory and its three files. A different-inode replacement or moved
operation cannot silently inherit the preparation binding merely by preserving
its bytes. These observations do not resist a hostile owner or guarantee detection
of inode reuse. A checksum detects inconsistent/corrupt records; it is not an
authentication mechanism.

Known operation directories and fixed filenames use descriptor-relative,
exclusive, no-follow operations. App writers serialize through the supplied
private directory's independently opened private zero-byte `.lock` file, including
when callers supply cloned directory descriptors. Constructor lock initialization
is separate from operation preparation. Unknown entries, corruption, partial records and replaced
identities remain retained and block new preparation. Dropping a handle closes
owned descriptors; it does not remove artifacts. Existing operation identities
cannot be reused to overwrite or silently repair a preparation.

## Bounds and acknowledgement

Reserve the complete encoded preparation's app-created bytes and operation slots
before creating its operation directory or files. Bound directory scanning,
individual record reads and aggregate retained inspection output. File,
operation-directory and journal-directory syncs plus exact readback precede any
prepared handle. Restart inspection remains unconfirmed; it neither proves a
previous acknowledgement nor authorizes an original write. Creation/durability of
the supplied journal directory and its ancestors is the caller's prerequisite.

For each supplied store, the first subset permits at most 64 operations and 8 MiB of encoded app-created
files. Each input source remains bounded by the existing 500,000-byte policy.
Reserve 4,096 bytes for an intent before its created inode identities are known,
plus exact base/local byte counts. This conservative reservation can refuse an
operation whose eventual smaller encoding might otherwise fit. Partial or unknown
preparations block new ones; there is no automatic completion, eviction or retry.
Future activation must own aggregate policy across stores; these limits are not
a global application-storage guarantee.

Logical app-created-byte and slot limits are not an OS disk-space reservation.
They cannot hard-bound a future displaced inode: an external writer can replace
it with an oversized entry or grow it later. No live external inode is introduced
or finalized by this packet. A hash or successful lease cannot justify retiring
such an obligation. The controlled owner O_PATH observation remains limited to a
named-file, single-process property; it proves no post-unlink behavior.

## Publication remains gated

The existing original-file final-check/rename and late writable-FD races remain
unfixed. A complete protocol still needs durable publication intent/outcome,
unknown syscall and directory-sync outcomes, later external winners, live-inode
lifetime/storage policy, explicit conflict resolution and installed validation.
Normal writing must not become a workflow that requires manual Recovery for each
ordinary autosave. Mandatory cooperation, excluding ordinary external editors or
discarding unresolved versions would require an owner decision; none is assumed.

## Native validation checkpoint

The initial compiled stub produced 11 behavior REDs and one blanket-rejection
pass. Implemented focused coverage now passes 20 library tests / 15 integration
tests. A review control first observed a real directory creation followed by
injected EIO returning the wrong outcome; it now reports Incomplete and retains
the directory. Correctly checksummed invalid-intent tests separately exercise
semantic validation. Active-lock replacement and mutation after reading held
base/local copies cannot produce a prepared/verified acknowledgement.

The complete native-document suite passes 176 tests / seven existing declared
ignores. All 19 new preparation controls run. Strict Clippy passes for the library
and changed preparation integration target; native formatting passes. The broader
all-target Clippy attempt is retained as failed: two observed unchanged
non-octal permission literals in tests/vault_open.rs block it. No suppression or
unrelated source correction was used to make this packet appear green.

Four private controls cover 13 injected logical interruption edges, the reported
mkdir error, aggregate oversized inspection and four copy-readback mutations.
These run around real filesystem operations and retain synthetic artifacts, but
are neither actual process termination nor power-loss/failing-kernel-fsync proof.
Final repository checks passed formatting/lint/strict TypeScript, 1,455 units /
114 files, 451 tooling / zero skips, 182 matching Chromium, nine Pages / four
local D1 and the separate 13-case injected-port product witness. All 2,203 captured
inputs stayed unchanged through both commands; only four formatted result Markdown
files and the ignored ledger changed afterward. That browser product witness uses
memory CAS, synthetic OS acknowledgements and DOM composition; it does not prove
native filesystem, actual OS close or physical IME. Delivery and all
publisher/installed gates are separate. No native package was rebuilt or installed
locally for this inactive library packet.

The first repository check stopped during formatter traversal of a retained
maximum-path fixture inside the already ignored cache. Formatter scripts now
exclude that tree before glob traversal as well as through the existing ignore
policy. A real unformatted source control still fails the formatter, while the
same check passes with the deep cache intact. The control was moved into ignored
evidence afterward; no native test fixtures were deleted or relocated. Dependency pins and
the lockfile are unchanged.

# Linux acceptance status

1 December 2026. This record follows the gates in [Product acceptance](../../PRODUCT_ACCEPTANCE.md). The witnesses below come from several identified packages and test configurations. Full acceptance still needs one installed candidate covering the complete workflow.

## Editor gates

| Gate | Observed result                                                                                                                                                                                                                                                                                                             | Remaining verification                                                                                                                                                          |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A01  | Ordinary Linux startup reached the shared ProductRoot and the real vault picker. Independent review covered the actual entry and editor authority. [Installed editor and conflict evidence](../2026-11-30-conflict-copy/README.md)                                                                                          | Confirm the final installed candidate reaches the same entry.                                                                                                                   |
| A02  | Scoped WebKitGTK work covered two modes, pointer and keyboard navigation, focus and French XKB composition. [Editing and movement evidence](../2026-12-01-native-reference-review/README.md)                                                                                                                                | Physical touch is deferred by the owner. Native IME coverage beyond the exercised setup remains open.                                                                           |
| A03  | Physical typing saved a real file without a Save action. Fresh authorization and reopen recovered exact bytes. Invalid TeX and incomplete dollars remained editable. [Conflict and recovery](../2026-12-01-use-disk-version/README.md) · [Math](../2026-11-30-dollar-demotion/README.md)                                    | Repeat against the final installed candidate with the mixed MDX fixture.                                                                                                        |
| A04  | Shared controller tests cover ordered saves and retained edits. Native error and interruption cases cover permission, full storage, sync and crash behavior. [Native check for 9e3dc04](https://github.com/TomasDelon/programmable-notes/actions/runs/46634278461)                                                          | A change by an ordinary writer after the final revision check can still race replacement.                                                                                       |
| A05  | An independent writer changed the actual note. Review retained both versions. Copy and Use disk version preserved the disk original, and the exact local draft remained available after restart. [Conflict journey](../2026-12-01-use-disk-version/README.md)                                                               | Safe original replacement, Keep My Version and automatic merge remain open.                                                                                                     |
| A06  | Real note/folder creation, inventory and note relocation have scoped witnesses. Reference review displays exact proposed edits. Native folder move and note Trash have backend evidence. [Folders](../2026-11-29-local-folders/README.md) · [Reference review](../2026-12-01-native-reference-review/README.md)             | Folder operations and Trash need terminal acknowledgement, stale-grant retirement and desktop integration. Automatic reference publication needs the safe replacement protocol. |
| A07  | Source and Preview journeys covered lossless history, opaque JSX, mixed endings and exact restart. [Installed editor](../2026-11-30-conflict-copy/README.md) · [Conflict and recovery](../2026-12-01-use-disk-version/README.md)                                                                                            | Repeat the combined journey on the final installed candidate.                                                                                                                   |
| A08  | Actual caret input covered visible red invalid TeX, correction, stable unfinished dollars, typing after formulas and exact Undo and Redo. [Math evidence](../2026-11-30-dollar-demotion/README.md)                                                                                                                          | Repeat the integrated journey on the final installed candidate.                                                                                                                 |
| A09  | An optional local build ran user-authored components, hooks and local imports in a native inline surface inside the editor window. [Authored React evidence](../2026-12-01-local-inline-authoring/README.md)                                                                                                                | The ordinary package still disables this runtime pending containment and installed acceptance.                                                                                  |
| A10  | The optional inline build exercised ordinary React interaction and selected permission refusals. Tests distinguished runtime state from accepted source. [Authored React evidence](../2026-12-01-local-inline-authoring/README.md)                                                                                          | Complete UI and negative tests of the selected production configuration.                                                                                                        |
| A11  | Scoped permission, CPU, Stop and descendant cleanup witnesses ran. Both memory attempts reached the configured service limit and preserved editor autosave. The final navigation observation failed in both. [Containment scope and failures](../2026-12-01-local-inline-authoring/README.md)                               | Complete post-pressure recovery in the required configuration. Further deliberate memory exhaustion on the owner's desktop is deferred.                                         |
| A12  | Installed Mathematics settings and the optional React settings journey retained unrelated source and history. Disabling the optional React capability collected its native preview service. [Math settings](../2026-11-30-conflict-copy/README.md) · [Authored React scope](../2026-12-01-local-inline-authoring/README.md) | Repeat with the approved runtime in the final installed candidate.                                                                                                              |

## Trash claim retirement

A local multiprocess probe restored the same note to its original path with
unchanged bytes and inode. It modelled the older write path with a pre-Trash
grant or pending Save As in a separate process. One retained native claim
blocked writes to the restored note while a disjoint native save remained durable.
When the synthetic probe parked that last claim outside the catalog, both
pre-Trash authorities could write again. Terminal release needs durable stale-grant
retirement. A06 remains open.

The next native test retained the old Store grant and a pending Save As while
a separate process placed the note in Trash. An explicitly reauthorized vault
restored it at the original name and recorded a durable review receipt. Both
old writes remained refused, and an unrelated save succeeded. A later write
through the original open descriptor created a new current observation while
the historical review remained readable. A substituted file, copied receipt,
replacement parent and unrelated vault were refused.

A later native test filled the move catalog with the original Trash hold and
63 ordinary move records. The same original path and parent restored without
adding another catalog entry. An alternate path and a replacement parent
at the same path were refused before dispatch at that capacity. The 63 ordinary
records remained readable. Pre-existing save grants and pending Save As writes
stayed blocked.

Separate processes exited before and after the restore rename. Both the
original-path record and the dedicated alternate claim protected a vacant
destination from a previously selected Save As. Inspection recovered the actual
placement from fresh vault authority. Explicit resume reread and synced the
record before moving. A refused sync, stale review or independent occupant
left the note parked. No restart replayed an operation automatically.

A native write proof separately observes the current file at the reviewed
destination. A new editor must accept its exact bytes and current revision.
It saved twice while preserving BOM, CRLF and file mode. Ordinary grants issued
before Trash remained refused. Of two cooperating editors with the same revision,
one saved and the other received a conflict. An equal-byte independent replacement
invalidated the live editor and required a fresh explicit observation and
selection. A detached destination parent, extra hard link and independent held
claim were refused. The proof stays in the library while desktop lifecycle,
automatic renewal and retirement of older holds remain open.

The required CI jobs passed for `e932ce9` after the native job retried a
scratch-directory collision in an existing test fixture. The fixture now
creates a private directory with a random identity, so parallel tests can
start in the same clock tick. All 13 reconciliation tests passed with 16
test threads. [Required CI jobs](https://github.com/TomasDelon/programmable-notes/actions/runs/46725531559)

New native review receipts also record a digest of the kernel boot in which
the placement was reviewed. A fresh process in the same boot verified that
digest. Earlier canonical receipts remained readable with unknown origin. A
synthetic different origin exercised the comparison while the claims stayed
in place. A genuine
later boot and terminal retirement remain unverified. The read-only comparison
leaves the claims in place. Earlier library versions refuse the extra field
in newly written receipts, while their ordinary write protections still apply.

## User-local attachment package

The optimized editor `e0553a41…` passed the real Linux chooser, file autosave
with exact Undo and Redo, image Preview, PDF download and attachment restart
journey. The same executable passed vault resume, Preview deletion with
continued autosave, Recents, refusal of a replacement vault and close with
durable retained text. The user-local desktop entry separately opened and
closed that executable with automation disabled. These journeys cover the
named scopes in A02, A03, A06 and A07. Full production acceptance remains
open. [Linux editor package evidence](../2026-12-01-editor-reliability/README.md)

The same package retained exact Undo and Redo when Mathematics was toggled
and restored the preference and note after restart. Its update check reported
the unconfigured signed channel.

The installed `9846c360…` package repeated saved-text deletion and exact
history, kept literal spaces in Source, and painted the same shorter cursor
in prose and math. [Editor reliability evidence](../2026-12-01-editor-reliability/README.md)

## Idle restart and navigation

The optional authored-inline executable `5acff41e4372d0a2882c219d2ddad72ca9ce133851b52cc3cf37940ac649fabc`
and helper `282b9f7ab95574d3f7ed9a5d53ab1db354ac8d55e264b32faf9c0455f5b25664`
ran a controlled counter with no pressure workload. The editor autosaved during
the first service. The trusted systemd result was `timeout` after the observed
59.89 seconds. Peak sampled service memory was 64,745,472 bytes and the sampled
OOM counters stayed zero. The test accounted for eight process identities.
Rebuild produced a new counter that responded to a physical click. The sidebar
switched to another file while the rebuilt service was running and collected
that service and its observed processes. A physical edit to the second note
autosaved exact bytes before normal close. The earlier post-OOM navigation
attempts remain failed and A11 remains open.

## Distribution

A13 is separate from the editor gates. Settings reported an unconfigured signed channel, and subsequent ordinary editing worked. Synthetic updater checks covered tampering, downgrade, cancellation and interruption. A real update still needs an authorized signing feed and key, immutable privileged handoff and an installed upgrade witness. [Source-bound settings evidence](../2026-12-01-native-reference-review/README.md)

A separate ordinary-user APT fixture used a synthetic archive key and an
isolated localhost repository. APT accepted the signed index, downloaded the
exact package bytes, kept a higher installed-version candidate and rejected
changed bytes under the same signed index. Download-only execution left the
synthetic installed database unchanged. This covers archive authentication
as a possible installer transport. Production still requires the installed
PackageKit backend to select the authorized archive and exact release, along
with an approved trust configuration and key custody. [Debian archive authentication](https://manpages.debian.org/trixie/apt/apt-secure.8.en.html) · [PackageKit transaction interface](https://packagekit.freedesktop.org/doc/dbus-org.freedesktop.packagekit1.Transaction.html)

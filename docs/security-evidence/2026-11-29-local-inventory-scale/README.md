# Local GTK chooser lifetime and full inventory

This is scoped Linux editing evidence, not complete product or React containment
acceptance. Raw profiles, logs, fixtures and source manifests remain private and
ignored. Earlier failed observations remain retained.

## Candidate identity

The production package is based on `0b8e6a0` plus this checkpoint's source changes.
Its private build manifest records 509 source/build inputs, unchanged through the
successful package build. Later observer edits are unbundled and separately hashed
in their runtime manifests. The pinned rfd 0.17.2 fork releases the chooser's owned
reference after destruction; dependency versions and native authority are unchanged.
Both upstream legal texts are preserved and included in the notice inventory.

- DEB SHA-256: `41c31be1818d0dba77e10cb917e3cd86eb7d195723a719df6ea6099761d8beb0`.
- Installed ELF SHA-256: `d1a8b530d384d73338ab96a38102e4cda058b3efbf5299a5ec3eeef72ee08756`.
- Package inspection passed. Maintainer scripts and the AppArmor profile match the
  preceding package; changed control metadata is installed size and checksums.
- The first installer stopped before unpacking because its child PATH omitted
  standard sbin helpers. The old executable was verified unchanged. A separately
  reviewed installer version changed only that PATH and installed the candidate.

## Root cause and regression

The original 4,096-entry application witness failed at its existing deadline. A
90-entry, two-page diagnostic passed, while an unchanged full-size diagnostic
failed. These diagnostic outcomes do not satisfy the full-size acceptance gate.

A bounded three-second profile of the identity-checked synthetic editor captured
144 samples with none lost, all on the main UI thread: 124 in GLib, ten in GObject,
six in GTK and four in libc. Unicode processing and tree-model comparison work
dominated, rather than a Rust inventory worker. No process was stopped or signalled
by the profiler, and no global policy was changed.

GTK native destruction runs disposal without releasing the caller's reference.
GTK3 releases its fallback chooser during finalization. The pinned dependency
destroyed the native object without releasing that reference, leaving the hidden
chooser model processing subsequent directory changes. See the preserved
[fork description](../../../src-tauri/vendor/rfd/PROGRAMMABLE_NOTES_PATCH.md).

Two fresh standalone GTK processes compared destroy-only with destroy plus release.
Both created exactly 4,096 entries. Destroy-only retained the internal chooser and
recorded eight event-loop heartbeats, with a maximum observed gap of 1,480 ms.
Releasing the reference disposed that chooser and recorded 748 heartbeats, with
an 11 ms maximum gap during the requested eight-second observation. These are
local observations, not performance guarantees or application acceptance.

The standalone probe's first classifier incorrectly treated native weak
notification as finalization, so that probe returned failure. Its source and raw
results are retained. Native weak notification can occur during disposal; a later
interpretation-only classifier uses the observed internal chooser notification.
No new runtime observation is attributed to that classifier.

Two actual dependency regressions exercise accepted and cancelled async callbacks
on the GTK owner thread. With upstream Drop, both fail because the internal chooser
remains alive. With the reference release and identical test bytes, both pass:
the internal chooser is released once, accepted paths remain owned and cancellation
returns no path. Tests use a fresh Xvfb and private HOME/XDG; they do not establish
OS authorization or application containment.

## Installed full-size journey

Receipt `/tmp/pn-local-collected-y2i8pP` passed 16 checkpoints on the exact installed
candidate. A real OS chooser authorized the synthetic vault. The existing public
navigation then observed all 4,096 unique expected entries while preserving Source
DOM, focus, title, bytes and history. All 4,094 generated mode-000 files were retained
outside the vault; the original two-entry membership recovered automatically.
The helper's writer peak remained four descriptors and two no-save-echo checks
passed. Payload reads and native grant counts were not observed.

The same journey passed direct/rename external updates, background history,
unreadable-subtree refusal/recovery, whole-directory symlink refusal/recovery and
fresh-process OS reauthorization with exact reopen. All 56 retained default
Recovery entries were preserved. Application and infrastructure cleanup completed
without force or residual processes.

## Installed cancellation, editor and Recovery

Receipt `/tmp/pn-local-collected-sIU0xZ` passed 16 checkpoints: initial real OS
chooser cancellation, empty public state and unchanged fixture bytes, followed by
successful reselection and the existing editor/context journey. Source/Preview
were readable and keyboard usable at 800x600; exact BOM/mixed-ending/JSX autosave,
history, close/reopen and all nine persisted-context controls passed. The eight
initial-cancellation flags describe public UI and bytes, not native grant counts.
This does not test cancelling a replacement of an already-open vault.

The candidate's first Recovery journey remains failed after four successful
checkpoints: genuine save failure, retained text/original bytes, a valid snapshot
and identity-checked interruption. Restart discovery timed out; the original and
all 56 default Recovery entries were preserved. Application cleanup required force;
infrastructure cleanup did not. The observer treated translated-offscreen buttons
with layout rectangles as visible. A focused regression reproduces that defective
predicate; the correction opens navigation from its public expanded state before
the same Recovery action and enabled-version wait. Timeouts are unchanged.

With that observer correction, receipt `/tmp/pn-local-collected-LdHcq9` passed all
ten current-candidate Recovery checkpoints: save failure and snapshot retention
before interruption; fresh read-only discovery/cancellation; invalid-sibling
feedback; exclusive-create collision refusal; exact private new-copy restoration;
keyboard undo/redo/autosave; normal close and fresh-process OS reauthorization with
exact reopen. Intentional interruption is recorded separately from cleanup.

Both passing editor and Recovery journeys preserved all 56 default entries and
retained ten valid records in eleven private target entries. Application and
infrastructure cleanup were unforced, with no residual processes. The failed
Recovery attempt remains separate; the older image's pass was not reused.

## Remaining validation

Final local `npm run check` passed: formatting, lint, strict TypeScript, 1,320 unit
tests across 109 files, 393 tooling controls without skips, 176 matching-browser
cases, nine Pages cases and four local storage cases. The separate product browser
witness passed 13 cases. All 2,143 captured repository inputs stayed unchanged
through both commands; subsequent changes are result documentation only, checked
separately for formatting.

The 13-case witness uses injected OS ports and revision-CAS memory storage. It is
controller/browser evidence, not native filesystem, native runtime, actual OS close
or physical IME evidence. The installed journeys above provide their separate
native editing scope. The earlier browser timing failure remains separately
retained and unexplained; this clean run does not establish reliability.

Independent final review found no material issue. New-head CI and public-readiness
boundaries remain separate from these local outcomes.
General native React remains disabled. Concurrent original-file publication,
new Recovery-set injection, deep installed inventories and complete product/security
acceptance remain separate gates. PR #9 remains a draft.

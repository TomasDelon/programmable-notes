# Project state

Updated 1 December 2026. Continue the approved Linux finish plan on
`fix/preview-markdown-input`, draft PR #9. Preserve notes, Recovery, backups and
failed evidence. No merge, release, sudo or VM. Mobile and touch are deferred.
Continue in English. Avoid additional memory exhaustion tests on the owner's
machine after the desktop reported the test service's OOM.

## Current work

The Linux candidate restores the same explicitly selected vault and last note
after a normal restart. A replacement directory at the original path was
refused. Preview now accepts deletion of previously saved text on the first,
middle and final soft lines and continues saving. The final-character journey
preserved exact Undo and Redo.
The installed editor also handles saved paragraphs that combine a physical soft
break with invisible source whitespace and an explicit `&#10;` break. The
previous package reproduced the recovery warning after deleting the final
letter in that case. The corrected package preserved the surrounding bytes,
accepted further typing, and verified Undo and Redo. Normal spaces typed in
ordinary prose remain literal in Source, including a single space at the end of
a top-level paragraph.
The sidebar uses the web tabs, search and section styles with collapsible
Documents and Connections. The installed user-local build passed packaged
Linux verification for persistent Recents in visit order, removing a selected note's shortcut across restart,
exact Preview deletion and closing with a retained attempt. Native source-file
import was verified in the installed build with a related MDX and TSX pair,
cancellation, collision and restart. The newest user-local build also imports
a source folder, preserving its name, exact source and nested paths. Cancel,
unsupported files and occupied folder names left the vault intact. The imported
note reopened after restart. Deferred editor focus no longer closes the
sidebar twice, and the newly imported note takes focus. Tab and Enter passed
sidebar navigation and transferred focus to Source. Trusted French X11 input verified both the
navigation shortcut and ordinary AltGr backslash. The current user-local
package adds images and PDFs through the native picker. It verified exact
original storage, one undoable source change, image Preview, PDF download,
restoring an unavailable attachment from its original, and restart on an
actual Linux desktop. Linux production acceptance remains open. See
the [editor reliability plan](docs/superpowers/plans/2026-12-01-linux-editor-reliability.md)
and [Linux package evidence](docs/security-evidence/2026-12-01-editor-reliability/README.md).

An OS close request now keeps an exact Preview recovery draft before clean
editor detachment. A failed recovery retains the pending text and prevents the
close permit. Linux Alt+F4 with a draft pending closed normally, preserving the
exact BOM and CRLF in Recovery and leaving the original note unchanged. The
correction passed 234 focused tests, lint, types and package inspection.

Preview deletion now preserves a newly exposed leading space at prose and
emphasis boundaries. The previous installed build reproduced the recovery
notice when deleting the first word of bold and italic text. The corrected
package passed actual Linux Backspace, continued typing and exact autosave in
bold, italic, ordinary prose, a quote and a list. Focused tests, lint, types and
package inspection passed. This correction was tested and installed locally.

The Linux details panel and command palette can export the accepted note as a
new Markdown or MDX file. The native picker chooses the destination folder;
existing files are preserved. The exact extracted Debian package passed
cancellation, an occupied name, byte-for-byte export and subsequent Undo and
Redo through ordinary autosave. See the [source export evidence](docs/security-evidence/2026-12-01-source-export/README.md).

Conflict inspection now has **Use disk version**. A confirmed pre-publication
save refusal can adopt the exact reviewed disk bytes after durably retaining
local text and checking the displayed disk revision. Dismissal cancels pending
adoption. The extracted Debian candidate passed physical writing, an
independent writer, zero note changes during adoption, restored editor focus,
subsequent autosave and exact draft recovery after restart. See the
[use-disk evidence](docs/security-evidence/2026-12-01-use-disk-version/README.md).
Keep My Version and automatic merge still require safe concurrent replacement.
The copy journal now releases its lock when the owning journal closes. A
descriptor-retention regression reproduced the prior CI refusal. The rebuilt
package passed Save my version as a copy, Use disk version, continued autosave
and restart recovery in one Linux journey.

Folder rename is in development under DATA-02/A06. Native tests exercise a real
case-only rename, collisions, exact bytes and permissions, late external writes,
pre-opened descendant grants, and inspection under fresh vault authority after
process exit. An active claim now retains the identity of an observed destination
after a second rename. Damaged observations remain inspectable and block
publication. The native Store and shared session controller rebind an entire
verified group or leave every binding held. An unobserved substituted tree can
still leave both names before inspection. Durable acknowledgement must reject
stale grants and pending Save As selections across processes. The app has no
folder move command yet. The active handoff is in
`.superpowers/sdd/folder-relocation/progress.md`.

The note Trash backend moves and restores the original inode through private,
typed vault slots. Tests cover late external writes, a process exit before
acknowledgement, a missing parent, collision refusal, and explicit alternate
restore. Read-only discovery reports incomplete slots and exact restore
destinations. The backend now observes a restored note by its exact inode and
parent, records the reviewed observation atomically and rereads that receipt
after later edits. The original path and parent can be restored at catalog
capacity using the original hold. Alternate locations still require a separate
hold. Explicit resume after process exit verifies the parked bytes, destination
and durable record before moving. A dedicated native proof opens an explicitly
reviewed current file and saves while old Store and Save As grants stay fenced.
The installed app has no Trash command. Automatic reopen after a restored
file changes inode, safe legacy hold retirement and desktop acceptance remain
open.
See `.superpowers/sdd/note-trash/progress.md`.

The file move dialog can review captured links and imports using accepted open
source and verified reads of unopened files. Changing the destination or current
note retires the review. The preview is read-only and the move still requires
explicit acknowledgement. The exact extracted Debian image passed review,
move, continued autosave, undo/redo and normal restart on local WebKitGTK.
Automatic reference rewrites need safe replacement and a durable per-file
journal. Commit `f171950` passed both required checks in CI run `46606562810`.
See the [reference review evidence](docs/security-evidence/2026-12-01-native-reference-review/README.md).

The same package passed French XKB composition, exact undo/redo and autosave
in Source and Preview on the private X11 harness. The actual Settings check
confirmed the signed channel is disabled and left editing usable. The synthetic
native updater suite passed 38 tests. A13 still needs an authorized feed and key,
verified privileged package handoff, and an actual installed upgrade.

The GitHub native check for `289fa6a` exposed a journal lock that could survive
briefly in a concurrent forked descriptor after its owning Store dropped.
A deterministic duplicate-descriptor test reproduced the failure. Explicit
owner-drop unlock passed the native job in CI run `46622764475`, and both
required jobs passed at `eed5275`.

The optional authored-inline Linux build uses the existing editor and one
resource-limited service per document. A real single counter passed physical
input, prose autosave, exact Undo and explicit Stop. The later digest-verified
build passed two independent counters sharing one service, local and transitive
imports in a vault larger than the compiler graph budget, same-size closed module
replacement, preserved state across ordinary writing and cleanup on note switch.
The latter build also passed editor autosave under sustained preview CPU pressure
and Stop with eight tracked processes reaped or dead. A WebKit process had
NoNewPrivileges and seccomp enabled. Default builds still disable this runtime.

Both memory workload attempts produced trusted same-unit OOM results, preserved
editor autosave and displayed a fresh counter on Rebuild. Both journeys failed
their final navigation observation. The desktop reported the first OOM. The
owner's instruction to avoid memory shortage takes precedence over repeating
those cases. Idle tests at about 62 MiB confirmed the 60-second lifetime,
descendant cleanup and physical interaction after Rebuild. Switching notes
through the sidebar collected the rebuilt service, and the next note autosaved.
All disposable inline services and test windows are closed. Details and
artifact hashes are in `.superpowers/sdd/local-inline-authoring/progress.md`.

Native focus, partial resize and selected permission refusals also passed.
A separate Settings journey on the optional build showed the component source
next to the same live counter, kept Undo and Redo, collected the preview on
disable and restored both preferences on restart. The sampled service peak was
about 63 MiB. The ordinary package also passed mouse mode selection, sidebar
hover and Settings from Preview.
Commit `54e909c` and CI run `46597268161` passed both required checks. The
[authored-inline evidence](docs/security-evidence/2026-12-01-local-inline-authoring/README.md)
records the tested scope. Full native containment, normal installed runtime
acceptance and independent review remain ahead of production activation.
Older evidence for the fixed local proof is at
[the fixed proof packet](docs/security-evidence/2026-12-01-local-inline-fixed/README.md).
Commit `f362902` and CI run `46560709321` cover that earlier scoped result.

## Installed editor and owner writing

The desktop entry points to the verified user-local ELF `9846c360…` and its
notices. The exact Debian image and previous launcher are retained privately.
An existing window must close before the desktop entry can start the new ELF.
Native WebKitGTK painted a one-pixel-wide, 14-pixel-high insertion caret in
prose, beside an inline formula, at its dollar delimiter and within display
math. Physical input still saved and extended selection cleared the caret.
See the [editor reliability evidence](docs/security-evidence/2026-12-01-editor-reliability/README.md).
The earlier `0ea12315…` window's pending edit was kept through the existing
durable recovery action before its normal close. That earlier
executable passed source export, math, conflict copy/adoption/recovery and the
Settings disabled-channel check in separate disposable vaults. The
normal system package upgrade and system AppArmor path acceptance remain
pending. The earlier ELF `9400c607…` delivered math and recovery in `298941e`
with both required checks passing. See the [math packet](docs/security-evidence/2026-11-30-dollar-demotion/README.md).

The earlier owner window closed normally after a new private retained-text copy
was fsynced and reread. A separate recovered window was last verified with that
text unchanged. Its previous process was absent at this launcher update. Current
journeys used disposable profiles and left the retained copy and original note
alone. Clipboard text did not establish raw BOM/CRLF bytes. Private paths,
screenshots and scoped controls remain indexed by
`.superpowers/sdd/math-dollar-demotion/progress.md`.

Use pinned Node/npm/Rust, umask `0077`, process-local core limit `1`, one Cargo
build job, and one Vitest and Playwright worker. Use the short private disk-backed
temporary path recorded in `.cache/local-acceptance/inline-authoring-disk-tmpdir.txt`.
New fixed native tests use private X11
and application data with the real user manager/accessibility bus, without changing
its activation environment. Never restart that bus or use blind global input.

## Remaining product scope

Safe concurrent replacement still has unresolved last-check/rename and late-writer
risks. Inspection/copy do not prove replacement. Folder moves, linked rewrites,
Trash remain open. Signed updates still need immutable
handoff and approved feed/key custody. The [Linux acceptance record](docs/security-evidence/2026-12-01-linux-acceptance/README.md)
tracks the remaining A01–A12 evidence and the separate A13 distribution gate.

The current native Trash checkpoint records and compares authenticated review
boot identity while preserving historical receipts and their write holds.
Next, prove terminal retirement under a local single-host coordination
namespace and preserve unrelated grants. Synthetic comparison tests establish
branch behavior. The installed editor still uses the scoped package identified
above.

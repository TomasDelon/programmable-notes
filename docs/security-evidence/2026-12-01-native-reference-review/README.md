# File move reference review on Linux

1 December 2026. Scoped DATA-02/A06 checkpoint for reviewing references before
an ordinary file move and testing inactive folder relocation coordination.
Full A06 and Linux production acceptance remain pending.

The inspected Debian package SHA256 is
`fb0103cdc54cf5b796d76d9b7974d5653134899a3fd9c68ec9dfddd84d6a63fc`.
The extracted executable SHA256 is
`9c7822803c4fa39242f7a7958277418dec572298174a023671abbb15d67b12e0`.
The source/configuration/test manifest covered 2,326 inputs and had SHA256
`820af5789234f7e23f06b7bdc9d2863f09bf555766c01552ef3247ba57145dab`.
The application inputs were reread against that manifest after the full check.
This evidence and status updates were added after the run.

## Real file review and move

A normal-user WebKitGTK session opened the exact extracted package image on a
private X11 display with disposable app data. An actual OS picker authorized
the test vault. The move dialog displayed the precise edits for an incoming
Markdown link in an unopened note and an outgoing relative TSX import in the
selected MDX file. Independent reads during review verified all three files and
the absent destination. The read-only review uses the accepted open source,
verified bounded reads of unopened files and explicit incomplete coverage.
The actual move still requires acknowledgement that references may break.
Automatic publication of reference edits remains pending.

Tab reached **Move document** from the checked acknowledgement and Enter
confirmed the move. The real note retained BOM, CRLF, mode 0640 and exact
undo/redo. An occupied destination remained exact. Subsequent typing saved to
the moved file. Alt+F4 normal closure and fresh OS authorization in a second
process verified the exact result. The content remained readable at 800 pixels.
The first observer verified both reference edits and the unchanged files but
stopped before the move because its hit test expected the footer in view. The
second observer used ordinary keyboard focus with the same executable.

The verified image was also copied to a digest-specific user-local directory
and the desktop launcher was validated against that digest. The existing editor
process and its writing stayed open. The system package update and installed
AppArmor path tests are pending. WebDriver evidence covers this editor workflow.
Runtime containment, native Wayland and physical IME have separate gates.

Two later test runs reused the exact extracted image. X11 key injection into a
private French XKB layout produced trusted composition input in Source and
Preview. Undo and redo preserved exact Unicode, BOM, CRLF and mode 0640. The first run exposed an
incorrect fixture mode under umask 0077 and a private X server resetting its
keymap. Both fixture corrections were applied before the passing run.

A French AltGr stroke wrote a literal backslash, preserved exact undo and redo,
and kept navigation closed. On the same private display, the US-layout
Ctrl+backslash shortcut opened navigation with the document intact. WebKit
reported trusted AltGraph and backslash key events while its AltGraph modifier
query returned false. The first observer stopped at that unexpected modifier
result. The passing observer used the actual event sequence and disk result.

The real Settings check showed that the signed update channel was unavailable
in this build. Normal editing and autosave continued afterward. All 38 separate
native update policy tests passed, including synthetic tamper, downgrade,
cancellation and interrupted-attempt checks. Signed distribution and the
privileged installer handoff remain separate A13 gates.

## Folder relocation library

The library tests exercised case-only placement, collision and symlink refusal,
late writes through an external descriptor, protection of pre-opened descendant
grants, exact operation ID isolation and restart discovery after process exit.
A real source-name swap at dispatch retained both trees and reported uncertain
placement. A substituted tree can leave both recorded names before inspection.
Conservative recovery for that case, durable acknowledgement and atomic session
rebinding are required for an application folder move command.

## Verification

The required local check passed Prettier, ESLint, TypeScript, 1,578 unit tests,
462 tooling checks, 225 matching Chromium cases, nine Pages cases and four local
D1 cases. The native-documents suite passed with seven declared infrastructure
skips. Its strict library Clippy check and package inspection passed. Tests
used one worker and disk-backed temporary paths. No deliberate memory pressure
workloads were run for this checkpoint.

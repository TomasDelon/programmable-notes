# Project state

Updated 1 December 2026. Continue the approved Linux finish plan on
`fix/preview-markdown-input`, draft PR #9. Preserve notes, Recovery, backups and
failed evidence. No merge, release, sudo or VM. Mobile and touch are deferred.
Continue in English. Avoid additional memory exhaustion tests on the owner's
machine after the desktop reported the test service's OOM.

## Current work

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
those cases. The busy expiry attempt was stopped. An idle test at about 62 MiB then confirmed
the 60-second lifetime, descendant cleanup and physical interaction after
Rebuild. All disposable services and test windows are closed. Details and artifact hashes are
in `.superpowers/sdd/local-inline-authoring/progress.md`.

Native focus, partial resize and selected permission refusals also passed.
Use low-memory validation for the remaining local editing and file workflows. Full native containment,
normal installed runtime acceptance and independent review remain ahead of
production activation. Older evidence for the fixed local proof is at
[the fixed proof packet](docs/security-evidence/2026-12-01-local-inline-fixed/README.md).
Commit `f362902` and CI run `46560709321` cover that earlier scoped result.

## Installed editor and owner writing

The math/recovery milestone was delivered as `298941e`; both required CI jobs passed
in run `46544925465`. Its verified ELF `9400c607…` and notices are installed under a
user-local digest with a validated desktop entry. The older system DEB is unchanged;
user-local execution does not inherit its path-attached AppArmor or updater path.
See the [math packet](docs/security-evidence/2026-11-30-dollar-demotion/README.md).

The recovered owner text is open unchanged in that installed app. Do not type in,
close or use it for tests. The original owner window closed normally only after a
new private retained-text copy was fsynced and reread; no existing note, Recovery
record or backup was deleted. Clipboard text was not a raw-source BOM/CRLF claim.
Private paths, screenshots, current PID and exact scoped controls remain ignored
and indexed by `.superpowers/sdd/math-dollar-demotion/progress.md`.

Use pinned Node/npm/Rust, umask `0077`, process-local core limit `1` and two Vitest and
Playwright workers. Checkout-local TMPDIR is for large Rust fixtures only; normal
JS checks need ordinary temporary paths. New fixed native tests use private X11
and application data with the real user manager/accessibility bus, without changing
its activation environment. Never restart that bus or use blind global input.

## Remaining product scope

Safe concurrent replacement still has unresolved last-check/rename and late-writer
risks. Inspection/copy do not prove replacement. Folder moves, linked rewrites,
Trash, recents, attachments and export remain open. Signed updates still need
immutable handoff and approved feed/key custody; A13 is separate from A01–A12.

# Installed external-file observation — 28 November 2026

This is a Phase 3 editing/filesystem witness, not full product or runtime-security
acceptance. The exact installed production candidate passed the external-writer
journey under the retained restricted account. General native React and public
distribution remain disabled; PR #9 remains a draft.

## Historical V1 active-note journey

The production Debian package SHA-256 is
`13a54d5aace3662d64f434775ed7b33a8e85d939910610723917c24fe1b18476`;
the installed ELF SHA-256 is
`54a9bb4d4e0de105141004c575540af83768b59267d06a9fcb00b13e0d1fe82d`.
Package inspection passed without `security-test`. All 294 captured application
source inputs stayed unchanged during build. Private source, payload and installed
identity manifests are retained separately; no raw protocol logs are published.

The independent Node writer changed the actual authorized synthetic file by a
same-length descriptor overwrite and by exclusive staging plus rename. The app
showed exact source without reopening, including BOM, mixed CRLF/LF, Unicode,
comments and opaque JSX. Both external files and subsequent app saves preserved
mode `0640`. Sampled write-completion-to-visible-observation times were **130.656
ms** for direct overwrite and **116.427 ms** for rename. These include the observer's
sampling/protocol overhead; they are not exact paint times or a general latency
benchmark.

The no-echo oracle starts with the writer's own descriptor device/inode/mtime,
checks it after adoption and again after 2.5 seconds idle, and compares exact disk
bytes. Both checks passed. The journey then typed through real keyboard input,
verified exact automatic persistence, separately undid/redid local typing and both
external checkpoints, closed normally, started a fresh installed process,
reauthorized with the OS chooser and reopened the exact resulting file.

All **31 preexisting recovery entries** were checked read-only before launch and
preserved afterward, including hashes, device/inode, owner/group, mode, link count,
size and modification/change timestamps. Admission refused maintenance candidates,
retention-repair candidates or insufficient reserved capacity; no store was cleared
or repaired. The synthetic vault and evidence are retained. Application and desktop
infrastructure cleanup passed with no forced cleanup or residual processes.

Both source screenshots were visually inspected and remained readable in the real
installed window. Screenshots and raw logs stay in private retained evidence. The
bounded original receipts here are copied byte-for-byte from the collected run.

Independent review identified and corrected two witness defects before execution:
a late no-echo baseline and missing retained-store protection. Negative controls verify same-byte rewrite refusal and pending/retention/capacity
refusal; current related tooling and lint passed.

## Separate registration diagnostic

The actual registered-command check also passed in a **separate, never-installed**
`security-test,custom-protocol` debug binary with SHA-256
`59ca91ca7ecffe7d2725c8bb8916ca30f9b436d39565ce89ec73bb508e857136`.
The existing empty `--security-editor` shell reached exact forged-token handler
outcomes for all four new commands; the empty `--security-probe` preview shell
required authorization denials for the same four. No authored document, preview
service or workload was started. Both protocol sessions and outer infrastructure
closed cleanly, with all36 preexisting recovery entries preserved. The production
installation stayed unchanged. The two additional bounded receipts are copied
byte-for-byte here. The infrastructure receipt's historical editor-only label does
not expand the diagnostic result's explicit registration-only scope.

This diagnostic proves source-bound test-shell registration/denial, not normal
production namespace/seccomp behavior or runtime containment. Final required
repository/native checks, independent whole-packet review and a checked Phase3
commit remain pending.
The existing native last-check/rename concurrency window remains Phase 4 work.
This successful clean two-writer sequence does not prove simultaneous-write CAS,
merge/conflict resolution, production runtime containment, power-loss safety or
completion of the twelve-phase plan.

## Retained background failures

A later final review found that multiple background changes could collapse on
remount. The corrected history-cache candidate97a0 then failed the strengthened
installed Undo/Redo journey. A closed diagnostic isolated its third Redo: it skipped
a physical-ending-only revision and jumped to the next text revision, despite the
four prior Undo steps and two Redo steps passing. Both failed attempts retained
preexisting recovery entries, and forced app cleanup remains explicitly failed
acceptance. The exact Root regression now reproduces/fixes the missing inverse
effect; a rebuilt installed background journey is pending. These earlier passing
receipts do not validate that later UI correction.

## Current V3 background journey

The rebuilt production V3 candidate also passed the strengthened installed
background-history journey. Its ELF SHA-256 is
`827ce097b6ea1cd8c130460435d07705457d4b2fe139a6ed81c99d29aa183833`;
Debian package SHA-256 is
`07bf14ee3e1c4edc8b5102420a6aaf1c76fb6bc03b490762e639fa6dd0051f04`.
All295 captured application inputs stayed unchanged during build and matched again
before the witness. Production package inspection passed without `security-test`.
The separately hashed observer-v5 payload used read-only viewport/paint/hit-test
readiness before normal WebDriver clicks. Its negative regression and independent
review passed. The preceding V3 attempt failed before background publication with
an element-not-interactable error; its app forced cleanup remains failed evidence.

The V3 passing run recorded direct213.868ms and rename107.076ms sampled visibility,
three further external revisions while another note stayed selected, four exact
Undo and four exact Redo steps across those revisions and prior local typing,
including a physical-line-ending-only revision. All five descriptor-anchored
no-echo checks passed. The unrelated note's bytes and mode were preserved. Seven
checkpoints completed through fresh-process OS reauthorization and exact reopen.
All51 preexisting recovery entries were preserved. Both cleanup receipts passed
without force or residuals. The background screenshot was visually inspected;
raw logs/screenshots remain private. Exact bounded receipts are in
[background-v3](background-v3/native-shared-editor.json) and its
[infrastructure receipt](background-v3/local-infrastructure.json).

This successful V3 run supersedes the pending rebuilt-background observation above
only for that bounded journey. The failed V2/V3 receipts remain retained. Final
repository/native checks and checked delivery are still pending; simultaneous
writer publication safety remains Phase4 work.

## Final local validation

The final full repository check passed1088units,253scanner-enabled tooling controls
with zero skips,165matching Chromium cases,9local Pages and4disposable storage
cases. The local command used Vitest2/Playwright2 and a one-byte process core limit;
assertions/timeouts and production resource policies were unchanged. Earlier
formatting/lint, frozen-clock fixture and default-worker deadline failures remain
retained. Both paused-clock fixtures now assert unchanged saved bytes and intact
drafts before the original explicit save. Independent review accepted the source,
fixtures and bounded claims. Native suite112passed with7reported ignores: one
owned helper is invoked by its passing parent; six crash/sync/ENOSPC cases remain
required CI work. Native formatting/focusedClippy passed. Checked commit/required
CI remain pending; this is Phase3 evidence, not full A01–A12 acceptance.

Checked delivery: commit `f8c88fd` was pushed and required
[CI46179165677](https://github.com/TomasDelon/programmable-notes/actions/runs/46179165677)
passed both check/native-check. The six native crash/sync/ENOSPC cases also passed
in their actual CI steps; they remain locally unexecuted. CI aggregate tooling
reported250passes/3declaredskips: the local-only pinned driver was absent, and two
scanner controls passed separately in the mandatory CI step. The local253-control
run had zero skips. Staged/history/archive secret scans found0findings; source/tree
identities and15 scoped evidence gates were checked. PR9 remains OPEN/DRAFT. This
closes Phase3 delivery only; subsequent uncommitted Phase4 work has separate gates.

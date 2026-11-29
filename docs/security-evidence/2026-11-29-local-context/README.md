# Local context and inventory: scoped installed evidence

29 November 2026. These are local development observations, not release or full
product/security acceptance. Raw receipts, screenshots, manifests and session
logs remain private and retained; only this scope summary is public.

This records the preceding 8a469/ELF02f checkpoint. The newer installed chooser-
lifetime candidate and full-size journeys are [recorded separately](../2026-11-29-local-inventory-scale/README.md).

## Subjects

- Production application source: `8a469b68b6fa1e9f0ce488f8863eed793a577935`,
  tree `6160f174a95974f8bbb18157cc859bf08a01677b`.
- Inspected and installed production DEB SHA256:
  `d64a642de0fac0e6f5c584f2b009dc5f594706b3c7bda4803bae24f6ed20a760`.
- Installed packaged ELF SHA256:
  `02f383513215d961bab0683b42d06889439c8bfa61992a7b3eb94250dd11affe`.
- Passing editor and final external observer SHA256:
  `7204255c4d9df93a6484b71bf294aadc82bdf35be1e70eb7160efad3f97cede7`.
  Observer changes were recorded separately from application source; no product
  TypeScript, Rust, configuration or dependency changed for these corrections.
- Separate uninstalled diagnostic ELF SHA256:
  `b5f44264c277da25dc869824fa312e4db317f3b72c8eac161d036e8d5a0b3b99`.
  It was compiled with `custom-protocol,security-test` from the same application
  source, with 467 application inputs verified unchanged. It is not the installed
  production executable and must not be described as such.
- Fixed local launcher SHA256:
  `2c4c2ebd2061ce81e35bb26f3891e5becbae8977553300dfc50198ef9913650c`.

The retained locked UID1001 account had no supplementary authority or sudo.
Each journey used fresh private XDG data/config/cache roots, a local Xvfb/Openbox
desktop and real WebKitGTK/application processes. Payloads were byte-admitted,
read-only to the test account, without keys or owner-profile copies. No new guest,
global policy, sandbox exemption or production credential was used. The owner's
ordinary desktop/profile was not the test target.

## Executed positive observations

| Journey                            | Result and retained local receipt                       | Scope                                                                                                                                                                                                                                                                                                                                 |
| ---------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Installed editor/context           | Exit0, 15 checkpoints, `/tmp/pn-local-collected-Kd8aRh` | Real chooser; keyboard opening and readable Source/Preview at 800×600; exact BOM/mixed-line-ending/JSX autosave and history; document close/reopen; Settings across normal close and a distinct process; empty startup; fresh OS reauthorization; automatic focused/readable Preview; Source focus before typing and exact Undo/Redo. |
| Final installed external/inventory | Exit0, 10 checkpoints, `/tmp/pn-local-collected-P3Ei3F` | Independent Node file writes; unopened create/rename/retained move-out; unchanged Source DOM/focus/title/bytes; three independent primary no-save-echo observations; foreign direct/rename source updates; local/background history; another note preserved; fresh-process OS reauthorization.                                        |
| Empty-shell registered IPC         | Exit0, `/tmp/pn-local-collected-uRrEmS`                 | Six editor controls, six preview denials and two closed sessions, including context read and forged-scope context write. The admitted fixed config application directory stayed absent. Test-feature image only; no authored payload or containment claim.                                                                            |

All nine editor context flags passed: settings changed, display restored, empty
startup, explicit reauthorization, restored/readable/focused Preview, focused
Source and exact history. The final expected Source SHA256 was
`14cd844ba2235137693acc09a99075fccfb39e6f37519dd0a7282203235de5d6`.
The restoration path had no ordinary note-row fallback after the OS chooser.
Settings were changed through the existing public command palette and controls,
not by seeding a store or invoking a private application method.

Each passing run verified all 56 existing default Recovery entries were preserved.
The editor target had 11 entries/10 valid records and the external target had six
entries/five valid records, within the unchanged test quota. Application and
infrastructure cleanup completed without force or residual processes.

The final external samples measured 147.369ms for a direct write and 108.507ms for
an atomic rename publication to visible observation. Two samples are not a latency
guarantee. Native grant counts were not observed. The small GUI fixture does not
establish installed worst-case inventory scaling.

## Failed observations retained

Earlier runs remain failed observations; they were not converted into passes by
retries, timeout increases, force-clicks or weaker source assertions.

- `/tmp/pn-local-collected-TH0Qyf`: restart reauthorization deadline after nine
  earlier external checkpoints. The observer assumed navigation stayed open;
  current context restoration can select the note and dismiss it. No failure DOM
  snapshot exists, so its exact cause is not independently proven.
- `/tmp/pn-local-collected-abfGoJ`: initial note opening failed before the new
  context checks. A later missing-record postcondition masked the primary stage.
  The observer was corrected to retain primary and preservation failures separately.
- `/tmp/pn-local-collected-7Cj8yO`: primary `note_row_missing` assertion before
  focus/Enter, with expanded navigation and a focused document window. The helper
  now waits for the existing full bounds/hit-test actionability predicate before
  its unchanged keyboard-focus assertion and Enter sequence. Permanently covered
  rows still fail without receiving input.
- `/tmp/pn-local-collected-fzeGiL`: all ten earlier editor checkpoints passed,
  then the new context witness timed out reaching Settings via a hidden edge
  control. The witness now uses Ctrl+K, verified focused search, the unique selected
  Settings result and Enter. Unavailable palettes receive no text; wrong selections
  receive no Enter. The application itself was unchanged.

Failed editor runs could require application teardown; those flags remain in
their receipts. Passing receipts above independently establish normal shutdown.

## Additional inventory boundaries and installed negatives

The unchanged production 8a469 / ELF 02f image subsequently passed a separate
14-checkpoint external journey: `/tmp/pn-local-collected-yQJXtN`. Its immutable
13-file payload was `/tmp/pn-shared-observer-xeM7tk`, using the same launcher and
locked account. The new observer hashes were:

- `native-shared-editor.mjs`: `14195ab891401b3485f7a52c3caa61e5f06321899c7733abe0792062c71168d7`.
- `native-shared-external.mjs`: `2da680de5c98b0b41d30d427d43774b3bc741087c818b4bfd3cf1796c2524569`.
- `native-dialog.py`: `f3356870c82b5ff3e4f1951e9d4808d88260f74f6c6d2aa4d8520759cac387a3`.

An owned subtree became unreadable, then the entire directory was retained outside
the vault and its pathname replaced with a link to an owned outside-vault canary
directory. Each fault kept exact last-good navigation, withheld a new marker and
showed the readable freshness warning while preserving Source DOM/focus/title,
exact bytes and the saved state. Both recoveries were automatic. Four independent
inode/mtime/byte controls found no Source save echo. Existing Undo/Redo and the
fresh-process OS chooser/exact reopen passed. All 12 negative flags passed;
permissions were restored through the retained directory FD and the synthetic
link/data retained. Canary reads and native grant counts remain **not observed**.

All 56 default Recovery entries were preserved; target six entries/five valid
records remained within quota. Application and infrastructure cleanup completed
without force or residual processes. Direct/rename latency samples were
106.893ms/106.510ms, not a performance guarantee. Historical package-build capture
contains467 files, including test/observer inputs:465 remain identical; only the
new Rust inventory test and observer Python differ. Production implementation and
installed ELF remain unchanged. The retained 24-entry DEB contains no Python.

The preceding run `/tmp/pn-local-collected-kqeqN8` remains **failed**. All 13 prefix
checkpoints, including these four fault/recovery controls, passed; restart
reauthorization then refused a longer-prefix location echo. Its application
teardown required force; infrastructure cleanup was verified without force and
all 56 default Recovery entries were preserved. That echo shape alone does not prove
its exact cause. The corrected run independently observed one selected completion
suffix, removed it with one ordinary BackSpace and acknowledged two exact OS
choosers. The guard requires the same unique owned/focused/eligible entry, one
exact selected suffix and current OS window rechecked immediately before input.
Ambiguity, changed selection/window or other mismatches receive no corrective key.
The original 30s deadline and final exact-path assertion remain unchanged.

Actual-temp backend controls separately passed 13/13 inventory cases, including 4,096
supported unreadable files, mid-sweep permission revocation and directory replacement
after traversal before final descendant verification. Full native-documents passed
152 with seven existing reported ignored helper/injection cases. The three new
regressions passed baseline; no new product bug or genuine RED is claimed for them.

A later local full check failed four browser cases (170 passed, two did not run)
after passing static,1320 unit and371 tooling checks. All 2,079 captured inputs
remained identical through that run. Traces preserve accepted edits/exact exports
followed by late compile/render/reopen completion. Eight bounded diagnostic
observations passed with unchanged assertions/deadlines and zero retries; they
neither reproduce nor explain the original delay. The failed run remains retained,
with its51 artifacts. Consult implementation status for subsequent candidate gates;
this diagnostic is no waiver or reliability/containment acceptance.

## Current production Recovery journey

The unchanged production8a469/ELF02f image passed ten Recovery checkpoints in
`/tmp/pn-local-collected-eSAglf`, using the same admitted13-file xeM7tk payload.
All11 observer-script hashes matched committed0b8e6a0; only the allowed journey
argument changed to recovery. This is current candidate evidence, separate from
historicalf8 Recovery observations and from the external/inventory journey.

An actual save failure retained visible edited text and original bytes. An
integrity-valid application snapshot existed before an intentional identity-checked
interruption; owned descendants exited. A fresh process provided read-only discovery
and cancellation, an invalid-sibling warning while retaining the valid version and
store, exclusive collision refusal, exact new-copy recovery with BOM/mixed endings/
JSX and private permissions, keyboard Undo/Redo/autosave and normal close/restart/
OS reauthorization with exact reopen. The interruption was deliberate and confirmed,
not an unexplained crash or a new Recovery-set injection.

All56 existing default Recovery entries were preserved; the private target had
11entries/10valid records within the unchanged quota. Application and infrastructure
cleanup completed without force or residual processes. The valid pending-source
SHA256 was `872f93428d74ad8e3a81fb23ab4ae95b57611a3b0810a1838b69eb935d767af0`;
original bytes remained independently protected. This proves the exercised legacy
Recovery path, not normal-production namespace/seccomp, physical IME, hostile code,
new immutable Recovery-set crash/fsync behavior or complete product acceptance.

## Remaining gates

The registered IPC result is not normal-production namespace/seccomp enforcement,
resource-limit attribution, physical IME, authored React or hostile-code safety.
General native React remains disabled. Large/deep installed inventories and additional
interference/restart negatives retain their separate acceptance gates.
The new Recovery-set crash/fsync injection remains unexecuted.

The original-file final-check/publication and late writable-FD races remain
unresolved. Ordinary external observation and sequential file tests do not prove
atomic competing-writer publication or authorize merge/resolution, rename/move or
Trash activation. Complete A01–A13 acceptance, merge and release remain pending.

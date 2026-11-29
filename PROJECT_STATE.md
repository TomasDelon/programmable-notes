# Project state

Updated 29 November 2026. Continue the approved plan; preserve retained artifacts,
fixtures, recovery data and earlier failed observations. The operational ledger is
`.superpowers/sdd/approved-plan/progress.md` (ignored).

## Current local candidate

The installed production ELF is
`d1a8b530d384d73338ab96a38102e4cda058b3efbf5299a5ec3eeef72ee08756`.
Its DEB is
`41c31be1818d0dba77e10cb917e3cd86eb7d195723a719df6ea6099761d8beb0`.
Readonly copies and full metadata are referenced by
`.cache/local-acceptance/phase5-rfd-production-package-identity.json`.
The candidate was built from the current chooser-lifetime changes based on the
last checked checkpoint. All 509 captured source/build inputs stayed unchanged
through the package build. Package inspection passed; maintainer scripts and
AppArmor profile match the preceding package. Later observer changes are
unbundled and separately hashed in their runtime manifests.

The pinned rfd fork releases the owned chooser reference after native destruction.
Actual accepted/cancelled async regressions fail with upstream Drop and pass with
the correction, using identical test bytes and fresh Xvfb/private HOME/XDG.
The internal chooser is released once; accepted paths survive and cancel returns
None. Both upstream legal texts remain unchanged. Eleven native-notice controls,
actual notice generation, lint and cargo fmt passed. Independent source review
found no material issue.

The first installer stopped before unpacking because its restricted child PATH
omitted sbin helpers; the old installed ELF was independently verified unchanged.
That script/log remain retained. A reviewed v2 changed only dpkg's child PATH and
installed/verified the new ELF. No installer is pending.

## Current installed evidence

- Full-size external journey: session 76719 exit 0,
  `/tmp/pn-local-collected-y2i8pP`, normal payload `rn3qHz`. All 16 checkpoints
  passed, including exact 4,096-entry public navigation, Source DOM/focus/title/
  bytes/history, retention of 4,094 generated files outside the vault, automatic
  original membership recovery, denial/symlink controls and exact restart.
  Default 56 Recovery entries preserved; app/infrastructure unforced cleanup.
  Payload reads and native grant counts remain unobserved. Evidence consistency
  record `phase5-rfd-installed-external-evidence.json` passed its checker.
- Initial OS Cancel/reselect plus editor/context: session 90143 exit 0,
  `/tmp/pn-local-collected-sIU0xZ`, payload `5sJANB`. All 16 checkpoints,
  eight cancellation flags, readable keyboard Source/Preview at 800x600, exact
  histories/autosave and all nine context flags passed. Default 56 preserved,
  target 11 entries/10 valid, app/infrastructure unforced cleanup. The tested
  editor helper is now byte-identical in the public source.
- First new-candidate Recovery: session 53222 exit 1,
  `/tmp/pn-local-collected-23NFMq`. Four checkpoints passed through real save
  failure, unchanged original/retained text, valid snapshot and confirmed guarded
  interruption. Restart discovery timed out; default 56 preserved. App cleanup
  forced; infrastructure cleanup unforced/no residual processes. Do not assign
  the earlier image's Recovery pass to this candidate.
- Corrected Recovery: session 56208 exit 0,
  `/tmp/pn-local-collected-LdHcq9`, payload `KAjyev`. All ten checkpoints passed,
  including discovery/cancellation, invalid sibling, collision refusal, exact
  private new-copy recovery, history and fresh-process reopen. Deliberate guarded
  interruption was confirmed; default 56 preserved, target 11/10 valid, app and
  infrastructure unforced cleanup/no residual processes. The observer correction
  uses public navigation state and unchanged action/version waits/deadlines.
  Combined three-gate native evidence `phase5-rfd-installed-native-evidence.json`
  passed its checker. No native/build/browser job is running.

The earlier original 4k failure, two diagnostic failures and the 90-entry control
remain retained. A bounded profile found main-thread GLib/GTK model-sorting work.
The standalone destroy/release comparison supports retained hidden chooser work;
its first classifier incorrectly equated native weak notification with finalization.
The failed classifier/source are retained, with a separately identified pure
interpretation using the internal chooser notification. No runtime pass is
assigned to that classifier. Details are in
`docs/security-evidence/2026-11-29-local-inventory-scale/README.md`.

## Next delivery gates

Final local `npm run check` (session 57889 exit 0) passed formatting, lint,
strict TypeScript, 1,320 units/109 files, 393 tooling controls/zero skips,
176 matching-browser cases, nine Pages cases and four local storage cases.
Separate product browser session 74046 exit 0 passed 13 injected-port/controller
cases; it is not native filesystem, actual OS close or physical IME evidence.
All 2,143 frozen repository inputs stayed unchanged through both commands. Only
five result documents changed afterward and their formatting is checked separately.
Final independent review found no material issue. No browser/native/build job is
running. Complete secret scans, then checked commit/push and actual new-head CI;
keep PR9 open/draft. The earlier checkpoint0b8's CI46246838135 passed both jobs and
must not be assigned to the new head.

The earlier full browser run 96501 remains failed (four failures/two not run).
Its timing diagnostic passed eight unchanged cases but did not prove a cause.
Later clean local/CI runs remain separately attributed; do not describe them as
waiving that earlier outcome or proving reliability.

## Remaining product constraints

Concurrent original-file publication is still gated: final-check/unconditional
rename and late writable-descriptor races were reproduced. Merger/baseline and
immutable schema-2 Recovery sets remain dormant; do not activate conflict
resolution, existing-entry moves, Trash or reference journals over that boundary.
The earlier optional question about a mandatory cooperative writer protocol is
unanswered; ordinary external-editor compatibility remains the contract.
No Phase 6 folder operation has been activated.

General native React remains disabled. The existing public share-free provisioner
satisfies the recorded source prerequisites; this is a conditional gate, not an
absolute guest ban. Fresh work still requires current source-bound schema-2
negative controls and independent artifact/layout/credential review, then a fresh
Debian OS-only admission with normal shutdown and actual mount/key facts, before
namespace/cgroup/NoNewPrivs checks and payload execution. Do not reuse the private
provisioner or repeat the failed Ubuntu isolation path. Functional screenshots
are not containment evidence. No merge, release, signed updater or paid service
activation is authorized.

## Local execution

Reuse the locked UID/GID 1001 account and fixed launcher; never recreate it or
modify owner/default profiles. Node/npm use `.cache/local-toolchain/shims` and
`.cache/local-toolchain/node-v24.22.1-linux-x64/bin`; Rust is pinned by the repo.
Use `.cache/ms-playwright`, unset the system-browser override, and cap Vitest and
Playwright at two workers. The deliberate renderer-crash checks require only a
process-local core limit (`prlimit --core=1 --`), not a system policy change.
Keep port 4173 free for the runner. Parent owns all installed/native/build jobs.

# Current implementation state

Implement the approved twelve-phase plan in the existing checkout. PR9 stays draft;
no release, distribution, paid service, guest or global-policy changes. Native
React remains disabled. Phases1–3 are delivered; Phase4 and independent Phase9
work are incomplete. Private ledger: .superpowers/sdd/approved-plan/progress.md.

## Current shared UI candidate

Confirmed note opens dismiss the existing overlay at all widths. Creation and
row navigation reuse one guarded Source/Preview focus handoff. Newer outside
focus, stale requests and vault scopes remain protected. No SourceEditor/history
owner or native authority changed. Independent production review is clean.

Source-specific browser25/25 and combined focus units42/42 passed. The first full
check retained one obsolete focus expectation; its strengthened regression now
requires new-editor focus and rejects stale creation focus. The next full check
passed1144units/101files and305tooling/0skips but failed7link/tree fixtures that
assumed navigation remained open (159browserpass,2crash cases gated/unrun). Actual
traces proved successful navigation followed by hidden-panel access. Exactly5
explicit reopen actions across4specs keep all assertions; focused12/12pass. All
failures/traces remain private. Earlier intermittent Ctrl+K failure is unexplained;
do not claim it fixed by repetition. Fresh fullcheck50309 passed format/lint/strictTS,1144units,305tooling/0skips,
168browser,9Pages and4D1, exit0 captured;2058frozen inputs remained unchanged.
Checked source candidate only: installed acceptance and Phase9 remain incomplete.

Optimized custom-protocol package built/inspected without security-test. All299
captured app inputs stayed unchanged; that artifact belongs to c6ac443; newer inventory source is not included. DEB
82fed1797ea39df29c7bb191ef39287159eaf329c7c86d0a1e8cf5bb33358469;
ELF5f8e0c40dcc68f4ea96a01aae4d1cec0e5ed7da8c0abe31ec0bab9ea6ffb1348.
Identity: .cache/local-acceptance/phase9-ui-package-identity.json. The retained exact package/packaged ELF are in phase9-ui-package-identity.json.
Do not native-build into .cache/local-acceptance/phase3-native-target while install
91322 is pending: dpkg names its bundle path, which must stay byte-fixed82fed.
Use another existing release cache for any necessary newer build; no build is
currently required. The raw release ELF differs from packaged5f; use the package
inspection/retained packaged ELF as the authoritative installation identity.

Install session91322 is waiting for the owner's OS authentication dialog. Its only
action is dpkg installation of that exact package. Installed ELF remains827ce097…
from delivered f8. No new installed acceptance or UID1001 application has run.
Readability observer has13 focused tooling controls and clean independent review;
payload /tmp/pn-shared-observer-lasfAS, manifest phase9-ui-observer-manifest.json.
After installation verify ELF, use the reviewed fixed profile launcher on retained
UID1001, inspect800×600 Source/Preview screenshots and actual glyph/keyboard/byte/
history/restart receipts. Preserve all56 default Recovery entries. Never run native
syscall/destructive probes as UID1000. No current root GUI/witness job exists.

## Publication and Recovery gate

Restricted-account probes reproduced final-check/rename loss and late writes via
an unlinked old FD. Initial UID1000 provision deviation remains excluded acceptance.
Independent review rejected exchange/live-inode journal assumptions: wrong-type
exchange, unproved lease handoff, external growth and late-write visibility. No
publication protocol/policy was changed. Keep merged original writes and replacement
resolution disconnected. No source read may clear lost/non-durable acknowledgements.
DocumentSessions/nativeProduct baseline projections need integration before use.

Merger/baseline and immutable schema2 Recovery-role foundations are delivered but
have no merge/resolution caller, terminal writer/unpinning or new IPC. Native125
passed/7reportedignored evidence is reusable only for27 verified unchanged library
inputs; new retention crash/fsync injection remains unexecuted. Detailed scope and
source-bound receipts are in docs/IMPLEMENTATION_STATUS.md and the private ledger.

## Independent next work

UI source candidate c6ac443 is committed/pushed; required CI46205612671 native-check passed including six existing injections,
but check failed AFTER npmcheck passed: separate product-browser script addressed
closed navigation. Original failedCI preserved. Local same RED→four normal reopen
calls plus desktop-open geometry wait GREEN13/13; original assertions unchanged.
Its merge tree exactly matches the checked tree b8247500…; PR9 remains OPEN/DRAFT.
Uncommitted Phase5 foundation now retains last-good manual inventory through held/
failed refresh and validates closed bounded metadata before publication. Existing
foreground serialization and choose-vault authority clearing remain unchanged.
Genuine RED29/30 (4,096-entry positive already passed),80native-workspace and147
related units plus strictTS/directlint/format pass. Initial witness-reference test
assumption was corrected to value+isCurrent while preserving session identity;
its failure remains recorded. Independent review is clean. Full19978 passed1173units,305tooling/0skips,168browser,9Pages and4D1. Final fullcheck48568 after the product-browser correction also passed1173units,
305tooling/0skips,168browser,9Pages,4D1 plusformat/lint/strictTS, exit0 captured;
all2058inputs stayedfrozen. Product-browser13/13 plusresponsivecaptures passed.
No scheduler/new IPC/paging/installed membership acceptance. Do not transfer the UI
5f package's evidence to this newer source. Brief: phase5-inventory-foundation-brief.md.

Phase12.1 read-only audit found updater Settings only in legacy App, not ProductRoot.
Native backend is inactive without a key and already owns verification/PackageKit.
Shared integration must reserve pending writing and retain exclusion after lost
install IPC rather than re-enable editing. Audit: phase12-updater-audit-next.md.
No feed/key/configured upgrade acceptance is authorized by that audit.

Use pinned Node24.22.1/npm11.9.0, scanner, matching Chromium, Vitest2/Playwright2,
core limit1. Keep4173 free for its runner and one build/browser owner. Profile
3dab required CI46200449641 check/native-check passed, including six existing
native injections; local302tooling/0skip versus CI299/3declaredskips plus separate
mandatory scanner controls. Profile functional evidence is not visual acceptance.

# Dormant file-reference index and advisory planner

The approved Phase7.1–7.4 foundation implements DATA-02, EDIT-01 and REACT-01
analysis over caller-supplied snapshots. It has no application wiring, file reads,
grants, compiler execution, move, journal, writer or source-publication API.
Installed moves and reference preservation remain unimplemented and gated.
The new pure advisory planner advances the analysis boundary toward Phase7.5;
its implementation and validation are recorded below. It does not activate file moves or
Phase7's later application workflow, publication and reconciliation operations.
The read-only preview component described below is preparatory, with no app wiring.

`indexFileReferences` accepts a scope/generation, a validated file-only path catalog
and exact source snapshots with optional existing `SourceWitness` provenance.
The caller supplies the file-only catalog; path strings do not prove physical
existence or file kind, and this function never stats the filesystem.
Paths and witness values confer no filesystem authority. The result freezes copies
of catalog/snapshot metadata, exact source strings, destination spans and issues;
it neither edits nor replaces the canonical session/history model.

Each source reports complete, limited or omitted coverage. Missing supplied source
is distinct from a known missing target. `complete` means complete supplied-source
and supported-grammar coverage; it does not mean all targets resolve. A future
planner must handle missing targets explicitly and cannot interpret this flag as
permission to write.

## Exact syntax and resolution

The existing MD/MDX processor retains GFM, mathematics and offset-preserving
BOM/frontmatter masking. Additive `afterExit` destination listeners identify raw
Markdown links, images and definitions; no decoded-substring search is used.
Reference uses share their definition's destination. Duplicate definitions are
limited coverage. Actual Markdown children inside MDX JSX wrappers are recognized;
JSX attributes, expressions and code remain opaque. Existing wikilink behavior is
unchanged.

Existing CodeMirror JS/JSX/TS/TSX parsers identify only top-level static module
destinations. MDX modules come from actual positioned ESM blocks. String aliases,
export-default strings, prose and code decoys are not inferred references.
Dynamic/computed/import-type forms, escaped/encoded local spelling, parse failures
and ambiguous syntax remain explicit limitations.

Markdown relative URLs use exact catalog paths. Module resolution reuses
`resolveFile` against the entire catalog: an existing exact path takes precedence
over extension candidates even when its kind is unsupported. Such a target is
reported unsupported, rather than silently redirected to another file. External
and self-only URLs remain distinct; no directory-index rule is invented.

Spans address half-open UTF-16 offsets in the exact original string, excluding
quote/angle/title wrappers. Fragment and query suffixes remain inside the captured
raw destination. The index provides no replacements. The separate planner can
propose replacement strings; neither module provides an apply function.

## Work and retention bounds

Inputs permit at most4,096 catalog paths/snapshots,500,000 UTF-16 units per source,
4,000,000 aggregate retained source/witness-identity units,4,096 edges,100,000 syntax
nodes per source and depth64. Witness identities are separately capped at4,096
units. Existing bracket-density limits remain. Invalid closed shapes, directory-entry objects,
duplicate paths/snapshots, mismatched witness source and over-budget work refuse
or limit analysis explicitly. These input bounds are not process isolation or a
hard real-time parsing guarantee.

## Index-only validation checkpoint

The first33 controls and193 affected cases passed. Independent review then found
MDX child coverage and exact-path shadowing defects plus uncapped witness identity
retention. Four additional genuine RED controls now pass:37 focused and197 affected
cases, with strict TypeScript, ESLint and formatting. These are the recorded
index-only checkpoint, not unobserved final planner counts. Older failing
observations remain retained. Full current-candidate validation is recorded
separately.

## Pure advisory planner boundary

`src/links/referencePlanner.ts` exposes
`proposeReferencePatches(index, current, mappings)`. Both the cached index and
the purported current input are caller-supplied data, not authority. The planner
validates bounded closed records, dense arrays, paths and exact source spans before
comparing cached data with a freshly recomputed index. Scope, generation, the
entire ordered catalog, every source/coverage/issue/edge and optional witness
presence and fields must match. Equal text with a different session or editor
revision is stale; adding or removing a witness is also a change.

This revalidation detects disagreement between supplied inputs. Two equally stale
copies are **not detectable** by a pure function. It neither invokes
`SourceSession.isCurrent` nor checks a durable disk revision. Any future apply must
independently revalidate the live session/witness, current scope/catalog and native
disk revisions under a separately reviewed publication protocol. Exact expected
source, an opaque session identity or a hash alone cannot supply filesystem CAS.

The result is all-or-block. `blocked` carries fixed issue codes and no partial
proposals. `proposed` carries frozen scope/generation, exact expected catalog and
supplied source/witness obligations, hypothetical mappings/prospective catalog and
per-source proposals with original/resulting paths, full `expectedSource`, optional
`expectedWitness` and ordered `{from,to,expected,replacement}` patches. It creates
no new witness, revision, grant, persistence receipt or accepted editor state. An
empty patch list or mapping set is not evidence of a move, physical file existence
or a feasible destination.

## Conservative mapping and coverage

The caller supplies individual file mappings; there is no directory/prefix
expansion, implicit parent creation or source acquisition. Duplicate origins or
destinations, no-op mappings, original/prospective file-ancestor collisions and
destinations already in the original catalog block the plan. Swaps, cycles and
destinations vacated by another mapping are outside this first subset. Paths keep
exact case; source-extension-class changes, including MD to MDX, are refused.
Assets can be mapped as catalog entries without inventing source snapshots or
decoding their bytes. Catalog strings cannot prove native file kind, destination
absence, parent existence, permissions, inode identity or captured authority.

Omitted/limited coverage, parse failure, unsupported syntax, ambiguity and known
missing targets block the whole first plan, including apparently unrelated
sources. In particular, the index's `complete` flag can coexist with a missing
target; that is insufficient for a proposal. Actual wikilinks detected by the
existing positional parser also block this planner until their relocation
semantics are supported. Prose/code/JSX-string decoys do not become wikilinks.
Existing wikilink indexing remains unchanged; it is not silently treated as
verified move coverage.

Dynamic/computed/import-type forms, encoded/escaped local spellings and ambiguous
definitions retain the index's explicit limitations. External/attachment and
self-only URLs are preserved rather than converted into file paths. Generated
relative destinations requiring unproved escaping or encoding, whitespace,
control characters, percent/ampersand, quote or literal query/fragment delimiters
block instead of being guessed or normalized. Unsupported intermediate analysis
can also block; the planner does not promise to repair every possible resolution
change.

## Both endpoints and prospective verification

The planner analyzes the complete supplied context in fixed passes, not a loop
that incrementally publishes edits. It first recomputes the current index, then
reindexes the prospective catalog with remapped source paths and unchanged text.
Importer and target mappings are independent: an importer-only move can require
an outgoing edit; an inbound reference can need an edit when only its target
moves. Even an unchanged edge must be checked when another mapping introduces a
higher-precedence extension shadow.

For every supported resolved edge, the original intended target is mapped to its
prospective identity. Raw spelling is retained when it still resolves correctly;
otherwise a conservative relative path, with explicit extension when needed, is
proposed. Existing full-catalog module resolution keeps exact-path precedence;
Markdown URL resolution remains distinct. Neither a directory-index rule nor a
new module extension fallback is invented.

Before constructing derived strings, the planner checks per-source/aggregate
size changes, exact expected lexemes and sorted nonoverlapping ranges. Markdown
query/fragment suffixes remain byte-for-byte outside the path replacement;
quotes, angle/title wrappers, aliases, definition uses and unrelated text remain
untouched. One definition owns one patch. Reindexing the complete prospective
patched snapshot set must retain supported coverage and every corresponding
edge, with offsets translated through patch deltas and the intended target
preserved. This includes unchanged edges, not just the rewritten ones.

Derived analysis snapshots have no old witness attached to their changed text;
the original expected witness remains a proposal obligation. Input strings and
canonical Source/history are not mutated. Index budgets are reused for each
analysis pass, with bounded mapping/patch counts and replacement retention; these
are not a hard real-time or process-isolation guarantee. Planner validation counts
and final delivery gates must be recorded only after their actual execution.

Existing-entry moves, multi-file publication, private operation journals,
automatic rollback, unresolved-outcome reconciliation and Trash remain behind the
external-writer publication gate. Pure advisory output does not satisfy installed
move/reference preservation, full Phase7 or native security acceptance. The
owner's DATA-02/EDIT-01/REACT-01 requirements are not reduced by this conservative
first subset.

## Planner verification checkpoint

The implementation's final affected run passed248 cases across nine files,
including51 planner controls. The initial stub produced16 genuine behavior REDs;
subsequent review exposed two additional admission REDs for inherited array
callbacks and aggregate cached diagnostics. Planner-only standard-array admission
also guards the supplied current catalog/sources before fresh reconstruction.
Cached diagnostics are capped at8,192 before traversing their records.

A dynamic-code fixture was corrected from ordinary MDX prose to a real ESM export,
and parameterized invalid-mapping fixtures were corrected to pass complete mapping
arrays rather than Vitest-expanded first elements. Earlier outcomes remain
retained; final tests include exact4,096 mapping/patch and aggregate source/witness
boundaries. Independent review found no remaining Important/Critical source issue.
Strict TypeScript, scoped ESLint and formatting passed. Full current-source and
checked-delivery gates are recorded separately; these pure tests do not constitute
installed file moves, native disk validation or complete Phase7 acceptance.

The final current-source gate passed formatting/lint/strict TypeScript, 1,448 units
across 113 files, 451 tooling controls with no skips, 182 matching Chromium cases,
nine Pages and four local D1 cases. A separate 13-case injected-port product
witness passed. All 2,197 captured inputs stayed unchanged through both commands;
only Markdown result/handoff documentation changed later and was formatted. This
adds no native move, filesystem freshness, CAS or publication acceptance.

## Read-only operation preview component

`src/product/ReferenceOperationPreview.tsx` advances Phase7.6 presentation through
the shared trusted UI. Its inputs are the existing index, current supplied
snapshots and mappings. Every render calls the existing planner; it accepts no
cached plan or apply callback. Proposed output lists moves and exact escaped
expected/replacement lexemes, grouped by original/resulting source path. Moves
whose relative references remain unchanged still appear. Blocked output explains
the closed planner reason and shows no partial move/patch lists or continuation
action. Replacing current props with stale inputs removes the previous proposal.

The component declares that it does not change files and has not checked current
files. No native port, disk-revision check, grant, session/history state or focus
owner is introduced. It is deliberately not wired into application actions until
publication and lifecycle gates permit real moves. Explicit continuation for
unresolved references is not implemented and cannot bypass all-or-block planning.

Seven component tests use the real planner, including both-endpoint moves,
unchanged relative links, unsupported exact module shadowing, repair of an
unchanged import, stale source, unresolved references and escaped markup-like
paths. The fixture retains BOM/CRLF and an astral prefix without source mutation;
it does not claim physical native editing. The affected component/index/planner
run passed95 cases. A separate standalone matching-Chromium fixture passed at
1280/420 pixels with exact proposed text, long-path wrapping, unchanged incoming
focus, stale-list removal and zero page errors; its light-theme image was
inspected. Initial missing-module RED and the corrected lower-priority-shadow
fixture failure remain recorded privately. Full candidate validation is separate.

The final packet passed formatting/lint/strict TypeScript, 1,455 units/114 files,
451 tooling controls/zero skips, 182 matching Chromium, nine Pages/four local D1
and the separate 13-case injected-port product witness. All 2,200 captured inputs
were unchanged through both commands; only formatted Markdown results and the
ignored ledger changed afterward. The initial full run retained two tooling
admission failures caused by inherited umask0002; the same cases and full gate
passed with required process-local umask0077 and unchanged guards/tests. This
adds no native installation, application move workflow or publication acceptance.

The subsequent move preview identifies each repeated reference by its UTF-16
range and highlights it in the exact source context. It lists verified patch
suggestions alongside missing targets that would change meaning. Continuing
past an affected missing target requires acknowledgement of the exact input
snapshot and proposed mapping. Incomplete analysis still blocks the proposal.
The preview runs against supplied snapshots. A move publisher must revalidate
every affected file and retain recoverable per-file results.

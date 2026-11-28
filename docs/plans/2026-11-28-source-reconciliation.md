# Source reconciliation implementation design

Status: Phase 4 engineering design under the approved twelve-phase plan; no merge
or conflict-resolution action is activated. PRODUCT_CONTRACT remains authoritative.

## Task contract

DATA-01/EDIT-01 and plan 4.1–4.20 require exact common-base/local/disk inputs,
automatic disjoint merging, retained ambiguous versions and explicit revision-bound
resolution. The existing interaction currently says “File changed · Saving paused”;
DocumentSessions owns accepted source, AutosaveCoordinator owns persistence and the
observation reservation retains the external version. Extend those owners rather
than add another editor, document registry or writer.

The acceptance case must change real synthetic files independently, preserve both
competing texts through interruption/restart and prove that stale choices cannot
write an original. A dialog that only swaps visible text cannot pass. Dismissing
resolution keeps writes paused. Native React, distribution and cloud sync remain
outside this packet.

## Pure calculation

The unconnected sourceMerge utility uses exact physical line tokens and integer
identities for bounded optimal-alignment comparisons. It preserves original token
strings, rejects ambiguous alignment and touching competing insertion boundaries,
and collapses identical changes. Inputs/output retain the existing 500 KB byte
limit; diff inputs have 4,096 tokens and each matrix has 1 million cells. Budget refusal is an
explicit conflict retaining all three inputs. The output token count is not the
input-token budget. No MDX parsing or character-level speculative merge occurs.

## Separate disk baseline from canonical acknowledgement

A foreign disk source need not have been a canonical editor revision. Giving that
source a fabricated editor revision, or transiently accepting it before accepting
the merged source, would break identity or the single-transaction requirement.

Extend the existing autosave entry with an immutable checked disk baseline:
`{ revision, source }`. Keep the last acknowledged canonical snapshot separately.
The legacy diskRevision observation derives from that baseline. Normal write
receipts and clean external adoption update the baseline together with their
existing state. No additional mutable source authority is created.

A held, settled persistence reservation may reconcile a current accepted snapshot
with a checked foreign baseline and a next accepted snapshot. It must reject stale
source/disk identities, retired/released reservations and invalid revisions.
Reconciliation refuses any unresolved write error or non-durable acknowledgement.
A checked read alone cannot clear publication uncertainty; a separately confirmed,
capture-bound native outcome is required before that state can be resolved.
Source equality optimizations compare against the disk baseline, not an older
canonical acknowledgement: undoing to old saved bytes must still write if the
current disk contains different foreign bytes. New accepted input remains owned
while reservation dispatch is paused. Once released, the ordinary serialized
writer uses the new disk precondition and retains/coalesces subsequent typing.

DocumentSessions must capture the common base as disk data, without inventing a
canonical revision for it. A successful merge becomes one canonical transaction
and one real history event. Recheck the actual surface readiness, source witness,
retained foreign revision and vault/selection generation immediately before that
transaction. A changed input discards the calculation and reconciles current data.

## Durable reconciliation sets

Extend the existing private immutable Recovery store rather than create a parallel
database or encode semantic roles into opaque identifiers. The unconnected native library metadata schema 2
adds an explicit reconciliation identity and role (base/local/external). A separate
terminal resolution record remains future work; no set is currently unpinned. The PNRECOVERY1 envelope remains version1;
metadata schema distinguishes the extension. Legacy schema 1 records retain their
exact serialization/digest and are never rewritten.

Each reconciliation role has its own immutable recovery lineage, derived natively
from the opaque set identity and role. It is written once; ordinary append must
not rotate a protected role. Recovery identities remain distinct from actual
SourceSession identities. Preserve the real session witness when requesting
retention. Do not manufacture editable sessions for recovery copies.

Protection must cover writable-open maintenance, retention repair and ordinary
append, not only the set-writing method. Preflight/publication share the store
lock, and capacity includes complete serialized records plus terminal-record
headroom. Every role binds the same immutable manifest: set identity, name and
all three source digests/byte lengths. A retry with changed external bytes must
refuse even if its local bytes match. Reserve missing-role and terminal capacity
for every partial or unresolved set across ordinary append, migration, maintenance
and restart. A legitimate partial set is incomplete, not corrupt; malformed or
inconsistent manifests fail closed. Idempotent retry requires exact immutable
metadata/source agreement plus a renewed sync/readback, not merely existence.

The library-only `retain_reconciliation` method requires a writable Recovery
handle. No registered command or application caller can invoke it yet. It returns
local/base/external receipts in that order and stops on a non-durable receipt.
Schema1 omission and digest compatibility are pinned by a pre-change 388-byte
fixture, including a strict refusal of a present null extension. Native and
independent witness decoders verify role source hashes/derived lineages; the
frontend catalog validates historical metadata, deep-copies it and warns on
partial/inconsistent sets. Native library tests model partial publication by
retaining fixture roles outside the store; this is not crash/fsync-fault acceptance.

Reuse descriptor-relative private-file checks, lock, no-replace publication,
integrity, fsync/readback and existing 64-record/8 MiB committed-record quotas.
The separately retained legacy recovered.mdx copy preserves ADR008 behavior; this
is not a whole-directory byte cap. Preflight the complete
set before creating records; retain partial publications on later failure. Write
the pending local version first. Never delete existing records to fit a set or
claim both versions durable after a partial/non-durable result. Retention runs
only for actual reconciliation, not every normal autosave. It remains secondary.

Discovery stays read-only. Strict decoders validate schema/role/set consistency,
record identity and exact source bytes. Partial or damaged sets stay visible with
bounded feedback; valid siblings remain recoverable. A terminal record describes
a historical resolution and never authorizes writes to a current file. Restart
shows unresolved recovery sets without guessing an original path or reviving an
old grant. Original-file actions require fresh OS authorization/current checks;
the existing exclusive-copy path remains available.

## Application integration and publication gate

The trusted services retain/read back captured inputs before a resolution can use
them. Late retention completion cannot authorize changed local text, a newer disk
version, document A–B–A selection or a replacement vault. Keep existing close and
uncertain-acquisition protection. Cancellation after publication cannot promise
rollback; no uncertain operation is automatically retried.

Use the existing ProductDialog and notification patterns for the three approved
choices. “Use disk” requires retention of pending local text; “Keep my version”
requires retention of the external text and exact revision validation; “Save my
version as a copy” uses existing scoped exclusive creation. No default winner.

The current native final-check/rename race is proven and remains unresolved.
Journaled preservation of a displaced live inode, leases and conditional cleanup
are investigations, not an approved safe publication protocol. Exchange followed
by copying/unlinking the old inode is not CAS; directory substitution and old or
pending writable descriptors need negative controls. Do not activate automatic
merged writes or replacement resolution on the strength of the pure merger or
recovery records. A materially different writer/retention requirement needs a
concrete owner decision, not an implementation ADR treated as approval.

## Verification order

1. Pure merger expected-output/conflict tests, long-line work bounds, strict types
   and lint; independent review.
2. Persistence-baseline tests: dirty rebase, old-byte undo, own acknowledgement,
   slow/lost receipt, same-source convergence, later typing and stale/released scope.
3. Native recovery schema 1 compatibility/schema 2 integrity, immutable roles,
   partial failure, quota, permission/path negatives and read-only discovery.
4. Trusted retention adapters and controller/history transactions with stale
   source/disk/selection/vault inputs, composition and unresolved close.
5. Independent publication-protocol review and deterministic kernel race controls.
6. Existing shared UI, matching-browser controls, actual registered editor/preview
   permissions and restricted-account installed two-writer/restart journeys.

Use the retained test account for destructive native diagnostics. Preserve its
default recovery data; a run-private app-data profile needs reviewed admission
before another GUI journey if default capacity refuses. Never clear the store or
weaken reserved capacity. Full repository checks, source-bound evidence, checked
commits and exact-head required CI gate delivery. Pure foundations do not close
Phase 4 or establish the Linux milestone.

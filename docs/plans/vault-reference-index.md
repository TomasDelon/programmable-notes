# Dormant file-reference index

The approved Phase7.1–7.4 foundation implements DATA-02, EDIT-01 and REACT-01
analysis over caller-supplied snapshots. It has no application wiring, file reads,
grants, compiler execution, move, journal, writer or source-publication API.
Installed moves and reference preservation remain unimplemented and gated.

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
raw destination. No replacement or apply function is provided.

## Work and retention bounds

Inputs permit at most4,096 catalog paths/snapshots,500,000 UTF-16 units per source,
4,000,000 aggregate retained source/witness-identity units,4,096 edges,100,000 syntax
nodes per source and depth64. Witness identities are separately capped at4,096
units. Existing bracket-density limits remain. Invalid closed shapes, directory-entry objects,
duplicate paths/snapshots, mismatched witness source and over-budget work refuse
or limit analysis explicitly. These input bounds are not process isolation or a
hard real-time parsing guarantee.

## Validation and next boundary

The first33 controls and193 affected cases passed. Independent review then found
MDX child coverage and exact-path shadowing defects plus uncapped witness identity
retention. Four additional genuine RED controls now pass:37 focused and197 affected
cases, with strict TypeScript, ESLint and formatting. Older failing observations
remain retained. Full candidate validation is recorded separately.

The next pure advisory planner must revalidate current context, catalog, exact
source/witnesses and every prospective resolution, including importer-only moves
and newly introduced extension shadows. Proposed patches must retain expected
source/raw lexemes and reject overlaps or incomplete coverage. It must not become
an apply API. Existing-entry moves, multi-file publication, journals and Trash stay
behind the unresolved external-writer publication gate.

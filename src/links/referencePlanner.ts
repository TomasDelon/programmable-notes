import {
  sameSourceWitness,
  validSourceWitness,
  type SourceWitness,
} from '../editor/sourceWitness';
import { isMdxSource, isSupportedSource } from '../sourceTypes';
import {
  indexFileReferences,
  referenceArray,
  referenceDestination,
  referenceRecord,
  referencePath,
  referenceLimits,
  type FileReference,
  type FileReferenceIndex,
  type ReferenceIndexInput,
  type ReferenceIssue,
  type ReferenceSnapshot,
} from './referenceIndex';
import { parseSourceWikilinks } from './workspaceLinks';

export interface ReferenceMapping {
  readonly from: string;
  readonly to: string;
}
export interface ReferencePatch {
  readonly from: number;
  readonly to: number;
  readonly expected: string;
  readonly replacement: string;
}
export interface ReferenceProposal {
  readonly logicalPath: string;
  readonly resultingLogicalPath: string;
  readonly expectedSource: string;
  readonly expectedWitness?: SourceWitness;
  readonly patches: readonly ReferencePatch[];
}
export type ReferencePlanIssue =
  | 'invalid-index'
  | 'invalid-current'
  | 'stale-index'
  | 'coverage'
  | 'unsupported-wikilink'
  | 'invalid-mapping'
  | 'collision'
  | 'source-kind'
  | 'lexical'
  | 'budget'
  | 'prospective-mismatch';
export interface UnresolvedReference {
  readonly sourcePath: string;
  readonly kind: FileReference['kind'];
  readonly from: number;
  readonly to: number;
  readonly raw: string;
  readonly afterMove: 'missing' | 'outside-vault' | 'resolved';
  readonly targetAfterMove?: string;
  readonly affected: boolean;
}
export interface ReferenceMovePreview {
  readonly status: 'proposed' | 'requires-confirmation';
  readonly scope: string;
  readonly generation: number;
  readonly expectedCatalog: readonly string[];
  readonly expectedSources: readonly ReferenceSnapshot[];
  readonly mappings: readonly ReferenceMapping[];
  readonly prospectiveCatalog: readonly string[];
  readonly proposals: readonly ReferenceProposal[];
  readonly unresolved: readonly UnresolvedReference[];
}
export interface ReferenceDiagnostic extends Omit<ReferenceIssue, 'code'> {
  readonly code: ReferenceIssue['code'] | 'unsupported-wikilink';
  readonly sourcePath: string;
  readonly excerpt?: string;
}
export type ReferencePatchPlan =
  | Readonly<{
      status: 'blocked';
      issues: readonly Readonly<{ code: ReferencePlanIssue }>[];
      diagnostics: readonly ReferenceDiagnostic[];
      proposals: readonly ReferenceProposal[];
    }>
  | ReferenceMovePreview;
type Indexed = Extract<FileReferenceIndex, { status: 'indexed' }>;
const edgeKinds = [
  'markdown-link',
  'markdown-image',
  'markdown-definition',
  'module-import',
  'module-export',
];
const edgeStatuses = ['resolved', 'missing', 'external', 'self', 'unsupported'];
const issueCodes = [
  'invalid-input',
  'budget',
  'source-omitted',
  'parse-error',
  'ambiguous-definition',
  'unsupported-url',
  'unsupported-module',
  'workspace-escape',
  'missing-target',
];
function blocked(
  code: ReferencePlanIssue,
  sources: Indexed['sources'] = [],
  wikilinks: readonly ReferenceDiagnostic[] = [],
): ReferencePatchPlan {
  return Object.freeze({
    status: 'blocked',
    issues: Object.freeze([Object.freeze({ code })]),
    diagnostics: Object.freeze([
      ...wikilinks,
      ...sources.flatMap((source) =>
        source.issues.map((issue) =>
          Object.freeze({
            ...issue,
            sourcePath: source.logicalPath,
            ...(source.source !== null &&
            issue.from !== undefined &&
            issue.to !== undefined
              ? {
                  excerpt: source.source.slice(
                    issue.from,
                    Math.min(issue.to, issue.from + 160),
                  ),
                }
              : {}),
          }),
        ),
      ),
    ]),
    proposals: Object.freeze([]),
  });
}
function span(from: unknown, to: unknown, length: number): boolean {
  return (
    typeof from === 'number' &&
    typeof to === 'number' &&
    Number.isSafeInteger(from) &&
    Number.isSafeInteger(to) &&
    from >= 0 &&
    to >= from &&
    to <= length
  );
}
/** Ordinary dense data arrays only; inherited iteration methods are not an input port. */
function dataArray(value: unknown): value is readonly unknown[] {
  return (
    Array.isArray(value) &&
    Object.getPrototypeOf(value) === Array.prototype &&
    referenceArray(value)
  );
}
/** Validate every cached field before comparison: cached data never supplies authority. */
function admittedIndex(index: FileReferenceIndex): index is Indexed {
  if (
    !referenceRecord(index, [
      'status',
      'scope',
      'generation',
      'catalog',
      'sources',
      'edges',
      'complete',
    ]) ||
    index.status !== 'indexed' ||
    typeof index.complete !== 'boolean' ||
    typeof index.scope !== 'string' ||
    !index.scope ||
    index.scope.length > 256 ||
    !Number.isSafeInteger(index.generation) ||
    index.generation < 0 ||
    !dataArray(index.catalog) ||
    !dataArray(index.sources) ||
    !dataArray(index.edges)
  )
    return false;
  const catalog = new Set<string>();
  for (const path of index.catalog) {
    if (!referencePath(path) || catalog.has(path)) return false;
    catalog.add(path);
  }
  const sources = new Map<string, string | null>();
  let units = 0,
    diagnostics = 0;
  for (const source of index.sources) {
    if (
      !referenceRecord(
        source,
        ['logicalPath', 'source', 'coverage', 'issues'],
        ['witness'],
      ) ||
      !referencePath(source.logicalPath) ||
      !isSupportedSource(source.logicalPath) ||
      !catalog.has(source.logicalPath) ||
      sources.has(source.logicalPath) ||
      !['complete', 'limited', 'omitted'].includes(source.coverage) ||
      !Array.isArray(source.issues) ||
      source.issues.length >
        referenceLimits.edges + referenceLimits.catalog - diagnostics ||
      !dataArray(source.issues)
    )
      return false;
    diagnostics += source.issues.length;
    if (source.source === null) {
      if (source.coverage !== 'omitted' || Object.hasOwn(source, 'witness'))
        return false;
    } else if (
      typeof source.source !== 'string' ||
      source.source.length > referenceLimits.source ||
      (units += source.source.length) > referenceLimits.total
    )
      return false;
    if (Object.hasOwn(source, 'witness')) {
      if (
        !referenceRecord(source.witness, [
          'sessionId',
          'editorRevision',
          'source',
        ]) ||
        !validSourceWitness(source.witness) ||
        source.witness.source !== source.source ||
        source.witness.sessionId.length > referenceLimits.identity ||
        (units += source.witness.sessionId.length) > referenceLimits.total
      )
        return false;
    }
    for (const issue of source.issues) {
      if (
        !referenceRecord(issue, ['code'], ['from', 'to']) ||
        typeof issue.code !== 'string' ||
        !issueCodes.includes(issue.code) ||
        Object.hasOwn(issue, 'from') !== Object.hasOwn(issue, 'to') ||
        (Object.hasOwn(issue, 'from') &&
          !span(issue.from, issue.to, source.source?.length ?? 0))
      )
        return false;
    }
    sources.set(source.logicalPath, source.source);
  }
  const lastEnd = new Map<string, number>();
  for (const edge of index.edges) {
    if (
      !referenceRecord(
        edge,
        ['sourcePath', 'kind', 'from', 'to', 'raw', 'status'],
        ['targetPath', 'issue'],
      ) ||
      typeof edge.sourcePath !== 'string' ||
      !sources.has(edge.sourcePath) ||
      !edgeKinds.includes(edge.kind) ||
      !edgeStatuses.includes(edge.status) ||
      typeof edge.raw !== 'string' ||
      edge.raw.length > referenceLimits.source
    )
      return false;
    const source = sources.get(edge.sourcePath);
    if (
      typeof source !== 'string' ||
      !span(edge.from, edge.to, source.length) ||
      edge.from === edge.to ||
      source.slice(edge.from, edge.to) !== edge.raw ||
      edge.from < (lastEnd.get(edge.sourcePath) ?? 0)
    )
      return false;
    lastEnd.set(edge.sourcePath, edge.to);
    if (
      Object.hasOwn(edge, 'targetPath') &&
      (!referencePath(edge.targetPath) || !catalog.has(edge.targetPath))
    )
      return false;
    if (
      Object.hasOwn(edge, 'issue') &&
      (typeof edge.issue !== 'string' || !issueCodes.includes(edge.issue))
    )
      return false;
    if (edge.status === 'resolved' && !Object.hasOwn(edge, 'targetPath'))
      return false;
  }
  return true;
}
/** Only called on bounded, closed data with no accessors or recursive values. */
function equalData(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) || Array.isArray(b))
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, i) => equalData(item, b[i]))
    );
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const left = Object.getOwnPropertyDescriptors(a),
    right = Object.getOwnPropertyDescriptors(b),
    keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every(
      (key) =>
        Object.hasOwn(right, key) &&
        equalData(left[key]!.value, right[key]!.value),
    )
  );
}
function coverage(index: Indexed, prospective = false): boolean {
  if (
    (!prospective && !index.complete) ||
    index.sources.some((source) => source.coverage === 'omitted')
  )
    return false;
  const allowed = (issue: string) =>
    issue === 'missing-target' || (prospective && issue === 'workspace-escape');
  return (
    index.sources.every((source) =>
      source.issues.every((issue) => allowed(issue.code)),
    ) && index.edges.every((edge) => !edge.issue || allowed(edge.issue))
  );
}
function ancestorsCollide(paths: readonly string[]): boolean {
  const all = new Set(paths);
  if (all.size !== paths.length) return true;
  return paths.some((path) => {
    const parts = path.split('/');
    parts.pop();
    while (parts.length) {
      if (all.has(parts.join('/'))) return true;
      parts.pop();
    }
    return false;
  });
}
function sourceKind(path: string): string | null {
  return isSupportedSource(path)
    ? path.slice(path.lastIndexOf('.') + 1).toLowerCase()
    : null;
}
function relativePath(importer: string, target: string): string {
  const from = importer.split('/').slice(0, -1),
    to = target.split('/');
  let common = 0;
  while (
    common < from.length &&
    common < to.length &&
    from[common] === to[common]
  )
    common++;
  const prefix = '../'.repeat(from.length - common),
    tail = to.slice(common).join('/');
  return prefix ? prefix + tail : './' + tail;
}
function lexicalPath(path: string): boolean {
  return (
    path.length <= 4096 &&
    !/[\s%&\\?#'"<>`\uD800-\uDFFF]/u.test(path) &&
    !Array.from(path).some((character) => {
      const code = character.codePointAt(0)!;
      return code < 32 || code === 127;
    })
  );
}
function sameSyntax(
  old: FileReference,
  next: FileReference,
  path: string,
  from = old.from,
  to = old.to,
  raw = old.raw,
): boolean {
  return (
    next.sourcePath === path &&
    next.kind === old.kind &&
    next.from === from &&
    next.to === to &&
    next.raw === raw
  );
}
function expectedSnapshots(index: Indexed): readonly ReferenceSnapshot[] {
  return Object.freeze(
    index.sources.map((source) =>
      Object.freeze({
        logicalPath: source.logicalPath,
        source: source.source!,
        ...(source.witness
          ? { witness: Object.freeze({ ...source.witness }) }
          : {}),
      }),
    ),
  );
}

/** Hypothetical string patches only. Matching supplied copies cannot prove filesystem freshness. */
export function proposeReferencePatches(
  index: FileReferenceIndex,
  current: ReferenceIndexInput,
  mappings: readonly ReferenceMapping[],
): ReferencePatchPlan {
  if (!admittedIndex(index)) return blocked('invalid-index');
  if (!dataArray(mappings)) return blocked('invalid-mapping');
  const moves = new Map<string, string>(),
    destinations = new Set<string>(),
    copiedMappings: ReferenceMapping[] = [];
  for (const mapping of mappings) {
    if (
      !referenceRecord(mapping, ['from', 'to']) ||
      !referencePath(mapping.from) ||
      !referencePath(mapping.to) ||
      mapping.from === mapping.to ||
      moves.has(mapping.from) ||
      destinations.has(mapping.to)
    )
      return blocked('invalid-mapping');
    moves.set(mapping.from, mapping.to);
    destinations.add(mapping.to);
    copiedMappings.push(Object.freeze({ from: mapping.from, to: mapping.to }));
  }
  if (
    !referenceRecord(current, ['scope', 'generation', 'catalog', 'sources']) ||
    !dataArray(current.catalog) ||
    !dataArray(current.sources)
  )
    return blocked('invalid-current');
  const fresh = indexFileReferences(current);
  if (fresh.status !== 'indexed') return blocked('invalid-current');
  if (!equalData(index, fresh)) return blocked('stale-index');
  // Explicit witness-presence and field comparison, without invoking a SourceSession.
  for (let i = 0; i < fresh.sources.length; i++) {
    const before = index.sources[i]!.witness,
      now = fresh.sources[i]!.witness;
    if (
      Boolean(before) !== Boolean(now) ||
      (before && now && !sameSourceWitness(before, now))
    )
      return blocked('stale-index');
  }
  const wikilinks: ReferenceDiagnostic[] = [];
  for (const source of fresh.sources) {
    if (source.source === null || !isMdxSource(source.logicalPath)) continue;
    try {
      for (const span of parseSourceWikilinks(
        source.source,
        source.logicalPath,
      )) {
        if (wikilinks.length >= referenceLimits.edges) return blocked('budget');
        wikilinks.push(
          Object.freeze({
            code: 'unsupported-wikilink',
            sourcePath: source.logicalPath,
            from: span.from,
            to: span.to,
            excerpt: span.raw,
          }),
        );
      }
    } catch {
      return blocked('coverage', fresh.sources, wikilinks);
    }
  }
  if (!coverage(fresh)) return blocked('coverage', fresh.sources, wikilinks);
  if (wikilinks.length) return blocked('unsupported-wikilink', [], wikilinks);
  if (ancestorsCollide(fresh.catalog)) return blocked('collision');
  const catalog = new Set(fresh.catalog),
    mapped = (path: string) => moves.get(path) ?? path;
  for (const [from, to] of moves) {
    if (!catalog.has(from)) return blocked('invalid-mapping');
    if (catalog.has(to)) return blocked('collision');
    if (sourceKind(from) !== sourceKind(to)) return blocked('source-kind');
  }
  const prospectiveCatalog = fresh.catalog.map(mapped);
  if (ancestorsCollide(prospectiveCatalog)) return blocked('collision');
  const snapshots = expectedSnapshots(fresh);
  const prospective: ReferenceIndexInput = {
    scope: fresh.scope,
    generation: fresh.generation,
    catalog: prospectiveCatalog,
    sources: snapshots.map((source) => ({
      logicalPath: mapped(source.logicalPath),
      source: source.source,
    })),
  };
  const intermediate = indexFileReferences(prospective);
  if (
    intermediate.status !== 'indexed' ||
    !coverage(intermediate, true) ||
    intermediate.edges.length !== fresh.edges.length
  )
    return blocked('prospective-mismatch');
  const patches = new Map<string, ReferencePatch[]>();
  const unresolved: UnresolvedReference[] = [];
  let patchCount = 0,
    replacementUnits = 0;
  for (let i = 0; i < fresh.edges.length; i++) {
    const edge = fresh.edges[i]!,
      next = intermediate.edges[i]!,
      newPath = mapped(edge.sourcePath);
    if (!sameSyntax(edge, next, newPath))
      return blocked('prospective-mismatch');
    if (edge.status === 'missing') {
      if (
        next.status !== 'missing' &&
        next.status !== 'resolved' &&
        next.issue !== 'workspace-escape'
      )
        return blocked('prospective-mismatch');
      // Identical normalized bases give extensionless imports the same ordered
      // candidates. The prospective index detects any newly available candidate.
      const destination = edge.kind.startsWith('module-')
        ? edge.raw
        : edge.raw.split(/[?#]/, 1)[0]!;
      unresolved.push(
        Object.freeze({
          sourcePath: edge.sourcePath,
          kind: edge.kind,
          from: edge.from,
          to: edge.to,
          raw: edge.raw,
          afterMove:
            next.status === 'resolved'
              ? 'resolved'
              : next.status === 'missing'
                ? 'missing'
                : 'outside-vault',
          ...(next.targetPath ? { targetAfterMove: next.targetPath } : {}),
          affected:
            next.status !== 'missing' ||
            referenceDestination(edge.sourcePath, destination) !==
              referenceDestination(newPath, destination),
        }),
      );
      continue;
    }
    if (edge.status !== 'resolved') {
      if (next.status !== edge.status || next.targetPath !== edge.targetPath)
        return blocked('prospective-mismatch');
      continue;
    }
    const target = mapped(edge.targetPath!);
    if (next.status === 'resolved' && next.targetPath === target) continue;
    const replacement = relativePath(newPath, target);
    if (!lexicalPath(replacement)) return blocked('lexical');
    const suffix = edge.kind.startsWith('module-')
        ? -1
        : edge.raw.search(/[?#]/),
      length = suffix < 0 ? edge.raw.length : suffix;
    if (length === 0) return blocked('prospective-mismatch');
    const patch = Object.freeze({
      from: edge.from,
      to: edge.from + length,
      expected: edge.raw.slice(0, length),
      replacement,
    });
    if (
      ++patchCount > referenceLimits.edges ||
      (replacementUnits += replacement.length) > referenceLimits.total
    )
      return blocked('budget');
    const list = patches.get(edge.sourcePath) ?? [];
    list.push(patch);
    patches.set(edge.sourcePath, list);
  }
  // Check every size/overlap before constructing any candidate source strings.
  let total = 0;
  for (const source of snapshots) {
    const list = patches.get(source.logicalPath) ?? [];
    list.sort((a, b) => a.from - b.from);
    let previous = -1,
      delta = 0;
    for (const patch of list) {
      if (
        !span(patch.from, patch.to, source.source.length) ||
        patch.from === patch.to ||
        patch.from < previous ||
        source.source.slice(patch.from, patch.to) !== patch.expected
      )
        return blocked('prospective-mismatch');
      previous = patch.to;
      delta += patch.replacement.length - (patch.to - patch.from);
    }
    const length = source.source.length + delta;
    if (
      length > referenceLimits.source ||
      (total += length + (source.witness?.sessionId.length ?? 0)) >
        referenceLimits.total
    )
      return blocked('budget');
  }
  const candidates: ReferenceSnapshot[] = snapshots.map((source) => {
    const parts: string[] = [],
      list = patches.get(source.logicalPath) ?? [];
    let cursor = 0;
    for (const patch of list) {
      parts.push(source.source.slice(cursor, patch.from), patch.replacement);
      cursor = patch.to;
    }
    parts.push(source.source.slice(cursor));
    return { logicalPath: mapped(source.logicalPath), source: parts.join('') };
  });
  const final = indexFileReferences({ ...prospective, sources: candidates });
  if (
    final.status !== 'indexed' ||
    !coverage(final, true) ||
    final.edges.length !== fresh.edges.length
  )
    return blocked('prospective-mismatch');
  for (let i = 0; i < fresh.edges.length; i++) {
    const edge = fresh.edges[i]!,
      next = final.edges[i]!,
      list = patches.get(edge.sourcePath) ?? [];
    let from = edge.from,
      to = edge.to;
    for (const patch of list) {
      const delta = patch.replacement.length - (patch.to - patch.from);
      if (patch.to <= edge.from) from += delta;
      if (patch.to <= edge.to) to += delta;
    }
    const candidate = candidates.find(
      (source) => source.logicalPath === mapped(edge.sourcePath),
    )!;
    if (
      !sameSyntax(
        edge,
        next,
        mapped(edge.sourcePath),
        from,
        to,
        candidate.source.slice(from, to),
      )
    )
      return blocked('prospective-mismatch');
    const unpatched = intermediate.edges[i]!;
    if (
      edge.status === 'resolved'
        ? next.status !== 'resolved' ||
          next.targetPath !== mapped(edge.targetPath!)
        : next.status !== unpatched.status ||
          next.issue !== unpatched.issue ||
          next.raw !== edge.raw ||
          next.targetPath !== unpatched.targetPath
    )
      return blocked('prospective-mismatch');
  }
  const proposals = snapshots
    .filter(
      (source) =>
        moves.has(source.logicalPath) || patches.has(source.logicalPath),
    )
    .map((source) =>
      Object.freeze({
        logicalPath: source.logicalPath,
        resultingLogicalPath: mapped(source.logicalPath),
        expectedSource: source.source,
        ...(source.witness ? { expectedWitness: source.witness } : {}),
        patches: Object.freeze(patches.get(source.logicalPath) ?? []),
      }),
    );
  return Object.freeze({
    status: unresolved.some((edge) => edge.affected)
      ? 'requires-confirmation'
      : 'proposed',
    unresolved: Object.freeze(unresolved),
    scope: fresh.scope,
    generation: fresh.generation,
    expectedCatalog: Object.freeze([...fresh.catalog]),
    expectedSources: snapshots,
    mappings: Object.freeze(copiedMappings),
    prospectiveCatalog: Object.freeze(prospectiveCatalog),
    proposals: Object.freeze(proposals),
  });
}

/** An acknowledgement concerns this exact validated preview and carries no file authority. */
export function sameReferencePreviewInputs(
  a: ReferenceMovePreview,
  b: ReferenceMovePreview,
): boolean {
  return (
    a.scope === b.scope &&
    a.generation === b.generation &&
    equalData(a.expectedCatalog, b.expectedCatalog) &&
    equalData(a.expectedSources, b.expectedSources) &&
    equalData(a.mappings, b.mappings)
  );
}

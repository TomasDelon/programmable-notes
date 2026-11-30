import {
  jsxLanguage,
  tsxLanguage,
  typescriptLanguage,
} from '@codemirror/lang-javascript';
import { resolveFile } from '../compiler/resolve';
import {
  sameSourceWitness,
  validSourceWitness,
  type SourceWitness,
} from '../editor/sourceWitness';
import {
  isMdxSource,
  isSupportedSource,
  javascriptLoader,
} from '../sourceTypes';
import { withinLinkAnalysisBudget } from './parse';
import { parseNoteReferenceSyntax } from './workspaceLinks';

/** Vault-relative base path, before the module resolver tries its ordered suffixes. */
export function referenceDestination(
  importer: string,
  destination: string,
): string | null {
  const parts = importer.split('/').slice(0, -1);
  for (const part of destination.split('/')) {
    if (part === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else if (part !== '.') parts.push(part);
  }
  return parts.join('/');
}

export interface ReferenceSnapshot {
  readonly logicalPath: string;
  readonly source: string;
  readonly witness?: SourceWitness;
}
export interface ReferenceIndexInput {
  readonly scope: string;
  readonly generation: number;
  readonly catalog: readonly string[];
  readonly sources: readonly ReferenceSnapshot[];
}
export type ReferenceIssueCode =
  | 'invalid-input'
  | 'budget'
  | 'source-omitted'
  | 'parse-error'
  | 'ambiguous-definition'
  | 'unsupported-url'
  | 'unsupported-module'
  | 'workspace-escape'
  | 'missing-target';
export interface ReferenceIssue {
  readonly code: ReferenceIssueCode;
  readonly from?: number;
  readonly to?: number;
}
export interface FileReference {
  readonly sourcePath: string;
  readonly kind:
    | 'markdown-link'
    | 'markdown-image'
    | 'markdown-definition'
    | 'module-import'
    | 'module-export';
  /** Exact destination only, excluding quote/angle/title delimiters. UTF-16 offsets. */
  readonly from: number;
  readonly to: number;
  readonly raw: string;
  readonly status: 'resolved' | 'missing' | 'external' | 'self' | 'unsupported';
  readonly targetPath?: string;
  readonly issue?: ReferenceIssueCode;
}
export interface ReferenceSource {
  readonly logicalPath: string;
  readonly source: string | null;
  readonly witness?: SourceWitness;
  readonly coverage: 'complete' | 'limited' | 'omitted';
  readonly issues: readonly ReferenceIssue[];
}
export type FileReferenceIndex =
  | Readonly<{
      status: 'indexed';
      scope: string;
      generation: number;
      catalog: readonly string[];
      sources: readonly ReferenceSource[];
      edges: readonly FileReference[];
      /** Supported-grammar/source coverage; known missing targets may remain. */
      complete: boolean;
    }>
  | Readonly<{
      status: 'refused';
      sources: readonly ReferenceSource[];
      edges: readonly FileReference[];
      issues: readonly ReferenceIssue[];
    }>;
const MAX_CATALOG = 4096,
  MAX_SOURCE = 500_000,
  MAX_TOTAL = 4_000_000,
  MAX_EDGES = 4096,
  MAX_IDENTITY = 4096;
const MAX_NODES = 100_000,
  MAX_DEPTH = 64;
const opaqueNoteNodes = new Set([
  'mdxjsEsm',
  'mdxFlowExpression',
  'mdxTextExpression',
  'code',
  'inlineCode',
  'math',
  'inlineMath',
  'html',
]);
function closed(
  value: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  const keys = Reflect.ownKeys(value);
  return (
    keys.every(
      (key) =>
        typeof key === 'string' &&
        [...required, ...optional].includes(key) &&
        'value' in Object.getOwnPropertyDescriptor(value, key)!,
    ) && required.every((key) => Object.hasOwn(value, key))
  );
}
function boundedArray(value: unknown): value is readonly unknown[] {
  return (
    Array.isArray(value) &&
    value.length <= MAX_CATALOG &&
    Reflect.ownKeys(value).length === value.length + 1 &&
    Array.from({ length: value.length }, (_, i) =>
      Object.getOwnPropertyDescriptor(value, String(i)),
    ).every((item) => item && 'value' in item)
  );
}
function hasControl(value: string): boolean {
  return Array.from(value).some((character) => {
    const code = character.codePointAt(0)!;
    return code < 32 || code === 127;
  });
}
function validPath(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 4096 &&
    !hasControl(value) &&
    !/[\\\uD800-\uDFFF]/u.test(value) &&
    new TextEncoder().encode(value).length <= 4096 &&
    value.split('/').length <= 17 &&
    value
      .split('/')
      .every(
        (part) =>
          part &&
          part !== '.' &&
          part !== '..' &&
          !['.git', 'node_modules', '.programmable-notes'].includes(part),
      )
  );
}
function issue(
  code: ReferenceIssueCode,
  from?: number,
  to?: number,
): ReferenceIssue {
  return Object.freeze({ code, ...(from === undefined ? {} : { from, to }) });
}
function refused(code: ReferenceIssueCode): FileReferenceIndex {
  return Object.freeze({
    status: 'refused',
    sources: Object.freeze([]),
    edges: Object.freeze([]),
    issues: Object.freeze([issue(code)]),
  });
}
function range(
  from: number | undefined,
  to: number | undefined,
  length: number,
): boolean {
  return (
    Number.isSafeInteger(from) &&
    Number.isSafeInteger(to) &&
    from! >= 0 &&
    to! >= from! &&
    to! <= length
  );
}
type NoteNode = {
  type: string;
  value?: string;
  identifier?: string;
  url?: string;
  children?: readonly NoteNode[];
  position?: { start?: { offset?: number }; end?: { offset?: number } };
};
type JsNode = ReturnType<typeof jsxLanguage.parser.parse>['topNode'];
class AnalysisLimit extends Error {}
class InvalidSyntax extends Error {}

/** Pure supplied-string analysis. No native reads, session mutation or publication. */
export function indexFileReferences(
  input: ReferenceIndexInput,
): FileReferenceIndex {
  if (
    !closed(input, ['scope', 'generation', 'catalog', 'sources']) ||
    typeof input.scope !== 'string' ||
    !input.scope ||
    input.scope.length > 256 ||
    !Number.isSafeInteger(input.generation) ||
    input.generation < 0 ||
    !boundedArray(input.catalog) ||
    !boundedArray(input.sources)
  )
    return refused('invalid-input');
  const paths = new Set<string>();
  for (const path of input.catalog) {
    if (!validPath(path) || paths.has(path)) return refused('invalid-input');
    paths.add(path);
  }
  const snapshots = new Map<string, ReferenceSnapshot>();
  let units = 0;
  for (const snapshot of input.sources) {
    if (
      !closed(snapshot, ['logicalPath', 'source'], ['witness']) ||
      !validPath(snapshot.logicalPath) ||
      !isSupportedSource(snapshot.logicalPath) ||
      !paths.has(snapshot.logicalPath) ||
      snapshots.has(snapshot.logicalPath) ||
      typeof snapshot.source !== 'string'
    )
      return refused('invalid-input');
    if (
      snapshot.source.length > MAX_SOURCE ||
      (units += snapshot.source.length) > MAX_TOTAL
    )
      return refused('budget');
    if (
      snapshot.witness !== undefined &&
      (!closed(snapshot.witness, ['sessionId', 'editorRevision', 'source']) ||
        !validSourceWitness(snapshot.witness) ||
        !sameSourceWitness(snapshot.witness, {
          ...snapshot.witness,
          source: snapshot.source,
        }))
    )
      return refused('invalid-input');
    if (
      snapshot.witness !== undefined &&
      (snapshot.witness.sessionId.length > MAX_IDENTITY ||
        (units += snapshot.witness.sessionId.length) > MAX_TOTAL)
    )
      return refused('budget');
    snapshots.set(snapshot.logicalPath, snapshot);
  }
  const moduleFiles: Record<string, string> = Object.fromEntries(
    input.catalog.map((path) => [path, '']),
  );
  const sources: ReferenceSource[] = [],
    edges: FileReference[] = [];
  for (const path of input.catalog) {
    if (!isSupportedSource(path)) continue;
    const snapshot = snapshots.get(path);
    if (!snapshot) {
      sources.push(
        Object.freeze({
          logicalPath: path,
          source: null,
          coverage: 'omitted',
          issues: Object.freeze([issue('source-omitted')]),
        }),
      );
      continue;
    }
    const source = snapshot.source,
      found: FileReference[] = [],
      issues: ReferenceIssue[] = [];
    let limited = false,
      syntaxNodes = 0;
    function noteIssue(code: ReferenceIssueCode, from?: number, to?: number) {
      issues.push(issue(code, from, to));
      if (code !== 'missing-target') limited = true;
    }
    function add(
      kind: FileReference['kind'],
      from: number,
      to: number,
      module: boolean,
      unsupported?: ReferenceIssueCode,
    ) {
      if (!range(from, to, source.length) || from === to)
        throw new InvalidSyntax();
      const raw = source.slice(from, to);
      let status: FileReference['status'] = 'unsupported',
        targetPath: string | undefined,
        problem = unsupported;
      if (!problem) {
        if (
          /^[a-z][a-z0-9+.-]*:/i.test(raw) ||
          raw.startsWith('//') ||
          (module && !raw.startsWith('.') && !raw.startsWith('/'))
        )
          status = 'external';
        else if (!module && /^[#?]/.test(raw)) status = 'self';
        else if (
          /[\\&%\s<>\uD800-\uDFFF]/u.test(raw) ||
          hasControl(raw) ||
          raw.startsWith('/') ||
          (module && !raw.startsWith('./') && !raw.startsWith('../'))
        )
          problem = module ? 'unsupported-module' : 'unsupported-url';
        else {
          const destination = module ? raw : raw.split(/[?#]/, 1)[0]!;
          const intended = referenceDestination(path, destination);
          if (intended === null) problem = 'workspace-escape';
          if (
            !problem &&
            (!destination || destination.split('/').some((part) => !part))
          )
            problem = module ? 'unsupported-module' : 'unsupported-url';
          if (!problem) {
            if (module) {
              if (/[?#]/.test(raw)) problem = 'unsupported-module';
              else {
                try {
                  targetPath = resolveFile(raw, path, moduleFiles);
                  if (!isSupportedSource(targetPath))
                    problem = 'unsupported-module';
                } catch {
                  /* Confirmed absent from the supplied catalog. */
                }
              }
            } else {
              if (intended !== null && paths.has(intended))
                targetPath = intended;
            }
            if (!problem) {
              status = targetPath ? 'resolved' : 'missing';
              if (!targetPath) problem = 'missing-target';
            }
          }
        }
      }
      if (problem) noteIssue(problem, from, to);
      found.push(
        Object.freeze({
          sourcePath: path,
          kind,
          from,
          to,
          raw,
          status,
          ...(targetPath ? { targetPath } : {}),
          ...(problem ? { issue: problem } : {}),
        }),
      );
      if (edges.length + found.length > MAX_EDGES) throw new AnalysisLimit();
    }
    function modules(text: string, base: number, depthOffset = 0) {
      const loader = javascriptLoader(path),
        language =
          loader === 'ts'
            ? typescriptLanguage
            : loader === 'tsx'
              ? tsxLanguage
              : jsxLanguage;
      const tree = language.parser.parse(text);
      const stack: { node: JsNode; depth: number }[] = [
        { node: tree.topNode, depth: depthOffset },
      ];
      while (stack.length) {
        const { node, depth } = stack.pop()!;
        if (++syntaxNodes > MAX_NODES || depth > MAX_DEPTH)
          throw new AnalysisLimit();
        if (node.type.isError) throw new InvalidSyntax();
        if (node.name === 'DynamicImport' || node.name === 'ImportType')
          noteIssue('unsupported-module', base + node.from, base + node.to);
        if (
          node.name === 'CallExpression' &&
          node.firstChild?.name === 'VariableName' &&
          text.slice(node.firstChild.from, node.firstChild.to) === 'require'
        )
          noteIssue('unsupported-module', base + node.from, base + node.to);
        if (
          node.name === 'ImportDeclaration' ||
          node.name === 'ExportDeclaration'
        ) {
          if (node.parent?.name !== 'Script') throw new InvalidSyntax();
          const children: JsNode[] = [];
          for (let child = node.firstChild; child; child = child.nextSibling)
            if (!['LineComment', 'BlockComment'].includes(child.name))
              children.push(child);
          const strings = children.filter(
            (child, i) =>
              child.name === 'String' &&
              (children[i - 1]?.name === 'from' ||
                (node.name === 'ImportDeclaration' &&
                  children[i - 1]?.name === 'import')),
          );
          if (strings.length > 1) throw new InvalidSyntax();
          const destination = strings[0];
          if (destination) {
            const raw = text.slice(destination.from, destination.to),
              quote = raw[0];
            if (
              !['"', "'"].includes(quote ?? '') ||
              raw.at(-1) !== quote ||
              /[\r\n]/.test(raw)
            )
              throw new InvalidSyntax();
            add(
              node.name === 'ImportDeclaration'
                ? 'module-import'
                : 'module-export',
              base + destination.from + 1,
              base + destination.to - 1,
              true,
              raw.includes('\\') ? 'unsupported-module' : undefined,
            );
          } else if (
            node.name === 'ImportDeclaration' ||
            children.some((child) => child.name === 'from')
          )
            noteIssue('unsupported-module', base + node.from, base + node.to);
        }
        for (let child = node.lastChild; child; child = child.prevSibling)
          stack.push({ node: child, depth: depth + 1 });
      }
    }
    try {
      if (isMdxSource(path)) {
        if (!withinLinkAnalysisBudget(source)) throw new AnalysisLimit();
        const parsed = parseNoteReferenceSyntax(source, path),
          definitions = new Map<string, number>(),
          owners = new Map<string, NoteNode>();
        const ownerKey = (type: string, from: number, to: number) =>
          `${type}:${from}:${to}`;
        const stack: { node: NoteNode; depth: number; opaque: boolean }[] = [
          { node: parsed.tree, depth: 0, opaque: false },
        ];
        while (stack.length) {
          const { node, depth, opaque } = stack.pop()!;
          if (++syntaxNodes > MAX_NODES || depth > MAX_DEPTH)
            throw new AnalysisLimit();
          const from = node.position?.start?.offset,
            to = node.position?.end?.offset;
          if (!range(from, to, source.length)) throw new InvalidSyntax();
          if (!opaque && ['link', 'image', 'definition'].includes(node.type))
            owners.set(ownerKey(node.type, from!, to!), node);
          if (!opaque && node.type === 'definition' && node.identifier) {
            const id = node.identifier.toUpperCase();
            definitions.set(id, (definitions.get(id) ?? 0) + 1);
          }
          if (!opaque && node.type === 'mdxjsEsm') {
            if (
              depth !== 1 ||
              typeof node.value !== 'string' ||
              source.slice(from, to) !== node.value
            )
              throw new InvalidSyntax();
            modules(node.value, from!, depth);
          }
          for (const child of node.children ?? [])
            stack.push({
              node: child,
              depth: depth + 1,
              opaque: opaque || opaqueNoteNodes.has(node.type),
            });
        }
        const seenOwners = new Set<string>();
        for (const token of parsed.tokens) {
          if (
            !range(token.ownerFrom, token.ownerTo, source.length) ||
            token.from < token.ownerFrom! ||
            token.to > token.ownerTo!
          )
            throw new InvalidSyntax();
          const key = ownerKey(
            token.nodeType,
            token.ownerFrom!,
            token.ownerTo!,
          );
          if (!owners.has(key)) throw new InvalidSyntax();
          if (seenOwners.has(key)) throw new InvalidSyntax();
          seenOwners.add(key);
          const kind =
            token.nodeType === 'link'
              ? 'markdown-link'
              : token.nodeType === 'image'
                ? 'markdown-image'
                : token.nodeType === 'definition'
                  ? 'markdown-definition'
                  : null;
          if (!kind) throw new InvalidSyntax();
          const duplicate =
            typeof token.identifier === 'string' &&
            (definitions.get(token.identifier.toUpperCase()) ?? 0) > 1;
          const unsupported = duplicate
            ? 'ambiguous-definition'
            : source.slice(token.from, token.to) !== token.url
              ? 'unsupported-url'
              : undefined;
          add(kind, token.from, token.to, false, unsupported);
        }
        for (const [key, node] of owners) {
          if (
            !seenOwners.has(key) &&
            (typeof node.url !== 'string' ||
              !/^(?:[a-z][a-z0-9+.-]*:|\/\/|#|\?)/i.test(node.url))
          )
            noteIssue(
              'unsupported-url',
              node.position!.start!.offset,
              node.position!.end!.offset,
            );
        }
      } else modules(source, 0);
    } catch (reason) {
      if (
        reason instanceof AnalysisLimit &&
        edges.length + found.length > MAX_EDGES
      )
        return refused('budget');
      found.length = 0;
      issues.length = 0;
      noteIssue(reason instanceof AnalysisLimit ? 'budget' : 'parse-error');
    }
    found.sort((a, b) => a.from - b.from);
    edges.push(...found);
    sources.push(
      Object.freeze({
        logicalPath: path,
        source,
        ...(snapshot.witness
          ? { witness: Object.freeze({ ...snapshot.witness }) }
          : {}),
        coverage: limited ? 'limited' : 'complete',
        issues: Object.freeze(issues),
      }),
    );
  }
  return Object.freeze({
    status: 'indexed',
    scope: input.scope,
    generation: input.generation,
    catalog: Object.freeze([...input.catalog]),
    sources: Object.freeze(sources),
    edges: Object.freeze(edges),
    complete: sources.every((item) => item.coverage === 'complete'),
  });
}

/** Shared admission policy for dormant, supplied-data advisory analysis only. */
export {
  closed as referenceRecord,
  boundedArray as referenceArray,
  validPath as referencePath,
};
export const referenceLimits = Object.freeze({
  catalog: MAX_CATALOG,
  source: MAX_SOURCE,
  total: MAX_TOTAL,
  edges: MAX_EDGES,
  identity: MAX_IDENTITY,
});

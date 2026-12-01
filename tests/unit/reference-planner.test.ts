// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import * as referenceIndex from '../../src/links/referenceIndex';
import { isSupportedSource } from '../../src/sourceTypes';
import { proposeReferencePatches } from '../../src/links/referencePlanner';
import type { ReferenceIndexInput } from '../../src/links/referenceIndex';

function input(files: Record<string, string | null>): ReferenceIndexInput {
  return {
    scope: 'vault-context',
    generation: 4,
    catalog: Object.keys(files),
    sources: Object.entries(files)
      .filter(([path, text]) => isSupportedSource(path) && text !== null)
      .map(([logicalPath, source]) => ({ logicalPath, source: source! })),
  };
}
function indexed(current: ReferenceIndexInput) {
  const index = referenceIndex.indexFileReferences(current);
  if (index.status !== 'indexed') throw Error('fixture refused');
  return index;
}
function proposed(
  current: ReferenceIndexInput,
  mappings: readonly { from: string; to: string }[],
) {
  const result = proposeReferencePatches(indexed(current), current, mappings);
  if (result.status !== 'proposed')
    throw Error('Expected advisory plan: ' + JSON.stringify(result));
  return result;
}
function candidate(plan: ReturnType<typeof proposed>, path: string) {
  const source = plan.expectedSources.find(
    (s) => s.logicalPath === path,
  )!.source;
  const proposal = plan.proposals.find((p) => p.logicalPath === path);
  let result = source;
  for (const patch of [...(proposal?.patches ?? [])].reverse()) {
    expect(result.slice(patch.from, patch.to)).toBe(patch.expected);
    result =
      result.slice(0, patch.from) + patch.replacement + result.slice(patch.to);
  }
  return result;
}
function blocked(
  index: Parameters<typeof proposeReferencePatches>[0],
  current: ReferenceIndexInput,
  mappings: Parameters<typeof proposeReferencePatches>[2],
) {
  const result = proposeReferencePatches(index, current, mappings);
  expect(result.status).toBe('blocked');
  expect(result.proposals).toEqual([]);
  return result;
}

describe('pure exact-source advisory reference patches', () => {
  it.each([
    ['target', [{ from: 'a.md', to: 'archive/a.md' }], '../archive/a.md'],
    [
      'importer',
      [{ from: 'notes/start.md', to: 'deep/notes/start.md' }],
      '../../a.md',
    ],
  ])(
    'recomputes both endpoints for %s-only mappings and excludes the entire URL suffix from the patch',
    (_, mappings, replacement) => {
      const current = input({
        'notes/start.md': '\uFEFF🌱 [one](<../a.md?raw#part> "title")\r\n',
        'a.md': 'A',
      });
      const plan = proposed(current, mappings);
      const patch = plan.proposals.find(
        (p) => p.logicalPath === 'notes/start.md',
      )!.patches[0]!;
      expect(patch.expected).toBe('../a.md');
      expect(patch.replacement).toBe(replacement);
      expect(candidate(plan, 'notes/start.md')).toBe(
        current.sources[0]!.source.replace('../a.md', replacement),
      );
      expect(plan.expectedCatalog).toEqual(current.catalog);
    },
  );
  it('leaves internal relative references byte-exact when both files move together and retains source obligations', () => {
    const current = input({
        'old/main.mdx': "import A from './a.ts'\r\n\r\n[x](./a.ts)\r",
        'old/a.ts': 'export default 1;',
      }),
      plan = proposed(current, [
        { from: 'old/main.mdx', to: 'new/main.mdx' },
        { from: 'old/a.ts', to: 'new/a.ts' },
      ]);
    expect(
      plan.proposals.find((p) => p.logicalPath === 'old/main.mdx')?.patches,
    ).toEqual([]);
    expect(candidate(plan, 'old/main.mdx')).toBe(current.sources[0]!.source);
    expect(plan.prospectiveCatalog).toEqual(['new/main.mdx', 'new/a.ts']);
  });
  it('repairs an unchanged extensionless import when another mapping introduces a higher-precedence module shadow', () => {
    const current = input({
        'main.ts': "import './choice';",
        'choice.ts': 'export {};',
        'other.tsx': 'export {};',
      }),
      plan = proposed(current, [{ from: 'other.tsx', to: 'choice.tsx' }]);
    expect(candidate(plan, 'main.ts')).toBe("import './choice.ts';");
  });
  it('preserves explicit self-file and fragment-only references while its owning note is renamed', () => {
    const current = input({
        'note.md': '[file](./note.md#x) [self](#x) [query](?raw)',
      }),
      plan = proposed(current, [{ from: 'note.md', to: 'renamed.md' }]);
    expect(candidate(plan, 'note.md')).toBe(
      '[file](./renamed.md#x) [self](#x) [query](?raw)',
    );
    expect(plan.proposals[0]?.patches).toHaveLength(1);
  });
  it('handles images and one reference-definition destination despite repeated uses, preserving wrappers/title/BOM/mixed EOL', () => {
    const current = input({
        'note.md':
          '\uFEFF🌱 ![image](<./old.png?raw#🌱> "caption")\r\n\r[id]: ./old.png "title"\r\n[x][id] [y][id]\n',
        'old.png': null,
      }),
      plan = proposed(current, [{ from: 'old.png', to: 'assets/new.png' }]);
    expect(plan.proposals[0]?.patches).toHaveLength(2);
    expect(candidate(plan, 'note.md')).toBe(
      current.sources[0]!.source.replace(
        './old.png',
        './assets/new.png',
      ).replace('./old.png', './assets/new.png'),
    );
  });
  it.each(['js', 'jsx', 'ts', 'tsx'])(
    'preserves %s import/export quotes and unrelated strings',
    (extension) => {
      const current = input({
          ['main.' + extension]:
            "import './a.js';\r\nexport {a} from \"./a.js\";\nexport default './a.js';",
          'a.js': 'export const a=1;',
        }),
        plan = proposed(current, [{ from: 'a.js', to: 'lib/a.js' }]);
      expect(candidate(plan, 'main.' + extension)).toBe(
        "import './lib/a.js';\r\nexport {a} from \"./lib/a.js\";\nexport default './a.js';",
      );
    },
  );
  it('translates all final edge coordinates through earlier UTF16 deltas in multiple MDX ESM blocks', () => {
    const current = input({
        'main.mdx':
          '\uFEFF# 🌱\r\n\r\nimport A from "./a.js"\r\n\r\n<A />\r\n\r\nexport {a} from \'./a.js\'\r\n\r\n[x](./a.js#part)\r\n',
        'a.js': 'export const a=1;',
      }),
      plan = proposed(current, [{ from: 'a.js', to: 'nested/longer/a.js' }]);
    expect(plan.proposals[0]?.patches).toHaveLength(3);
    expect(candidate(plan, 'main.mdx')).toBe(
      current.sources[0]!.source.replaceAll('./a.js', './nested/longer/a.js'),
    );
  });
  it('uses exact case and Unicode spellings without normalizing Linux identities', () => {
    const current = input({
        'main.md': '[a](./Café.md) [b](./Café.md)',
        'Café.md': 'A',
        'Café.md': 'B',
      }),
      plan = proposed(current, [{ from: 'Café.md', to: 'CAFÉ.md' }]);
    expect(candidate(plan, 'main.md')).toBe('[a](./CAFÉ.md) [b](./Café.md)');
  });
  it('preserves external, attachment and bare-module spellings without converting them to mapped local paths', () => {
    const current = input({
        'main.mdx':
          "import React from 'react'\n\n[x](https://example.test/a) ![a](attachment:sha256:abc)\n",
        'asset.png': null,
      }),
      plan = proposed(current, [{ from: 'asset.png', to: 'moved.png' }]);
    expect(plan.proposals).toEqual([]);
  });
  it('reconstructs the entire subject and rejects changed scope, generation, ordered catalog, source or witness presence/session/revision', () => {
    const base = input({ 'main.md': '[x](./a.md)', 'a.md': 'A' }),
      current = {
        ...base,
        sources: base.sources.map((s) => ({
          ...s,
          witness: {
            sessionId: 'session:' + s.logicalPath,
            editorRevision: 1,
            source: s.source,
          },
        })),
      },
      index = indexed(current);
    const changes = [
      { ...current, scope: 'other' },
      { ...current, generation: 5 },
      { ...current, catalog: [...current.catalog].reverse() },
      { ...current, catalog: [...current.catalog, 'image.png'] },
      { ...current, sources: current.sources.slice(1) },
      ...['source', 'session', 'revision', 'absence'].map((change) => ({
        ...current,
        sources: current.sources.map((s, i) =>
          i
            ? s
            : change === 'source'
              ? {
                  ...s,
                  source: 'Changed',
                  witness: { ...s.witness, source: 'Changed' },
                }
              : change === 'absence'
                ? { logicalPath: s.logicalPath, source: s.source }
                : {
                    ...s,
                    witness: {
                      ...s.witness,
                      ...(change === 'session'
                        ? { sessionId: 'new' }
                        : { editorRevision: 2 }),
                    },
                  },
        ),
      })),
    ];
    for (const changed of changes)
      blocked(index, changed, [{ from: 'a.md', to: 'b.md' }]);
  });
  it('rejects forged, missing, duplicate, overlapping or retargeted cached edges without trusting cached completeness', () => {
    const current = input({
        'main.md': '[x](./a.md) [y](./a.md)',
        'a.md': 'A',
      }),
      index = indexed(current),
      first = index.edges[0]!;
    for (const edges of [
      [],
      [...index.edges, first],
      index.edges.map((e, i) => (i ? e : { ...e, targetPath: 'main.md' })),
      index.edges.map((e, i) =>
        i ? { ...e, from: first.from, to: first.to } : e,
      ),
    ])
      blocked({ ...index, edges }, current, [{ from: 'a.md', to: 'b.md' }]);
  });
  it('rejects accessor/sparse/unknown fields before invoking callbacks or serializing arbitrary data', () => {
    const current = input({ 'main.md': 'No links' }),
      index = indexed(current);
    let calls = 0;
    const getter = {
      ...index,
      get edges() {
        calls++;
        return index.edges;
      },
    };
    blocked(getter, current, []);
    blocked({ ...index, extra: true } as typeof index, current, []);
    blocked({ ...index, edges: new Array(1) }, current, []);
    blocked(index, current, [
      {
        from: 'main.md',
        get to() {
          calls++;
          return 'new.md';
        },
      },
    ]);
    expect(calls).toBe(0);
  });
  it.each(
    [
      [{ from: 'a.md', to: 'a.md' }],
      [
        { from: 'a.md', to: 'b.md' },
        { from: 'a.md', to: 'c.md' },
      ],
      [
        { from: 'a.md', to: 'c.md' },
        { from: 'b.md', to: 'c.md' },
      ],
      [{ from: 'a.md', to: 'b.md' }],
      [
        { from: 'a.md', to: 'b.md' },
        { from: 'b.md', to: 'a.md' },
      ],
      [{ from: 'missing.md', to: 'c.md' }],
      [{ from: 'a.md', to: '../c.md' }],
      [{ from: 'a.md', to: '.git/c.md' }],
      [{ from: 'a.md', to: 'c.mdx' }],
      [{ from: 'a.md', to: 'c.png' }],
    ].map((mappings) => ({ mappings })),
  )('blocks unsafe or unsupported mappings %#', ({ mappings }) => {
    const current = input({ 'a.md': 'A', 'b.md': 'B' });
    blocked(indexed(current), current, mappings);
  });
  it('refuses aggregate cached diagnostics before starting fresh parsing', () => {
    const current = input({ 'one.md': 'A', 'two.md': 'B', 'three.md': 'C' }),
      index = indexed(current),
      issues = Array.from({ length: 4096 }, () => ({
        code: 'missing-target' as const,
      }));
    const cached = {
        ...index,
        sources: index.sources.map((source) => ({ ...source, issues })),
      },
      spy = vi.spyOn(referenceIndex, 'indexFileReferences');
    try {
      blocked(cached, current, []);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
  it('refuses customized array prototypes without executing inherited iteration callbacks', () => {
    const current = input({ 'one.md': 'A' }),
      index = indexed(current);
    let calls = 0;
    const altered = [...current.sources];
    Object.setPrototypeOf(
      altered,
      Object.assign(Object.create(Array.prototype), {
        [Symbol.iterator]: function* () {
          calls++;
          yield* current.sources;
        },
      }),
    );
    blocked(index, { ...current, sources: altered }, []);
    const cached = [...index.sources];
    Object.setPrototypeOf(
      cached,
      Object.assign(Object.create(Array.prototype), {
        [Symbol.iterator]: function* () {
          calls++;
          yield* index.sources;
        },
      }),
    );
    blocked({ ...index, sources: cached }, current, []);
    expect(calls).toBe(0);
  });
  it('blocks all proposals if the final reindex changes an expected target', () => {
    const current = input({ 'main.md': '[x](./a.md)', 'a.md': 'A' }),
      index = indexed(current),
      original = referenceIndex.indexFileReferences;
    let calls = 0;
    const spy = vi
      .spyOn(referenceIndex, 'indexFileReferences')
      .mockImplementation((subject) => {
        const value = original(subject);
        if (++calls === 3 && value.status === 'indexed')
          return {
            ...value,
            edges: value.edges.map((edge) => ({
              ...edge,
              targetPath: 'main.md',
            })),
          };
        return value;
      });
    try {
      blocked(index, current, [{ from: 'a.md', to: 'b.md' }]);
      expect(spy).toHaveBeenCalledTimes(3);
    } finally {
      spy.mockRestore();
    }
  });
  it('checks original and prospective file-ancestor collisions and source/asset transitions', () => {
    for (const [files, mappings] of [
      [{ a: null, 'a/b.md': 'B' }, []],
      [{ 'a.md': 'A', file: null }, [{ from: 'a.md', to: 'file/child.md' }]],
      [
        { 'a.md': 'A', 'b.md': 'B' },
        [
          { from: 'a.md', to: 'c.md' },
          { from: 'b.md', to: 'c.md/child.md' },
        ],
      ],
      [{ 'asset.png': null }, [{ from: 'asset.png', to: 'source.ts' }]],
    ] as const) {
      const current = input(files);
      blocked(indexed(current), current, mappings);
    }
  });
  it.each(['omitted', 'dynamic', 'encoded', 'ambiguous', 'parse', 'wikilink'])(
    'blocks the whole plan for %s coverage even on an apparently unrelated source',
    (kind) => {
      const content =
        kind === 'dynamic'
          ? "export const value=import('./a.md')"
          : kind === 'encoded'
            ? '[x](./a%2Emd)'
            : kind === 'ambiguous'
              ? '[x][id]\n\n[id]: ./a.md\n[id]: ./b.md'
              : kind === 'parse'
                ? '<Broken'
                : kind === 'wikilink'
                  ? '[[A|alias]]'
                  : 'No links';
      const current = input({
        'main.mdx': content,
        'a.md': 'A',
        'b.md': kind === 'omitted' ? null : 'B',
      });
      blocked(indexed(current), current, [{ from: 'a.md', to: 'moved.md' }]);
    },
  );
  it('keeps missing referents byte-exact and retains every supported rewrite under explicit review', () => {
    const source =
      '\uFEFF🌱 [target](./target.md) [missing](../absent.md#intro)\r\n';
    const current = input({ 'old/note.md': source, 'old/target.md': 'Target' });
    const plan = proposeReferencePatches(indexed(current), current, [
      { from: 'old/note.md', to: 'note.md' },
    ]);
    expect(plan.status).toBe('requires-confirmation');
    if (plan.status === 'blocked') throw Error('Expected reviewable plan');
    expect(plan.unresolved).toEqual([
      {
        sourcePath: 'old/note.md',
        kind: 'markdown-link',
        from: source.indexOf('../absent.md'),
        to: source.indexOf('#intro') + 6,
        raw: '../absent.md#intro',
        afterMove: 'outside-vault',
        affected: true,
      },
    ]);
    expect(candidate(plan, 'old/note.md')).toBe(
      source.replace('./target.md', './old/target.md'),
    );
  });

  it('keeps missing destinations unchanged across sibling-directory moves and detects changed module lookup bases', () => {
    const current = input({
      'old/note.mdx': "import '../gone'\n\n[missing](../missing.md#frag)\n",
      'old/local.ts': "import './missing';",
    });
    const same = proposed(current, [
      { from: 'old/note.mdx', to: 'new/note.mdx' },
    ]);
    expect(same.unresolved.map(({ raw, affected }) => [raw, affected])).toEqual(
      [
        ['../gone', false],
        ['../missing.md#frag', false],
        ['./missing', false],
      ],
    );
    const changed = proposeReferencePatches(indexed(current), current, [
      { from: 'old/local.ts', to: 'new/local.ts' },
    ]);
    expect(changed.status).toBe('requires-confirmation');
    if (changed.status === 'blocked') throw Error('Expected reviewable plan');
    expect(
      changed.unresolved
        .filter((entry) => entry.affected)
        .map((entry) => entry.raw),
    ).toEqual(['./missing']);
  });

  it('reports every supported parser wikilink span with exact source spelling and UTF-16 offsets', () => {
    const first = '\uFEFF🌱 [[Note|alias]] and `[[ignored]]`\r\n[[Note|alias]]';
    const second = '[[Other]]';
    const files = { 'one.mdx': first, 'two.md': second };
    const current = input(files);
    const result = blocked(indexed(current), current, [
      { from: 'two.md', to: 'new.md' },
    ]);
    if (result.status !== 'blocked')
      throw Error('Expected unsupported wikilinks');
    const spans = result.diagnostics;
    expect(
      spans.map(({ code, sourcePath, from, to, excerpt }) => [
        code,
        sourcePath,
        from,
        to,
        excerpt,
      ]),
    ).toEqual([
      ...[first.indexOf('[['), first.lastIndexOf('[[')].map((from) => [
        'unsupported-wikilink',
        'one.mdx',
        from,
        from + '[[Note|alias]]'.length,
        '[[Note|alias]]',
      ]),
      ['unsupported-wikilink', 'two.md', 0, second.length, second],
    ]);
  });
  it('identifies newly resolving module imports and unrelated missing targets separately', () => {
    const current = input({
      'main.ts': "import './available';\r\nimport './still-missing';",
      'existing.ts': 'export {};',
    });
    const plan = proposeReferencePatches(indexed(current), current, [
      { from: 'existing.ts', to: 'available.ts' },
    ]);
    expect(plan.status).toBe('requires-confirmation');
    if (plan.status === 'blocked') throw Error('Expected reviewable plan');
    expect(
      plan.unresolved.map(({ raw, affected, afterMove, targetAfterMove }) => ({
        raw,
        affected,
        afterMove,
        targetAfterMove,
      })),
    ).toEqual([
      {
        raw: './available',
        affected: true,
        afterMove: 'resolved',
        targetAfterMove: 'available.ts',
      },
      {
        raw: './still-missing',
        affected: false,
        afterMove: 'missing',
        targetAfterMove: undefined,
      },
    ]);
    expect(plan.proposals.flatMap((entry) => entry.patches)).toEqual([]);
    expect(Object.isFrozen(plan.unresolved[0])).toBe(true);
  });
  it('uses actual old wikilink spans rather than blocking code or JSX string decoys', () => {
    const current = input({
      'main.mdx': '`[[A]]`\n\n<div title="[[A]]" />\n',
      'a.md': 'A',
    });
    expect(proposed(current, [{ from: 'a.md', to: 'moved.md' }]).status).toBe(
      'proposed',
    );
  });
  it.each([
    "quote'file.md",
    'has space.md',
    'hash#file.md',
    'query?file.md',
    'percent%file.md',
    'entity&file.md',
  ])(
    'blocks unproved generated spelling without guessing escapes: %s',
    (to) => {
      const current = input({ 'main.md': '[x](./a.md)', 'a.md': 'A' });
      blocked(indexed(current), current, [{ from: 'a.md', to }]);
    },
  );
  it('blocks a newly introduced exact asset/extensionless module shadow without falling through', () => {
    const current = input({
      'main.js': "import './a';",
      'a.ts': 'export {};',
      'image.png': null,
    });
    blocked(indexed(current), current, [{ from: 'image.png', to: 'a' }]);
  });
  it('keeps expected witnesses separate from derived analysis and calls the index a fixed three times, not per edge', () => {
    const base = input({ 'main.md': '[x](./a.md) [y](./a.md)', 'a.md': 'A' }),
      current = {
        ...base,
        sources: base.sources.map((s) => ({
          ...s,
          witness: {
            sessionId: 's:' + s.logicalPath,
            editorRevision: 3,
            source: s.source,
          },
        })),
      },
      index = indexed(current),
      spy = vi.spyOn(referenceIndex, 'indexFileReferences');
    try {
      const plan = proposeReferencePatches(index, current, [
        { from: 'a.md', to: 'moved.md' },
      ]);
      expect(plan.status).toBe('proposed');
      expect(spy).toHaveBeenCalledTimes(3);
      expect(spy.mock.calls[0]?.[0]).toBe(current);
      for (const [derived] of spy.mock.calls.slice(1))
        expect(derived.sources.every((s) => !Object.hasOwn(s, 'witness'))).toBe(
          true,
        );
      if (plan.status === 'proposed')
        expect(plan.expectedSources[0]?.witness).toEqual(
          current.sources[0]?.witness,
        );
    } finally {
      spy.mockRestore();
    }
  });
  it('freezes obligations/mappings/proposals/patches and never changes supplied inputs', () => {
    const current = input({ 'main.md': '[x](./a.md)', 'a.md': 'A' }),
      index = indexed(current),
      mappings = [{ from: 'a.md', to: 'b.md' }],
      before = structuredClone({ current, index, mappings }),
      plan = proposed(current, mappings);
    expect({ current, index, mappings }).toEqual(before);
    expect(Object.isFrozen(current)).toBe(false);
    expect(Object.isFrozen(plan)).toBe(true);
    expect(Object.isFrozen(plan.expectedSources)).toBe(true);
    expect(Object.isFrozen(plan.expectedSources[0])).toBe(true);
    expect(Object.isFrozen(plan.mappings[0])).toBe(true);
    expect(Object.isFrozen(plan.proposals[0]?.patches[0])).toBe(true);
  });
  it('caps mappings and prospective text before joining candidates, with no partial plan', () => {
    const current = input({ 'main.md': '[x](./a.md)', 'a.md': 'A' });
    blocked(
      indexed(current),
      current,
      Array.from({ length: 4097 }, () => ({ from: 'a.md', to: 'b.md' })),
    );
    const long = 'x'.repeat(500000 - '[x](./a.md)'.length) + '[x](./a.md)',
      large = input({ 'main.md': long, 'a.md': 'A' });
    blocked(indexed(large), large, [{ from: 'a.md', to: 'much-longer.md' }]);
  });
  it('accepts the full mapping and patch budgets without reparsing per reference, and refuses oversized replacement retention', () => {
    const assets = input(
      Object.fromEntries(
        Array.from({ length: 4096 }, (_, i) => [`a${i}.png`, null]),
      ),
    );
    expect(
      proposed(
        assets,
        assets.catalog.map((from) => ({ from, to: 'moved/' + from })),
      ).mappings,
    ).toHaveLength(4096);
    const many = input({
        'main.ts': "import './a.ts';".repeat(4096),
        'a.ts': 'export {};',
      }),
      plan = proposed(many, [{ from: 'a.ts', to: 'lib/a.ts' }]);
    expect(
      plan.proposals.find((source) => source.logicalPath === 'main.ts')
        ?.patches,
    ).toHaveLength(4096);
    const over = blocked(indexed(many), many, [
      { from: 'a.ts', to: 'x'.repeat(1000) + '.ts' },
    ]);
    if (over.status === 'blocked') expect(over.issues[0]?.code).toBe('budget');
  });
  it('includes expected identity units in prospective aggregate limits before candidate assembly or final parsing', () => {
    const files: Record<string, string | null> = {};
    for (let i = 0; i < 8; i++) {
      const suffix = i === 0 ? "\nimport './a.ts';" : '',
        length = i === 0 ? 499000 : 500000;
      files[i === 1 ? 'a.ts' : `m${i}.ts`] =
        '/*' + 'x'.repeat(length - suffix.length - 4) + '*/' + suffix;
    }
    const base = input(files),
      current = {
        ...base,
        sources: base.sources.map((source) => ({
          ...source,
          witness: {
            sessionId: 's'.repeat(125),
            editorRevision: 0,
            source: source.source,
          },
        })),
      },
      index = indexed(current),
      spy = vi.spyOn(referenceIndex, 'indexFileReferences');
    try {
      const result = blocked(index, current, [
        { from: 'a.ts', to: 'longer.ts' },
      ]);
      if (result.status === 'blocked')
        expect(result.issues[0]?.code).toBe('budget');
      expect(spy).toHaveBeenCalledTimes(2);
    } finally {
      spy.mockRestore();
    }
  });
  it('does not import I/O, source sessions, native authority, application controllers or execution engines', () => {
    const source = readFileSync('src/links/referencePlanner.ts', 'utf8');
    expect(source).not.toMatch(
      /from ['"](?:node:|.*(?:application|native|compiler.worker|DocumentRuntime))/,
    );
    expect(source).not.toMatch(/\b(?:fetch|publish|eval|isCurrent)\s*\(/);
  });
});

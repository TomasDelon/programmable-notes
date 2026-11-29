import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { indexFileReferences } from '../../src/links/referenceIndex';
import {
  parseNoteReferenceSyntax,
  parseNoteSyntax,
} from '../../src/links/workspaceLinks';

function index(
  source: string,
  logicalPath = 'notes/start.mdx',
  targets: string[] = [],
) {
  const result = indexFileReferences({
    scope: 'fixture',
    generation: 1,
    catalog: [logicalPath, ...targets],
    sources: [{ logicalPath, source }],
  });
  if (result.status !== 'indexed')
    throw Error('Valid supplied snapshot refused');
  return result;
}

describe('dormant supplied-source reference index', () => {
  it('indexes proven Markdown children inside MDX wrappers without indexing JSX attribute strings', () => {
    const source =
      '\uFEFF<Panel path="./decoy.md">\r\n\r\n🌱 [child](./a.md)\r\n\r\n</Panel>\r\n';
    const result = indexFileReferences({
      scope: 'fixture',
      generation: 1,
      catalog: ['main.mdx', 'a.md', 'decoy.md'],
      sources: [
        { logicalPath: 'main.mdx', source },
        { logicalPath: 'a.md', source: '' },
        { logicalPath: 'decoy.md', source: '' },
      ],
    });
    expect(result.status).toBe('indexed');
    if (result.status !== 'indexed') throw Error('Index refused');
    expect(result.edges).toHaveLength(1);
    expect(result.edges[0]).toMatchObject({
      kind: 'markdown-link',
      raw: './a.md',
      targetPath: 'a.md',
      status: 'resolved',
    });
    const edge = result.edges[0]!;
    expect(source.slice(edge.from, edge.to)).toBe('./a.md');
    expect(result.complete).toBe(true);
  });
  it('keeps an exact unsupported module target ahead of extension candidates instead of inventing another target', () => {
    const result = index("import './foo';", 'main.js', ['foo', 'foo.ts']);
    expect(result.edges).toHaveLength(1);
    expect(result.edges[0]).toMatchObject({
      targetPath: 'foo',
      status: 'unsupported',
      issue: 'unsupported-module',
    });
    expect(result.sources[0]?.coverage).toBe('limited');
  });
  it('bounds each retained witness identity', () => {
    const withIdentity = (length: number) =>
      indexFileReferences({
        scope: 'fixture',
        generation: 1,
        catalog: ['main.md'],
        sources: [
          {
            logicalPath: 'main.md',
            source: '',
            witness: {
              sessionId: 'x'.repeat(length),
              editorRevision: 0,
              source: '',
            },
          },
        ],
      });
    expect(withIdentity(4096).status).toBe('indexed');
    expect(withIdentity(4097)).toMatchObject({
      status: 'refused',
      issues: [{ code: 'budget' }],
    });
  });
  it('accounts for witness identities within aggregate retained units before parsing', () => {
    const source = ' '.repeat(500_000);
    const sources = Array.from({ length: 8 }, (_, i) => ({
      logicalPath: `m${i}.js`,
      source,
      witness: { sessionId: `s${i}`, editorRevision: 0, source },
    }));
    expect(
      indexFileReferences({
        scope: 'fixture',
        generation: 1,
        catalog: sources.map((s) => s.logicalPath),
        sources,
      }),
    ).toMatchObject({ status: 'refused', issues: [{ code: 'budget' }] });
  });
  it('uses exact original UTF16 destination tokens across BOM, frontmatter, CRLF, lone CR and astral text', () => {
    const source =
      '\uFEFF---\r\ntitle: "./decoy.md"\r\n---\r\n🌱 [one](../a.md#part "title")\r![two](<../a.md?raw>)\r\n\r\n[ref]: ../a.md "caption"\r\n[use][ref] [again][ref]\r\n';
    const result = index(source, 'notes/start.md', ['a.md']);
    expect(result.edges.map((e) => e.raw)).toEqual([
      '../a.md#part',
      '../a.md?raw',
      '../a.md',
    ]);
    for (const edge of result.edges) {
      expect(source.slice(edge.from, edge.to)).toBe(edge.raw);
      expect(edge.targetPath).toBe('a.md');
    }
    expect(result.edges.map((e) => e.kind)).toEqual([
      'markdown-link',
      'markdown-image',
      'markdown-definition',
    ]);
    expect(
      result.sources.find((s) => s.logicalPath === 'notes/start.md')?.source,
    ).toBe(source);
  });
  it('does not confuse identical prose, code, math, JSX attributes or ordinary Markdown import text with module edges', () => {
    const source =
      'import value from "./not-module.js"\n\n`[x](./a.md)`\n\n```js\nimport x from "./a.md"\n```\n\n$[x](./a.md)$\n\n<div data-path="./a.md" />\n\n[x](./a.md)';
    const result = index(source, 'note.md', ['a.md']);
    expect(result.edges).toHaveLength(1);
    expect(result.edges[0]?.raw).toBe('./a.md');
  });
  it('records duplicate definitions as ambiguous instead of selecting a first binding or duplicating uses', () => {
    const result = index('[x][id]\n\n[id]: ./a.md\n[id]: ./b.md\n', 'note.md', [
      'a.md',
      'b.md',
    ]);
    expect(result.sources[0]?.coverage).toBe('limited');
    expect(result.sources[0]?.issues.map((i) => i.code)).toContain(
      'ambiguous-definition',
    );
    expect(result.edges.every((e) => e.status === 'unsupported')).toBe(true);
  });
  it.each(['js', 'jsx', 'ts', 'tsx'])(
    'uses supported %s static declaration shapes while preserving quote/name decoys',
    (extension) => {
      const source = `// 🌱\r\nimport './effect.js';\r\nimport ${extension.startsWith('ts') ? 'type ' : ''}{'public' as local} from './a.js';\nexport * as 'public-name' from "./b.js";\nexport default './decoy.js';\n${extension === 'js' || extension === 'jsx' || extension === 'tsx' ? '<div data-path="./decoy.js"/>;' : ''}`;
      const result = index(source, 'main.' + extension, [
        'effect.js',
        'a.js',
        'b.js',
      ]);
      expect(result.edges.map((e) => e.raw)).toEqual([
        './effect.js',
        './a.js',
        './b.js',
      ]);
      for (const e of result.edges) {
        expect(source.slice(e.from, e.to)).toBe(e.raw);
        expect(["'", '"']).toContain(source[e.from - 1]);
      }
    },
  );
  it('recognizes static destinations across comments and type-only reexports without treating string aliases as paths', () => {
    const result = index(
      "import /* keep */ './a.ts';export type {T} from /* preserve */ './b.ts';export {T as 'public-name'} from './b.ts';",
      'main.ts',
      ['a.ts', 'b.ts'],
    );
    expect(result.edges.map((e) => e.raw)).toEqual([
      './a.ts',
      './b.ts',
      './b.ts',
    ]);
    expect(result.sources[0]?.coverage).toBe('complete');
  });
  it('limits MDX module extraction to actual ESM regions and translates multiple blocks to exact document offsets', () => {
    const source =
      '\uFEFF# 🌱\r\n\r\nimport A from "./a.js"\r\n\r\n<A path="./decoy.js" />\r\n\r\nexport {B} from \'./b.js\'\r\n\r\n[x](./note.md)\r\n';
    const result = index(source, 'main.mdx', ['a.js', 'b.js', 'note.md']);
    expect(result.edges.map((e) => e.raw)).toEqual([
      './a.js',
      './b.js',
      './note.md',
    ]);
    for (const e of result.edges)
      expect(source.slice(e.from, e.to)).toBe(e.raw);
  });
  it.each([
    "import {broken from './a.js';",
    "function f(){ import x from './a.js'; }",
    "import './unterminated\n",
  ])(
    'refuses recovered/invalid module syntax without a successful empty index: %s',
    (source) => {
      const result = index(source, 'main.js', ['a.js']);
      expect(result.edges).toHaveLength(0);
      expect(result.sources[0]?.coverage).toBe('limited');
      expect(result.sources[0]?.issues.map((i) => i.code)).toContain(
        'parse-error',
      );
    },
  );
  it('retains explicit unsupported coverage for dynamic/computed/import-type and escaped static specifiers', () => {
    const source =
      "import './safe.ts'; import './\\u0061.ts'; const x=import('./dynamic.ts');type T=import('./types.ts').T;import('./'+name);";
    const result = index(source, 'main.ts', [
      'safe.ts',
      'a.ts',
      'dynamic.ts',
      'types.ts',
    ]);
    expect(result.sources[0]?.coverage).toBe('limited');
    expect(
      result.edges.filter((e) => e.status === 'resolved').map((e) => e.raw),
    ).toEqual(['./safe.ts']);
    expect(result.sources[0]?.issues.map((i) => i.code)).toContain(
      'unsupported-module',
    );
  });
  it('distinguishes external/self URLs, unsupported encodings, escape, exact-case missing targets and confirmed resolution', () => {
    const result = index(
      '[a](https://example.test/a) [b](#part) [c](?query) [d](./a%2Emd) [e](./a&amp;.md) [f](../../escape.md) [g](./A.md) [h](./a.md)',
      'dir/note.md',
      ['dir/a.md'],
    );
    expect(result.edges.map((e) => e.status)).toEqual([
      'external',
      'self',
      'self',
      'unsupported',
      'unsupported',
      'unsupported',
      'missing',
      'resolved',
    ]);
    expect(result.edges[5]?.issue).toBe('workspace-escape');
  });
  it('uses exact module path before extension precedence, without directory-index or md fallback', () => {
    const result = index(
      "import './exact.js';import './choice';import './folder';import './only';",
      'main.js',
      ['exact.js', 'choice.tsx', 'choice.ts', 'folder/index.ts', 'only.md'],
    );
    expect(result.edges.map((e) => e.targetPath)).toEqual([
      'exact.js',
      'choice.tsx',
      undefined,
      undefined,
    ]);
    expect(result.edges.slice(2).every((e) => e.status === 'missing')).toBe(
      true,
    );
  });
  it('reports omitted supported-source snapshots separately from successfully parsed no-reference sources', () => {
    const result = index('No references.', 'note.md', [
      'unopened.ts',
      'image.png',
    ]);
    expect(result.complete).toBe(false);
    expect(result.sources.map((s) => [s.logicalPath, s.coverage])).toEqual([
      ['note.md', 'complete'],
      ['unopened.ts', 'omitted'],
    ]);
  });
  it('freezes exact source/witness results without freezing or mutating caller inputs', () => {
    const witness = {
        sessionId: 's',
        editorRevision: 2,
        source: '[x](./a.md)',
      },
      snapshot = { logicalPath: 'note.md', source: witness.source, witness },
      input = {
        scope: 's',
        generation: 0,
        catalog: ['note.md', 'a.md'],
        sources: [snapshot],
      };
    const before = structuredClone(input);
    const result = indexFileReferences(input);
    expect(input).toEqual(before);
    expect(Object.isFrozen(snapshot)).toBe(false);
    expect(Object.isFrozen(witness)).toBe(false);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.edges)).toBe(true);
    expect(Object.isFrozen(result.edges[0])).toBe(true);
    if (result.status !== 'indexed') throw Error('refused');
    expect(Object.isFrozen(result.sources)).toBe(true);
    expect(Object.isFrozen(result.sources[0])).toBe(true);
    expect(Object.isFrozen(result.sources[0]?.witness)).toBe(true);
  });
  it.each([
    { scope: '', generation: 0, catalog: [], sources: [] },
    { scope: 's', generation: -1, catalog: [], sources: [] },
    { scope: 's', generation: 0, catalog: ['note.md', 'note.md'], sources: [] },
    {
      scope: 's',
      generation: 0,
      catalog: [{ kind: 'directory', logicalPath: 'dir' }],
      sources: [],
    },
    { scope: 's', generation: 0, catalog: ['../note.md'], sources: [] },
    {
      scope: 's',
      generation: 0,
      catalog: ['note.md'],
      sources: [{ logicalPath: 'other.md', source: '' }],
    },
    {
      scope: 's',
      generation: 0,
      catalog: ['note.md'],
      sources: [
        { logicalPath: 'note.md', source: '' },
        { logicalPath: 'note.md', source: '' },
      ],
    },
    {
      scope: 's',
      generation: 0,
      catalog: ['note.md'],
      sources: [
        {
          logicalPath: 'note.md',
          source: 'x',
          witness: { sessionId: 's', editorRevision: 0, source: 'stale' },
        },
      ],
    },
  ])(
    'refuses malformed/duplicate/foreign input before partial indexing %#',
    (input) => {
      expect(
        indexFileReferences(input as Parameters<typeof indexFileReferences>[0])
          .status,
      ).toBe('refused');
    },
  );
  it('enforces source and catalog budgets at their actual boundaries without any partial retention', () => {
    expect(index('x'.repeat(500000), 'note.md').sources[0]?.coverage).toBe(
      'complete',
    );
    expect(
      indexFileReferences({
        scope: 's',
        generation: 1,
        catalog: ['note.md'],
        sources: [{ logicalPath: 'note.md', source: 'x'.repeat(500001) }],
      }).status,
    ).toBe('refused');
    const catalog = Array.from({ length: 4096 }, (_, i) => `image-${i}.png`);
    expect(
      indexFileReferences({ scope: 's', generation: 0, catalog, sources: [] })
        .status,
    ).toBe('indexed');
    expect(
      indexFileReferences({
        scope: 's',
        generation: 0,
        catalog: [...catalog, 'extra.png'],
        sources: [],
      }).status,
    ).toBe('refused');
  });
  it('checks aggregate units, aggregate edges and traversal budgets at the fixed boundaries', () => {
    const comment = '/*' + 'x'.repeat(499996) + '*/';
    const catalog = Array.from({ length: 9 }, (_, i) => `m${i}.js`),
      sources = catalog
        .slice(0, 8)
        .map((logicalPath) => ({ logicalPath, source: comment }));
    const at = indexFileReferences({
      scope: 's',
      generation: 0,
      catalog: catalog.slice(0, 8),
      sources,
    });
    expect(at.status).toBe('indexed');
    expect(
      indexFileReferences({
        scope: 's',
        generation: 0,
        catalog,
        sources: [...sources, { logicalPath: 'm8.js', source: 'x' }],
      }).status,
    ).toBe('refused');
    expect(
      index("import './a.js';".repeat(4096), 'main.js', ['a.js']).edges,
    ).toHaveLength(4096);
    const over = indexFileReferences({
      scope: 's',
      generation: 0,
      catalog: ['main.js', 'a.js'],
      sources: [
        { logicalPath: 'main.js', source: "import './a.js';".repeat(4097) },
      ],
    });
    expect(over.status).toBe('refused');
    expect(over.edges).toEqual([]);
    for (const source of [
      '('.repeat(70) + 'x' + ')'.repeat(70),
      ';'.repeat(100001),
    ]) {
      const limited = index(source, 'main.js');
      expect(limited.edges).toEqual([]);
      expect(limited.sources[0]?.issues.map((i) => i.code)).toContain('budget');
    }
    expect(
      index('['.repeat(4097), 'note.md').sources[0]?.issues.map((i) => i.code),
    ).toContain('budget');
  });
  it('refuses runtime accessors and holey/extra-key inputs without invoking caller getters', () => {
    let reads = 0;
    const getter = {
      logicalPath: 'note.md',
      get source() {
        reads++;
        return '';
      },
    };
    const array = new Array(1);
    for (const sources of [[getter], array])
      expect(
        indexFileReferences({
          scope: 's',
          generation: 0,
          catalog: ['note.md'],
          sources,
        } as Parameters<typeof indexFileReferences>[0]).status,
      ).toBe('refused');
    expect(reads).toBe(0);
    const input = {
      scope: 's',
      generation: 0,
      catalog: ['note.md'],
      sources: [],
      extra: true,
    };
    expect(indexFileReferences(input).status).toBe('refused');
  });
  it('refuses malformed MDX and never publishes valid-looking prefixes as a complete index', () => {
    const result = index('import A from "./a.js"\n\n<Unclosed', 'main.mdx', [
      'a.js',
    ]);
    expect(result.edges).toEqual([]);
    expect(result.sources[0]?.coverage).toBe('limited');
    expect(result.sources[0]?.issues[0]?.code).toBe('parse-error');
  });
  it('does not silently mark empty or unowned local destinations as fully covered', () => {
    const result = index('[empty]()\n', 'note.md');
    expect(result.edges).toEqual([]);
    expect(result.sources[0]?.coverage).toBe('limited');
    expect(result.sources[0]?.issues[0]?.code).toBe('unsupported-url');
  });
  it.each(['note.md', 'note.mdx'])(
    'keeps the existing positional parser AST unchanged while observing tokens for %s',
    (path) => {
      const source =
        '\uFEFF---\r\ntitle: synthetic\r\n---\r\n# 🌱\r\n\r\n[x](<./a.md> "title") [[unchanged|alias]] $x$\r\n';
      const observed = parseNoteReferenceSyntax(source, path);
      expect(observed.tree).toEqual(parseNoteSyntax(source, path));
      expect(
        observed.tokens.map((token) => source.slice(token.from, token.to)),
      ).toEqual(['./a.md']);
    },
  );
  it('has no authority, filesystem, evaluation or compiler execution imports', () => {
    const source = readFileSync('src/links/referenceIndex.ts', 'utf8');
    expect(source).not.toMatch(
      /from ['"](?:node:|.*(?:native|application|compiler.worker|DocumentRuntime))/,
    );
    expect(source).not.toMatch(/\b(?:eval|new Function|fetch|publish)\s*\(/);
  });
});

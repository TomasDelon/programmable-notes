import { createProcessor } from '@mdx-js/mdx';
import { expect, it } from 'vitest';
import { compileDocumentSource } from '../../src/compiler/compileDocumentSource';
import {
  collectLiveMath,
  completedMath,
  parseLiveSource,
} from '../../src/editor/math/mathSource';
import { validLatex } from '../../src/plugins/core/math';
import { remarkMathAuthoring } from '../../src/plugins/core/mathSyntax';

it.each([
  { raw: String.raw`$a\$b$`, inner: String.raw`a\$b` },
  { raw: String.raw`$a\$$`, inner: String.raw`a\$` },
  { raw: String.raw`$a\\$`, inner: String.raw`a\\` },
])('recognizes the exact closing delimiter in $raw', ({ raw, inner }) => {
  expect(completedMath(raw)).toMatchObject({
    kind: 'inline',
    from: 0,
    to: raw.length,
    innerFrom: 1,
    innerTo: raw.length - 1,
    originalInner: inner,
    originalOuter: raw,
  });
  const node = parseLiveSource(raw, 'note.md')?.children?.[0]?.children?.[0];
  expect(node).toMatchObject({ type: 'inlineMath', value: inner });
});

it.each([String.raw`$a\$`, String.raw`\$literal\$`])(
  'keeps %s outside completed mathematics',
  (raw) => {
    expect(completedMath(raw)).toBeNull();
    expect(collectLiveMath(raw)).toEqual([]);
  },
);

it.each(['note.md', 'note.mdx'])(
  'agrees across editor and compiler on literal dollars inside a valid formula in %s',
  async (path) => {
    const inner = String.raw`\frac{count}{b} + \text{cost \$5}`;
    expect(validLatex(inner, false)).toBe(true);
    const formula = '$' + inner + '$';
    const prefix = '\uFEFF# Accounting\r\n\r\nAmount: ';
    const other = ' and ';
    const source = prefix + formula + other + '$y$.';
    expect(
      collectLiveMath(source, path).map(
        ({ from, to, originalOuter, originalInner }) => [
          from,
          to,
          originalOuter,
          originalInner,
        ],
      ),
    ).toEqual([
      [prefix.length, prefix.length + formula.length, formula, inner],
      [
        prefix.length + formula.length + other.length,
        source.length - 1,
        '$y$',
        'y',
      ],
    ]);
    const output = String(await compileDocumentSource(source, path, true));
    expect(output.match(/katex-mathml/g)).toHaveLength(2);
    expect(output).not.toContain('color:#c33b45');
  },
);

it('preserves local invalid TeX feedback across an escaped dollar and a good neighbor', async () => {
  const invalid = String.raw`$\unknowncommand{\$}$`;
  const source = invalid + ' and $x$.';
  expect(collectLiveMath(source).map((span) => span.originalOuter)).toEqual([
    invalid,
    '$x$',
  ]);
  const output = String(await compileDocumentSource(source, 'note.mdx', true));
  expect(output).toContain('#c33b45');
  expect(output.match(/katex-mathml/g)).toHaveLength(1);
});

it('retains the shared work limit and starts a fresh budget for another document', () => {
  const processor = createProcessor({
    format: 'md',
    remarkPlugins: [remarkMathAuthoring],
  });
  expect(() => processor.parse('$$draft\n'.repeat(1000))).toThrow(
    'Mathematical source analysis reached its work limit',
  );
  expect(() => processor.parse(String.raw`$a\$b$`)).not.toThrow();
});

import { EditorState, TextSelection } from 'prosemirror-state';
import { expect, it } from 'vitest';
import {
  parseLiveSource,
  type SyntaxNode,
} from '../../src/editor/math/mathSource';
import {
  demoteEditedMath,
  parseRenderedSource,
  serializeRenderedChange,
} from '../../src/editor/rendered/sourceBridge';

const path = 'Demotion.mdx';
const prefix =
  '\uFEFF# Equations\r\n\r\nKeep \\$price and `$code$` exact.\r\n\r\n';
const suffix = '\r\n\r\n<Counter label="$foreign" value={1} />\r\n';

function deleteMathCharacters(raw: string, from: number, to: number) {
  const projection = parseRenderedSource(prefix + raw + suffix, path);
  const text = raw.replace(/\r\n/g, '\n');
  let position = -1;
  projection.doc.descendants((node, at) => {
    if (
      (node.type.name === 'inline_math' || node.type.name === 'math_block') &&
      node.textContent === text
    )
      position = at + 1;
  });
  expect(
    position,
    'the edit starts inside one complete equation',
  ).toBeGreaterThan(0);
  const state = EditorState.create({
    doc: projection.doc,
    selection: TextSelection.create(
      projection.doc,
      position + from,
      position + to,
    ),
  });
  const edit = state.tr.deleteSelection();
  const candidate = serializeRenderedChange(projection, edit.doc, edit);
  const literal = demoteEditedMath(
    projection,
    state.selection.head,
    edit,
    candidate,
  );
  expect(
    literal,
    'the owned math edit must become ordinary text',
  ).not.toBeNull();
  if (!literal) throw Error('Math demotion was not available');
  const source = projection.mapping.source;
  return (
    source.slice(0, literal.from) +
    literal.replacement +
    source.slice(literal.to)
  );
}

it.each([
  { name: 'inline opening', raw: '$x$', from: 0, to: 1, expected: 'x\\$' },
  { name: 'inline closing', raw: '$x$', from: 2, to: 3, expected: '\\$x' },
  { name: 'inline contents', raw: '$x$', from: 1, to: 2, expected: '\\$\\$' },
  {
    name: 'display opening',
    raw: '$$x$$',
    from: 0,
    to: 1,
    expected: '\\$x\\$\\$',
  },
  {
    name: 'display closing',
    raw: '$$x$$',
    from: 4,
    to: 5,
    expected: '\\$\\$x\\$',
  },
  {
    name: 'display contents',
    raw: '$$x$$',
    from: 2,
    to: 3,
    expected: '\\$\\$\\$\\$',
  },
  {
    name: 'multiline display closing',
    raw: '$$\r\nx\r\n$$',
    from: 6,
    to: 7,
    expected: '\\$\\$\r\nx\r\n\\$',
  },
])(
  'restores literal dollar escapes after deleting the $name',
  ({ raw, from, to, expected }) => {
    const next = deleteMathCharacters(raw, from, to);
    expect(next).toBe(prefix + expected + suffix);
    const visible = raw.replace(/\r\n/g, '\n');
    const projection = parseRenderedSource(next, path);
    expect(projection.doc.textContent).toContain(
      visible.slice(0, from) + visible.slice(to),
    );
    projection.doc.descendants((node) => {
      expect(['inline_math', 'math_block']).not.toContain(node.type.name);
    });
  },
);

it.each([
  { side: 'opening', raw: String.raw`$\frac{count}{b}$` },
  { side: 'closing', raw: String.raw`$\frac{count}{b}$` },
  { side: 'closing', raw: '$$\n' + String.raw`\text{cost \$5}` + '\n$$' },
])(
  'keeps TeX literal and inert in MDX after breaking the $side delimiter in $raw',
  ({ side, raw }) => {
    const from = side === 'opening' ? 0 : raw.length - 1;
    const next = deleteMathCharacters(raw, from, from + 1);
    expect(next.startsWith(prefix)).toBe(true);
    expect(next.endsWith(suffix)).toBe(true);
    const body = next.slice(prefix.length, next.length - suffix.length);
    if (side === 'opening') expect(body.endsWith('\\$')).toBe(true);
    else expect(body.startsWith('\\$')).toBe(true);
    const visible = raw.slice(0, from) + raw.slice(from + 1);
    expect(parseRenderedSource(body, path).doc.textContent).toBe(visible);
    const tree = parseLiveSource(body, path);
    expect(tree).not.toBeNull();
    function checkOrdinary(node: SyntaxNode) {
      expect(node.type.startsWith('mdx')).toBe(false);
      expect(['inlineMath', 'math']).not.toContain(node.type);
      node.children?.forEach(checkOrdinary);
    }
    checkOrdinary(tree!);
  },
);

import assert from 'node:assert/strict';
import { test } from 'vitest';
import { mergeSources } from '../../src/application/sourceMerge';
const merged = (
  base: string,
  local: string,
  external: string,
  expected: string,
) =>
  assert.deepEqual(mergeSources(base, local, external), {
    status: 'merged',
    source: expected,
  });
const conflict = (
  base: string,
  local: string,
  external: string,
  reason?: string,
) => {
  const result = mergeSources(base, local, external);
  assert.equal(result.status, 'conflict');
  if (result.status !== 'conflict') assert.fail('Expected conflict');
  assert.equal(result.base, base);
  assert.equal(result.local, local);
  assert.equal(result.external, external);
  if (reason) assert.equal(result.reason, reason);
};
test('combines distant edits across many long, nearly identical lines exactly', () => {
  const lines = Array.from(
    { length: 900 },
    (_, index) => 'a'.repeat(490) + String(index).padStart(4, '0') + '\r\n',
  );
  const first = 'L'.repeat(490) + '0000\r\n';
  const last = 'D'.repeat(490) + '0899\r\n';
  merged(
    lines.join(''),
    [first, ...lines.slice(1)].join(''),
    [...lines.slice(0, -1), last].join(''),
    [first, ...lines.slice(1, -1), last].join(''),
  );
});
test('unchanged and one-writer inputs retain exact bytes', () => {
  const base = '\uFEFF# Note\r\n\nCafé 😀\r\n';
  merged(base, base, base, base);
  merged(base, base, base + 'Disk.', base + 'Disk.');
  merged(base, base + 'Local.', base, base + 'Local.');
});
test('identical changes collapse even without a common line anchor', () =>
  merged('base', 'same', 'same', 'same'));
test('disjoint line replacements preserve BOM and physical terminators', () =>
  merged(
    '\uFEFFA\r\nB\nC\r\n',
    '\uFEFFA local\r\nB\nC\r\n',
    '\uFEFFA\r\nB\nC disk\r\n',
    '\uFEFFA local\r\nB\nC disk\r\n',
  ));
test('adjacent replacements operate on distinct original lines', () =>
  merged('A\nB\n', 'Local\nB\n', 'A\nDisk\n', 'Local\nDisk\n'));
test('keeps opaque imports/comments/JSX and whitespace outside changed lines', () => {
  const base =
    '\uFEFFimport X from "./x"\r\n{/* opaque */}\n<X p={{v:"🌱"}} />\r\nBody.  \nTail.';
  merged(
    base,
    base.replace('Body.  ', 'Local.  '),
    base.replace('Tail.', 'Disk.'),
    base.replace('Body.  ', 'Local.  ').replace('Tail.', 'Disk.'),
  );
});
test('disjoint insertions retain exact source order', () =>
  merged(
    'A\nB\nC\n',
    'A\nLocal\nB\nC\n',
    'A\nB\nC\nDisk',
    'A\nLocal\nB\nC\nDisk',
  ));
test('disjoint deletion and replacement keep line terminators intact', () =>
  merged(
    'A\r\nB\nC\r\nD',
    'A\r\nC\r\nD',
    'A\r\nB\nC\r\nDisk',
    'A\r\nC\r\nDisk',
  ));
test('identical hunk is not duplicated beside another disjoint change', () =>
  merged('A\nB\nC\n', 'Local\nB\nC\n', 'Local\nB\nDisk\n', 'Local\nB\nDisk\n'));
test('same-line competing edits are conflicts rather than character merging', () =>
  conflict('A B\nC\n', 'Local B\nC\n', 'A Disk\nC\n', 'overlap'));
test('same-position competing insertions require a choice', () =>
  conflict('A\nB\n', 'A\nLocal\nB\n', 'A\nDisk\nB\n', 'overlap'));
test('insertion touching a replacement boundary stays ambiguous', () =>
  conflict('A\nB\nC\n', 'A\nLocal\nB\nC\n', 'Disk\nB\nC\n', 'overlap'));
test('repeated-line deletion cannot guess a source boundary', () =>
  conflict('A\nA\nB\n', 'A\nB\n', 'A\nA\nDisk\n', 'ambiguous'));
test('empty-base competing blocks preserve both versions', () =>
  conflict('', 'Local\n', 'Disk\n', 'overlap'));
test('final newline insertion and independent earlier edit combine without reformatting', () =>
  merged('A\nB', 'A\nB\nC', 'Disk\nB', 'Disk\nB\nC'));
test('lone CR and incomplete MDX remain literal line tokens', () =>
  merged(
    'import {\r<Broken\rTail',
    'import X{\r<Broken\rTail',
    'import {\r<Broken\rDisk',
    'import X{\r<Broken\rDisk',
  ));
test('work-budget refusal keeps all three inputs', () => {
  const base = Array.from({ length: 1100 }, (_, i) => 'base' + i + '\n').join(
    '',
  );
  const local = base.replaceAll('base', 'local'),
    external = base.replaceAll('base', 'disk');
  conflict(base, local, external, 'budget');
});

test('bounded exhaustive inputs are symmetric and never invent text for identical sides', () => {
  const values = [''];
  for (let n = 1; n <= 4; n++)
    for (let bits = 0; bits < 2 ** n; bits++)
      values.push(
        Array.from({ length: n }, (_, i) =>
          (bits >> i) & 1 ? 'A\n' : 'B\n',
        ).join(''),
      );
  for (const base of values)
    for (const local of values)
      for (const external of values) {
        const forward = mergeSources(base, local, external),
          backward = mergeSources(base, external, local);
        assert.equal(forward.status, backward.status);
        if (forward.status === 'merged') {
          if (backward.status !== 'merged')
            assert.fail('Expected symmetric merge');
          assert.equal(forward.source, backward.source);
        }
        if (local === external)
          assert.deepEqual(forward, { status: 'merged', source: local });
      }
});

test('UTF-8 byte budget refuses oversized Unicode without replacing either input', () => {
  const local = '🌱'.repeat(125001);
  conflict('base', local, 'external', 'budget');
});
test('combined output budget retains both valid individual sides', () => {
  const a = 'A'.repeat(180000) + '\n',
    b = 'B'.repeat(180000) + '\n',
    c = 'C'.repeat(180000) + '\n';
  conflict('base\n', a + 'base\n', 'base\n' + b + c, 'budget');
});
test('very many short lines refuse bounded work while retaining complete inputs', () => {
  const base = 'A\n'.repeat(250000);
  conflict(base, 'L\n' + base.slice(2), 'D\n' + base.slice(2), 'budget');
});

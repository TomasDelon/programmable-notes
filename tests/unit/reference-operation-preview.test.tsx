import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import * as referencePlanner from '../../src/links/referencePlanner';
import { ReferenceOperationPreview } from '../../src/product/ReferenceOperationPreview';
import { isSupportedSource } from '../../src/sourceTypes';
import {
  indexFileReferences,
  type ReferenceIndexInput,
} from '../../src/links/referenceIndex';

afterEach(cleanup);

function fixture(files: Record<string, string>) {
  const current: ReferenceIndexInput = {
    scope: 'preview-fixture',
    generation: 3,
    catalog: Object.keys(files),
    sources: Object.entries(files)
      .filter(([path]) => isSupportedSource(path))
      .map(([logicalPath, source]) => ({
        logicalPath,
        source,
      })),
  };
  return { current, index: indexFileReferences(current) };
}

it('shows the actual proposed moves and exact path edits without changing captured source', () => {
  const source = '\uFEFF🌱 [one](<../a.md?raw#part> "title")\r\n';
  const props = fixture({ 'notes/start.md': source, 'a.md': 'A\r\n' });
  const before = structuredClone(props);
  render(
    <ReferenceOperationPreview
      {...props}
      mappings={[
        { from: 'notes/start.md', to: 'deep/notes/start.md' },
        { from: 'a.md', to: 'archive/a.md' },
      ]}
    />,
  );
  const moves = screen.getByRole('list', { name: 'Proposed moves' });
  expect(within(moves).getAllByRole('listitem')).toHaveLength(2);
  expect(moves.textContent).toContain('notes/start.md → deep/notes/start.md');
  expect(moves.textContent).toContain('a.md → archive/a.md');
  const changes = screen.getByRole('list', { name: 'Reference changes' });
  expect(within(changes).getAllByRole('listitem')).toHaveLength(1);
  expect(within(changes).getByLabelText('Current reference').textContent).toBe(
    '../a.md',
  );
  expect(within(changes).getByLabelText('Proposed reference').textContent).toBe(
    '../../archive/a.md',
  );
  expect(changes.textContent).toContain('notes/start.md → deep/notes/start.md');
  expect(screen.getByText(/current files have not been checked/i)).toBeTruthy();
  expect(screen.queryByRole('button')).toBeNull();
  expect(props).toEqual(before);
});

it('includes moves with no reference edits and does not invent a rewrite', () => {
  const props = fixture({ 'old/main.md': '[a](./a.md)\r\n', 'old/a.md': 'A' });
  render(
    <ReferenceOperationPreview
      {...props}
      mappings={[
        { from: 'old/main.md', to: 'new/main.md' },
        { from: 'old/a.md', to: 'new/a.md' },
      ]}
    />,
  );
  expect(
    within(screen.getByRole('list', { name: 'Proposed moves' })).getAllByRole(
      'listitem',
    ),
  ).toHaveLength(2);
  expect(
    screen.getByText('No reference text changes are proposed.'),
  ).toBeTruthy();
  expect(screen.queryByRole('list', { name: 'Reference changes' })).toBeNull();
});

it('recomputes after current source changes and hides every stale move and patch', () => {
  const props = fixture({ 'a.md': '[b](./b.md)', 'b.md': 'B' });
  const mappings = [{ from: 'b.md', to: 'new/b.md' }];
  const { rerender } = render(
    <ReferenceOperationPreview {...props} mappings={mappings} />,
  );
  expect(screen.getByRole('list', { name: 'Reference changes' })).toBeTruthy();
  const current = {
    ...props.current,
    sources: [
      { logicalPath: 'a.md', source: '[changed](./b.md)' },
      props.current.sources[1]!,
    ],
  };
  rerender(
    <ReferenceOperationPreview
      index={props.index}
      current={current}
      mappings={mappings}
    />,
  );
  expect(screen.getByRole('status').textContent).toContain(
    'changed since references were indexed',
  );
  expect(screen.queryByRole('list')).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
});

it('blocks an unsupported exact module shadow rather than presenting a partial move', () => {
  const props = fixture({
    'main.js': "import './x';",
    'x.ts': 'export {};',
    'image.png': '',
  });
  render(
    <ReferenceOperationPreview
      {...props}
      mappings={[{ from: 'image.png', to: 'x' }]}
    />,
  );
  expect(screen.getByRole('status').textContent).toContain(
    'would change which files references resolve to',
  );
  expect(screen.queryByRole('list')).toBeNull();
});

it('identifies unchanged missing targets without asking about an unrelated move', () => {
  const props = fixture({ 'a.md': '[missing](./absent.md)', 'b.md': 'B' });
  render(
    <ReferenceOperationPreview
      {...props}
      mappings={[{ from: 'b.md', to: 'new/b.md' }]}
    />,
  );
  const unresolved = screen.getByRole('list', {
    name: 'Unresolved references',
  });
  expect(unresolved.textContent).toContain('a.md');
  expect(within(unresolved).getByLabelText('Source context').textContent).toBe(
    '[missing](./absent.md)',
  );
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
});

it('distinguishes repeated exact ranges and contexts across BOM, astral text and mixed newlines', () => {
  const source =
    '\uFEFF🌱 [first](./target.md#one)\r\n[second](./target.md#two)\n';
  const props = fixture({ 'note.md': source, 'target.md': '' });
  render(
    <ReferenceOperationPreview
      {...props}
      mappings={[{ from: 'target.md', to: 'archive/target.md' }]}
    />,
  );
  const contexts = screen.getAllByLabelText('Source context');
  expect(contexts.map((element) => element.textContent)).toEqual(
    source.trimEnd().split('\r\n'),
  );
  for (const offset of [
    source.indexOf('./target'),
    source.lastIndexOf('./target'),
  ]) {
    expect(
      screen.getByText(
        `UTF-16 range [${offset}, ${offset + './target.md'.length})`,
      ),
    ).toBeVisible();
  }
  expect(
    screen
      .getAllByLabelText('Current reference')
      .map((node) => node.textContent),
  ).toEqual(['./target.md', './target.md']);
});

it('binds explicit acknowledgement to the exact sources, generation and mappings', () => {
  const files = { 'note.md': '[missing](./lost.md)', 'linked.md': 'old' };
  const props = fixture(files);
  const mappings = [{ from: 'note.md', to: 'archive/note.md' }];
  const { rerender } = render(
    <ReferenceOperationPreview {...props} mappings={mappings} />,
  );
  const checkbox = () =>
    screen.getByRole('checkbox', { name: /unresolved references/ });
  expect(checkbox()).not.toBeChecked();
  fireEvent.click(checkbox());
  rerender(
    <ReferenceOperationPreview {...fixture(files)} mappings={[...mappings]} />,
  );
  expect(checkbox()).toBeChecked();
  rerender(
    <ReferenceOperationPreview
      {...fixture({ ...files, 'linked.md': 'new' })}
      mappings={mappings}
    />,
  );
  expect(checkbox()).not.toBeChecked();
  fireEvent.click(checkbox());
  rerender(
    <ReferenceOperationPreview
      {...props}
      mappings={[{ from: 'note.md', to: 'elsewhere/note.md' }]}
    />,
  );
  expect(checkbox()).not.toBeChecked();
  fireEvent.click(checkbox());
  rerender(
    <ReferenceOperationPreview
      {...props}
      current={{ ...props.current, generation: 99 }}
      mappings={mappings}
    />,
  );
  expect(screen.queryByRole('checkbox')).toBeNull();
  rerender(<ReferenceOperationPreview {...props} mappings={mappings} />);
  expect(checkbox()).not.toBeChecked();
});

it('acknowledges the supplied plan without re-indexing when the checkbox alone changes', () => {
  const props = fixture({ 'old/a.md': '[missing](./absent.md)' });
  const plan = vi.spyOn(referencePlanner, 'proposeReferencePatches');
  try {
    render(
      <ReferenceOperationPreview
        {...props}
        mappings={[{ from: 'old/a.md', to: 'new/a.md' }]}
      />,
    );
    const count = plan.mock.calls.length;
    expect(count).toBeGreaterThan(0);
    const checkbox = screen.getByRole('checkbox', {
      name: /unresolved references/,
    });
    fireEvent.click(checkbox);
    expect(checkbox).toBeChecked();
    fireEvent.click(checkbox);
    expect(checkbox).not.toBeChecked();
    expect(plan).toHaveBeenCalledTimes(count);
  } finally {
    plan.mockRestore();
  }
});

it('shows each blocked wikilink without exposing a continuation action', () => {
  const source = '🌱 [[Target|alias]]';
  const props = fixture({ 'note.md': source, 'target.md': 'Target' });
  render(
    <ReferenceOperationPreview
      {...props}
      mappings={[{ from: 'target.md', to: 'moved.md' }]}
    />,
  );
  const diagnostics = screen.getByRole('list', {
    name: 'References requiring review',
  });
  expect(diagnostics.textContent).toContain('note.md');
  expect(diagnostics.textContent).toContain(
    `UTF-16 range [${source.indexOf('[[')}, ${source.length})`,
  );
  expect(within(diagnostics).getByText('[[Target|alias]]')).toBeVisible();
  expect(screen.queryByRole('checkbox')).toBeNull();
});

it('shows the exact unsupported dynamic import and keeps continuation unavailable', () => {
  const source = "export const component = import('./panel.ts');\r\n";
  const props = fixture({ 'main.ts': source, 'panel.ts': 'export {};' });
  render(
    <ReferenceOperationPreview
      {...props}
      mappings={[{ from: 'panel.ts', to: 'new/panel.ts' }]}
    />,
  );
  const diagnostics = screen.getByRole('list', {
    name: 'References requiring review',
  });
  expect(diagnostics.textContent).toContain('main.ts');
  expect(diagnostics.textContent).toContain('Unsupported module reference');
  expect(diagnostics.textContent).toContain("import('./panel.ts')");
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(screen.queryByRole('list', { name: 'Proposed moves' })).toBeNull();
});

it('shows repair of an unchanged import when a move creates a higher-precedence module', () => {
  const props = fixture({
    'main.ts': "import './choice';",
    'choice.ts': 'export {};',
    'other.tsx': 'export {};',
  });
  render(
    <ReferenceOperationPreview
      {...props}
      mappings={[{ from: 'other.tsx', to: 'choice.tsx' }]}
    />,
  );
  const changes = screen.getByRole('list', { name: 'Reference changes' });
  expect(changes.textContent).toContain('main.ts');
  expect(within(changes).getByLabelText('Current reference').textContent).toBe(
    './choice',
  );
  expect(within(changes).getByLabelText('Proposed reference').textContent).toBe(
    './choice.ts',
  );
});

it('escapes a markup-like path rather than interpreting it as document content', () => {
  const props = fixture({ '<img src=x onerror=alert(1)>.md': 'A' });
  const { container } = render(
    <ReferenceOperationPreview
      {...props}
      mappings={[{ from: '<img src=x onerror=alert(1)>.md', to: 'plain.md' }]}
    />,
  );
  expect(
    screen.getByRole('list', { name: 'Proposed moves' }).textContent,
  ).toContain('<img src=x onerror=alert(1)>.md');
  expect(container.querySelector('img')).toBeNull();
});

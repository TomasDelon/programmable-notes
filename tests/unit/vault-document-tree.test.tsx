import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { VaultDocumentTree } from '../../src/product/VaultDocumentTree';
import type { ProductNavigationEntry } from '../../src/product/productApplication';

const file = (
  logicalPath: string,
  loadedSessionId: string | null = null,
): ProductNavigationEntry => ({
  kind: 'file',
  logicalPath,
  loadedSessionId,
  bytes: 18,
});
const directory = (logicalPath: string): ProductNavigationEntry => ({
  kind: 'directory',
  logicalPath,
  loadedSessionId: null,
});
const entries = [
  file('Science/Math/Linear.md', 'session-one'),
  directory('Science/Math'),
  directory('Science'),
  file('science/Linear.md'),
  directory('science'),
  directory('Empty'),
  file('root.tsx'),
];

it('folds nested vault folders without navigation and temporarily reveals matching descendants during search', () => {
  const onOpen = vi.fn();
  const draw = (query: string, vaultScope = 'grant-1') => (
    <VaultDocumentTree
      entries={entries}
      selectedSessionId="session-one"
      query={query}
      vaultScope={vaultScope}
      onOpen={onOpen}
    />
  );
  const ui = render(draw(''));
  const parent = () => screen.getByRole('button', { name: 'Folder Science' });
  const child = () =>
    screen.getByRole('button', { name: 'Folder Science/Math' });
  const opened = () =>
    screen.getByRole('button', {
      name: 'Open Science/Math/Linear.md',
    });
  expect(opened()).toHaveTextContent(/^Linear\.md$/);
  expect(opened()).toHaveAttribute('title', 'Science/Math/Linear.md');
  expect(opened()).toHaveAttribute('aria-current', 'page');
  fireEvent.click(child());
  expect(child()).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(parent());
  expect(
    screen.queryByRole('button', { name: 'Folder Science/Math' }),
  ).toBeNull();
  expect(
    screen.getByRole('button', { name: 'Open science/Linear.md' }),
  ).toBeVisible();
  expect(onOpen).not.toHaveBeenCalled();
  ui.rerender(draw('  LiNeAr  '));
  expect(parent()).toHaveAttribute('aria-expanded', 'true');
  expect(child()).toHaveAttribute('aria-expanded', 'true');
  expect(opened()).toHaveAttribute('aria-current', 'page');
  expect(screen.queryByRole('button', { name: 'Open root.tsx' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Folder Empty' })).toBeNull();
  ui.rerender(draw(''));
  expect(parent()).toHaveAttribute('aria-expanded', 'false');
  ui.rerender(draw('', 'grant-2'));
  expect(opened()).toHaveAttribute('aria-current', 'page');
  fireEvent.click(opened());
  fireEvent.click(
    screen.getByRole('button', { name: 'Open science/Linear.md' }),
  );
  expect(onOpen.mock.calls).toEqual([['session-one'], ['science/Linear.md']]);
});

it('preserves loaded paths when inventory omits a parent directory and keeps empty real folders discoverable', () => {
  render(
    <VaultDocumentTree
      entries={[file('Lost/Here.md', 'held'), directory('Empty')]}
      selectedSessionId="held"
      query=""
      vaultScope="scope"
      onOpen={() => {}}
    />,
  );
  expect(screen.getByRole('button', { name: 'Folder Empty' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Folder Lost' })).toHaveAttribute(
    'aria-expanded',
    'true',
  );
  expect(
    screen.getByRole('button', { name: 'Open Lost/Here.md' }),
  ).toHaveAttribute('aria-current', 'page');
});

import {
  inventoryPorts,
  type InventoryFixtureReader,
} from '../helpers/nativeInventory';
import { createHash, webcrypto } from 'node:crypto';
import { StrictMode } from 'react';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { EditorView } from '@codemirror/view';
import { undo, redo } from '@codemirror/commands';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  createNativeWorkspace,
  type NativeWorkspacePorts,
} from '../../src/application/nativeWorkspace';
import { createNativeProduct } from '../../src/application/nativeProduct';
import { ProductRoot } from '../../src/product/ProductRoot';
import type { NativeProductServices } from '../../src/product/productApplication';
import type { NativeObservationPorts } from '../../src/documents/nativeObservation';
import { NotificationProvider } from '../../src/ui/Notifications';
import { indexFileReferences } from '../../src/links/referenceIndex';

const original = '\uFEFF# Original\r\n\r\nBody.\r\n';
const rangeDescriptors = ['getClientRects', 'getBoundingClientRect'].map(
  (key) =>
    [key, Object.getOwnPropertyDescriptor(Range.prototype, key)] as const,
);
beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
  }));
  Object.defineProperty(Range.prototype, 'getClientRects', {
    configurable: true,
    value: () => [],
  });
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
    configurable: true,
    value: () => new DOMRect(),
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  for (const [key, descriptor] of rangeDescriptors) {
    if (descriptor) Object.defineProperty(Range.prototype, key, descriptor);
    else Reflect.deleteProperty(Range.prototype, key);
  }
});

function fixture(
  options: {
    observation?: Partial<NativeObservationPorts>;
    exportSource?: NativeProductServices['exportSource'];
    recovery?: NativeProductServices['recovery'];
    save?: NativeWorkspacePorts['save'];
    files?: Record<string, string>;
    preserveAttempt?: NativeProductServices['preserveAttempt'];
    createVaultSource?: NativeWorkspacePorts['createVaultSource'];
    importVaultSources?: NativeWorkspacePorts['importVaultSources'];
    createVaultDirectory?: NativeWorkspacePorts['createVaultDirectory'];
    conflictCopy?: NativeWorkspacePorts['conflictCopy'];
    conflictCopyRecovery?: NativeWorkspacePorts['conflictCopyRecovery'];
    closeGuard?: NativeProductServices['closeGuard'];
    openVaultSources?: NativeWorkspacePorts['openVaultSources'];
    readVaultSources?: NativeWorkspacePorts['readVaultSources'];
    vaultInventory?: InventoryFixtureReader;
  } = {},
) {
  const files = options.files ?? {
    'note.md': original,
    'other.mdx': '# Other\n\nOther body.\n',
  };
  let inventoryPaths = Object.keys(files);
  let sequence = 0;
  const grants = new Map<string, number>();
  const save = vi.fn<NativeWorkspacePorts['save']>(
    options.save ??
      (async () => ({ revision: `disk-${++sequence}`, durable: true })),
  );
  const workspace = createNativeWorkspace(
    inventoryPorts({
      chooseVault: async () => ({
        vaultId: 'vault',
        displayPath: '/label/Notes',
      }),
      vaultInventory:
        options.vaultInventory ??
        (async () => ({
          vaultId: 'vault',
          entries: inventoryPaths.map((logicalPath) => ({
            kind: 'file' as const,
            logicalPath,
            bytes: files[logicalPath]!.length,
          })),
        })),
      openVaultSources:
        options.openVaultSources ??
        (async (_vaultId, paths) => ({
          status: 'acquired',
          vaultId: 'vault',
          documents: paths.map((logicalPath) => {
            const count = (grants.get(logicalPath) ?? 0) + 1;
            grants.set(logicalPath, count);
            return {
              id:
                'private-grant-' + logicalPath + (count > 1 ? '-' + count : ''),
              revision: 'disk-0',
              logicalPath,
              name: logicalPath,
              displayPath: '/label/Notes/' + logicalPath,
              source: files[logicalPath]!,
              durabilityWarning: false,
            };
          }),
        })),
      readVaultSources: options.readVaultSources,
      createVaultDirectory: options.createVaultDirectory,
      importVaultSources: options.importVaultSources,
      conflictCopy: options.conflictCopy,
      conflictCopyRecovery: options.conflictCopyRecovery,
      createVaultSource:
        options.createVaultSource ??
        (async (_vaultId, path, source) => ({
          status: 'acquired',
          vaultId: 'vault',
          document: {
            id: 'created-grant-' + path,
            revision: 'disk-0',
            logicalPath: path,
            name: path,
            displayPath: '/label/Notes/' + path,
            source,
            durabilityWarning: false,
          },
        })),
      save,
      close: async () => {},
      ...options.observation,
    }),
    () => 'session-' + ++sequence,
  );
  const application = createNativeProduct(workspace, {
    exportSource: options.exportSource,
    closeGuard: options.closeGuard,
    recovery: options.recovery,
    setCloseState: async () => {},
    preserveAttempt:
      options.preserveAttempt ?? (async () => ({ durable: true })),
  });
  const mounted = render(
    <NotificationProvider>
      <ProductRoot application={application} />
    </NotificationProvider>,
  );
  return {
    ...mounted,
    application,
    workspace,
    save,
    hideInventory: () => {
      inventoryPaths = [];
    },
  };
}
async function chooseAndOpen(path = 'note.md') {
  fireEvent.click(screen.getByRole('button', { name: 'Choose local vault' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Open ' + path }));
  const source = await screen.findByRole('textbox', { name: 'MDX source' });
  await waitFor(() => expect(source).toHaveFocus());
  return source;
}
it('uses the workspace sections for native recent notes and collapsible documents', async () => {
  fixture();
  await chooseAndOpen();
  openNavigation();
  const navigation = screen.getByRole('complementary', {
    name: 'Document navigation',
  });
  const sidebar = within(navigation);
  const recent = sidebar.getByRole('region', { name: 'Recent documents' });
  expect(
    within(recent).getByRole('button', { name: 'Open recent note.md' }),
  ).toBeVisible();
  fireEvent.click(
    within(recent).getByRole('button', {
      name: 'Remove note.md from recent documents',
    }),
  );
  expect(
    within(recent).queryByRole('button', { name: 'Open recent note.md' }),
  ).toBeNull();
  const documents = sidebar.getByRole('button', { name: 'Toggle Documents' });
  fireEvent.click(documents);
  expect(documents).toHaveAttribute('aria-expanded', 'false');
  expect(sidebar.queryByRole('button', { name: 'Open other.mdx' })).toBeNull();
  fireEvent.click(documents);
  expect(sidebar.getByRole('button', { name: 'Open other.mdx' })).toBeVisible();
});

it('shows the first seven recent files in visit order and expands to the rest', async () => {
  const paths = Array.from({ length: 9 }, (_, i) => `Note ${9 - i}.md`);
  fixture({ files: Object.fromEntries(paths.map((path) => [path, original])) });
  await chooseAndOpen(paths[0]);
  for (const path of paths.slice(1)) {
    openNavigation();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Open ' + path }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole('complementary', { name: 'Document navigation' }),
      ).toBeNull(),
    );
  }
  openNavigation();
  const recent = within(
    screen.getByRole('region', { name: 'Recent documents' }),
  );
  const shown = () =>
    recent
      .getAllByRole('button', { name: /^Open recent / })
      .map((button) => button.getAttribute('aria-label'));
  expect(shown()).toEqual(
    paths.slice(0, 7).map((path) => 'Open recent ' + path),
  );
  fireEvent.click(recent.getByRole('button', { name: 'Show 2 more' }));
  expect(shown()).toEqual(paths.map((path) => 'Open recent ' + path));
  fireEvent.click(recent.getByRole('button', { name: 'Show less' }));
  expect(shown()).toEqual(
    paths.slice(0, 7).map((path) => 'Open recent ' + path),
  );
});

it('imports related files from the Documents toolbar and opens the first note', async () => {
  const files: Record<string, string> = { 'note.md': original };
  const expected = '\uFEFF# Imported\r\n\r\nBody\r\n';
  const importVaultSources = vi.fn(async () => {
    files['Widget.tsx'] = 'export default function Widget() { return null }';
    files['imported.mdx'] = expected;
    return {
      status: 'finished',
      vaultId: 'vault',
      files: [
        { relativePath: 'Widget.tsx', status: 'imported' },
        { relativePath: 'imported.mdx', status: 'imported' },
      ],
    };
  });
  const h = fixture({
    files,
    importVaultSources,
    vaultInventory: async (vaultId) => ({
      vaultId,
      entries: Object.keys(files).map((logicalPath) => ({
        kind: 'file',
        logicalPath,
        bytes: files[logicalPath]!.length,
      })),
    }),
  });
  await chooseAndOpen();
  openNavigation();
  const importButton = screen.getByRole('button', { name: 'Import file' });
  importButton.focus();
  fireEvent.click(importButton);
  await waitFor(() =>
    expect(importVaultSources).toHaveBeenCalledExactlyOnceWith('vault'),
  );
  expect(await screen.findByText('2 files imported.')).toBeVisible();
  expect(
    h.application.snapshot().entries.map((item) => item.logicalPath),
  ).toContain('imported.mdx');
  await waitFor(() =>
    expect(
      screen.getByRole('heading', { name: 'Document title' }),
    ).toHaveTextContent('imported.mdx'),
  );
  const current = h.application.snapshot().selectedSessionId!;
  expect(h.application.session(current).witness.source).toBe(expected);
});

it('keeps focus and selection in the original editor while an imported note is opening', async () => {
  const files: Record<string, string> = { 'note.md': original };
  let releaseImportOpen!: () => void;
  const importOpen = new Promise<void>((resolve) => {
    releaseImportOpen = resolve;
  });
  const reader = vi.fn<NativeWorkspacePorts['openVaultSources']>(
    async (vaultId, paths) => {
      if (paths.includes('imported.mdx')) await importOpen;
      return {
        status: 'acquired',
        vaultId,
        documents: paths.map((logicalPath) => ({
          id: 'grant-' + logicalPath,
          revision: 'disk-0',
          logicalPath,
          name: logicalPath,
          displayPath: '/label/Notes/' + logicalPath,
          source: files[logicalPath]!,
          durabilityWarning: false,
        })),
      };
    },
  );
  const h = fixture({
    files,
    openVaultSources: reader,
    importVaultSources: async () => {
      files['imported.mdx'] = '# Imported';
      return {
        status: 'finished',
        vaultId: 'vault',
        files: [{ relativePath: 'imported.mdx', status: 'imported' }],
      };
    },
    vaultInventory: async (vaultId) => ({
      vaultId,
      entries: Object.keys(files).map((logicalPath) => ({
        kind: 'file',
        logicalPath,
        bytes: files[logicalPath]!.length,
      })),
    }),
  });
  const editor = await chooseAndOpen();
  const originalId = h.application.snapshot().selectedSessionId;
  openNavigation();
  const button = screen.getByRole('button', { name: 'Import file' });
  button.focus();
  fireEvent.click(button);
  await waitFor(() =>
    expect(reader).toHaveBeenLastCalledWith('vault', ['imported.mdx']),
  );
  editor.focus();
  releaseImportOpen();
  expect(await screen.findByText('One file imported.')).toBeVisible();
  expect(h.application.snapshot().selectedSessionId).toBe(originalId);
  expect(
    h.application.snapshot().entries.map((item) => item.logicalPath),
  ).toContain('imported.mdx');
});

it('keeps a sidebar refresh action after dismissing an unconfirmed import notice', async () => {
  const importVaultSources = vi.fn(async () => {
    throw Error('Transport lost');
  });
  const h = fixture({ importVaultSources });
  await chooseAndOpen();
  openNavigation();
  fireEvent.click(screen.getByRole('button', { name: 'Import file' }));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('Import completion could not be verified.');
  fireEvent.click(
    within(alert).getByRole('button', { name: 'Dismiss notification' }),
  );
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  const nav = within(
    screen.getByRole('complementary', { name: 'Document navigation' }),
  );
  fireEvent.click(nav.getByRole('button', { name: 'Refresh files' }));
  await waitFor(() =>
    expect(nav.getByRole('button', { name: 'Import file' })).toBeEnabled(),
  );
  expect(h.application.snapshot().importInspectionRequired).toBeUndefined();
  expect(importVaultSources).toHaveBeenCalledTimes(1);
});

it('exports through note details with the exact accepted source and keeps the editor open', async () => {
  let resolve!: (outcome: string) => void;
  const exportSource = vi.fn(
    () =>
      new Promise<string>((done) => {
        resolve = done;
      }),
  );
  const h = fixture({ exportSource });
  const editor = await chooseAndOpen();
  const id = h.application.snapshot().selectedSessionId!;
  const witness = h.application.session(id).witness;
  fireEvent.click(screen.getByRole('button', { name: 'Open right panel' }));
  const action = screen.getByRole('button', { name: 'Export source' });
  fireEvent.click(action);
  await waitFor(() => expect(exportSource).toHaveBeenCalledTimes(1));
  expect(action).toBeDisabled();
  fireEvent.click(action);
  await act(async () => resolve('exported'));
  await screen.findByText('Source copy exported.');
  expect(action).toBeEnabled();
  expect(exportSource).toHaveBeenCalledExactlyOnceWith(
    'note.md',
    witness.source,
  );
  expect(h.application.snapshot().selectedSessionId).toBe(id);
  expect(h.application.session(id).witness).toEqual(witness);
  expect(editor).toBeInTheDocument();
  expect(h.save).not.toHaveBeenCalled();
});

async function mode(value: 'Source' | 'Preview') {
  fireEvent.click(screen.getByRole('button', { name: 'Show document modes' }));
  fireEvent.click(screen.getByRole('button', { name: value }));
}

function openNavigation() {
  const trigger = screen.queryByRole('button', { name: 'Open navigation' });
  if (trigger) fireEvent.click(trigger);
}

function expectNavigationClosed() {
  expect(
    screen.getByRole('button', { name: 'Open navigation' }),
  ).toHaveAttribute('aria-expanded', 'false');
  expect(
    screen.queryByRole('complementary', { name: 'Document navigation' }),
  ).toBeNull();
}

it('waits for pending writing before capturing the move dialog disk baseline', async () => {
  let settle!: (result: { revision: string; durable: boolean }) => void;
  const h = fixture({
    save: () =>
      new Promise((resolve) => {
        settle = resolve;
      }),
  });
  const move = vi.fn(async () => 'confirmed' as const);
  h.application.moveDocument = move;
  const source = await chooseAndOpen();
  fireEvent.click(screen.getByRole('button', { name: 'Open right panel' }));
  const moveButton = screen.getByRole('button', {
    name: 'Move or rename document',
  });
  expect(moveButton).toBeEnabled();
  const editor = EditorView.findFromDOM(source)!;
  act(() =>
    editor.dispatch({
      changes: { from: editor.state.doc.length, insert: 'Pending.' },
      userEvent: 'input.type',
    }),
  );
  await waitFor(() => expect(h.save).toHaveBeenCalledTimes(1));
  expect(moveButton).toBeDisabled();
  fireEvent.click(moveButton);
  expect(
    screen.queryByRole('dialog', { name: 'Move or rename document' }),
  ).toBeNull();
  await act(async () =>
    settle({ revision: 'own-save-complete', durable: true }),
  );
  await waitFor(() => expect(moveButton).toBeEnabled());
  fireEvent.click(moveButton);
  fireEvent.change(
    screen.getByRole('textbox', { name: 'Destination filename' }),
    { target: { value: 'renamed.md' } },
  );
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(screen.getByRole('button', { name: 'Move document' }));
  await waitFor(() =>
    expect(move).toHaveBeenCalledWith(
      expect.objectContaining({
        diskRevision: 'own-save-complete',
        source: original + 'Pending.',
      }),
      'renamed.md',
    ),
  );
});

it('retires checked move references when the same note changes', async () => {
  const h = fixture();
  const move = vi.fn(async () => 'confirmed' as const);
  h.application.moveDocument = move;
  const current = {
    scope: 'vault',
    generation: 1,
    catalog: ['note.md', 'other.mdx'],
    sources: [
      { logicalPath: 'note.md', source: original },
      { logicalPath: 'other.mdx', source: '[Note](note.md)' },
    ],
  };
  h.application.reviewMoveReferences = async () => ({
    current,
    index: indexFileReferences(current),
  });
  const source = await chooseAndOpen();
  fireEvent.click(screen.getByRole('button', { name: 'Open right panel' }));
  fireEvent.click(
    screen.getByRole('button', { name: 'Move or rename document' }),
  );
  fireEvent.change(
    screen.getByRole('textbox', { name: 'Destination filename' }),
    {
      target: { value: 'renamed.md' },
    },
  );
  fireEvent.click(
    screen.getByRole('button', { name: 'Review links and imports' }),
  );
  expect(await screen.findByLabelText('Proposed reference')).toHaveTextContent(
    './renamed.md',
  );
  fireEvent.click(screen.getByRole('checkbox'));

  const editor = EditorView.findFromDOM(source)!;
  act(() =>
    editor.dispatch({
      changes: { from: editor.state.doc.length, insert: 'New content.' },
      userEvent: 'input.type',
    }),
  );
  await waitFor(() =>
    expect(
      screen.queryByRole('dialog', { name: 'Move or rename document' }),
    ).toBeNull(),
  );
  expect(move).not.toHaveBeenCalled();
});

it.each(['ctrlKey', 'metaKey'] as const)(
  'uses the advertised %s backslash toggle without replacing Source or its history',
  async (modifier) => {
    const h = fixture();
    const source = await chooseAndOpen();
    const id = h.application.snapshot().selectedSessionId!;
    const editor = EditorView.findFromDOM(source)!;
    act(() =>
      editor.dispatch({
        changes: { from: editor.state.doc.length, insert: 'Kept.' },
        userEvent: 'input.type',
      }),
    );
    await waitFor(() =>
      expect(h.application.documents.state(id).autosave.status).toBe('saved'),
    );
    const witness = h.application.session(id).witness;
    const saves = h.save.mock.calls.length;
    for (const expanded of [true, false]) {
      fireEvent.keyDown(source, { key: '\\', [modifier]: true });
      expect(
        screen.getByRole('button', {
          name: expanded ? 'Close navigation' : 'Open navigation',
        }),
      ).toHaveAttribute('aria-expanded', String(expanded));
      expect(screen.getByRole('textbox', { name: 'MDX source' })).toBe(source);
      expect(source).toHaveFocus();
      expect(EditorView.findFromDOM(source)).toBe(editor);
      expect(h.application.snapshot().selectedSessionId).toBe(id);
      expect(h.application.session(id).witness).toEqual(witness);
      expect(h.save).toHaveBeenCalledTimes(saves);
    }
    act(() => expect(undo(editor)).toBe(true));
    expect(h.application.session(id).witness.source).toBe(original);
    act(() => expect(redo(editor)).toBe(true));
    expect(h.application.session(id).witness.source).toBe(original + 'Kept.');
  },
);

it.each([720, 800])(
  'matches pointer navigation right-panel behavior at width %s',
  async (width) => {
    vi.stubGlobal('innerWidth', width);
    fixture();
    const source = await chooseAndOpen();
    fireEvent.click(screen.getByRole('button', { name: 'Open right panel' }));
    expect(
      screen.getByRole('button', { name: 'Close right panel' }),
    ).toBeDefined();
    fireEvent.keyDown(source, { key: '\\', ctrlKey: true });
    expect(
      screen.getByRole('button', { name: 'Close navigation' }),
    ).toHaveAttribute('aria-expanded', 'true');
    expect(
      screen.getByRole('button', {
        name: width <= 720 ? 'Open right panel' : 'Close right panel',
      }),
    ).toBeDefined();
  },
);

it('does not consume backslash text, AltGraph, modified, composing, repeated or prevented input', async () => {
  const h = fixture();
  const source = await chooseAndOpen();
  const id = h.application.snapshot().selectedSessionId!;
  const witness = h.application.session(id).witness;
  const cases = [
    { key: '\\' },
    { key: '\\', ctrlKey: true, altKey: true },
    { key: '\\', ctrlKey: true, shiftKey: true },
    { key: '\\', ctrlKey: true, isComposing: true },
    { key: '\\', ctrlKey: true, repeat: true },
    { key: 'x', code: 'Backslash', ctrlKey: true },
  ];
  for (const input of cases) {
    fireEvent.keyDown(source, input);
    expectNavigationClosed();
  }
  const altGraph = new KeyboardEvent('keydown', {
    key: '\\',
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  Object.defineProperty(altGraph, 'getModifierState', {
    value: (key: string) => key === 'AltGraph',
  });
  fireEvent(source, altGraph);
  expect(altGraph.defaultPrevented).toBe(false);
  expectNavigationClosed();
  const prevented = new KeyboardEvent('keydown', {
    key: '\\',
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  prevented.preventDefault();
  fireEvent(source, prevented);
  expectNavigationClosed();
  expect(source).toHaveFocus();
  expect(h.application.session(id).witness).toEqual(witness);
});

it.each(['command', 'creation'] as const)(
  'leaves navigation unchanged while the %s dialog owns keyboard input',
  async (kind) => {
    fixture();
    const source = await chooseAndOpen();
    let dialog: HTMLElement;
    if (kind === 'command') {
      fireEvent.keyDown(source, { key: 'k', ctrlKey: true });
      dialog = screen.getByRole('dialog', { name: 'Command palette' });
    } else {
      openNavigation();
      fireEvent.click(screen.getByRole('button', { name: 'New document' }));
      dialog = screen.getByRole('dialog', { name: 'New document' });
    }
    const toggle = screen.getByRole('button', {
      name: kind === 'command' ? 'Open navigation' : 'Close navigation',
      hidden: true,
    });
    const expanded = toggle.getAttribute('aria-expanded');
    const active = document.activeElement;
    fireEvent.keyDown(dialog, { key: '\\', ctrlKey: true });
    expect(toggle).toHaveAttribute('aria-expanded', expanded);
    expect(document.activeElement).toBe(active);
    expect(dialog).toBeInTheDocument();
  },
);

it('exposes a confirmed opened note and retains its canonical history when revisiting', async () => {
  vi.stubGlobal('innerWidth', 800);
  const mounted = fixture();
  const source = await chooseAndOpen();
  const id = mounted.application.snapshot().selectedSessionId!;
  const editor = EditorView.findFromDOM(source)!;
  act(() =>
    editor.dispatch({
      changes: { from: editor.state.doc.length, insert: 'Retained edit.' },
      userEvent: 'input.type',
    }),
  );
  await waitFor(() =>
    expect(mounted.application.documents.state(id).autosave.status).toBe(
      'saved',
    ),
  );
  expectNavigationClosed();
  openNavigation();
  fireEvent.click(screen.getByRole('button', { name: 'Open other.mdx' }));
  await waitFor(() =>
    expect(
      screen.getByRole('heading', { name: 'Document title' }),
    ).toHaveTextContent('other.mdx'),
  );
  await waitFor(() =>
    expect(screen.getByRole('textbox', { name: 'MDX source' })).toHaveFocus(),
  );
  expectNavigationClosed();
  openNavigation();
  fireEvent.click(screen.getByRole('button', { name: 'Open note.md' }));
  await waitFor(() =>
    expect(mounted.application.snapshot().selectedSessionId).toBe(id),
  );
  await waitFor(() =>
    expect(screen.getByRole('textbox', { name: 'MDX source' })).toHaveFocus(),
  );
  expectNavigationClosed();
  const returned = EditorView.findFromDOM(
    screen.getByRole('textbox', { name: 'MDX source' }),
  )!;
  expect(mounted.application.session(id).witness.source).toBe(
    original + 'Retained edit.',
  );
  act(() => {
    expect(undo(returned)).toBe(true);
  });
  expect(mounted.application.session(id).witness.source).toBe(original);
});

it('hands a focused navigation row activation to the existing source editor for immediate typing', async () => {
  vi.stubGlobal('innerWidth', 800);
  const mounted = fixture();
  await chooseAndOpen();
  const originalId = mounted.application.snapshot().selectedSessionId!;
  openNavigation();
  const row = screen.getByRole('button', { name: 'Open other.mdx' });
  row.focus();
  expect(row).toHaveFocus();
  // A keyboard-activated native button emits click with detail zero. The browser
  // regression owns actual Enter activation; this test owns the focus handoff.
  fireEvent.click(row, { detail: 0 });
  await waitFor(() =>
    expect(
      screen.getByRole('heading', { name: 'Document title' }),
    ).toHaveTextContent('other.mdx'),
  );
  await waitFor(() =>
    expect(screen.getByRole('textbox', { name: 'MDX source' })).toHaveFocus(),
  );
  expectNavigationClosed();
  const source = screen.getByRole('textbox', { name: 'MDX source' });
  const editor = EditorView.findFromDOM(source)!;
  const id = mounted.application.snapshot().selectedSessionId!;
  expect(mounted.application.loadedDocument(id).logicalPath).toBe('other.mdx');
  const before = mounted.application.session(id).witness.source;
  act(() =>
    editor.dispatch({
      changes: {
        from: editor.state.doc.length,
        insert: 'Immediate row input.',
      },
      userEvent: 'input.type',
    }),
  );
  expect(mounted.application.session(id).witness.source).toBe(
    before + 'Immediate row input.',
  );
  expect(mounted.application.session(originalId).witness.source).toBe(original);
  expect(source).toHaveFocus();
});

it('keeps navigation and the selected canonical note when opening another file is refused', async () => {
  const mounted = fixture({
    openVaultSources: async (_vaultId, paths) => {
      if (paths.includes('other.mdx'))
        return { status: 'refused', vaultId: 'vault', paths, code: 'io' };
      return {
        status: 'acquired',
        vaultId: 'vault',
        documents: [
          {
            id: 'private-grant-note.md',
            revision: 'disk-0',
            logicalPath: 'note.md',
            name: 'note.md',
            displayPath: '/label/Notes/note.md',
            source: original,
            durabilityWarning: false,
          },
        ],
      };
    },
  });
  const editor = await chooseAndOpen();
  const id = mounted.application.snapshot().selectedSessionId!;
  openNavigation();
  const other = screen.getByRole('button', { name: 'Open other.mdx' });
  other.focus();
  fireEvent.click(other);
  await screen.findByText('The operation could not finish.');
  expect(mounted.application.snapshot().selectedSessionId).toBe(id);
  expect(mounted.application.session(id).witness.source).toBe(original);
  expect(screen.getByRole('textbox', { name: 'MDX source' })).toBe(editor);
  expect(
    screen.getByRole('button', { name: 'Close navigation' }),
  ).toHaveAttribute('aria-expanded', 'true');
  expect(other).toHaveFocus();
});

it('preserves newer navigation search focus when a held file open completes', async () => {
  let finish!: () => void;
  const held = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const mounted = fixture({
    openVaultSources: async (_vaultId, paths) => {
      if (paths.includes('other.mdx')) await held;
      return {
        status: 'acquired',
        vaultId: 'vault',
        documents: paths.map((logicalPath) => ({
          id: 'private-grant-' + logicalPath,
          revision: 'disk-0',
          logicalPath,
          name: logicalPath,
          displayPath: '/label/Notes/' + logicalPath,
          source: logicalPath === 'note.md' ? original : '# Other\n',
          durabilityWarning: false,
        })),
      };
    },
  });
  await chooseAndOpen();
  const first = mounted.application.snapshot().selectedSessionId!;
  openNavigation();
  const other = screen.getByRole('button', { name: 'Open other.mdx' });
  other.focus();
  fireEvent.click(other);
  await waitFor(() =>
    expect(mounted.application.snapshot().operation).toBe('open'),
  );
  const search = screen.getByRole('textbox', { name: 'Search documents' });
  search.focus();
  await act(async () => {
    finish();
    await held;
  });
  await waitFor(() =>
    expect(
      screen.getByRole('heading', { name: 'Document title' }),
    ).toHaveTextContent('other.mdx'),
  );
  expect(search).toHaveFocus();
  expect(
    screen.getByRole('button', { name: 'Close navigation' }),
  ).toHaveAttribute('aria-expanded', 'true');
  expect(mounted.application.session(first).witness.source).toBe(original);
  expect(
    mounted.application.loadedDocument(
      mounted.application.snapshot().selectedSessionId!,
    ).logicalPath,
  ).toBe('other.mdx');
});

it('hands a confirmed new native document to the source editor for immediate typing', async () => {
  const mounted = fixture();
  await chooseAndOpen();
  openNavigation();
  const create = screen.getByRole('button', { name: 'New document' });
  create.focus();
  fireEvent.click(create);
  fireEvent.change(
    screen.getByRole('textbox', { name: 'Vault-relative filename' }),
    {
      target: { value: 'new.mdx' },
    },
  );
  fireEvent.click(screen.getByRole('button', { name: 'Create document' }));
  await waitFor(() =>
    expect(screen.getByRole('textbox', { name: 'MDX source' })).toHaveFocus(),
  );
  const id = mounted.application.snapshot().selectedSessionId!;
  expect(mounted.application.loadedDocument(id).logicalPath).toBe('new.mdx');
  expectNavigationClosed();
  const editor = EditorView.findFromDOM(
    screen.getByRole('textbox', { name: 'MDX source' }),
  )!;
  act(() =>
    editor.dispatch({
      changes: { from: 0, insert: 'Immediate native input' },
      userEvent: 'input.type',
    }),
  );
  expect(mounted.application.documents.state(id)?.witness.source).toBe(
    'Immediate native input',
  );
});

it.each(['cancelled', 'replaced', 'newer focus'] as const)(
  'does not focus a native creation after its owner was %s',
  async (outcome) => {
    let finish!: () => void;
    const held = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const mounted = fixture({
      createVaultSource: async (_vaultId, path, source) => {
        await held;
        return {
          status: 'acquired',
          vaultId: 'vault',
          document: {
            id: 'created-grant-' + path,
            revision: 'disk-0',
            logicalPath: path,
            name: path,
            displayPath: '/label/Notes/' + path,
            source,
            durabilityWarning: false,
          },
        };
      },
    });
    await chooseAndOpen();
    openNavigation();
    const create = screen.getByRole('button', { name: 'New document' });
    create.focus();
    fireEvent.click(create);
    fireEvent.click(screen.getByRole('button', { name: 'Create document' }));
    await waitFor(() =>
      expect(mounted.application.snapshot().operation).toBe('create'),
    );
    const newerControl = screen.getByRole('textbox', {
      name: 'Search documents',
    });
    if (outcome === 'newer focus') newerControl.focus();
    else
      fireEvent.click(
        screen.getByRole('button', { name: 'Close New document' }),
      );
    if (outcome === 'replaced') {
      const replacement = fixture();
      replacement.unmount();
      mounted.rerender(
        <NotificationProvider>
          <ProductRoot application={replacement.application} />
        </NotificationProvider>,
      );
      fireEvent.click(
        screen.getAllByRole('button', { name: 'Choose local vault' })[0]!,
      );
      fireEvent.click(
        await screen.findByRole('button', { name: 'Open note.md' }),
      );
      await waitFor(() =>
        expect(
          screen.getByRole('textbox', { name: 'MDX source' }),
        ).toHaveFocus(),
      );
      openNavigation();
      fireEvent.click(screen.getByRole('button', { name: 'New document' }));
    }
    await act(async () => {
      finish();
      await held;
    });
    await waitFor(() =>
      expect(mounted.application.snapshot().operation).toBeNull(),
    );
    expect(
      screen.getByRole('button', { name: 'Close navigation' }),
    ).toHaveAttribute('aria-expanded', 'true');
    if (outcome === 'cancelled' || outcome === 'newer focus') {
      expect(
        screen.queryByRole('dialog', { name: 'New document' }),
      ).not.toBeInTheDocument();
      if (outcome === 'newer focus') expect(newerControl).toHaveFocus();
    } else {
      expect(
        screen.getByRole('textbox', { name: 'Vault-relative filename' }),
      ).toHaveFocus();
    }
    expect(
      screen.getByRole('textbox', { name: 'MDX source' }),
    ).not.toHaveFocus();
  },
);

it('keeps a refused native creation dialog and source ownership intact', async () => {
  const mounted = fixture({
    createVaultSource: async () => {
      throw Error('refused');
    },
  });
  const oldEditor = await chooseAndOpen();
  const oldId = mounted.application.snapshot().selectedSessionId;
  openNavigation();
  fireEvent.click(screen.getByRole('button', { name: 'New document' }));
  fireEvent.click(screen.getByRole('button', { name: 'Create document' }));
  await waitFor(() =>
    expect(mounted.application.snapshot().operation).toBeNull(),
  );
  expect(
    screen.getByRole('dialog', { name: 'New document' }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole('textbox', { name: 'Vault-relative filename' }),
  ).toHaveFocus();
  expect(
    screen.getByRole('button', { name: 'Close navigation' }),
  ).toHaveAttribute('aria-expanded', 'true');
  expect(mounted.application.snapshot().selectedSessionId).toBe(oldId);
  expect(screen.getByRole('textbox', { name: 'MDX source' })).toBe(oldEditor);
});

it('chooses a controller vault, opens a session and autosaves editor receipts through a held writer', async () => {
  let release!: (value: { revision: string; durable: boolean }) => void;
  const mounted = fixture({
    save: () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  });
  const text = await chooseAndOpen();
  const editor = EditorView.findFromDOM(text)!;
  act(() =>
    editor.dispatch({
      changes: { from: editor.state.doc.length, insert: 'Accepted.' },
      userEvent: 'input.type',
    }),
  );
  await waitFor(() => expect(mounted.save).toHaveBeenCalledTimes(1));
  expect(mounted.save).toHaveBeenCalledWith(
    'private-grant-note.md',
    'disk-0',
    original + 'Accepted.',
  );
  const id = mounted.application.snapshot().selectedSessionId!;
  expect(mounted.application.session(id).witness.source).toBe(
    original + 'Accepted.',
  );
  expect(
    screen.getByRole('status', { name: 'Document save status' }),
  ).toHaveTextContent('Saving');
  expect(document.querySelector('iframe')).toBeNull();
  expect(
    screen.queryByRole('button', { name: /Rename|Move document|Trash/ }),
  ).toBeNull();
  await act(async () => {
    release({ revision: 'disk-1', durable: true });
  });
  await waitFor(() =>
    expect(
      screen.getByRole('status', { name: 'Document save status' }),
    ).toHaveTextContent('Saved'),
  );
});

it('retains loaded syntax identity, selected text and navigation when refreshed inventory loses its row', async () => {
  const source = '\uFEFF# Plain\r\n\r\nA set {x}.\r\n';
  const mounted = fixture({ files: { 'plain.md': source } });
  await chooseAndOpen('plain.md');
  const id = mounted.application.snapshot().selectedSessionId!;
  mounted.hideInventory();
  await act(async () => {
    await mounted.application.refreshInventory();
  });
  expect(mounted.application.loadedDocument(id).logicalPath).toBe('plain.md');
  expect(screen.queryByLabelText('Missing file location')).toBeNull();
  openNavigation();
  expect(screen.getByRole('button', { name: 'Open plain.md' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await mode('Preview');
  expect(
    screen.getByRole('textbox', { name: 'Editable document' }),
  ).toHaveTextContent('A set {x}.');
  expect(
    screen.getByRole('heading', { name: 'Document title' }),
  ).toHaveTextContent('plain.md');
  expect(mounted.application.session(id).witness.source).toBe(source);
  expect(mounted.save).not.toHaveBeenCalled();
});

it('reconciles inventory on window focus without source-observation ports or a source remount', async () => {
  const files: Record<string, string> = { 'note.md': original };
  const mounted = fixture({
    files,
    vaultInventory: async () => ({
      vaultId: 'vault',
      entries: Object.entries(files).map(([logicalPath, source]) => ({
        kind: 'file' as const,
        logicalPath,
        bytes: new TextEncoder().encode(source).length,
      })),
    }),
  });
  const source = await chooseAndOpen();
  const id = mounted.application.snapshot().selectedSessionId!;
  const witness = mounted.application.session(id).witness;
  expect(mounted.application.observeExternal).toBeUndefined();
  files['external.mdx'] = '# External';
  expect(document.querySelector('[aria-label="Open external.mdx"]')).toBeNull();
  await act(async () => {
    fireEvent.focus(window);
  });
  await waitFor(() =>
    expect(
      document.querySelector('[aria-label="Open external.mdx"]'),
    ).not.toBeNull(),
  );
  expect(screen.getByRole('textbox', { name: 'MDX source' })).toBe(source);
  expect(source).toHaveFocus();
  expect(mounted.application.snapshot().selectedSessionId).toBe(id);
  expect(mounted.application.session(id).isCurrent(witness)).toBe(true);
  expect(mounted.application.session(id).witness.source).toBe(original);
  expect(mounted.save).not.toHaveBeenCalled();
});

it('shows stale navigation separately from a saved document and clears it after a successful read', async () => {
  let unavailable = false;
  const mounted = fixture({
    files: { 'note.md': original },
    vaultInventory: async () => {
      if (unavailable) throw Error('PRIVATE METADATA ERROR');
      return {
        vaultId: 'vault',
        entries: [
          {
            kind: 'file' as const,
            logicalPath: 'note.md',
            bytes: original.length,
          },
        ],
      };
    },
  });
  const source = await chooseAndOpen();
  const id = mounted.application.snapshot().selectedSessionId!;
  const witness = mounted.application.session(id).witness;
  unavailable = true;
  await act(async () => {
    fireEvent.focus(window);
  });
  await waitFor(() =>
    expect(mounted.application.snapshot()).toMatchObject({
      inventoryStale: true,
    }),
  );
  expect(source).toHaveFocus();
  expect(mounted.application.snapshot().error).toBeNull();
  expect(mounted.application.session(id).isCurrent(witness)).toBe(true);
  openNavigation();
  expect(
    screen.getByRole('status', { name: 'Navigation freshness' }),
  ).toHaveTextContent('Files may be out of date');
  expect(
    screen.getByRole('status', { name: 'Document save status' }),
  ).toHaveTextContent('Saved');
  expect(document.body.textContent).not.toContain('PRIVATE');
  unavailable = false;
  await act(async () => {
    fireEvent.focus(window);
  });
  await waitFor(() =>
    expect(
      screen.queryByRole('status', { name: 'Navigation freshness' }),
    ).toBeNull(),
  );
  expect(mounted.application.session(id).witness.source).toBe(original);
  expect(mounted.save).not.toHaveBeenCalled();
});

it('blocks changing notes synchronously while the document owns an IME draft', async () => {
  const mounted = fixture();
  await chooseAndOpen();
  await mode('Preview');
  const editor = screen.getByRole('textbox', { name: 'Editable document' });
  const id = mounted.application.snapshot().selectedSessionId!;
  fireEvent.compositionStart(editor);
  expect(mounted.application.documents.state(id).unapplied).toBe(true);
  openNavigation();
  fireEvent.click(screen.getByRole('button', { name: 'Open other.mdx' }));
  expect(mounted.application.snapshot().selectedSessionId).toBe(id);
  fireEvent.compositionEnd(editor);
  await waitFor(() =>
    expect(mounted.application.documents.state(id).unapplied).toBe(false),
  );
  openNavigation();
  fireEvent.click(screen.getByRole('button', { name: 'Open other.mdx' }));
  await waitFor(() =>
    expect(
      mounted.application.loadedDocument(
        mounted.application.snapshot().selectedSessionId!,
      ).logicalPath,
    ).toBe('other.mdx'),
  );
});

it('retains the owning editor and exact canonical undo across Source and Preview', async () => {
  const mounted = fixture();
  const text = await chooseAndOpen();
  const editor = EditorView.findFromDOM(text)!;
  act(() =>
    editor.dispatch({
      changes: { from: editor.state.doc.length, insert: 'Accepted.' },
      userEvent: 'input.type',
    }),
  );
  const id = mounted.application.snapshot().selectedSessionId!;
  await waitFor(() =>
    expect(mounted.application.documents.state(id).autosave.status).toBe(
      'saved',
    ),
  );
  await mode('Preview');
  expect(
    EditorView.findFromDOM(mounted.container.querySelector('.cm-editor')!),
  ).toBe(editor);
  fireEvent.keyDown(
    screen.getByRole('textbox', { name: 'Editable document' }),
    { key: 'z', ctrlKey: true, code: 'KeyZ' },
  );
  await waitFor(() =>
    expect(mounted.application.session(id).witness.source).toBe(original),
  );
  expect(mounted.save).toHaveBeenLastCalledWith(
    'private-grant-note.md',
    expect.any(String),
    original,
  );
});

it('publishes direct Preview document text through the same canonical autosave session', async () => {
  const mounted = fixture();
  await chooseAndOpen();
  await mode('Preview');
  const editor = screen.getByRole('textbox', { name: 'Editable document' });
  const paragraph = editor.querySelector('p')!;
  await act(async () => {
    paragraph.textContent = 'Body. Edited.';
    document
      .getSelection()!
      .collapse(paragraph.firstChild, paragraph.textContent.length);
    fireEvent.input(editor, { inputType: 'insertText', data: ' Edited.' });
    await Promise.resolve();
  });
  await waitFor(() =>
    expect(mounted.save).toHaveBeenCalledWith(
      'private-grant-note.md',
      'disk-0',
      original.replace('Body.', 'Body. Edited.'),
    ),
  );
  expect(
    mounted.application.session(
      mounted.application.snapshot().selectedSessionId!,
    ).witness.source,
  ).toBe(original.replace('Body.', 'Body. Edited.'));
  expect(editor.querySelector('textarea, input, .cm-editor')).toBeNull();
});

it('navigates an inventory larger than the bounded loaded-source graph', async () => {
  const files = Object.fromEntries(
    Array.from({ length: 40 }, (_, index) => [
      `notes/${index}.md`,
      `# Note ${index}\n`,
    ]),
  );
  const mounted = fixture({ files });
  await chooseAndOpen('notes/39.md');
  expect(mounted.application.snapshot().entries).toHaveLength(40);
  expect(mounted.application.snapshot().loadedDocuments).toHaveLength(1);
  expect(
    screen.getByRole('heading', { name: 'Document title' }),
  ).toHaveTextContent('39.md');
});

it('closes a saved session through the supported command and reopens a fresh identity', async () => {
  const mounted = fixture();
  await chooseAndOpen();
  const first = mounted.application.snapshot().selectedSessionId!;
  fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
  fireEvent.change(
    screen.getByRole('textbox', { name: 'Search commands and notes' }),
    { target: { value: 'Close document' } },
  );
  fireEvent.click(screen.getByRole('button', { name: /Close document/ }));
  await waitFor(() =>
    expect(mounted.application.snapshot().selectedSessionId).toBeNull(),
  );
  openNavigation();
  fireEvent.click(screen.getByRole('button', { name: 'Open note.md' }));
  await waitFor(() =>
    expect(mounted.application.snapshot().selectedSessionId).not.toBeNull(),
  );
  expect(mounted.application.snapshot().selectedSessionId).not.toBe(first);
});

it('waits for a durable recovery receipt before claiming a refused Preview attempt is saved', async () => {
  const source = '\uFEFF# Before\r\n\r\n{/* hidden */}\r\n\r\nAfter.\r\n';
  let release!: (receipt: { durable: boolean }) => void;
  const preserve = vi.fn<NativeProductServices['preserveAttempt']>(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  const mounted = fixture({
    files: { 'retained.mdx': source },
    preserveAttempt: preserve,
  });
  await chooseAndOpen('retained.mdx');
  await mode('Preview');
  const editor = screen.getByRole('textbox', { name: 'Editable document' });
  fireEvent.keyDown(editor, { key: 'a', ctrlKey: true, code: 'KeyA' });
  fireEvent(
    editor,
    new InputEvent('beforeinput', {
      bubbles: true,
      cancelable: true,
      inputType: 'insertText',
      data: 'Unapplied replacement.',
    }),
  );
  await waitFor(() => expect(preserve).toHaveBeenCalledOnce());
  const id = mounted.application.snapshot().selectedSessionId!;
  expect(preserve).toHaveBeenCalledWith(
    expect.objectContaining({
      sessionId: id,
      logicalPath: 'retained.mdx',
      batch: expect.objectContaining({
        source: expect.stringContaining('Unapplied replacement.'),
      }),
    }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Review draft' }));
  expect(screen.getByText('Saving recovery copy…')).toBeVisible();
  expect(screen.queryByText('Recovery copy saved.')).toBeNull();
  expect(mounted.application.session(id).witness.source).toBe(source);
  expect(mounted.save).not.toHaveBeenCalled();
  await act(async () => {
    release({ durable: false });
  });
  expect(
    await screen.findByText(/Recovery copy could not be saved/),
  ).toBeVisible();
  expect(mounted.application.documents.state(id).retainedFailures).toHaveLength(
    1,
  );
  expect(mounted.application.documents.state(id).unapplied).toBe(true);
});

it.each([true, false])(
  'settles a retained Preview edit before OS close when recovery is durable: %s',
  async (durable) => {
    type Guard = NonNullable<NativeProductServices['closeGuard']>;
    let notify!: Parameters<Guard['observe']>[0];
    const resolve = vi.fn<Guard['resolve']>(async (request, action) => ({
      status: action === 'commit' ? 'committing' : 'cancelled',
      request,
      reason: null,
      state:
        action === 'commit'
          ? { phase: 'committing', request }
          : { phase: 'idle', request: null },
    }));
    const source = '# Before\n\n{/* hidden */}\n\nAfter.\n';
    let settleRecovery!: (receipt: { durable: boolean }) => void;
    const preserveAttempt = vi
      .fn<NativeProductServices['preserveAttempt']>()
      .mockResolvedValueOnce({ durable })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            settleRecovery = resolve;
          }),
      );
    const mounted = fixture({
      files: { 'retained.mdx': source },
      preserveAttempt,
      closeGuard: {
        resolve,
        observe(listener) {
          notify = listener;
          return () => {};
        },
      },
    });
    await chooseAndOpen('retained.mdx');
    await mode('Preview');
    const editor = screen.getByRole('textbox', { name: 'Editable document' });
    fireEvent.keyDown(editor, { key: 'a', ctrlKey: true, code: 'KeyA' });
    fireEvent(
      editor,
      new InputEvent('beforeinput', {
        bubbles: true,
        cancelable: true,
        inputType: 'insertText',
        data: 'Unapplied replacement.',
      }),
    );
    await screen.findByRole('button', { name: 'Review draft' });
    const id = mounted.application.snapshot().selectedSessionId!;
    act(() => notify({ phase: 'requested', request: 'request-1' }));
    await waitFor(() => expect(preserveAttempt).toHaveBeenCalledTimes(2));
    expect(resolve).not.toHaveBeenCalled();
    await act(async () => settleRecovery({ durable }));
    await waitFor(() =>
      expect(resolve).toHaveBeenCalledWith(
        'request-1',
        durable ? 'commit' : 'cancel',
      ),
    );
    expect(mounted.application.session(id).witness.source).toBe(source);
    expect(mounted.save).not.toHaveBeenCalled();
    if (!durable)
      expect(
        screen.getByRole('button', { name: 'Review draft' }),
      ).toBeVisible();
  },
);

const retainedVersion = {
  file: 'retained-version',
  id: 'retained-id',
  metadata: {
    schema: 1,
    documentId: 'retained-document',
    name: 'original.md',
    baseline: null,
    parent: null,
    generation: 1,
    createdAtMs: 1,
    sourceBytes: new TextEncoder().encode(original).length,
  },
};
it('recovery dialog creates a saved independent copy through the actual native product model', async () => {
  const create = vi.fn<NativeWorkspacePorts['createVaultSource']>(
    async (_vault, path, source) => ({
      status: 'acquired',
      vaultId: 'vault',
      document: {
        id: 'copy-grant',
        revision: 'disk-copy',
        name: path,
        logicalPath: path,
        displayPath: path,
        source,
        durabilityWarning: false,
      },
    }),
  );
  const h = fixture({
    createVaultSource: create,
    recovery: {
      list: async () => ({ versions: [retainedVersion], warning: true }),
      read: async () => original,
    },
  });
  await act(async () => {
    await h.application.chooseVault();
  });
  fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
  fireEvent.click(screen.getByRole('button', { name: 'Recover a copy' }));
  await screen.findByRole('option', { name: /original.md/ });
  fireEvent.change(screen.getByLabelText('Recovery version'), {
    target: { value: retainedVersion.file },
  });
  fireEvent.change(screen.getByLabelText('Recovered copy filename'), {
    target: { value: 'recovered.md' },
  });
  fireEvent.click(
    screen.getByRole('button', { name: 'Create recovered copy' }),
  );
  await waitFor(() =>
    expect(screen.queryByRole('dialog', { name: 'Recover a copy' })).toBeNull(),
  );
  await waitFor(() =>
    expect(screen.getByRole('textbox', { name: 'MDX source' })).toHaveFocus(),
  );
  expectNavigationClosed();
  expect(create).toHaveBeenCalledExactlyOnceWith(
    'vault',
    'recovered.md',
    original,
  );
  expect(
    h.application.session(h.application.snapshot().selectedSessionId!).witness
      .source,
  ).toBe(original);
});
it.each(['close', 'replacement'] as const)(
  'recovery dialog lifetime cancels held reads before create: %s',
  async (kind) => {
    let release!: (source: string) => void;
    const read = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          release = resolve;
        }),
    );
    const create = vi.fn<NativeWorkspacePorts['createVaultSource']>();
    const h = fixture({
      createVaultSource: create,
      recovery: {
        list: async () => ({ versions: [retainedVersion], warning: false }),
        read,
      },
    });
    await act(async () => {
      await h.application.chooseVault();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
    fireEvent.click(screen.getByRole('button', { name: 'Recover a copy' }));
    await screen.findByRole('option', { name: /original.md/ });
    fireEvent.change(screen.getByLabelText('Recovery version'), {
      target: { value: retainedVersion.file },
    });
    fireEvent.change(screen.getByLabelText('Recovered copy filename'), {
      target: { value: 'cancelled.md' },
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Create recovered copy' }),
    );
    await waitFor(() => expect(read).toHaveBeenCalledOnce());
    if (kind === 'close')
      fireEvent.click(
        screen.getByRole('button', { name: 'Close Recover a copy' }),
      );
    else {
      const next = fixture();
      next.unmount();
      h.rerender(
        <NotificationProvider>
          <ProductRoot application={next.application} />
        </NotificationProvider>,
      );
    }
    await act(async () => {
      release(original);
    });
    expect(create).not.toHaveBeenCalled();
  },
);

it('reopening an uncertain recovery copy keeps its exact destination and version visible and blocks retry', async () => {
  const create = vi
    .fn<NativeWorkspacePorts['createVaultSource']>()
    .mockRejectedValue(Error('lost acknowledgement'));
  const h = fixture({
    createVaultSource: create,
    recovery: {
      list: async () => ({ versions: [retainedVersion], warning: false }),
      read: async () => original,
    },
  });
  await act(async () => {
    await h.application.chooseVault();
  });
  fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
  fireEvent.click(screen.getByRole('button', { name: 'Recover a copy' }));
  await screen.findByRole('option', { name: /original.md/ });
  fireEvent.change(screen.getByLabelText('Recovery version'), {
    target: { value: retainedVersion.file },
  });
  fireEvent.change(screen.getByLabelText('Recovered copy filename'), {
    target: { value: 'uncertain.md' },
  });
  fireEvent.click(
    screen.getByRole('button', { name: 'Create recovered copy' }),
  );
  await screen.findByText(/Creation could not be confirmed/);
  fireEvent.click(screen.getByRole('button', { name: 'Close Recover a copy' }));
  fireEvent.click(screen.getByRole('button', { name: 'Recover a copy' }));
  expect(screen.getByLabelText('Recovered copy filename')).toHaveValue(
    'uncertain.md',
  );
  expect(screen.getByLabelText('Recovery version')).toHaveValue(
    retainedVersion.file,
  );
  expect(
    screen.getByRole('button', { name: 'Create recovered copy' }),
  ).toBeDisabled();
  expect(create).toHaveBeenCalledOnce();
});

it.each(['cancelled', 'newer focus'] as const)(
  'recovery creation preserves focus after %s while native creation is pending',
  async (outcome) => {
    let finish!: () => void;
    const held = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const h = fixture({
      createVaultSource: async (_vault, path, source) => {
        await held;
        return {
          status: 'acquired',
          vaultId: 'vault',
          document: {
            id: 'delayed-copy-grant',
            revision: 'disk-copy',
            name: path,
            logicalPath: path,
            displayPath: path,
            source,
            durabilityWarning: false,
          },
        };
      },
      recovery: {
        list: async () => ({ versions: [retainedVersion], warning: false }),
        read: async () => original,
      },
    });
    await act(async () => {
      await h.application.chooseVault();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
    const trigger = screen.getByRole('button', { name: 'Recover a copy' });
    trigger.focus();
    fireEvent.click(trigger);
    await screen.findByRole('option', { name: /original.md/ });
    fireEvent.change(screen.getByLabelText('Recovery version'), {
      target: { value: retainedVersion.file },
    });
    fireEvent.change(screen.getByLabelText('Recovered copy filename'), {
      target: { value: 'pending-copy.md' },
    });
    const submit = screen.getByRole('button', {
      name: 'Create recovered copy',
    });
    submit.focus();
    fireEvent.click(submit);
    await waitFor(() =>
      expect(h.application.snapshot().operation).toBe('create'),
    );
    const search = screen.getByRole('textbox', { name: 'Search documents' });
    if (outcome === 'newer focus') search.focus();
    else
      fireEvent.click(
        screen.getByRole('button', { name: 'Close Recover a copy' }),
      );
    await act(async () => {
      finish();
      await held;
    });
    await waitFor(() => expect(h.application.snapshot().operation).toBeNull());
    expect(screen.queryByRole('dialog', { name: 'Recover a copy' })).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Close navigation' }),
    ).toHaveAttribute('aria-expanded', 'true');
    expect(
      screen.getByRole('textbox', { name: 'MDX source' }),
    ).not.toHaveFocus();
    if (outcome === 'newer focus') expect(search).toHaveFocus();
  },
);

it('shows pending then failed discovery without claiming no retained versions, and retries explicitly', async () => {
  let fail!: (reason: Error) => void;
  const list = vi
    .fn<NonNullable<NativeProductServices['recovery']>['list']>()
    .mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          fail = reject;
        }),
    )
    .mockResolvedValue({ versions: [], warning: false });
  const h = fixture({ recovery: { list, read: async () => original } });
  await act(async () => {
    await h.application.chooseVault();
  });
  fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
  const trigger = screen.getByRole('button', { name: 'Recover a copy' });
  trigger.focus();
  fireEvent.click(trigger);
  expect(screen.getByText('Loading recovery versions…')).toBeInTheDocument();
  expect(screen.queryByText('No retained versions are available.')).toBeNull();
  await waitFor(() => expect(list).toHaveBeenCalledOnce());
  await act(async () => {
    fail(Error('Recovery discovery unavailable.'));
  });
  expect(
    screen.getByText('Recovery versions could not be refreshed.'),
  ).toBeInTheDocument();
  expect(screen.queryByText('No retained versions are available.')).toBeNull();
  expect(screen.getByRole('alert')).toHaveTextContent(
    'The operation could not finish.',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Retry discovery' }));
  await screen.findByText('No retained versions are available.');
  expect(list).toHaveBeenCalledTimes(2);
});

it('retains cached recovery options on a failed refresh and retries without discarding selection', async () => {
  const list = vi
    .fn<NonNullable<NativeProductServices['recovery']>['list']>()
    .mockResolvedValueOnce({ versions: [retainedVersion], warning: false })
    .mockRejectedValueOnce(Error('Refresh unavailable.'))
    .mockResolvedValue({ versions: [retainedVersion], warning: false });
  const h = fixture({ recovery: { list, read: async () => original } });
  await act(async () => {
    await h.application.chooseVault();
  });
  fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
  fireEvent.click(screen.getByRole('button', { name: 'Recover a copy' }));
  await screen.findByRole('option', { name: /original.md/ });
  fireEvent.change(screen.getByLabelText('Recovery version'), {
    target: { value: retainedVersion.file },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Refresh versions' }));
  await screen.findByText('Recovery versions could not be refreshed.');
  expect(
    screen.getByRole('option', { name: /original.md/ }),
  ).toBeInTheDocument();
  expect(screen.getByLabelText('Recovery version')).toHaveValue(
    retainedVersion.file,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Retry discovery' }));
  await waitFor(() =>
    expect(
      screen.queryByText('Recovery versions could not be refreshed.'),
    ).toBeNull(),
  );
  expect(screen.getByLabelText('Recovery version')).toHaveValue(
    retainedVersion.file,
  );
  expect(list).toHaveBeenCalledTimes(3);
});

it('focuses an enabled modal control while initial recovery discovery is pending', async () => {
  let finish!: (catalog: {
    versions: (typeof retainedVersion)[];
    warning: boolean;
  }) => void;
  const h = fixture({
    recovery: {
      list: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
      read: async () => original,
    },
  });
  await act(async () => {
    await h.application.chooseVault();
  });
  fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
  const trigger = screen.getByRole('button', { name: 'Recover a copy' });
  trigger.focus();
  fireEvent.click(trigger);
  const close = screen.getByRole('button', { name: 'Close Recover a copy' });
  expect(close).toHaveFocus();
  await waitFor(() => expect(typeof finish).toBe('function'));
  await act(async () => {
    finish({ versions: [], warning: false });
  });
});

it('can explicitly create a cached recovered copy while discovery remains failed', async () => {
  const list = vi
    .fn<NonNullable<NativeProductServices['recovery']>['list']>()
    .mockResolvedValueOnce({ versions: [retainedVersion], warning: false })
    .mockRejectedValueOnce(Error('Refresh unavailable.'));
  const h = fixture({ recovery: { list, read: async () => original } });
  await act(async () => {
    await h.application.chooseVault();
  });
  fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
  fireEvent.click(screen.getByRole('button', { name: 'Recover a copy' }));
  await screen.findByRole('option', { name: /original.md/ });
  fireEvent.change(screen.getByLabelText('Recovery version'), {
    target: { value: retainedVersion.file },
  });
  fireEvent.change(screen.getByLabelText('Recovered copy filename'), {
    target: { value: 'cached-copy.md' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Refresh versions' }));
  await screen.findByText('Recovery versions could not be refreshed.');
  expect(
    screen.getByRole('button', { name: 'Create recovered copy' }),
  ).toBeEnabled();
  fireEvent.click(
    screen.getByRole('button', { name: 'Create recovered copy' }),
  );
  await waitFor(() =>
    expect(screen.queryByRole('dialog', { name: 'Recover a copy' })).toBeNull(),
  );
  const selected = h.application.snapshot().selectedSessionId!;
  expect(h.application.loadedDocument(selected).logicalPath).toBe(
    'cached-copy.md',
  );
  expect(h.application.session(selected).witness.source).toBe(original);
  expect(list).toHaveBeenCalledTimes(2);
});

it.each(['resolve', 'reject'] as const)(
  'ignores an old discovery %s after replacement by a recovery-capable application',
  async (outcome) => {
    let resolve!: (catalog: {
      versions: (typeof retainedVersion)[];
      warning: boolean;
    }) => void;
    let reject!: (reason: Error) => void;
    const list = vi.fn(
      () =>
        new Promise<{ versions: (typeof retainedVersion)[]; warning: boolean }>(
          (accept, refuse) => {
            resolve = accept;
            reject = refuse;
          },
        ),
    );
    const h = fixture({ recovery: { list, read: async () => original } });
    await act(async () => {
      await h.application.chooseVault();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
    fireEvent.click(screen.getByRole('button', { name: 'Recover a copy' }));
    await waitFor(() => expect(list).toHaveBeenCalledOnce());
    const nextVersion = {
      ...retainedVersion,
      file: 'next-version',
      metadata: { ...retainedVersion.metadata, name: 'next.md' },
    };
    const next = fixture({
      recovery: {
        list: async () => ({ versions: [nextVersion], warning: false }),
        read: async () => 'next',
      },
    });
    next.unmount();
    h.rerender(
      <NotificationProvider>
        <ProductRoot application={next.application} />
      </NotificationProvider>,
    );
    await screen.findByRole('option', { name: /next.md/ });
    await act(async () => {
      if (outcome === 'resolve')
        resolve({ versions: [retainedVersion], warning: true });
      else reject(Error('Old discovery failed.'));
    });
    expect(screen.getByRole('option', { name: /next.md/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /original.md/ })).toBeNull();
    expect(
      screen.queryByText('Recovery versions could not be refreshed.'),
    ).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  },
);

it('completes recovery discovery after strict effect replay without a false failure or stuck loading state', async () => {
  const list = vi
    .fn<NonNullable<NativeProductServices['recovery']>['list']>()
    .mockResolvedValue({ versions: [retainedVersion], warning: false });
  const h = fixture({ recovery: { list, read: async () => original } });
  await act(async () => {
    await h.application.chooseVault();
  });
  h.rerender(
    <StrictMode>
      <NotificationProvider>
        <ProductRoot application={h.application} />
      </NotificationProvider>
    </StrictMode>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
  fireEvent.click(screen.getByRole('button', { name: 'Recover a copy' }));
  await screen.findByRole('option', { name: /original.md/ });
  await waitFor(() =>
    expect(screen.queryByText('Loading recovery versions…')).toBeNull(),
  );
  expect(
    screen.queryByText('Recovery versions could not be refreshed.'),
  ).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('does not keep modal shortcuts blocked after replacement removes recovery support', async () => {
  const h = fixture({
    recovery: {
      list: async () => ({ versions: [retainedVersion], warning: false }),
      read: async () => original,
    },
  });
  await act(async () => {
    await h.application.chooseVault();
  });
  fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
  fireEvent.click(screen.getByRole('button', { name: 'Recover a copy' }));
  await screen.findByRole('option', { name: /original.md/ });
  const next = fixture();
  next.unmount();
  h.rerender(
    <NotificationProvider>
      <ProductRoot application={next.application} />
    </NotificationProvider>,
  );
  expect(screen.queryByRole('dialog', { name: 'Recover a copy' })).toBeNull();
  fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
  expect(
    screen.getByRole('dialog', { name: 'Command palette' }),
  ).toBeInTheDocument();
});

it('shows recovery confirmation beside a failed save only after the real service acknowledgement', async () => {
  let release!: (receipt: { durable: boolean }) => void;
  const held = new Promise<{ durable: boolean }>((resolve) => {
    release = resolve;
  });
  const mounted = fixture({
    save: async () => {
      throw Error('synthetic save refusal');
    },
    preserveAttempt: () => held,
  });
  const field = await chooseAndOpen();
  const editor = EditorView.findFromDOM(field)!;
  act(() =>
    editor.dispatch({
      changes: { from: editor.state.doc.length, insert: 'Pending.' },
      userEvent: 'input.type',
    }),
  );
  const status = screen.getByRole('status', { name: 'Document save status' });
  await waitFor(() => expect(status).toHaveTextContent('Not saved'));
  expect(status).not.toHaveTextContent('Recovery confirmed');
  await act(async () => release({ durable: true }));
  await waitFor(() =>
    expect(status).toHaveTextContent('Not saved · Recovery confirmed'),
  );
  expect(EditorView.findFromDOM(field)).toBe(editor);
  const id = mounted.application.snapshot().selectedSessionId!;
  expect(mounted.application.session(id).witness.source).toBe(
    original + 'Pending.',
  );
});

it('reports paused external changes without claiming the file is saved or replacing the editor', async () => {
  const h = fixture();
  const field = await chooseAndOpen();
  const view = EditorView.findFromDOM(field)!;
  const id = h.application.snapshot().selectedSessionId!;
  await act(async () => {
    const lease = h.workspace.controller.reserveObservation(id);
    await lease.settled();
    lease.retainExternal(h.application.session(id).witness, 'disk-0', {
      source: 'foreign source',
      diskRevision: 'foreign',
    });
    lease.release();
  });
  expect(
    screen.getByRole('status', { name: 'Document save status' }),
  ).toHaveTextContent('File changed · Saving paused');
  expect(EditorView.findFromDOM(field)).toBe(view);
  expect(h.application.session(id).witness.source).toBe(original);
  expect(h.save).not.toHaveBeenCalled();
});

it('review paused changes preserves both sources and restores focus on dismissal', async () => {
  const h = fixture();
  await chooseAndOpen();
  const id = h.application.snapshot().selectedSessionId!;
  const foreign = '\uFEFF# External\r\n<script>literal JSX</script>\n';
  await act(async () => {
    const lease = h.workspace.controller.reserveObservation(id);
    await lease.settled();
    lease.retainExternal(h.application.session(id).witness, 'disk-0', {
      source: foreign,
      diskRevision: 'foreign',
    });
    lease.release();
  });
  const trigger = screen.getByRole('button', { name: 'Review changes' });
  trigger.focus();
  fireEvent.click(trigger);
  expect(screen.getByLabelText('Your accepted text').textContent).toBe(
    original,
  );
  expect(screen.getByLabelText('Last observed on disk').textContent).toBe(
    foreign,
  );
  expect(screen.getByRole('dialog').querySelector('script')).toBeNull();
  expect(screen.getByLabelText('Last observed on disk')).toHaveAttribute(
    'tabindex',
    '0',
  );
  await act(async () => {
    const lease = h.workspace.controller.reserveObservation(id);
    await lease.settled();
    lease.retainExternal(h.application.session(id).witness, 'disk-0', {
      source: 'Newer observed text',
      diskRevision: 'newer',
    });
    lease.release();
  });
  expect(screen.getByLabelText('Last observed on disk').textContent).toBe(
    'Newer observed text',
  );
  await act(async () => {
    const lease = h.workspace.controller.reserveObservation(id);
    await lease.settled();
    lease.retainReadFailure(
      h.application.session(id).witness,
      'disk-0',
      'missing',
    );
    lease.release();
  });
  expect(screen.getByText(/last successful observation/)).toBeVisible();
  expect(screen.getByLabelText('Last observed on disk').textContent).toBe(
    'Newer observed text',
  );
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(trigger).toHaveFocus();
  expect(h.application.session(id).witness.source).toBe(original);
  expect(h.save).not.toHaveBeenCalled();
  expect(
    screen.getByRole('status', { name: 'Document save status' }),
  ).toHaveTextContent('File unavailable · Saving paused');
});

it('review paused changes dismisses on document changes and keeps unavailable text explicit', async () => {
  const h = fixture();
  await chooseAndOpen();
  const id = h.application.snapshot().selectedSessionId!;
  let other = '';
  await act(async () => {
    await h.application.open('other.mdx');
    other = h.application.snapshot().selectedSessionId!;
    const otherLease = h.workspace.controller.reserveObservation(other);
    await otherLease.settled();
    otherLease.retainReadFailure(
      h.application.session(other).witness,
      'disk-0',
      'permission',
    );
    otherLease.release();
    h.application.select(id);
  });
  await act(async () => {
    const lease = h.workspace.controller.reserveObservation(id);
    await lease.settled();
    lease.retainReadFailure(
      h.application.session(id).witness,
      'disk-0',
      'missing',
    );
    lease.release();
  });
  const trigger = screen.getByRole('button', { name: 'Review changes' });
  trigger.focus();
  fireEvent.click(trigger);
  expect(
    screen.getByText(
      'The last check found no file at note.md. Saving is paused.',
    ),
  ).toBeVisible();
  expect(screen.queryByLabelText('Last observed on disk')).toBeNull();
  await act(async () => {
    await expect(h.application.chooseVault()).rejects.toThrow(
      /Close all document sessions/,
    );
  });
  expect(screen.getByRole('dialog', { name: 'Review changes' })).toBeVisible();
  act(() => h.application.select(other));
  expect(
    screen.getByRole('button', { name: 'Review changes' }),
  ).not.toHaveFocus();
  expect(screen.queryByRole('dialog')).toBeNull();
  act(() => h.application.select(id));
  expect(screen.queryByRole('dialog')).toBeNull();
});

async function observeReviewConflict(
  h: ReturnType<typeof fixture>,
  revision: string,
  foreign: string,
) {
  const id = h.application.snapshot().selectedSessionId!;
  await act(async () => {
    const lease = h.workspace.controller.reserveObservation(id);
    await lease.settled();
    const current = h.workspace.controller.state(id);
    lease.retainExternal(current.witness, current.autosave.diskRevision, {
      source: foreign,
      diskRevision: revision,
    });
    lease.release();
  });
}

it('uses the exact reviewed disk version after retaining the current editor text', async () => {
  const foreign = '\uFEFF# Kept by external editor\r\n\r\nMath $x$.\r\n';
  let external = false;
  const preserve = vi.fn(async () => ({ durable: true }));
  const h = fixture({
    preserveAttempt: preserve,
    observation: {
      observe: async (_grant, revision) =>
        external && revision === 'disk-0'
          ? {
              status: 'changed',
              baselineRevision: revision,
              revision: 'reviewed',
              source: foreign,
            }
          : { status: 'unchanged', revision },
      watch: async () => 'a'.repeat(32),
      pollWatch: async () => false,
      unwatch: async () => {},
    },
  });
  const editor = await chooseAndOpen();
  const id = h.application.snapshot().selectedSessionId!;
  const local = original + '\r\nMy pending text';
  await act(async () => {
    const lease = h.workspace.controller.reserveObservation(id);
    await lease.settled();
    const session = h.application.session(id);
    session.publish({ expected: session.witness, source: local });
    external = true;
    lease.retainExternal(session.witness, 'disk-0', {
      source: foreign,
      diskRevision: 'reviewed',
    });
    lease.release();
  });
  fireEvent.click(screen.getByRole('button', { name: 'Review changes' }));
  expect(screen.getByLabelText('Your accepted text').textContent).toBe(local);
  expect(screen.getByLabelText('Last observed on disk').textContent).toBe(
    foreign,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Use disk version' }));
  await waitFor(() => {
    expect(h.application.session(id).witness.source).toBe(foreign);
    expect(screen.queryByRole('dialog', { name: 'Review changes' })).toBeNull();
  });
  expect(preserve).toHaveBeenCalledWith(
    expect.objectContaining({
      batch: expect.objectContaining({ source: local }),
    }),
  );
  expect(h.save).not.toHaveBeenCalled();
  expect(editor).toHaveTextContent('Kept by external editor');
  expect(editor).toHaveFocus();
});

it('saves the displayed local version as a copy while the original conflict stays open', async () => {
  const disk = new Map([['occupied.md', 'Occupied']]);
  const copy = vi.fn<NonNullable<NativeWorkspacePorts['conflictCopy']>>(
    async ({ vaultId, path, source, copy }) => {
      const receipt = { vaultId, path, operationId: copy.operationId };
      expect(copy.action).toBe('publish');
      if (disk.has(path))
        return { ...receipt, status: 'refused', code: 'conflict' };
      disk.set(path, source);
      return { ...receipt, status: 'created', durabilityWarning: false };
    },
  );
  const h = fixture({ conflictCopy: copy });
  const editor = await chooseAndOpen();
  const id = h.application.snapshot().selectedSessionId!;
  await observeReviewConflict(h, 'foreign', 'External');
  disk.set('note.md', 'External');
  fireEvent.click(screen.getByRole('button', { name: 'Review changes' }));
  const begin = screen.getByRole('button', {
    name: 'Save my version as a copy',
  });
  const choosePath = (value: string) =>
    fireEvent.change(
      screen.getByRole('textbox', { name: 'New vault-relative filename' }),
      {
        target: { value },
      },
    );
  const create = () =>
    fireEvent.click(screen.getByRole('button', { name: 'Create copy' }));
  fireEvent.click(begin);
  choosePath('cancelled.md');
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(begin).toHaveFocus();
  expect(copy).not.toHaveBeenCalled();

  fireEvent.click(begin);
  choosePath('stale.md');
  await observeReviewConflict(h, 'newer', 'Newer external');
  disk.set('note.md', 'Newer external');
  expect(screen.queryByRole('button', { name: 'Create copy' })).toBeNull();
  expect(screen.getByText(/reviewed versions changed/)).toBeVisible();
  expect(screen.getByLabelText('Last observed on disk')).toHaveTextContent(
    'Newer external',
  );
  expect(copy).not.toHaveBeenCalled();

  fireEvent.click(begin);
  choosePath('before-local-edit.md');
  const view = EditorView.findFromDOM(editor)!;
  const local = original + 'Pending local edit.';
  act(() =>
    view.dispatch({
      changes: { from: view.state.doc.length, insert: 'Pending local edit.' },
      userEvent: 'input.type',
    }),
  );
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Create copy' })).toBeNull(),
  );
  expect(screen.getByLabelText('Your accepted text').textContent).toBe(local);
  expect(copy).not.toHaveBeenCalled();

  fireEvent.click(begin);
  choosePath('note.md');
  create();
  await screen.findByText(/Choose an unused vault-relative filename/);
  expect(copy).not.toHaveBeenCalled();
  choosePath('occupied.md');
  create();
  await screen.findByText(/destination is occupied/);
  choosePath('new.md');
  create();
  await screen.findByText(/new\.md.*Copy created/);
  expect(copy).toHaveBeenCalledTimes(2);
  expect([...disk]).toEqual([
    ['occupied.md', 'Occupied'],
    ['note.md', 'Newer external'],
    ['new.md', local],
  ]);
  expect(screen.getByRole('dialog', { name: 'Review changes' })).toBeVisible();
  expect(screen.getByRole('textbox', { name: 'MDX source' })).toBe(editor);
  expect(h.application.snapshot().selectedSessionId).toBe(id);
  expect(screen.getByLabelText('Your accepted text').textContent).toBe(local);
  expect(
    screen.getByRole('status', { name: 'Document save status' }),
  ).toHaveTextContent('Saving paused');
  expect(h.save).not.toHaveBeenCalled();
});

it('restores the uncertain copy inspection action after dismissing and reopening review', async () => {
  const copy = vi.fn<NonNullable<NativeWorkspacePorts['conflictCopy']>>(
    async ({ vaultId, path, copy }) => {
      if (copy.action === 'publish') throw Error('Lost acknowledgement');
      return {
        status: 'inspected',
        contents: 'match',
        vaultId,
        path,
        operationId: copy.operationId,
      };
    },
  );
  const h = fixture({ conflictCopy: copy });
  await chooseAndOpen();
  await observeReviewConflict(h, 'foreign', 'External');
  const open = () =>
    fireEvent.click(screen.getByRole('button', { name: 'Review changes' }));
  open();
  fireEvent.click(
    screen.getByRole('button', { name: 'Save my version as a copy' }),
  );
  fireEvent.change(screen.getByLabelText('New vault-relative filename'), {
    target: { value: 'attempt.md' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Create copy' }));
  await screen.findByRole('button', { name: 'Inspect copy' });
  fireEvent.click(screen.getByRole('button', { name: 'Close Review changes' }));
  // A clean note may accept a fresh disk observation while the copy receipt
  // is unresolved. Its owner must still be able to inspect the destination.
  const id = h.application.snapshot().selectedSessionId!;
  await act(async () => {
    const lease = h.workspace.controller.reserveObservation(id);
    await lease.settled();
    const current = h.workspace.controller.state(id);
    lease.adopt(
      current.witness,
      current.autosave.diskRevision,
      current.externalObservation!.observed!,
    );
    lease.release();
  });
  fireEvent.click(
    await screen.findByRole('button', { name: 'Inspect pending copy' }),
  );
  expect(screen.getByText(/no external changes awaiting review/)).toBeVisible();
  expect(screen.getByText(/Inspect attempt\.md before/)).toBeVisible();
  const begin = screen.getByRole('button', {
    name: 'Save my version as a copy',
  });
  expect(begin).toBeDisabled();
  expect(copy).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Inspect copy' }));
  await screen.findByText(/destination currently contains the exact text/);
  expect(begin).toBeDisabled();
  expect(screen.queryByRole('button', { name: 'Inspect copy' })).toBeNull();
  expect(copy.mock.calls[1]![0]).toEqual({
    ...copy.mock.calls[0]![0],
    copy: { ...copy.mock.calls[0]![0].copy, action: 'inspect' },
  });
  expect(screen.getByRole('dialog', { name: 'Review changes' })).toBeVisible();
  expect(h.save).not.toHaveBeenCalled();
});

it('requires scoped inspection of a lost copy request before an explicit new publication', async () => {
  let publications = 0;
  let inspections = 0;
  const copy = vi.fn<NonNullable<NativeWorkspacePorts['conflictCopy']>>(
    async ({ vaultId, path, copy }) => {
      const receipt = { vaultId, path, operationId: copy.operationId };
      if (copy.action === 'publish') {
        if (++publications === 1) throw Error('Request was never delivered');
        return { ...receipt, status: 'created', durabilityWarning: false };
      }
      inspections++;
      if (inspections === 1)
        return {
          ...receipt,
          operationId: copy.operationId + 1,
          status: 'inspected',
          contents: 'not-dispatched',
        };
      if (inspections === 2) throw Error('Inspection unavailable');
      return { ...receipt, status: 'inspected', contents: 'not-dispatched' };
    },
  );
  const h = fixture({ conflictCopy: copy });
  await chooseAndOpen();
  await observeReviewConflict(h, 'foreign', 'External');
  fireEvent.click(screen.getByRole('button', { name: 'Review changes' }));
  const begin = screen.getByRole('button', {
    name: 'Save my version as a copy',
  });
  const submit = () => {
    fireEvent.click(begin);
    fireEvent.change(screen.getByLabelText('New vault-relative filename'), {
      target: { value: 'local.md' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create copy' }));
  };
  submit();
  const inspect = await screen.findByRole('button', { name: 'Inspect copy' });
  for (const count of [1, 2]) {
    await waitFor(() => expect(inspect).toBeEnabled());
    fireEvent.click(inspect);
    await waitFor(() => {
      expect(inspections).toBe(count);
      expect(inspect).toBeEnabled();
    });
    expect(begin).toBeDisabled();
    expect(publications).toBe(1);
    expect(h.application.snapshot().uncertainConflictCopy?.path).toBe(
      'local.md',
    );
  }
  fireEvent.click(inspect);
  await waitFor(() => expect(begin).toBeEnabled());
  expect(screen.queryByRole('button', { name: 'Inspect copy' })).toBeNull();
  expect(publications).toBe(1);
  expect(inspections).toBe(3);
  const first = copy.mock.calls[0]![0];
  for (const [request] of copy.mock.calls.slice(1)) {
    expect(request).toEqual({
      ...first,
      copy: { ...first.copy, action: 'inspect' },
    });
  }

  submit();
  await screen.findByText(/local\.md.*Copy created/);
  expect(publications).toBe(2);
  const next = copy.mock.calls.at(-1)![0];
  expect(next.copy.operationId).toBeGreaterThan(first.copy.operationId);
  expect(next).toEqual({
    ...first,
    copy: { ...first.copy, operationId: next.copy.operationId },
  });
  expect(h.save).not.toHaveBeenCalled();
});

it('reconciles a real Source surface on focus using trusted passive readiness without save echo', async () => {
  let foreign = false;
  const external = '\uFEFF# From disk\r\n\r\nExact 🌱.\n';
  const observe = vi.fn(async (_grant: string, revision: string) =>
    foreign && revision !== 'external'
      ? {
          status: 'changed',
          baselineRevision: revision,
          revision: 'external',
          source: external,
        }
      : { status: 'unchanged', revision },
  );
  const unwatch = vi.fn(async () => {});
  const h = fixture({
    observation: {
      observe,
      watch: async () => 'c'.repeat(32),
      pollWatch: async () => false,
      unwatch,
    },
  });
  try {
    const field = await chooseAndOpen();
    const view = EditorView.findFromDOM(field)!;
    await act(async () => {
      await h.application.reconcileExternal!();
    });
    foreign = true;
    fireEvent(window, new Event('focus'));
    await waitFor(() =>
      expect(
        h.application.session(h.application.snapshot().selectedSessionId!)
          .witness.source,
      ).toBe(external),
    );
    expect(EditorView.findFromDOM(field)).toBe(view);
    await waitFor(() =>
      expect(view.state.doc.toString()).toBe(
        '\uFEFF# From disk\n\nExact 🌱.\n',
      ),
    );
    expect(h.save).not.toHaveBeenCalled();
  } finally {
    h.unmount();
    await h.application.reconcileExternal!();
  }
  expect(unwatch).toHaveBeenCalledTimes(1);
});

it('defers a live external revision through Source composition and adopts it only after native settlement', async () => {
  let foreign = false;
  const external = '\uFEFF# External after IME\r\n';
  const h = fixture({
    observation: {
      observe: async (_grant, revision) =>
        foreign && revision !== 'external'
          ? {
              status: 'changed',
              baselineRevision: revision,
              revision: 'external',
              source: external,
            }
          : { status: 'unchanged', revision },
      watch: async () => 'd'.repeat(32),
      pollWatch: async () => false,
      unwatch: async () => {},
    },
  });
  try {
    const field = await chooseAndOpen();
    const view = EditorView.findFromDOM(field)!;
    const id = h.application.snapshot().selectedSessionId!;
    await act(async () => {
      await h.application.reconcileExternal!();
    });
    fireEvent.compositionStart(view.contentDOM);
    expect(h.application.documents.state(id).unapplied).toBe(true);
    foreign = true;
    await act(async () => {
      await h.application.reconcileExternal!();
    });
    expect(h.application.session(id).witness.source).toBe(original);
    expect(
      h.application.documents.state(id).externalObservation?.observed?.source,
    ).toBe(external);
    expect(view.state.doc.toString()).toBe(original.replaceAll('\r\n', '\n'));
    fireEvent.compositionEnd(view.contentDOM);
    await waitFor(() =>
      expect(h.application.documents.state(id).unapplied).toBe(false),
    );
    await act(async () => {
      await h.application.reconcileExternal!();
    });
    expect(h.application.session(id).witness.source).toBe(external);
    expect(
      h.application.documents.state(id).externalObservation,
    ).toBeUndefined();
    expect(EditorView.findFromDOM(field)).toBe(view);
    expect(h.save).not.toHaveBeenCalled();
  } finally {
    h.unmount();
    await h.application.reconcileExternal!();
  }
});

it('keeps each background external adoption in genuine Source history before earlier local typing', async () => {
  let disk = original,
    revision = 'disk-0',
    writes = 0;
  const h = fixture({
    save: async (grant, _revision, source) => {
      if (grant.includes('note.md')) {
        disk = source;
        revision = `written-${++writes}`;
      }
      return { revision, durable: true };
    },
    observation: {
      observe: async (grant, expected) =>
        grant.includes('note.md') && expected !== revision
          ? {
              status: 'changed',
              baselineRevision: expected,
              revision,
              source: disk,
            }
          : { status: 'unchanged', revision: expected },
      watch: async () => 'e'.repeat(32),
      pollWatch: async () => false,
      unwatch: async () => {},
    },
  });
  try {
    const field = await chooseAndOpen();
    const first = EditorView.findFromDOM(field)!;
    act(() =>
      first.dispatch({
        changes: { from: first.state.doc.length, insert: 'Local' },
        userEvent: 'input.type',
      }),
    );
    await act(async () => {
      await h.workspace.controller.flush();
    });
    const id = h.application.snapshot().selectedSessionId!;
    const local = original + 'Local';
    openNavigation();
    fireEvent.click(screen.getByRole('button', { name: 'Open other.mdx' }));
    await waitFor(() =>
      expect(
        screen.getByRole('textbox', { name: 'MDX source' }),
      ).toHaveTextContent('Other'),
    );
    const one = local.replace('Original', 'External one');
    const two = one.replace('\r\n', '\n');
    const three = two.replace('External one', 'External three 🌱');
    for (const [index, source] of [one, two, three].entries()) {
      disk = source;
      revision = `external-${index}`;
      await act(async () => {
        await h.application.reconcileExternal!();
      });
      expect(h.application.session(id).witness.source).toBe(source);
    }
    openNavigation();
    fireEvent.click(screen.getByRole('button', { name: 'Open note.md' }));
    await waitFor(() =>
      expect(
        screen.getByRole('textbox', { name: 'MDX source' }),
      ).toHaveTextContent('External three'),
    );
    const returned = EditorView.findFromDOM(
      screen.getByRole('textbox', { name: 'MDX source' }),
    )!;
    for (const source of [two, one, local, original]) {
      act(() => {
        expect(undo(returned)).toBe(true);
      });
      expect(h.application.session(id).witness.source).toBe(source);
      await act(async () => {
        await h.workspace.controller.flush();
      });
      expect(disk).toBe(source);
    }
    for (const source of [local, one, two, three]) {
      act(() => {
        expect(redo(returned)).toBe(true);
      });
      expect(h.application.session(id).witness.source).toBe(source);
      await act(async () => {
        await h.workspace.controller.flush();
      });
      expect(disk).toBe(source);
    }
  } finally {
    h.unmount();
    await h.application.reconcileExternal!();
  }
});

it('creates only an observed passive folder while retaining Source DOM, exact history and relative new-note creation', async () => {
  const rows: (
    | { kind: 'file'; logicalPath: string; bytes: number }
    | { kind: 'directory'; logicalPath: string }
  )[] = [{ kind: 'file', logicalPath: 'note.md', bytes: original.length }];
  const createDirectory = vi.fn<
    NonNullable<NativeWorkspacePorts['createVaultDirectory']>
  >(async (input) => {
    rows.push({ kind: 'directory', logicalPath: input.path });
    return {
      status: 'created',
      vaultId: input.vaultId,
      operationId: input.operationId,
      directory: { logicalPath: input.path, durabilityWarning: false },
    };
  });
  const mounted = fixture({
    createVaultDirectory: createDirectory,
    vaultInventory: async () => ({ vaultId: 'vault', entries: rows }),
  });
  const source = await chooseAndOpen();
  const id = mounted.application.snapshot().selectedSessionId!;
  const editor = EditorView.findFromDOM(source)!;
  act(() =>
    editor.dispatch({
      changes: { from: editor.state.doc.length, insert: 'Before folder.' },
      userEvent: 'input.type',
    }),
  );
  openNavigation();
  const trigger = screen.getByRole('button', { name: 'New folder' });
  trigger.focus();
  fireEvent.click(trigger);
  fireEvent.change(screen.getByRole('textbox', { name: 'Folder path' }), {
    target: { value: 'Projects' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Create folder' }));
  await waitFor(() =>
    expect(screen.queryByRole('dialog', { name: 'New folder' })).toBeNull(),
  );
  expect(screen.getByLabelText('Folder Projects')).toHaveTextContent(
    'Projects',
  );
  expect(screen.queryByRole('button', { name: 'Open Projects' })).toBeNull();
  expect(screen.getByRole('textbox', { name: 'MDX source' })).toBe(source);
  expect(mounted.application.snapshot().selectedSessionId).toBe(id);
  expect(mounted.application.session(id).witness.source).toBe(
    original + 'Before folder.',
  );
  act(() => {
    expect(undo(editor)).toBe(true);
  });
  expect(mounted.application.session(id).witness.source).toBe(original);
  act(() => {
    expect(redo(editor)).toBe(true);
  });
  expect(mounted.application.session(id).witness.source).toBe(
    original + 'Before folder.',
  );
  fireEvent.click(screen.getByRole('button', { name: 'New document' }));
  fireEvent.change(
    screen.getByRole('textbox', { name: 'Vault-relative filename' }),
    { target: { value: 'Projects/note.mdx' } },
  );
  fireEvent.click(screen.getByRole('button', { name: 'Create document' }));
  await waitFor(() =>
    expect(
      mounted.application.loadedDocument(
        mounted.application.snapshot().selectedSessionId!,
      ).logicalPath,
    ).toBe('Projects/note.mdx'),
  );
  expect(createDirectory).toHaveBeenCalledTimes(1);
});

it('hides unsupported folder creation and cancels the supported dialog without native work', async () => {
  const first = fixture();
  await chooseAndOpen();
  openNavigation();
  expect(screen.queryByRole('button', { name: 'New folder' })).toBeNull();
  first.unmount();
  const createDirectory = vi.fn<
    NonNullable<NativeWorkspacePorts['createVaultDirectory']>
  >(async () => {
    throw Error('Must not dispatch');
  });
  const second = fixture({ createVaultDirectory: createDirectory });
  const source = await chooseAndOpen();
  openNavigation();
  fireEvent.click(screen.getByRole('button', { name: 'New folder' }));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('dialog', { name: 'New folder' })).toBeNull();
  expect(createDirectory).not.toHaveBeenCalled();
  expect(screen.getByRole('textbox', { name: 'MDX source' })).toBe(source);
  expect(
    second.application.session(second.application.snapshot().selectedSessionId!)
      .witness.source,
  ).toBe(original);
});

it('does not steal newer search focus or submit pending input when a folder creation completes', async () => {
  let finish!: () => void;
  const held = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const createDirectory = vi.fn<
    NonNullable<NativeWorkspacePorts['createVaultDirectory']>
  >(async (input) => {
    await held;
    return {
      status: 'created',
      vaultId: input.vaultId,
      operationId: input.operationId,
      directory: { logicalPath: input.path, durabilityWarning: false },
    };
  });
  const mounted = fixture({ createVaultDirectory: createDirectory });
  const source = await chooseAndOpen();
  const id = mounted.application.snapshot().selectedSessionId!;
  openNavigation();
  fireEvent.compositionStart(EditorView.findFromDOM(source)!.contentDOM);
  expect(mounted.application.documents.state(id).unapplied).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'New folder' }));
  expect(screen.queryByRole('dialog', { name: 'New folder' })).toBeNull();
  expect(createDirectory).not.toHaveBeenCalled();
  fireEvent.compositionEnd(EditorView.findFromDOM(source)!.contentDOM);
  await waitFor(() =>
    expect(mounted.application.documents.state(id).unapplied).toBe(false),
  );
  fireEvent.click(screen.getByRole('button', { name: 'New folder' }));
  fireEvent.click(screen.getByRole('button', { name: 'Create folder' }));
  await waitFor(() => expect(createDirectory).toHaveBeenCalledTimes(1));
  const search = screen.getByRole('textbox', { name: 'Search documents' });
  search.focus();
  await act(async () => {
    finish();
    await held;
  });
  await waitFor(() =>
    expect(screen.queryByRole('dialog', { name: 'New folder' })).toBeNull(),
  );
  expect(search).toHaveFocus();
  expect(screen.getByRole('textbox', { name: 'MDX source' })).toBe(source);
  expect(mounted.application.snapshot().selectedSessionId).toBe(id);
});

it('excludes observed directories from document commands and closes a confirmed creation whose listing failed', async () => {
  let listingFailed = false;
  const createDirectory = vi.fn<
    NonNullable<NativeWorkspacePorts['createVaultDirectory']>
  >(async (input) => {
    listingFailed = true;
    return {
      status: 'created',
      vaultId: input.vaultId,
      operationId: input.operationId,
      directory: { logicalPath: input.path, durabilityWarning: false },
    };
  });
  const h = fixture({
    createVaultDirectory: createDirectory,
    vaultInventory: async () => {
      if (listingFailed) throw Error('listing unavailable');
      return {
        vaultId: 'vault',
        entries: [
          { kind: 'file', logicalPath: 'note.md', bytes: original.length },
          { kind: 'directory', logicalPath: 'Projects' },
        ],
      };
    },
  });
  const source = await chooseAndOpen();
  fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
  fireEvent.change(
    screen.getByRole('textbox', { name: 'Search commands and notes' }),
    { target: { value: 'Projects' } },
  );
  expect(screen.getByText('No matching notes or commands.')).toBeVisible();
  fireEvent.keyDown(
    screen.getByRole('textbox', { name: 'Search commands and notes' }),
    { key: 'Escape' },
  );
  openNavigation();
  fireEvent.click(screen.getByRole('button', { name: 'New folder' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Folder path' }), {
    target: { value: 'Unavailable' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Create folder' }));
  await screen.findByText(
    'Folder created. Its listing is currently unavailable.',
  );
  expect(screen.queryByRole('dialog', { name: 'New folder' })).toBeNull();
  expect(screen.queryByLabelText('Folder Unavailable')).toBeNull();
  expect(screen.getByLabelText('Folder Projects')).toBeVisible();
  expect(h.workspace.state().inventoryStale).toBe(true);
  expect(createDirectory).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('textbox', { name: 'MDX source' })).toBe(source);
  expect(
    h.application.session(h.application.snapshot().selectedSessionId!).witness
      .source,
  ).toBe(original);
});

it('ignores an old folder result after application replacement instead of closing or notifying the newer application', async () => {
  let finish!: () => void;
  const held = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const createDirectory = vi.fn<
    NonNullable<NativeWorkspacePorts['createVaultDirectory']>
  >(async (input) => {
    await held;
    return {
      status: 'created',
      vaultId: input.vaultId,
      operationId: input.operationId,
      directory: { logicalPath: input.path, durabilityWarning: false },
    };
  });
  const old = fixture({ createVaultDirectory: createDirectory });
  await chooseAndOpen();
  openNavigation();
  fireEvent.click(screen.getByRole('button', { name: 'New folder' }));
  fireEvent.click(screen.getByRole('button', { name: 'Create folder' }));
  await waitFor(() => expect(createDirectory).toHaveBeenCalledTimes(1));
  const replacement = fixture();
  replacement.unmount();
  old.rerender(
    <NotificationProvider>
      <ProductRoot application={replacement.application} />
    </NotificationProvider>,
  );
  await waitFor(() =>
    expect(screen.queryByRole('dialog', { name: 'New folder' })).toBeNull(),
  );
  const navClose = screen.queryByRole('button', { name: 'Close navigation' });
  if (navClose) fireEvent.click(navClose);
  const choose = screen.getByRole('button', { name: 'Choose local vault' });
  choose.focus();
  await act(async () => {
    finish();
    await held;
  });
  await waitFor(() => expect(old.workspace.state().operation).toBeNull());
  expect(choose).toHaveFocus();
  expect(replacement.application.snapshot().selectedSessionId).toBeNull();
  expect(screen.queryByRole('textbox', { name: 'MDX source' })).toBeNull();
  expect(
    screen.queryByText('Folder created. Its listing is currently unavailable.'),
  ).toBeNull();
});

it.each(['durability', 'listing'] as const)(
  'keeps %s completion feedback after pending folder dialog dismissal without stealing newer focus or pausing Source saves',
  async (warning) => {
    let finish!: () => void;
    const held = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let listingFailed = false;
    const rows: import('../../src/documents/inventoryProtocol').NativeInventoryEntry[] =
      [{ kind: 'file', logicalPath: 'note.md', bytes: original.length }];
    const createDirectory = vi.fn<
      NonNullable<NativeWorkspacePorts['createVaultDirectory']>
    >(async (input) => {
      await held;
      if (warning === 'listing') listingFailed = true;
      else rows.push({ kind: 'directory', logicalPath: input.path });
      return {
        status: 'created',
        vaultId: input.vaultId,
        operationId: input.operationId,
        directory: {
          logicalPath: input.path,
          durabilityWarning: warning === 'durability',
        },
      };
    });
    const h = fixture({
      createVaultDirectory: createDirectory,
      vaultInventory: async () => {
        if (listingFailed) throw Error('listing failed');
        return { vaultId: 'vault', entries: rows };
      },
    });
    const source = await chooseAndOpen();
    const id = h.application.snapshot().selectedSessionId!;
    openNavigation();
    fireEvent.click(screen.getByRole('button', { name: 'New folder' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create folder' }));
    await waitFor(() => expect(createDirectory).toHaveBeenCalledTimes(1));
    expect(
      screen.getByText(
        'Creating folder. Closing this dialog does not cancel creation.',
      ),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog', { name: 'New folder' })).toBeNull();
    const editor = EditorView.findFromDOM(source)!;
    act(() =>
      editor.dispatch({
        changes: {
          from: editor.state.doc.length,
          insert: 'While creation continues.',
        },
        userEvent: 'input.type',
      }),
    );
    await waitFor(() => expect(h.save).toHaveBeenCalledTimes(1));
    const search = screen.getByRole('textbox', { name: 'Search documents' });
    search.focus();
    await act(async () => {
      finish();
      await held;
    });
    await screen.findByText(
      warning === 'durability'
        ? 'Folder created. Durability could not be confirmed.'
        : 'Folder created. Its listing is currently unavailable.',
    );
    expect(search).toHaveFocus();
    expect(screen.queryByRole('dialog', { name: 'New folder' })).toBeNull();
    expect(createDirectory).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('textbox', { name: 'MDX source' })).toBe(source);
    expect(h.application.snapshot().selectedSessionId).toBe(id);
    expect(h.application.session(id).witness.source).toBe(
      original + 'While creation continues.',
    );
  },
);

it('reports a dismissed operation warning without closing or refocusing a newer New folder dialog', async () => {
  const rows: import('../../src/documents/inventoryProtocol').NativeInventoryEntry[] =
    [{ kind: 'file', logicalPath: 'note.md', bytes: original.length }];
  const createDirectory = vi.fn<
    NonNullable<NativeWorkspacePorts['createVaultDirectory']>
  >(async (input) => {
    rows.push({ kind: 'directory', logicalPath: input.path });
    return {
      status: 'created',
      vaultId: input.vaultId,
      operationId: input.operationId,
      directory: { logicalPath: input.path, durabilityWarning: true },
    };
  });
  const h = fixture({
    createVaultDirectory: createDirectory,
    vaultInventory: async () => ({ vaultId: 'vault', entries: rows }),
  });
  let finish!: () => void;
  const heldFeedback = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const create = h.application.createDirectory!.bind(h.application);
  vi.spyOn(h.application, 'createDirectory').mockImplementation(
    async (path) => {
      const result = await create(path);
      await heldFeedback;
      return result;
    },
  );
  await chooseAndOpen();
  openNavigation();
  fireEvent.click(screen.getByRole('button', { name: 'New folder' }));
  fireEvent.click(screen.getByRole('button', { name: 'Create folder' }));
  await waitFor(() => expect(createDirectory).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(h.application.snapshot().operation).toBeNull());
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  fireEvent.click(screen.getByRole('button', { name: 'New folder' }));
  const newer = screen.getByRole('textbox', { name: 'Folder path' });
  fireEvent.change(newer, { target: { value: 'Newer destination' } });
  newer.focus();
  await act(async () => {
    finish();
    await heldFeedback;
  });
  await screen.findByText('Folder created. Durability could not be confirmed.');
  expect(screen.getByRole('dialog', { name: 'New folder' })).toBeVisible();
  expect(newer).toHaveValue('Newer destination');
  expect(newer).toHaveFocus();
  expect(screen.getByRole('button', { name: 'Create folder' })).toBeEnabled();
  expect(createDirectory).toHaveBeenCalledTimes(1);
});

it('inspects retained conflict copies before opening a note and dismisses only a reviewed terminal entry', async () => {
  const attemptId = 'a'.repeat(32);
  const path = 'restored/copy.mdx';
  const source = '\uFEFF# Saved\r\n<script>literal()</script>\r\n';
  let available = false;
  let retired = false;
  const recover = vi.fn<
    NonNullable<NativeWorkspacePorts['conflictCopyRecovery']>
  >(async (input) => {
    if (input.action === 'list')
      return { ...input, entries: retired ? [] : [{ attemptId, path }] };
    if (input.action === 'inspect')
      return {
        action: 'inspect',
        vaultId: input.vaultId,
        entry: {
          attemptId,
          path,
          source,
          contents: available ? 'different' : 'unavailable',
        },
      };
    expect(input).toEqual({
      action: 'acknowledge',
      vaultId: 'vault',
      attemptId,
    });
    retired = true;
    return input;
  });
  const h = fixture({ conflictCopyRecovery: recover });
  fireEvent.click(screen.getByRole('button', { name: 'Choose local vault' }));
  const inspect = await screen.findByRole('button', {
    name: 'Inspect ' + path,
  });
  expect(h.application.snapshot().selectedSessionId).toBeNull();
  fireEvent.click(inspect);
  expect(
    (await screen.findByLabelText('Retained local text')).textContent,
  ).toBe(source);
  expect(
    screen.queryByRole('button', { name: 'Dismiss recovery entry' }),
  ).toBeNull();
  available = true;
  fireEvent.click(inspect);
  const dismiss = await screen.findByRole('button', {
    name: 'Dismiss recovery entry',
  });
  expect(
    screen.getByText(/destination currently has different contents/i),
  ).toBeVisible();
  expect(retired).toBe(false);
  fireEvent.click(dismiss);
  await waitFor(() =>
    expect(
      screen.queryByRole('button', { name: 'Inspect ' + path }),
    ).toBeNull(),
  );
  expect(retired).toBe(true);
  expect(h.application.snapshot().selectedSessionId).toBeNull();
});

it('keeps vault navigation usable when durable copy discovery returns another vault', async () => {
  const recover = vi.fn<
    NonNullable<NativeWorkspacePorts['conflictCopyRecovery']>
  >(async (input) => ({ ...input, vaultId: 'wrong', entries: [] }));
  fixture({ conflictCopyRecovery: recover });
  await chooseAndOpen();
  openNavigation();
  expect(
    screen.getByRole('button', { name: 'Retry copy recovery' }),
  ).toBeVisible();
  expect(screen.getByRole('textbox', { name: 'MDX source' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Retry copy recovery' }));
  await waitFor(() => expect(recover).toHaveBeenCalledTimes(2));
});

it('inspects a live destination after losing its durable acknowledgement without repeating publication', async () => {
  const copy = vi.fn<NonNullable<NativeWorkspacePorts['conflictCopy']>>(
    async ({ vaultId, path, copy }) => {
      const receipt = { vaultId, path, operationId: copy.operationId };
      return copy.action === 'publish'
        ? { ...receipt, status: 'created', durabilityWarning: false }
        : { ...receipt, status: 'inspected', contents: 'match' };
    },
  );
  let acknowledgements = 0;
  const recovery = vi.fn<
    NonNullable<NativeWorkspacePorts['conflictCopyRecovery']>
  >(async (input) => {
    if (input.action === 'list') return { ...input, entries: [] };
    expect(input.action).toBe('ack-live');
    return ++acknowledgements === 1 ? { ...input, operationId: 999 } : input;
  });
  const h = fixture({ conflictCopy: copy, conflictCopyRecovery: recovery });
  await chooseAndOpen();
  await observeReviewConflict(h, 'foreign', 'External');
  fireEvent.click(screen.getByRole('button', { name: 'Review changes' }));
  fireEvent.click(
    screen.getByRole('button', { name: 'Save my version as a copy' }),
  );
  fireEvent.change(screen.getByLabelText('New vault-relative filename'), {
    target: { value: 'copy.md' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Create copy' }));
  await screen.findByText(/recovery acknowledgement is unconfirmed/i);
  const inspect = screen.getByRole('button', { name: 'Inspect copy' });
  await waitFor(() => expect(inspect).toBeEnabled());
  expect(copy.mock.calls.map(([r]) => r.copy.action)).toEqual(['publish']);
  fireEvent.click(inspect);
  await screen.findByText(/destination currently contains the exact text/i);
  expect(copy.mock.calls.map(([r]) => r.copy)).toEqual([
    { action: 'publish', operationId: 1 },
    { action: 'inspect', operationId: 1 },
  ]);
  expect(acknowledgements).toBe(2);
});

it.each(['directory sync warning', 'lost publication reply'])(
  'retains exact recovery text for %s through readback until an explicit dismissal',
  async (failure) => {
    const attemptId = 'f'.repeat(32);
    const path = 'pending.md';
    let attempted = false;
    const copy = vi.fn<NonNullable<NativeWorkspacePorts['conflictCopy']>>(
      async ({ vaultId, copy, path }) => {
        const receipt = { vaultId, path, operationId: copy.operationId };
        if (copy.action === 'inspect')
          return { ...receipt, status: 'inspected', contents: 'match' };
        attempted = true;
        if (failure === 'lost publication reply') throw Error('Lost');
        return { ...receipt, status: 'created', durabilityWarning: true };
      },
    );
    const recovery = vi.fn<
      NonNullable<NativeWorkspacePorts['conflictCopyRecovery']>
    >(async (input) => {
      if (input.action === 'list')
        return { ...input, entries: attempted ? [{ attemptId, path }] : [] };
      if (input.action === 'inspect')
        return {
          action: input.action,
          vaultId: input.vaultId,
          entry: { attemptId, path, source: original, contents: 'match' },
        };
      throw Error('Unexpected acknowledgement');
    });
    const h = fixture({ conflictCopy: copy, conflictCopyRecovery: recovery });
    await chooseAndOpen();
    await observeReviewConflict(h, 'foreign', 'Disk');
    fireEvent.click(screen.getByRole('button', { name: 'Review changes' }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Save my version as a copy' }),
    );
    fireEvent.change(screen.getByLabelText('New vault-relative filename'), {
      target: { value: path },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create copy' }));
    if (failure === 'lost publication reply') {
      await screen.findByText(/copy creation is unconfirmed/i);
      const inspect = screen.getByRole('button', { name: 'Inspect copy' });
      await waitFor(() => expect(inspect).toBeEnabled());
      fireEvent.click(inspect);
    }
    await screen.findByText(
      /review retained text under pending conflict copies/i,
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Close Review changes' }),
    );
    openNavigation();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Inspect ' + path }),
    );
    expect(
      (await screen.findByLabelText('Retained local text')).textContent,
    ).toBe(original);
    expect(recovery.mock.calls.map(([r]) => r.action)).toEqual([
      'list',
      'list',
      'inspect',
    ]);
  },
);

it('identifies a missing open note at its original path while retaining overlapping local and external texts', async () => {
  const path = 'old/note.md';
  const h = fixture({ files: { [path]: original, 'new/note.md': original } });
  const field = await chooseAndOpen(path);
  const id = h.application.snapshot().selectedSessionId!;
  const foreign = 'Independent revision at the old path.';
  await observeReviewConflict(h, 'foreign-disk', foreign);
  const view = EditorView.findFromDOM(field)!;
  act(() =>
    view.dispatch({
      changes: { from: view.state.doc.length, insert: ' Local edit.' },
      userEvent: 'input.type',
    }),
  );
  const local = original + ' Local edit.';
  const failRead = async (issue: 'missing' | 'unreadable' | 'retired') => {
    await act(async () => {
      const lease = h.workspace.controller.reserveObservation(id);
      await lease.settled();
      const current = h.workspace.controller.state(id);
      lease.retainReadFailure(
        current.witness,
        current.autosave.diskRevision,
        issue,
      );
      lease.release();
    });
  };
  await failRead('missing');
  expect(screen.getByLabelText('Missing file location')).toHaveTextContent(
    path,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Review changes' }));
  const dialog = screen.getByRole('dialog', { name: 'Review changes' });
  expect(dialog).toHaveTextContent(
    'The last check found no file at old/note.md.',
  );
  expect(screen.getByLabelText('Last observed on disk').textContent).toBe(
    foreign,
  );
  expect(screen.getByLabelText('Your accepted text').textContent).toBe(local);
  expect(dialog).not.toHaveTextContent('new/note.md');
  for (const issue of ['unreadable', 'retired'] as const) {
    await failRead(issue);
    expect(screen.queryByLabelText('Missing file location')).toBeNull();
    expect(dialog).not.toHaveTextContent('found no file');
    expect(screen.getByLabelText('Your accepted text').textContent).toBe(local);
    expect(screen.getByLabelText('Last observed on disk').textContent).toBe(
      foreign,
    );
  }
  expect(h.application.loadedDocument(id).logicalPath).toBe(path);
  expect(h.save).not.toHaveBeenCalled();
});

it('opens an inventoried native note from its authored Preview wikilink without changing source', async () => {
  const local = '\uFEFF# Notes\r\n\r\n📝 [[guides/Guide|Read guide]]\r\n';
  const h = fixture({
    files: {
      'notes.md': local,
      'guides/Guide.mdx': '# Destination\n',
      'guides/Guide.tsx': 'export default 0;',
    },
  });
  await chooseAndOpen('notes.md');
  const first = h.application.snapshot().selectedSessionId!;
  await mode('Preview');
  const link = await screen.findByRole('button', { name: 'Read guide' });
  fireEvent.click(link);
  await waitFor(() =>
    expect(h.application.snapshot().loadedDocuments).toHaveLength(2),
  );
  expect(
    h.application.loadedDocument(h.application.snapshot().selectedSessionId!)
      .logicalPath,
  ).toBe('guides/Guide.mdx');
  await waitFor(() =>
    expect(
      screen.getByRole('textbox', { name: 'Editable document' }),
    ).toHaveFocus(),
  );
  expect(h.application.session(first).witness.source).toBe(local);
  expect(h.save).not.toHaveBeenCalled();
});

it('refuses a formerly unique Preview wikilink after inventory introduces an ambiguous title', async () => {
  const local =
    '[[Guide|Any guide]] and [[a/Guide|First guide]] and [[Gone|Missing note]].';
  const files: Record<string, string> = {
    'notes.mdx': local,
    'a/Guide.md': '# A',
    'b/Guide.mdx': '# B',
  };
  let duplicate = false;
  const h = fixture({
    files,
    vaultInventory: async () => ({
      vaultId: 'vault',
      entries: Object.keys(files)
        .filter((path) => duplicate || path !== 'b/Guide.mdx')
        .map((logicalPath) => ({
          kind: 'file',
          logicalPath,
          bytes: files[logicalPath]!.length,
        })),
    }),
  });
  await chooseAndOpen('notes.mdx');
  const originalId = h.application.snapshot().selectedSessionId;
  await mode('Preview');
  const anyGuide = await screen.findByRole('button', { name: 'Any guide' });
  duplicate = true;
  await act(async () => {
    await h.application.refreshInventory();
  });
  fireEvent.click(anyGuide);
  fireEvent.click(screen.getByRole('button', { name: 'Any guide' }));
  fireEvent.click(screen.getByRole('button', { name: 'Missing note' }));
  expect(h.application.snapshot().selectedSessionId).toBe(originalId);
  expect(h.application.snapshot().loadedDocuments).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'First guide' }));
  await waitFor(() =>
    expect(
      h.application.loadedDocument(h.application.snapshot().selectedSessionId!)
        .logicalPath,
    ).toBe('a/Guide.md'),
  );
  expect(h.save).not.toHaveBeenCalled();
});

function contentFixture(
  beforeOpen?: (paths: readonly string[]) => Promise<void>,
  unreadablePath?: string,
) {
  vi.stubGlobal('crypto', webcrypto);
  const target = 'Target.md';
  const last = 'Archive/z.md';
  const files: Record<string, string> = {
    [target]: 'See [[Missing|unresolved]].',
    ...Object.fromEntries(
      Array.from({ length: 35 }, (_, i) => [`N${i}.md`, 'Plain.']),
    ),
    [last]: '# Archived\n\nRare phrase [[Target|Return to origin]].',
  };
  const h = fixture({
    files,
    openVaultSources:
      beforeOpen &&
      (async (vaultId, paths) => {
        await beforeOpen(paths);
        return {
          vaultId,
          status: 'acquired',
          documents: paths.map((logicalPath) => ({
            id: 'grant-' + logicalPath,
            revision: 'disk-0',
            logicalPath,
            displayPath: '/label/Notes/' + logicalPath,
            name: logicalPath.split('/').at(-1)!,
            source: files[logicalPath]!,
            durabilityWarning: false,
          })),
        };
      }),
    readVaultSources: async (request) => ({
      vaultId: request.vaultId,
      consumed: request.paths.length,
      entries: request.paths.map((path) =>
        path === unreadablePath
          ? { path, status: 'unavailable' }
          : {
              path,
              status: 'read',
              source: files[path]!,
              revision: createHash('sha256').update(files[path]!).digest('hex'),
            },
      ),
    }),
  });
  return { ...h, target, last, files };
}
it('finds an unopened note by body and a backlink occurrence beyond 32 files in the real product sidebar', async () => {
  const h = contentFixture();
  await chooseAndOpen(h.target);
  openNavigation();
  fireEvent.change(screen.getByRole('textbox', { name: 'Search documents' }), {
    target: { value: 'Rare phrase' },
  });
  expect(
    await screen.findByRole('button', { name: 'Open ' + h.last }),
  ).toBeEnabled();
  expect(h.application.snapshot().loadedDocuments).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Show connections' }));
  expect(
    await within(screen.getByLabelText('Document navigation')).findByRole(
      'button',
      { name: /unresolved Not found/i },
    ),
  ).toBeDisabled();
  const backlink = await screen.findByRole('button', {
    name: /Archive\/z.md · Return to origin/,
  });
  expect(h.application.snapshot().loadedDocuments).toHaveLength(1);
  fireEvent.click(backlink);
  await waitFor(() => {
    const source = screen.getByRole('textbox', { name: 'MDX source' });
    expect(EditorView.findFromDOM(source)?.state.selection.main.head).toBe(
      h.files[h.last]!.indexOf('[['),
    );
  });
});
it('keeps focus and selection when a newer sidebar action supersedes late backlink verification', async () => {
  const h = contentFixture();
  await chooseAndOpen(h.target);
  openNavigation();
  fireEvent.click(screen.getByRole('button', { name: 'Show connections' }));
  const real = h.application.locateContentLink!;
  let finish!: () => void;
  const held = new Promise<void>((resolve) => {
    finish = resolve;
  });
  h.application.locateContentLink = vi.fn(
    async (...args: Parameters<typeof real>) => {
      await held;
      return real(...args);
    },
  );
  fireEvent.click(
    await within(screen.getByLabelText('Document navigation')).findByRole(
      'button',
      {
        name: /Archive\/z.md · Return to origin/,
      },
    ),
  );
  await waitFor(() =>
    expect(h.application.locateContentLink).toHaveBeenCalledOnce(),
  );
  openNavigation();
  fireEvent.click(screen.getByRole('button', { name: 'Show documents' }));
  const search = screen.getByRole('textbox', { name: 'Search documents' });
  search.focus();
  fireEvent.change(search, { target: { value: 'new search' } });
  await act(async () => {
    finish();
    await held;
  });
  expect(search).toHaveFocus();
  expect(
    EditorView.findFromDOM(screen.getByRole('textbox', { name: 'MDX source' }))
      ?.state.selection.main.head,
  ).toBe(0);
});

it.each(['Rare phrase', 'Archive/z.md'])(
  'keeps the original selected note when %s is superseded during native acquisition',
  async (query) => {
    let finish!: () => void;
    const held = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const h = contentFixture(async (paths) => {
      if (paths.includes('Archive/z.md')) await held;
    });
    await chooseAndOpen(h.target);
    const originalId = h.application.snapshot().selectedSessionId;
    openNavigation();
    const search = screen.getByRole('textbox', { name: 'Search documents' });
    fireEvent.change(search, { target: { value: query } });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Open ' + h.last }),
    );
    await waitFor(() =>
      expect(h.application.snapshot().operation).toBe('open'),
    );
    search.focus();
    fireEvent.change(search, { target: { value: 'different search' } });
    await act(async () => {
      finish();
      await held;
    });
    await waitFor(() => expect(h.application.snapshot().operation).toBeNull());
    expect(h.application.snapshot().selectedSessionId).toBe(originalId);
    expect(search).toHaveFocus();
  },
);

it('keeps full relative path matches visible when their source is unreadable', async () => {
  const h = contentFixture(undefined, 'Archive/z.md');
  await chooseAndOpen(h.target);
  openNavigation();
  fireEvent.change(screen.getByRole('textbox', { name: 'Search documents' }), {
    target: { value: 'archive/z.md' },
  });
  expect(
    await screen.findByRole('button', { name: 'Open ' + h.last }),
  ).toBeEnabled();
  await waitFor(() =>
    expect(
      screen.getByRole('region', { name: 'Vault scan coverage' }),
    ).toHaveTextContent('1 unreadable'),
  );
  expect(h.application.snapshot().loadedDocuments).toHaveLength(1);
});

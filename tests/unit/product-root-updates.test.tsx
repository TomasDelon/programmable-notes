import { inventoryPorts } from '../helpers/nativeInventory';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { EditorView } from '@codemirror/view';
import { undo, redo, undoDepth } from '@codemirror/commands';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createNativeWorkspace } from '../../src/application/nativeWorkspace';
import { createNativeProduct } from '../../src/application/nativeProduct';
import type {
  ProductApplication,
  ProductCloseState,
  ProductSnapshot,
  ProductUpdateState,
} from '../../src/product/productApplication';
import { ProductRoot } from '../../src/product/ProductRoot';
import { NotificationProvider } from '../../src/ui/Notifications';

const original = '\uFEFF# Note\r\n\r\nBody.\r\n';
const descriptors = ['getClientRects', 'getBoundingClientRect'].map(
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
  cleanup();
  vi.unstubAllGlobals();
  for (const [key, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(Range.prototype, key, descriptor);
    else Reflect.deleteProperty(Range.prototype, key);
  }
});
let sequence = 0;
async function fixture(
  refuseClose = false,
  empty = false,
  realUpdates?: 'installed' | 'unconfirmed',
) {
  const prefix = `updates-${++sequence}`;
  const files: Record<string, string> = {
    'note.mdx': original,
    'other.mdx': '# Other\r\n',
  };
  let revision = 0;
  const savedSources: string[] = [];
  let closeChanged: ((state: ProductCloseState) => void) | undefined;
  let refused = false;
  const resolveClose = vi.fn(
    async (request: string, action: 'cancel' | 'commit') => {
      const refuse = action === 'commit' && refuseClose && !refused;
      if (refuse) refused = true;
      return {
        status:
          action === 'cancel'
            ? ('cancelled' as const)
            : refuse
              ? ('refused' as const)
              : ('committing' as const),
        request,
        reason: refuse ? 'Controlled refusal' : null,
        state: {
          phase:
            action === 'cancel'
              ? ('idle' as const)
              : refuse
                ? ('requested' as const)
                : ('committing' as const),
          request: action === 'cancel' ? null : request,
        },
      };
    },
  );
  const workspace = createNativeWorkspace(
    inventoryPorts({
      chooseVault: async () => ({
        vaultId: prefix,
        displayPath: '/synthetic/Notes',
      }),
      vaultInventory: async () => ({
        vaultId: prefix,
        entries: Object.keys(files).map((logicalPath) => ({
          kind: 'file' as const,
          logicalPath,
          bytes: files[logicalPath]!.length,
        })),
      }),
      openVaultSources: async (_vault, paths) => ({
        status: 'acquired',
        vaultId: prefix,
        documents: paths.map((logicalPath) => ({
          id: prefix + logicalPath,
          revision: 'disk-0',
          name: logicalPath,
          logicalPath,
          displayPath: '/synthetic/Notes/' + logicalPath,
          source: files[logicalPath]!,
          durabilityWarning: false,
        })),
      }),
      createVaultSource: async () => {
        throw Error('Not used');
      },
      save: async (id, _before, source) => {
        savedSources.push(source);
        files[id.slice(prefix.length)] = source;
        return { revision: `disk-${++revision}`, durable: true };
      },
      close: async () => {},
    }),
    () => `${prefix}-session-${++revision}`,
  );
  const nativeInstall = vi.fn(async () => {
    if (realUpdates === 'unconfirmed')
      throw Error('Controlled lost install reply');
    return { state: realUpdates };
  });
  const nativeCheck = vi.fn(async () => ({
    state: 'available',
    installedVersion: '0.1.0',
    availableVersion: '0.2.0',
    id: 'opaque-test-ticket',
  }));
  const base = createNativeProduct(workspace, {
    updates: realUpdates
      ? {
          check: nativeCheck,
          install: nativeInstall,
        }
      : undefined,
    closeGuard: {
      observe: (changed) => {
        closeChanged = changed;
        return () => {
          closeChanged = undefined;
        };
      },
      resolve: resolveClose,
    },
    setCloseState: async () => {},
    preserveAttempt: async () => ({ durable: true }),
  });
  if (!empty) {
    await base.chooseVault();
    await base.open('note.mdx');
  }
  if (realUpdates) await base.checkForUpdates!();
  let updates: ProductUpdateState = {
    phase: 'available',
    installedVersion: '0.1.0',
    availableVersion: '0.2.0',
    message: null,
    canInstall: true,
  };
  const listeners = new Set<() => void>();
  let cached: ProductSnapshot | undefined,
    previous: ProductSnapshot | undefined,
    previousUpdates: ProductUpdateState | undefined;
  const callbacks: (() => boolean)[] = [];
  let complete!: (outcome: 'editing' | 'installed' | 'unconfirmed') => void;
  const install = vi.fn((detach: () => boolean) => {
    callbacks.push(detach);
    return new Promise<'editing' | 'installed' | 'unconfirmed'>((resolve) => {
      complete = resolve;
    });
  });
  const check = vi.fn(async () => {});
  const application: ProductApplication = {
    ...base,
    checkForUpdates: check,
    installUpdate: install,
    snapshot() {
      const current = base.snapshot();
      if (!cached || previous !== current || previousUpdates !== updates) {
        previous = current;
        previousUpdates = updates;
        cached = { ...current, updates };
      }
      return cached;
    },
    subscribe(changed) {
      listeners.add(changed);
      const stop = base.subscribe(changed);
      return () => {
        listeners.delete(changed);
        stop();
      };
    },
  };
  let closeRequests = 0;
  return {
    application: realUpdates ? base : application,
    base,
    files,
    install,
    check,
    callbacks,
    resolveClose,
    nativeInstall,
    nativeCheck,
    savedSources,
    phase(phase: ProductUpdateState['phase']) {
      updates = { ...updates, phase, canInstall: phase === 'available' };
      for (const changed of listeners) changed();
    },
    complete(outcome: 'editing' | 'installed' | 'unconfirmed') {
      complete(outcome);
    },
    requestClose() {
      expect(closeChanged).toBeTypeOf('function');
      closeChanged!({
        phase: 'requested',
        request: prefix + '-close-' + ++closeRequests,
      });
    },
  };
}
function root(
  application: ProductApplication,
  mode: 'source' | 'preview' = 'source',
) {
  return (
    <NotificationProvider>
      <ProductRoot
        application={application}
        services={{ initialPreferences: { mode, theme: 'light' } }}
      />
    </NotificationProvider>
  );
}
async function settings() {
  fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
  const palette = screen.getByRole('dialog', { name: 'Command palette' });
  fireEvent.change(
    within(palette).getByRole('textbox', { name: 'Search commands and notes' }),
    { target: { value: 'Settings' } },
  );
  fireEvent.click(within(palette).getByRole('button', { name: /^Settings/ }));
  return within(screen.getByRole('dialog', { name: 'Settings' }));
}
const sourceView = (container: HTMLElement) =>
  EditorView.findFromDOM(container.querySelector('.cm-editor')!)!;

it('shows controlled Updates inside the current Settings and keeps read-only checks independent of pending source', async () => {
  const f = await fixture();
  const ui = render(root(f.application));
  const panel = await settings();
  fireEvent.compositionStart(
    screen.getByRole('textbox', { name: 'MDX source' }),
  );
  fireEvent.click(panel.getByRole('button', { name: 'Check for updates' }));
  expect(f.check).toHaveBeenCalledOnce();
  expect(ui.container.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  expect(
    f.application.documents.state(f.application.snapshot().selectedSessionId!)
      .unapplied,
  ).toBe(true);
});

it.each(['source', 'preview'] as const)(
  'refuses a late detach during real %s composition and retains its owning DOM',
  async (mode) => {
    const f = await fixture();
    const ui = render(root(f.application, mode));
    const editor = await screen.findByRole('textbox', {
      name: mode === 'source' ? 'MDX source' : 'Editable document',
    });
    const panel = await settings();
    fireEvent.click(
      panel.getByRole('button', { name: 'Download and install' }),
    );
    expect(f.install).toHaveBeenCalledOnce();
    fireEvent.compositionStart(editor);
    if (mode === 'preview')
      act(() => {
        editor.querySelector('p')!.firstChild!.textContent = 'Pending IME α';
      });
    act(() => f.phase('preparing'));
    let detached;
    act(() => {
      detached = f.callbacks[0]!();
    });
    expect(detached).toBe(false);
    expect(editor.isConnected).toBe(true);
    if (mode === 'preview')
      expect(editor.querySelector('p')).toHaveTextContent('Pending IME α');
    expect(f.files['note.mdx']).toBe(original);
    await act(async () => {
      f.phase('cancelled');
      f.complete('editing');
    });
    expect(editor.isConnected).toBe(true);
    expect(ui.container.querySelector('.cm-editor')).not.toBeNull();
  },
);

it('blocks every Settings dismissal during preparation and preserves exact source history after confirmed cancellation', async () => {
  const f = await fixture();
  const ui = render(root(f.application));
  const before = sourceView(ui.container);
  act(() =>
    before.dispatch({
      changes: { from: before.state.doc.length, insert: 'Tail.' },
      userEvent: 'input',
    }),
  );
  await waitFor(() => expect(f.files['note.mdx']).toBe(original + 'Tail.'));
  const panel = await settings();
  fireEvent.click(panel.getByRole('button', { name: 'Download and install' }));
  act(() => f.phase('preparing'));
  expect(sourceView(ui.container).state.readOnly).toBe(true);
  fireEvent.click(panel.getByRole('button', { name: 'Close Settings' }));
  expect(screen.getByRole('dialog', { name: 'Settings' })).toBeVisible();
  fireEvent.keyDown(screen.getByRole('dialog', { name: 'Settings' }), {
    key: 'Escape',
  });
  expect(screen.getByRole('dialog', { name: 'Settings' })).toBeVisible();
  fireEvent.mouseDown(ui.container.querySelector('.web-modal-overlay')!);
  expect(screen.getByRole('dialog', { name: 'Settings' })).toBeVisible();
  let detached;
  act(() => {
    detached = f.callbacks[0]!();
  });
  expect(detached).toBe(true);
  expect(before.dom.isConnected).toBe(false);
  await act(async () => {
    f.phase('cancelled');
    f.complete('editing');
  });
  fireEvent.click(screen.getByRole('button', { name: 'Close Settings' }));
  const after = sourceView(ui.container);
  expect(after).not.toBe(before);
  act(() => {
    undo(after);
  });
  await waitFor(() => expect(f.files['note.mdx']).toBe(original));
  act(() => {
    redo(after);
  });
  await waitFor(() => expect(f.files['note.mdx']).toBe(original + 'Tail.'));
});

it.each(['installed', 'unconfirmed'] as const)(
  'allows ordinary OS close after %s without authorizing new input',
  async (outcome) => {
    const f = await fixture();
    const ui = render(root(f.application));
    const before = sourceView(ui.container);
    const panel = await settings();
    fireEvent.click(
      panel.getByRole('button', { name: 'Download and install' }),
    );
    act(() => f.phase('preparing'));
    act(() => {
      expect(f.callbacks[0]!()).toBe(true);
    });
    act(() => {
      f.phase('installing');
      expect(f.callbacks[0]!()).toBe(true);
    });
    expect(ui.container.querySelector('.cm-editor')).toBeNull();
    await act(async () => {
      f.phase(outcome);
      f.complete(outcome);
    });
    expect(before.dom.isConnected).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Close Settings' }));
    expect(sourceView(ui.container).state.readOnly).toBe(true);
    act(() => f.requestClose());
    await waitFor(() =>
      expect(f.resolveClose).toHaveBeenCalledWith(expect.any(String), 'commit'),
    );
    expect(f.files['note.mdx']).toBe(original);
  },
);

it('retains update input exclusion if the ordinary close permit is refused', async () => {
  const f = await fixture(true);
  const ui = render(root(f.application));
  const panel = await settings();
  fireEvent.click(panel.getByRole('button', { name: 'Download and install' }));
  act(() => f.phase('preparing'));
  act(() => {
    expect(f.callbacks[0]!()).toBe(true);
  });
  await act(async () => {
    f.phase('unconfirmed');
    f.complete('unconfirmed');
  });
  fireEvent.click(screen.getByRole('button', { name: 'Close Settings' }));
  act(() => f.requestClose());
  await waitFor(() =>
    expect(f.resolveClose).toHaveBeenCalledWith(expect.any(String), 'cancel'),
  );
  await waitFor(() =>
    expect(ui.container.querySelector('.cm-editor')).not.toBeNull(),
  );
  expect(sourceView(ui.container).state.readOnly).toBe(true);
  expect(f.files['note.mdx']).toBe(original);
});

it('rejects a detach captured by a replaced application and ignores its late completion', async () => {
  const first = await fixture(),
    second = await fixture();
  const ui = render(root(first.application));
  const panel = await settings();
  fireEvent.click(panel.getByRole('button', { name: 'Download and install' }));
  ui.rerender(root(second.application));
  const current = sourceView(ui.container);
  act(() => {
    expect(first.callbacks[0]!()).toBe(false);
  });
  await act(async () => {
    first.phase('cancelled');
    first.complete('editing');
  });
  expect(sourceView(ui.container)).toBe(current);
  expect(second.files['note.mdx']).toBe(original);
});

it('refuses the final detached-owner proof after application replacement', async () => {
  const first = await fixture(),
    second = await fixture();
  const ui = render(root(first.application));
  const panel = await settings();
  fireEvent.click(panel.getByRole('button', { name: 'Download and install' }));
  act(() => {
    first.phase('preparing');
  });
  act(() => {
    expect(first.callbacks[0]!()).toBe(true);
  });
  ui.rerender(root(second.application));
  const current = sourceView(ui.container);
  act(() => {
    first.phase('installing');
    expect(first.callbacks[0]!()).toBe(false);
  });
  await act(async () => {
    first.phase('unconfirmed');
    first.complete('unconfirmed');
  });
  expect(sourceView(ui.container)).toBe(current);
  expect(current.state.readOnly).toBe(false);
  expect(second.files['note.mdx']).toBe(original);
});

it('admits an owned empty workspace without fabricating an editor and still permits ordinary close', async () => {
  const f = await fixture(false, true);
  const ui = render(root(f.application));
  const panel = await settings();
  fireEvent.click(panel.getByRole('button', { name: 'Download and install' }));
  act(() => {
    f.phase('preparing');
    expect(f.callbacks[0]!()).toBe(true);
  });
  act(() => {
    f.phase('installing');
    expect(f.callbacks[0]!()).toBe(true);
  });
  await act(async () => {
    f.phase('installed');
    f.complete('installed');
  });
  expect(f.application.snapshot().selectedSessionId).toBeNull();
  expect(ui.container.querySelector('.cm-editor')).toBeNull();
  act(() => f.requestClose());
  await waitFor(() =>
    expect(f.resolveClose).toHaveBeenCalledWith(expect.any(String), 'commit'),
  );
});

it('rejects a late proof after selecting another document in the same application', async () => {
  const f = await fixture();
  const ui = render(root(f.application));
  const panel = await settings();
  fireEvent.click(panel.getByRole('button', { name: 'Download and install' }));
  await act(async () => {
    await f.base.open('other.mdx');
    f.phase('preparing');
  });
  const other = sourceView(ui.container);
  act(() => {
    expect(f.callbacks[0]!()).toBe(false);
  });
  expect(other.dom.isConnected).toBe(true);
  await act(async () => {
    f.phase('cancelled');
    f.complete('editing');
  });
  expect(sourceView(ui.container)).toBe(other);
  expect(f.files['note.mdx']).toBe(original);
});

it('rejects an old callback after remounting the same application', async () => {
  const f = await fixture();
  const ui = render(root(f.application));
  const panel = await settings();
  fireEvent.click(panel.getByRole('button', { name: 'Download and install' }));
  act(() => f.phase('preparing'));
  ui.unmount();
  const next = render(root(f.application));
  const current = sourceView(next.container);
  act(() => {
    expect(f.callbacks[0]!()).toBe(false);
  });
  await act(async () => {
    f.phase('cancelled');
    f.complete('editing');
  });
  expect(sourceView(next.container)).toBe(current);
});

it.each(['installed', 'unconfirmed'] as const)(
  'preserves the real %s reservation after close refusal and admits the next ordinary close',
  async (outcome) => {
    const f = await fixture(true, false, outcome);
    const ui = render(root(f.application));
    const panel = await settings();
    fireEvent.click(
      panel.getByRole('button', { name: 'Download and install' }),
    );
    await waitFor(() =>
      expect(f.application.snapshot().updates?.phase).toBe(outcome),
    );
    expect(f.nativeInstall).toHaveBeenCalledExactlyOnceWith(
      'opaque-test-ticket',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Close Settings' }));
    act(() => f.requestClose());
    await waitFor(() =>
      expect(f.resolveClose).toHaveBeenCalledWith(expect.any(String), 'cancel'),
    );
    act(() => f.requestClose());
    await waitFor(() =>
      expect(
        f.resolveClose.mock.calls.filter(([, action]) => action === 'commit'),
      ).toHaveLength(2),
    );
    expect(f.application.snapshot().updates?.phase).toBe(outcome);
    expect(f.application.snapshot().closing).toBe(true);
    expect(f.files['note.mdx']).toBe(original);
    expect(ui.container.querySelector('.cm-editor')).toBeNull();
  },
);

for (const mode of ['source', 'preview'] as const) {
  it.each(['installed', 'unconfirmed'] as const)(
    `keeps the same canonical ${mode} document readable and its history excluded from writes after %s`,
    async (outcome) => {
      const f = await fixture(false, false, outcome);
      const ui = render(root(f.application, mode));
      const before = sourceView(ui.container);
      act(() =>
        before.dispatch({
          changes: { from: before.state.doc.length, insert: 'Tail.' },
          userEvent: 'input',
        }),
      );
      const edited = original + 'Tail.';
      await waitFor(() => expect(f.files['note.mdx']).toBe(edited));
      const depth = undoDepth(before.state);
      expect(depth).toBeGreaterThan(0);
      const id = f.application.snapshot().selectedSessionId!;
      const writes = [...f.savedSources];
      const panel = await settings();
      await waitFor(() =>
        expect(
          panel.getByRole('button', { name: 'Download and install' }),
        ).toBeEnabled(),
      );
      expect(f.nativeCheck).toHaveBeenCalledOnce();
      fireEvent.click(
        panel.getByRole('button', { name: 'Download and install' }),
      );
      await waitFor(() =>
        expect(f.application.snapshot().updates?.phase).toBe(outcome),
      );
      fireEvent.click(screen.getByRole('button', { name: 'Close Settings' }));
      const surface = await screen.findByRole('textbox', {
        name: mode === 'source' ? 'MDX source' : 'Editable document',
      });
      expect(surface).toBeVisible();
      expect(surface).toHaveAttribute('contenteditable', 'false');
      if (mode === 'source')
        expect(
          [...surface.querySelectorAll('.cm-line')].map(
            (line) => line.textContent,
          ),
        ).toEqual(edited.replaceAll('\r\n', '\n').split('\n'));
      else {
        expect(surface.querySelector('h1')).toHaveTextContent('Note');
        expect(surface).toHaveTextContent('Body.');
        expect(surface).toHaveTextContent('Tail.');
      }
      const after = sourceView(ui.container);
      expect(after).not.toBe(before);
      expect(after.state.readOnly).toBe(true);
      expect(undoDepth(after.state)).toBe(depth);
      act(() => {
        expect(undo(after)).toBe(false);
      });
      fireEvent.keyDown(surface, { key: 'x', code: 'KeyX' });
      expect(f.application.snapshot().selectedSessionId).toBe(id);
      expect(f.application.session(id).witness.source).toBe(edited);
      expect(f.files['note.mdx']).toBe(edited);
      expect(f.savedSources).toEqual(writes);
    },
  );
}

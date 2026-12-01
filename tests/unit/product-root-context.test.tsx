import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EditorView } from '@codemirror/view';
import { undo, redo } from '@codemirror/commands';
import { createNativeProductBootstrap } from '../../src/desktop/nativeProductBootstrap';
import { NativeProductEntry } from '../../src/desktop/NativeProductEntry';
import { desktopUpdates } from '../../src/desktop/updates';
import type { NativeClosePorts } from '../../src/desktop/nativeClose';
import { defaultDesktopContext } from '../../src/documents/context';
import { inventoryPorts } from '../helpers/nativeInventory';
const source = '\uFEFF# Restored context\r\n\r\nExact original.\r\n';
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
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
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const [key, descriptor] of rangeDescriptors) {
    if (descriptor) Object.defineProperty(Range.prototype, key, descriptor);
    else Reflect.deleteProperty(Range.prototype, key);
  }
});
function fixture() {
  const events: string[] = [];
  const epoch = 'a'.repeat(32);
  let nonce: string | null = null;
  const state = () => ({
    version: 1,
    epoch,
    phase: nonce ? 'requested' : 'idle',
    request: nonce,
  });
  const initial = {
    ...defaultDesktopContext(),
    status: 'ready',
    warning: null,
    writable: true,
  };
  initial.context.display.mode = 'preview';
  initial.context.display.theme = 'light';
  initial.context.lastVaultHint = {
    displayPath: '/synthetic/Notes',
    relativePath: 'note.md',
  };
  const read = vi.fn(async (): Promise<unknown> => {
    events.push('context-read');
    return initial;
  });
  const write = vi.fn(async () => ({ status: 'saved', warning: null }));
  const choose = vi.fn(
    async (): Promise<{ vaultId: string; displayPath: string } | null> => ({
      vaultId: 'vault',
      displayPath: '/synthetic/Notes',
    }),
  );
  const inventory = vi.fn(async () => ({
    vaultId: 'vault',
    entries: [
      { kind: 'file' as const, logicalPath: 'note.md', bytes: source.length },
    ],
  }));
  const open = vi.fn(async () => ({
    status: 'acquired' as const,
    vaultId: 'vault',
    documents: [
      {
        id: 'grant',
        revision: 'disk-0',
        name: 'note.md',
        logicalPath: 'note.md',
        displayPath: '/synthetic/Notes/note.md',
        source,
        durabilityWarning: false,
      },
    ],
  }));
  const save = vi.fn(async () => ({ revision: 'disk-1', durable: true }));
  const ports = inventoryPorts({
    contextRead: read,
    contextWrite: write,
    dirty: async () => {},
    snapshot: async () => {
      throw Error('No snapshot');
    },
    restoreSnapshot: async () => {
      throw Error('No recovery read');
    },
    chooseVault: choose,
    vaultInventory: inventory,
    openVaultSources: open,
    createVaultSource: async () => {
      throw Error('No create');
    },
    save,
    close: async () => {},
  });
  const closePorts: NativeClosePorts = {
    enable: async () => {
      events.push('guard');
      return state();
    },
    read: async () => state(),
    resolve: vi.fn(async (_epoch, request, action) => {
      nonce = null;
      return {
        status: action === 'cancel' ? 'cancelled' : 'committing',
        epoch,
        request,
        reason: null,
        state: {
          version: 1,
          epoch,
          phase: action === 'cancel' ? 'idle' : 'committing',
          request: action === 'cancel' ? null : request,
        },
      };
    }),
  };
  const owner = createNativeProductBootstrap(ports, closePorts);
  return {
    owner,
    read,
    write,
    choose,
    inventory,
    open,
    save,
    events,
    closePorts,
    request() {
      nonce = 'b'.repeat(32);
    },
  };
}
it('waits for one post-negotiation read before first mount and restores persisted Preview through the current editor owner', async () => {
  const h = fixture(),
    held = deferred<unknown>();
  h.read.mockReturnValueOnce(held.promise);
  let completed = false;
  const startup = h.owner.start().then((value) => {
    completed = true;
    return value;
  });
  await waitFor(() => expect(h.read).toHaveBeenCalledOnce());
  expect(h.events).toEqual(['guard']);
  expect(completed).toBe(false);
  expect(h.choose).not.toHaveBeenCalled();
  expect(h.open).not.toHaveBeenCalled();
  const initial = {
    ...defaultDesktopContext(),
    status: 'ready',
    warning: null,
    writable: true,
  };
  initial.context.display.mode = 'preview';
  initial.context.display.theme = 'light';
  initial.context.lastVaultHint = {
    displayPath: '/synthetic/Notes',
    relativePath: 'note.md',
  };
  held.resolve(initial);
  const session = await startup;
  render(<NativeProductEntry session={session} />);
  expect(document.documentElement.dataset.theme).toBe('light');
  expect(h.read).toHaveBeenCalledOnce();
  const choose = screen.getByRole('button', { name: 'Choose local vault' });
  choose.focus();
  fireEvent.click(choose);
  const preview = await screen.findByRole('textbox', {
    name: 'Editable document',
  });
  await waitFor(() => expect(preview).toHaveFocus());
  expect(preview).toHaveTextContent('Restored context');
  expect(h.open).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Show document modes' }));
  fireEvent.click(screen.getByRole('button', { name: 'Source' }));
  const surface = await screen.findByRole('textbox', { name: 'MDX source' });
  await waitFor(() => expect(surface).toHaveFocus());
  const id = session.application.snapshot().selectedSessionId!;
  const editor = EditorView.findFromDOM(surface)!;
  act(() =>
    editor.dispatch({
      changes: { from: editor.state.doc.length, insert: 'Typed.' },
      userEvent: 'input.type',
    }),
  );
  await waitFor(() =>
    expect(session.application.documents.state(id).autosave.status).toBe(
      'saved',
    ),
  );
  expect(session.application.session(id).witness.source).toBe(
    source + 'Typed.',
  );
  act(() => {
    undo(editor);
  });
  await waitFor(() =>
    expect(session.application.session(id).witness.source).toBe(source),
  );
  act(() => {
    redo(editor);
  });
  await waitFor(() =>
    expect(session.application.session(id).witness.source).toBe(
      source + 'Typed.',
    ),
  );
  expect(h.open).toHaveBeenCalledTimes(1);
});
it('does not restore after newer navigation search focus while the completed inventory is held', async () => {
  const h = fixture(),
    held = deferred<{
      vaultId: string;
      entries: { kind: 'file'; logicalPath: string; bytes: number }[];
    }>();
  h.inventory.mockReturnValueOnce(held.promise);
  const session = await h.owner.start();
  render(<NativeProductEntry session={session} />);
  const choose = screen.getByRole('button', { name: 'Choose local vault' });
  choose.focus();
  fireEvent.click(choose);
  await waitFor(() => expect(h.inventory).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
  const search = screen.getByRole('textbox', { name: 'Search documents' });
  search.focus();
  fireEvent.change(search, { target: { value: 'newer' } });
  await act(async () => {
    held.resolve({
      vaultId: 'vault',
      entries: [
        { kind: 'file' as const, logicalPath: 'note.md', bytes: source.length },
      ],
    });
  });
  await waitFor(() =>
    expect(session.application.snapshot().operation).toBeNull(),
  );
  expect(search).toHaveFocus();
  await act(async () => {
    for (let i = 0; i < 40; i++) await Promise.resolve();
  });
  expect(h.write).toHaveBeenLastCalledWith({
    action: 'remember',
    vaultId: 'vault',
    relativePath: 'note.md',
  });
  expect(h.open).not.toHaveBeenCalled();
  expect(session.application.snapshot().selectedSessionId).toBeNull();
});
it('mounts safe defaults after a lost initial read but never treats that rejection as close/install readiness', async () => {
  const h = fixture();
  h.read.mockRejectedValueOnce(Error('Unknown initial native operation'));
  vi.spyOn(desktopUpdates, 'check').mockResolvedValue({
    state: 'available',
    installedVersion: '0.1.2',
    availableVersion: '0.2.0',
    id: 'ticket',
  });
  const install = vi.spyOn(desktopUpdates, 'install');
  const session = await h.owner.start();
  render(<NativeProductEntry session={session} />);
  expect(document.documentElement.dataset.theme).toBe('dark');
  await session.application.checkForUpdates!();
  expect(session.application.snapshot().updates?.canInstall).toBe(false);
  expect(await session.application.installUpdate!(() => true)).toBe('editing');
  expect(install).not.toHaveBeenCalled();
  h.request();
  await waitFor(() =>
    expect(session.application.snapshot().closeRequestId).not.toBeNull(),
  );
  const detach = vi.fn(() => true);
  expect(await session.application.prepareClose(detach)).toBe('editing');
  expect(detach).not.toHaveBeenCalled();
  expect(h.closePorts.resolve).toHaveBeenCalledWith(
    expect.any(String),
    expect.any(String),
    'cancel',
  );
  expect(h.open).not.toHaveBeenCalled();
  expect(h.save).not.toHaveBeenCalled();
});

async function heldChoice({ empty = false, cancelled = false } = {}) {
  const h = fixture();
  const initial = defaultDesktopContext();
  initial.status = 'ready';
  initial.warning = null;
  initial.writable = true;
  initial.context.lastVaultHint = null;
  h.read.mockResolvedValue(initial);
  if (empty) h.inventory.mockResolvedValue({ vaultId: 'vault', entries: [] });
  const session = await h.owner.start(),
    held = deferred<void>();
  const originalChoose = session.application.chooseVault.bind(
    session.application,
  );
  if (cancelled) {
    await originalChoose();
    h.choose.mockResolvedValue(null);
  }
  vi.spyOn(session.application, 'chooseVault').mockImplementation(async () => {
    const result = await originalChoose();
    await held.promise;
    return result;
  });
  render(<NativeProductEntry session={session} />);
  if (cancelled)
    fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
  const trigger = screen.getByRole('button', { name: 'Choose local vault' });
  trigger.focus();
  fireEvent.click(trigger);
  await waitFor(() => expect(h.inventory).toHaveBeenCalledTimes(1));
  await waitFor(() =>
    expect(session.application.snapshot().operation).toBeNull(),
  );
  return {
    h,
    session,
    release: async () => {
      await act(async () => {
        held.resolve();
        await held.promise;
      });
    },
  };
}

it('does not reopen navigation after a newer Source owner is selected and focused while choose completion is held', async () => {
  const h = await heldChoice();
  const navigation = screen.getByRole('button', { name: 'Open navigation' });
  navigation.focus();
  fireEvent.click(navigation);
  const row = screen.getByRole('button', { name: 'Open note.md' });
  row.focus();
  fireEvent.click(row);
  const editor = await screen.findByRole('textbox', { name: 'MDX source' });
  await waitFor(() => expect(editor).toHaveFocus());
  const id = h.session.application.snapshot().selectedSessionId!;
  expect(
    screen.getByRole('button', { name: 'Open navigation' }),
  ).toHaveAttribute('aria-expanded', 'false');
  await h.release();
  expect(
    screen.getByRole('button', { name: 'Open navigation' }),
  ).toHaveAttribute('aria-expanded', 'false');
  expect(screen.getByRole('textbox', { name: 'MDX source' })).toBe(editor);
  expect(editor).toHaveFocus();
  expect(h.session.application.snapshot().selectedSessionId).toBe(id);
  expect(h.session.application.session(id).witness.source).toBe(source);
  expect(h.h.open).toHaveBeenCalledTimes(1);
  expect(h.h.save).not.toHaveBeenCalled();
});

it('does not override a newer explicit navigation close when the empty choice completion arrives', async () => {
  const h = await heldChoice({ empty: true });
  const open = screen.getByRole('button', { name: 'Open navigation' });
  open.focus();
  fireEvent.click(open);
  const close = screen.getByRole('button', { name: 'Close navigation' });
  close.focus();
  fireEvent.click(close);
  await h.release();
  expect(
    screen.getByRole('button', { name: 'Open navigation' }),
  ).toHaveAttribute('aria-expanded', 'false');
  expect(close).toHaveFocus();
  expect(h.session.application.snapshot().selectedSessionId).toBeNull();
  expect(h.h.open).not.toHaveBeenCalled();
  expect(h.h.save).not.toHaveBeenCalled();
});

it('still opens ordinary empty-vault navigation when no newer intent supersedes choose', async () => {
  const h = await heldChoice({ empty: true });
  await h.release();
  expect(
    screen.getByRole('button', { name: 'Close navigation' }),
  ).toHaveAttribute('aria-expanded', 'true');
  expect(h.session.application.snapshot().selectedSessionId).toBeNull();
  expect(h.h.open).not.toHaveBeenCalled();
});

it('keeps a keyboard navigation close newer than a held empty-vault choice', async () => {
  const h = await heldChoice({ empty: true });
  const trigger = screen.getByRole('button', { name: 'Open navigation' });
  trigger.focus();
  fireEvent.keyDown(trigger, { key: '\\', ctrlKey: true });
  expect(
    screen.getByRole('button', { name: 'Close navigation' }),
  ).toHaveAttribute('aria-expanded', 'true');
  fireEvent.keyDown(trigger, { key: '\\', ctrlKey: true });
  await h.release();
  expect(
    screen.getByRole('button', { name: 'Open navigation' }),
  ).toHaveAttribute('aria-expanded', 'false');
  expect(trigger).toHaveFocus();
  expect(h.session.application.snapshot().selectedSessionId).toBeNull();
  expect(h.h.open).not.toHaveBeenCalled();
  expect(h.h.save).not.toHaveBeenCalled();
});

it('keeps the previous empty-vault navigation state when a later chooser is cancelled', async () => {
  const h = await heldChoice({ empty: true, cancelled: true });
  await h.release();
  expect(
    screen.getByRole('button', { name: 'Close navigation' }),
  ).toHaveAttribute('aria-expanded', 'true');
  expect(h.session.application.snapshot().vaultLabel).toBe('/synthetic/Notes');
  expect(h.session.application.snapshot().selectedSessionId).toBeNull();
  expect(h.h.choose).toHaveBeenCalledTimes(2);
  expect(h.h.open).not.toHaveBeenCalled();
  expect(h.h.save).not.toHaveBeenCalled();
});

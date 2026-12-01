import { Pencil } from 'lucide-react';
import type { DocumentCommand } from './DocumentCommandPalette';
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react';
import { sameSourceWitness, type SourceWitness } from '../editor/sourceWitness';
import type { EditorCommands } from '../editor/SourceEditor';
import { isMdxSource } from '../sourceTypes';

export interface WorkspaceInteractionInput {
  /** Bootstrap/controller identity, not document content or a storage projection. */
  scope?: object;
  selected: string | null;
  selectedId?(): string | null;
  mode: 'source' | 'preview';
  canLeave(): boolean;
  documentPath(id: string): string | null;
  selectDocument(
    id: string,
    stillCurrent?: () => boolean,
    recordRecent?: boolean,
  ): void | Promise<void>;
  setMode(mode: 'source' | 'preview'): void;
  sourcePanel: RefObject<HTMLDivElement | null>;
  documentScroll: RefObject<HTMLDivElement | null>;
  commands: RefObject<EditorCommands>;
  /** Confirmed navigation or accepted new-document focus, never a stale request. */
  onOpened?: () => void;
  isCurrentSource(id: string, snapshot: string): boolean;
  sourceWitness?(id: string): SourceWitness | undefined;
  onError(reason: unknown): void;
}

/** Shared WebApp interaction: no platform storage or source/history copy. */
export function useWorkspaceInteraction(input: WorkspaceInteractionInput) {
  const latest = useRef(input);
  const navigationRequest = useRef(0);
  const [, setFocusRequest] = useState(0);
  const pendingFocus = useRef<{
    id: string;
    from: string | null;
    scope: object | undefined;
    request: number;
    initiator: Element | null;
    stillCurrent?: () => boolean;
    mode: 'source' | 'preview';
  } | null>(null);
  useLayoutEffect(() => {
    latest.current = input;
  });
  useLayoutEffect(
    () => () => {
      navigationRequest.current++;
      pendingFocus.current = null;
    },
    [input.scope],
  );
  const [visitHistory, setVisitHistory] = useState({
    entries: input.selected ? [input.selected] : [],
    cursor: input.selected ? 0 : -1,
  });
  const pendingLocation = useRef<{
    key: string;
    offset: number;
    source: string;
    witness?: SourceWitness;
    stillCurrent?: () => boolean;
  } | null>(null);
  // Child SourceEditor creates its keyed EditorView in a passive effect. Own
  // focus at that mount boundary instead of racing it with a single frame.
  useEffect(() => {
    const target = pendingFocus.current;
    if (!target) return;
    if (
      target.scope === input.scope &&
      target.request === navigationRequest.current &&
      input.selected === target.from &&
      input.selected !== target.id
    )
      return;
    pendingFocus.current = null;
    if (
      target.scope !== input.scope ||
      target.request !== navigationRequest.current ||
      input.selected !== target.id ||
      target.stillCurrent?.() === false ||
      input.mode !== target.mode
    )
      return;
    const active = document.activeElement;
    if (active && active !== document.body && active !== target.initiator)
      return;
    const source =
      input.sourcePanel.current?.querySelector<HTMLElement>('.cm-content');
    const rendered = input.documentScroll.current?.querySelector<HTMLElement>(
      '.rendered-editor .ProseMirror',
    );
    const editor = (
      target.mode === 'source' ? [source, rendered] : [rendered, source]
    ).find((element) => element && !element.closest('[hidden]'));
    const destination =
      editor ?? input.documentScroll.current?.closest<HTMLElement>('main');
    destination?.focus();
    if (destination && document.activeElement === destination)
      latest.current.onOpened?.();
  });
  function requestDocumentFocus(
    id: string,
    initiator: Element | null,
    mode: 'source' | 'preview',
    stillCurrent?: () => boolean,
    request = ++navigationRequest.current,
  ) {
    pendingLocation.current = null;
    pendingFocus.current = {
      id,
      from: latest.current.selected,
      scope: latest.current.scope,
      request,
      initiator,
      stillCurrent,
      mode,
    };
    setFocusRequest((value) => value + 1);
  }
  function focusCreatedDocument(
    id: string,
    initiator: Element | null = document.activeElement,
  ) {
    requestDocumentFocus(id, initiator, 'source');
  }
  useEffect(() => {
    const target = pendingLocation.current;
    if (target && input.selected === target.key && input.mode === 'source') {
      pendingLocation.current = null;
      if (
        target.stillCurrent?.() !== false &&
        latest.current.isCurrentSource(target.key, target.source)
      )
        latest.current.commands.current?.revealSource(
          target.offset,
          target.source,
          target.witness,
        );
    }
  }, [input.selected, input.mode]);
  function switchMode(next: 'source' | 'preview') {
    const current = latest.current;
    const path = current.selected
      ? current.documentPath(current.selected)
      : null;
    if (
      (next !== 'source' && (!path || !isMdxSource(path))) ||
      !current.canLeave()
    )
      return;
    const initiator = document.activeElement;
    pendingLocation.current = null;
    const request = ++navigationRequest.current;
    current.setMode(next);
    if (next === 'source')
      requestAnimationFrame(() => {
        if (
          latest.current.scope !== current.scope ||
          latest.current.selected !== current.selected ||
          navigationRequest.current !== request
        )
          return;
        const active = document.activeElement;
        if (active && active !== document.body && active !== initiator) return;
        latest.current.sourcePanel.current
          ?.querySelector<HTMLElement>('.cm-content')
          ?.focus();
      });
  }
  async function openDocument(
    id: string,
    desiredMode?: 'source' | 'preview',
    stillCurrent?: () => boolean,
    recordRecent?: boolean,
  ) {
    const current = latest.current;
    const path = current.documentPath(id);
    if (!path || !current.canLeave() || stillCurrent?.() === false) return;
    const initiator = document.activeElement;
    pendingLocation.current = null;
    const request = ++navigationRequest.current;
    const selecting = current.selectDocument(id, stillCurrent, recordRecent);
    const asynchronous = selecting !== undefined;
    if (selecting) await selecting;
    if (
      latest.current.scope !== current.scope ||
      stillCurrent?.() === false ||
      navigationRequest.current !== request
    )
      return;
    const selectedId = asynchronous
      ? (latest.current.selectedId?.() ?? latest.current.selected)
      : id;
    if (
      asynchronous &&
      (!selectedId || latest.current.documentPath(selectedId) !== path)
    )
      return;
    const opened = selectedId ?? id;
    if (!isMdxSource(path)) latest.current.setMode('source');
    setVisitHistory((history) => {
      if (history.entries[history.cursor] === opened) return history;
      const entries = [
        ...history.entries.slice(0, history.cursor + 1),
        opened,
      ].slice(-40);
      return { entries, cursor: entries.length - 1 };
    });
    const active = document.activeElement;
    if (
      !active ||
      active === document.body ||
      active === initiator ||
      latest.current.documentScroll.current?.contains(active)
    ) {
      // When focus needs to move, its mount effect also closes navigation.
      // Closing here too can dismiss the panel again after it has been reopened.
      if (
        !active ||
        active === document.body ||
        active === initiator ||
        latest.current.selected !== opened
      )
        requestDocumentFocus(
          opened,
          active ?? initiator,
          isMdxSource(path) ? (desiredMode ?? latest.current.mode) : 'source',
          stillCurrent,
          request,
        );
      else latest.current.onOpened?.();
    }
    latest.current.documentScroll.current?.scrollTo?.({
      top: 0,
      behavior: 'instant',
    });
  }
  function reserveDocumentOpen(
    desiredMode: 'source' | 'preview',
    options?: { recordRecent: boolean; stillCurrent: () => boolean },
  ) {
    const current = latest.current;
    const request = ++navigationRequest.current;
    const initiator = document.activeElement;
    const initialWitness = current.selected
      ? current.sourceWitness?.(current.selected)
      : undefined;
    const focusCurrent = () =>
      !document.activeElement ||
      document.activeElement === document.body ||
      document.activeElement === initiator;
    pendingFocus.current = null;
    pendingLocation.current = null;
    return async (path: string) => {
      if (
        latest.current.scope !== current.scope ||
        navigationRequest.current !== request ||
        latest.current.selected !== current.selected ||
        (latest.current.selectedId?.() ?? latest.current.selected) !==
          current.selected ||
        latest.current.mode !== current.mode ||
        !focusCurrent() ||
        !latest.current.canLeave() ||
        latest.current.commands.current?.canAdoptExternal?.() === false
      )
        return;
      const stillCurrent = options
        ? () => {
            const position = navigationRequest.current;
            if (
              (position !== request && position !== request + 1) ||
              latest.current.scope !== current.scope ||
              !focusCurrent() ||
              !options.stillCurrent()
            )
              return false;
            if (!initialWitness) return true;
            const live = latest.current.sourceWitness?.(
              initialWitness.sessionId,
            );
            return !!live && sameSourceWitness(live, initialWitness);
          }
        : undefined;
      await openDocument(
        path,
        desiredMode,
        stillCurrent,
        options?.recordRecent ?? false,
      );
    };
  }

  async function showSource(
    id: string,
    offset: number,
    source: string,
    stillCurrent?: () => boolean,
  ) {
    const current = latest.current;
    const path = current.documentPath(id);
    if (
      stillCurrent?.() === false ||
      !path ||
      !current.canLeave() ||
      !current.isCurrentSource(id, source)
    )
      return;
    const witness = current.sourceWitness?.(id);
    if (witness && witness.source !== source) return;
    const request = ++navigationRequest.current;
    if (current.selected !== id) await current.selectDocument(id);
    if (
      stillCurrent?.() === false ||
      latest.current.scope !== current.scope ||
      navigationRequest.current !== request
    )
      return;
    const selected = latest.current.selectedId?.() ?? id;
    if (
      !selected ||
      latest.current.documentPath(selected) !== path ||
      !latest.current.isCurrentSource(selected, source)
    )
      return;
    const target = { key: selected, offset, source, stillCurrent, witness };
    pendingLocation.current = target;
    latest.current.setMode('source');
    requestAnimationFrame(() => {
      if (
        stillCurrent?.() === false ||
        pendingLocation.current !== target ||
        navigationRequest.current !== request ||
        latest.current.scope !== current.scope ||
        (latest.current.selectedId?.() ?? latest.current.selected) !==
          selected ||
        !latest.current.isCurrentSource(selected, source)
      )
        return;
      pendingLocation.current = null;
      latest.current.commands.current?.revealSource(offset, source, witness);
    });
  }
  function moveHistory(offset: number) {
    const current = latest.current;
    if (!current.canLeave()) return;
    let cursor = visitHistory.cursor + offset;
    while (cursor >= 0 && cursor < visitHistory.entries.length) {
      const id = visitHistory.entries[cursor]!;
      const path = current.documentPath(id);
      if (path) {
        const request = ++navigationRequest.current;
        void Promise.resolve()
          .then(() => current.selectDocument(id))
          .then(() => {
            if (
              latest.current.scope !== current.scope ||
              navigationRequest.current !== request
            )
              return;
            const selected = latest.current.selectedId?.();
            if (
              selected !== undefined &&
              (!selected || latest.current.documentPath(selected) !== path)
            )
              return;
            if (!isMdxSource(path)) latest.current.setMode('source');
            setVisitHistory((old) => ({ ...old, cursor }));
            latest.current.documentScroll.current?.scrollTo?.({
              top: 0,
              behavior: 'instant',
            });
          })
          .catch((reason: unknown) => latest.current.onError(reason));
        return;
      }
      cursor += offset;
    }
  }
  function runCommand(
    result: { id: string },
    close: () => void,
    action: (id: string) => void,
  ) {
    close();
    if (result.id.startsWith('action:format:')) {
      const current = latest.current;
      const owner = current.commands.current;
      requestAnimationFrame(() => {
        if (
          latest.current.scope !== current.scope ||
          latest.current.selected !== current.selected ||
          latest.current.commands.current !== owner ||
          !latest.current.canLeave()
        )
          return;
        owner?.formatRendered?.(result.id.slice('action:format:'.length));
      });
    } else if (result.id.startsWith('document:')) {
      void openDocument(result.id.slice('document:'.length)).catch(
        (reason: unknown) => latest.current.onError(reason),
      );
    } else if (
      result.id === 'action:source' ||
      result.id === 'action:preview'
    ) {
      switchMode(result.id === 'action:source' ? 'source' : 'preview');
    } else action(result.id.slice('action:'.length));
  }
  return {
    canLeaveDraft: () => latest.current.canLeave(),
    focusCreatedDocument,
    requestDocumentFocus,
    shouldRestoreDialogFocus: () => {
      const target = pendingFocus.current;
      return (
        !target ||
        target.scope !== latest.current.scope ||
        target.request !== navigationRequest.current
      );
    },
    switchMode,
    openDocument,
    reserveDocumentOpen,
    showSource,
    moveHistory,
    visitHistory,
    setVisitHistory,
    pendingLocation,
    runCommand,
  };
}

export function filterDocumentCommands<
  T extends { name: string; description: string },
>(commands: readonly T[], query: string): T[] {
  const needle = query.trim().toLocaleLowerCase();
  return commands.filter(
    (command) =>
      !needle ||
      (command.name + ' ' + command.description)
        .toLocaleLowerCase()
        .includes(needle),
  );
}
export function documentFormattingCommands(
  selectedIsNote: boolean,
  mode: 'source' | 'preview',
): DocumentCommand[] {
  return selectedIsNote && mode === 'preview'
    ? [
        ['Insert link', 'link'],
        ['Insert table', 'table'],
        ['Add table row', 'row'],
        ['Insert equation', 'math'],
        ['Bullet list', 'bullet'],
        ['Ordered list', 'ordered'],
        ['Task list', 'task'],
        ['Blockquote', 'quote'],
      ].map(([name, action]) => ({
        id: 'action:format:' + action,
        name: name!,
        description: 'Format the selected Markdown',
        icon: Pencil,
      }))
    : [];
}

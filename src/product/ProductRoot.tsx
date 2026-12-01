import type {
  ProductPreferences,
  ProductPreferenceServices,
} from './productPreferences';
import { ConflictReviewDialog } from './ConflictReviewDialog';
import { VaultConnections } from './VaultConnections';
import { VaultContentCoverage } from './VaultContentCoverage';
import { DocumentNavigationRow } from '../workspace/DocumentNavigationRow';
import type {
  VaultSearchHit,
  VaultBacklinkHit,
} from '../application/vaultContent';
import { VaultDocumentTree } from './VaultDocumentTree';
import { ProductDocumentDetails } from './ProductDocumentDetails';
import { useNoteAttachments } from './useNoteAttachments';
import { AttachmentGallery } from '../web/AttachmentGallery';
import { referencedPreviewAssets } from '../web/previewAssets';
import { MoveDocumentDialog } from './MoveDocumentDialog';
import { PendingFileMoves } from './PendingFileMoves';
import type { MoveWitness } from '../documents/vaultMove';
import { PendingConflictCopies } from './PendingConflictCopies';
import { RecoveryCopyDialog } from './RecoveryCopyDialog';
import { ProductUpdates } from './ProductUpdates';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type ReactNode,
  type SetStateAction,
} from 'react';
import {
  BookOpen,
  ChevronDown,
  ChevronRight,
  Download,
  FilePlus2,
  FileText,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Network,
  RefreshCw,
  Search,
  Settings2,
  Upload,
  X,
} from 'lucide-react';
import type { ProductApplication } from './productApplication';
import { useProductApplication } from './useProductApplication';
import {
  useWorkspaceInteraction,
  documentFormattingCommands,
  filterDocumentCommands,
} from './useWorkspaceInteraction';
import {
  WorkspaceNavigation,
  type WorkspaceNavigationHandle,
} from './WorkspaceNavigation';
import { DocumentHeader } from './DocumentHeader';
import {
  DocumentCommandPalette,
  type DocumentCommand,
} from './DocumentCommandPalette';
import { AppearanceSettings, CorePluginSettings } from './CorePluginSettings';
import { ProductDialog } from '../ui/ProductDialog';
import { useNotifications } from '../ui/useNotifications';
import { DocumentSurface } from '../workspace/DocumentSurface';
import { useDocumentSession } from '../workspace/useDocumentSession';
import type { EditorCommands } from '../editor/SourceEditor';
import {
  prepareExternalSourceHistory,
  type EditorHistory,
} from '../editor/sourceHistory';
import { sameSourceWitness, type SourceBatch } from '../editor/sourceWitness';
import {
  DocumentRuntime,
  type DocumentRuntimeProps,
} from '../preview/DocumentRuntime';
import type { RenderedRuntimeProps } from '../editor/rendered/RenderedRuntime';
import {
  buildLinkCatalog,
  parseSourceWikilinks,
  resolveWithCatalog,
} from '../links';
import { corePluginEnabled } from '../plugins/coreRegistry';
import { isMdxSource } from '../sourceTypes';
import '../web/web.css';
import '@fontsource-variable/dm-sans';
import '@fontsource-variable/dm-sans/wght-italic.css';

export type { ProductPreferences } from './productPreferences';
export interface ProductServices extends ProductPreferenceServices {
  documentRenderer?: ComponentType<DocumentRuntimeProps>;
  inlineRenderer?: ComponentType<RenderedRuntimeProps>;
}
const emptyServices: ProductServices = {};
type UpdateEditorOwner = {
  application: ProductApplication;
  id: string | null;
  mount: number;
  editor: EditorCommands | null;
};
function updateExcludesInput(phase: string | undefined) {
  return (
    phase === 'preparing' ||
    phase === 'installing' ||
    phase === 'installed' ||
    phase === 'unconfirmed'
  );
}

function SidebarSection({
  title,
  collapsed,
  toggle,
  actions,
}: {
  title: string;
  collapsed: boolean;
  toggle(): void;
  actions?: ReactNode;
}) {
  return (
    <div
      className="pn-section-rule pn-documents-rule"
      role="group"
      aria-label={title + ' section'}
    >
      <span className="pn-section-leader" aria-hidden="true" />
      <button
        type="button"
        className="pn-section-title-button"
        aria-label={'Toggle ' + title}
        aria-expanded={!collapsed}
        onClick={toggle}
      >
        <span className="pn-section-icon-slot" aria-hidden="true">
          {collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
        </span>
        <span>{title}</span>
      </button>
      <span className="pn-section-tail" aria-hidden="true" />
      {actions && (
        <div
          className="pn-section-actions native-sidebar-actions"
          role="group"
          aria-label="Document actions"
        >
          {actions}
        </div>
      )}
    </div>
  );
}

/** Product interaction owns no canonical source, native grants or storage fallback. */
export function ProductRoot({
  application,
  services = emptyServices,
}: {
  application: ProductApplication;
  services?: ProductServices;
}) {
  const snapshot = useProductApplication(application);
  const id = snapshot.selectedSessionId;
  const document = useDocumentSession(application.documents, id);
  const subscribeRecovery = useCallback(
    (changed: () => void) => application.subscribe(changed),
    [application],
  );
  const readRecovery = useCallback(
    () => id !== null && (application.recoveryAcknowledged?.(id) ?? false),
    [application, id],
  );
  const recoveryConfirmed = useSyncExternalStore(
    subscribeRecovery,
    readRecovery,
    readRecovery,
  );
  const metadata = id ? application.loadedDocument(id) : null;
  const [recentsCollapsed, setRecentsCollapsed] = useState(false);
  const [recentExpandedScope, setRecentExpandedScope] = useState<string | null>(
    null,
  );
  const recentShowAll =
    recentExpandedScope !== null && recentExpandedScope === snapshot.vaultScope;
  const [documentsCollapsed, setDocumentsCollapsed] = useState(false);
  const moveReady =
    document?.phase === 'open' &&
    document.autosave.status === 'saved' &&
    document.autosave.durable;
  const [preferences, setPreferences] = useState<ProductPreferences>(
    () => services.initialPreferences ?? { mode: 'source', theme: 'dark' },
  );
  const [leftOpen, setLeftOpen] = useState(false);
  const navigationIntent = useRef(0);
  const changeLeftOpen = useCallback((next: SetStateAction<boolean>) => {
    navigationIntent.current++;
    setLeftOpen(next);
  }, []);
  const [rightOpen, setRightOpen] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [moveOwner, setMoveOwner] = useState<{
    application: ProductApplication;
    scope: string | null | undefined;
    expected: MoveWitness;
  } | null>(null);
  const activeMove =
    moveOwner &&
    moveOwner.application === application &&
    moveOwner.scope === snapshot.vaultScope &&
    moveOwner.expected.sessionId === id &&
    moveReady &&
    !snapshot.closing &&
    !snapshot.closeUncertain &&
    !snapshot.operation &&
    !updateExcludesInput(snapshot.updates?.phase) &&
    document &&
    !document.unapplied &&
    !document.retainedFailures.length &&
    moveOwner.expected.logicalPath === document.logicalPath &&
    moveOwner.expected.diskRevision === document.autosave.diskRevision &&
    sameSourceWitness(moveOwner.expected, document.witness)
      ? moveOwner
      : null;
  if (moveOwner && !activeMove) setMoveOwner(null);
  const [sidebarView, setSidebarView] = useState<'documents' | 'connections'>(
    'documents',
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [folderOpen, setFolderOpen] = useState(false);
  const [folderPath, setFolderPath] = useState('Untitled');
  const [folderBusy, setFolderBusy] = useState(false);
  const folderRequest = useRef(0);
  const folderOwner = useRef<{
    application: ProductApplication;
    id: string | null;
    mount: number;
    mode: 'source' | 'preview';
    vaultLabel: string | null;
  } | null>(null);
  const [recoveryOpen, setRecoveryOpen] = useState(false);
  const [reviewOwner, setReviewOwner] = useState<{
    application: ProductApplication;
    id: string;
    vaultLabel: string | null;
  } | null>(null);
  const reviewOpen =
    !!reviewOwner &&
    reviewOwner.application === application &&
    reviewOwner.id === id &&
    reviewOwner.vaultLabel === snapshot.vaultLabel &&
    !!document;
  if (reviewOwner && !reviewOpen) setReviewOwner(null);
  const creationRequest = useRef(0);
  const [filename, setFilename] = useState('Untitled.md');
  const [query, setQuery] = useState('');
  const contentIntent = useRef(0);
  const [commandOpen, setCommandOpen] = useState(false);
  const [commandQuery, setCommandQuery] = useState('');
  const [commandIndex, setCommandIndex] = useState(0);
  const commands = useRef<EditorCommands>(null);
  const [editorMount, setEditorMount] = useState(0);
  const updateFlight = useRef<UpdateEditorOwner | null>(null);
  const updateDetached = useRef<UpdateEditorOwner | null>(null);
  const closeRequests = useRef(new WeakMap<ProductApplication, string>());
  const [closeSettlement, setCloseSettlement] = useState(0);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const closeFlight = useRef<{
    application: ProductApplication;
    request: string;
  } | null>(null);
  const histories = useRef<EditorHistory>(new Map());
  const retainedAttempts = useRef(new Map<string, SourceBatch>());
  const sourcePanel = useRef<HTMLDivElement>(null);
  const documentScroll = useRef<HTMLDivElement>(null);
  const navigation = useRef<WorkspaceNavigationHandle | null>(null);
  const { notify, dismiss } = useNotifications();
  const selectedIsNote = !!metadata && isMdxSource(metadata.logicalPath);
  const mode = selectedIsNote ? preferences.mode : 'source';
  const latest = useRef({ application, id, editorMount, mode });
  useLayoutEffect(() => {
    latest.current = { application, id, editorMount, mode };
  });
  const source = document?.witness.source ?? '';
  const sourcePath = document?.logicalPath;
  const [attachmentRefresh, setAttachmentRefresh] = useState<{
    application: ProductApplication;
    sessionId: string;
    scope: string | null | undefined;
    sequence: number;
  }>();
  const attachments = useNoteAttachments(
    application,
    id,
    snapshot.vaultScope,
    source,
    selectedIsNote ? sourcePath : undefined,
    attachmentRefresh?.application === application &&
      attachmentRefresh.sessionId === id &&
      attachmentRefresh.scope === snapshot.vaultScope
      ? attachmentRefresh.sequence
      : 0,
  );
  const attachmentImages = useMemo(
    () =>
      sourcePath
        ? referencedPreviewAssets(source, sourcePath, attachments.assets)
        : [],
    [source, sourcePath, attachments.assets],
  );
  const [addingAttachments, setAddingAttachments] = useState(false);
  const linkAnalysis = useMemo(() => {
    if (!sourcePath || !isMdxSource(sourcePath))
      return { spans: [], limited: false };
    try {
      return {
        spans: parseSourceWikilinks(source, sourcePath, true),
        limited: false,
      };
    } catch {
      // Unparseable or over-budget source stays editable with no link targets.
      return { spans: [], limited: true };
    }
  }, [source, sourcePath]);
  const linkSpans = linkAnalysis.spans;
  const linkCatalog = useMemo(
    () =>
      buildLinkCatalog(
        snapshot.entries.flatMap((entry) => {
          if (entry.kind !== 'file' || !isMdxSource(entry.logicalPath))
            return [];
          const path = entry.logicalPath;
          const slash = path.lastIndexOf('/');
          return [
            {
              id: path,
              title: path.slice(slash + 1, path.lastIndexOf('.')),
              folder: slash < 0 ? '' : path.slice(0, slash),
              trashed: false,
              source: '',
            },
          ];
        }),
      ),
    [snapshot.entries],
  );
  const wikilinks = useMemo(
    () =>
      snapshot.inventoryStale ? [] : resolveWithCatalog(linkSpans, linkCatalog),
    [snapshot.inventoryStale, linkSpans, linkCatalog],
  );
  const reactEnabled = corePluginEnabled(preferences.corePlugins, 'react');
  const updateInputExcluded = updateExcludesInput(snapshot.updates?.phase);

  useEffect(() => {
    const owner = folderOwner.current;
    if (
      folderOpen &&
      owner &&
      (owner.application !== application ||
        owner.id !== id ||
        owner.mount !== editorMount)
    ) {
      folderRequest.current++;
      setFolderOpen(false);
    }
  }, [application, id, editorMount, folderOpen]);
  const report = useCallback(
    (reason: unknown) => {
      notify({
        id: 'product-operation',
        tone: 'error',
        message: 'The operation could not finish.',
        detail: reason instanceof Error ? reason.message : String(reason),
        persistent: true,
      });
    },
    [notify],
  );
  const run = useCallback(
    (action: () => void | Promise<void>) => {
      try {
        void Promise.resolve(action()).catch(report);
      } catch (reason) {
        report(reason);
      }
    },
    [report],
  );
  useEffect(() => {
    const currentSurface = () =>
      latest.current.application === application &&
      application.snapshot().selectedSessionId === latest.current.id;
    const stop = application.observeExternal?.(
      (sessionId) => {
        if (!currentSurface()) return false;
        return (
          latest.current.id !== sessionId ||
          commands.current?.canAdoptExternal?.() === true
        );
      },
      (before, source) => {
        if (!currentSurface()) return null;
        return latest.current.id === before.sessionId
          ? () => {}
          : prepareExternalSourceHistory(histories.current, before, source);
      },
    );
    if (!application.reconcileExternal) return () => stop?.();
    const focus = () => run(() => application.reconcileExternal?.());
    window.addEventListener('focus', focus);
    return () => {
      window.removeEventListener('focus', focus);
      stop?.();
    };
  }, [application, run]);
  function changePreferences(next: ProductPreferences) {
    if (!mounted.current || latest.current.application !== application) return;
    setPreferences(next);
    if (services.writePreferences) run(() => services.writePreferences!(next));
  }
  function canLeave() {
    const app = latest.current.application;
    const state = app.snapshot();
    if (updateExcludesInput(state.updates?.phase)) {
      notify({
        id: 'product-update',
        message:
          'Document editing is unavailable while the application update is pending.',
      });
      return false;
    }
    const current = state.selectedSessionId
      ? app.documents.state(state.selectedSessionId)
      : null;
    if (
      state.operation ||
      state.closing ||
      current?.unapplied ||
      current?.retainedFailures.length
    ) {
      notify({
        id: 'product-pending',
        message:
          'Finish the current edit or save its recovery text before changing notes or replacing this workspace.',
      });
      return false;
    }
    return true;
  }
  function installUpdate() {
    const app = latest.current.application;
    if (
      app !== application ||
      !app.installUpdate ||
      updateFlight.current?.application === app ||
      !app.snapshot().updates?.canInstall
    )
      return;
    const owner: UpdateEditorOwner = {
      application: app,
      id: app.snapshot().selectedSessionId,
      mount: latest.current.editorMount,
      editor: commands.current,
    };
    const sameScope = () =>
      mounted.current &&
      latest.current.application === app &&
      latest.current.id === owner.id &&
      latest.current.editorMount === owner.mount &&
      app.snapshot().selectedSessionId === owner.id;
    updateFlight.current = owner;
    let detached = false;
    void (async () => {
      try {
        const outcome = await app.installUpdate!(() => {
          const phase = app.snapshot().updates?.phase;
          if (!sameScope() || (phase !== 'preparing' && phase !== 'installing'))
            return false;
          if (
            detached &&
            updateDetached.current === owner &&
            commands.current === null
          )
            return true;
          if (commands.current !== owner.editor) return false;
          if (owner.id === null) return commands.current === null;
          if (!owner.editor?.detachIfClean?.()) return false;
          detached = true;
          updateDetached.current = owner;
          return true;
        });
        // Restore the same history for settled outcomes. Installed/unconfirmed
        // remain read-only through the controlled update phase and its held lease.
        const phase = app.snapshot().updates?.phase;
        const displayReady =
          outcome === 'editing'
            ? !updateExcludesInput(phase)
            : phase === outcome;
        if (
          displayReady &&
          detached &&
          sameScope() &&
          commands.current === null &&
          updateDetached.current === owner
        ) {
          updateDetached.current = null;
          setEditorMount((value) => value + 1);
        }
      } catch (reason) {
        // A rejected completion cannot authorize restoring the editor display.
        if (sameScope()) report(reason);
      } finally {
        if (updateFlight.current === owner) updateFlight.current = null;
      }
    })();
  }
  useEffect(() => {
    const request = snapshot.closeRequestId;
    if (
      !request ||
      snapshot.closeUncertain ||
      closeRequests.current.get(application) === request
    )
      return;
    // Native nonces do not repeat. Keep only the last request per live application,
    // and one flight, including React StrictMode's repeated effect setup.
    if (closeFlight.current?.application === application) return;
    closeRequests.current.set(application, request);
    const flight = { application, request };
    closeFlight.current = flight;
    const selected = snapshot.selectedSessionId;
    const mount = editorMount;
    let detached = false;
    const stillOwnsEditor = () =>
      mounted.current &&
      latest.current.application === application &&
      latest.current.id === selected &&
      latest.current.editorMount === mount &&
      application.snapshot().selectedSessionId === selected;
    // Admit after React's synchronous effect replay/cleanup has settled. This is
    // lifecycle sequencing, not a substitute for the editor's own clean barrier.
    void Promise.resolve()
      .then(async () => {
        const recoveryReady =
          stillOwnsEditor() &&
          ((await commands.current?.keepPreviewRecoveryForClose?.()) ?? true);
        return application.prepareClose(() => {
          if (!recoveryReady || !stillOwnsEditor()) return false;
          if (selected === null) return commands.current === null;
          const installedOwner = updateDetached.current;
          if (
            installedOwner?.application === application &&
            installedOwner.id === selected &&
            installedOwner.mount === mount &&
            (application.snapshot().updates?.phase === 'installed' ||
              application.snapshot().updates?.phase === 'unconfirmed') &&
            commands.current === null
          ) {
            updateDetached.current = null;
            detached = true;
            return true;
          }
          const detach = commands.current?.detachIfClean;
          if (!detach || !detach()) return false;
          detached = true;
          return true;
        });
      })
      .then((outcome) => {
        // The model alone decides cancellation/durability. Only a proved return to
        // editing may remount exact owning sessions after actual clean detachment.
        if (outcome === 'editing' && detached && stillOwnsEditor())
          setEditorMount((value) => value + 1);
      })
      .catch((reason) => {
        // A rejected/uncertain completion never authorizes reopening input.
        if (stillOwnsEditor()) report(reason);
      })
      .finally(() => {
        if (closeFlight.current === flight) {
          closeFlight.current = null;
          if (mounted.current && latest.current.application === application)
            setCloseSettlement((value) => value + 1);
        }
      });
  }, [
    application,
    snapshot.closeRequestId,
    snapshot.closeUncertain,
    snapshot.selectedSessionId,
    closeSettlement,
    editorMount,
    report,
  ]);
  const interaction = useWorkspaceInteraction({
    scope: application,
    selected: id,
    selectedId: () => application.snapshot().selectedSessionId,
    mode,
    canLeave,
    documentPath: (key) => {
      const current = application.snapshot();
      return (
        current.loadedDocuments.find((entry) => entry.sessionId === key)
          ?.logicalPath ??
        current.entries.find(
          (entry) => entry.kind === 'file' && entry.logicalPath === key,
        )?.logicalPath ??
        null
      );
    },
    selectDocument: (key, stillCurrent, recordRecent) => {
      if (stillCurrent?.() === false) return;
      if (
        application
          .snapshot()
          .loadedDocuments.some((entry) => entry.sessionId === key)
      )
        application.select(key);
      else
        return recordRecent === false
          ? application.open(key, stillCurrent, false)
          : application.open(key, stillCurrent);
    },
    setMode: (next) => changePreferences({ ...preferences, mode: next }),
    sourcePanel,
    documentScroll,
    commands,
    onOpened: () => setLeftOpen(false),
    sourceWitness: (key) => {
      const sessionId = application
        .snapshot()
        .loadedDocuments.find(
          (item) => item.sessionId === key || item.logicalPath === key,
        )?.sessionId;
      return sessionId ? application.session(sessionId).witness : undefined;
    },
    isCurrentSource: (key, text) => {
      const sessionId = application
        .snapshot()
        .loadedDocuments.find(
          (entry) => entry.sessionId === key || entry.logicalPath === key,
        )?.sessionId;
      return (
        !!sessionId && application.session(sessionId).witness.source === text
      );
    },
    onError: report,
  });
  useEffect(() => {
    window.document.documentElement.dataset.theme = preferences.theme;
  }, [preferences.theme]);
  useEffect(() => {
    if (snapshot.error)
      notify({
        id: 'product-workspace',
        tone: 'error',
        message: 'Workspace needs attention',
        detail: snapshot.error,
        persistent: true,
      });
    else dismiss('product-workspace');
  }, [snapshot.error, notify, dismiss]);
  useEffect(() => {
    if (document?.autosave.error)
      notify({
        id: 'product-save',
        tone: 'error',
        message: 'Your changes are not saved.',
        detail: String(document.autosave.error),
        persistent: true,
        actions: [
          {
            label: 'Retry save',
            run: () => {
              if (id) run(() => application.retrySave(id));
            },
          },
        ],
      });
    else dismiss('product-save');
  }, [document?.autosave.error, application, id, notify, dismiss, run]);
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat) return;
      // Recovery's modal controls own keyboard input, including native undo.
      // Do not dispatch background document commands or open another overlay.
      if ((recoveryOpen && snapshot.recovery) || folderOpen || reviewOpen)
        return;
      if (
        (event.ctrlKey || event.metaKey) &&
        event.key.toLowerCase() === 'k' &&
        !event.shiftKey
      ) {
        event.preventDefault();
        if (!canLeave()) return;
        setCommandQuery('');
        setCommandIndex(0);
        setCommandOpen((open) => !open);
      } else if (
        (event.ctrlKey || event.metaKey) &&
        event.key === '\\' &&
        !event.altKey &&
        !event.shiftKey &&
        !event.getModifierState('AltGraph') &&
        !settingsOpen &&
        !commandOpen &&
        !createOpen &&
        !(
          event.target instanceof Element &&
          event.target.closest('dialog,[role="dialog"]')
        )
      ) {
        event.preventDefault();
        navigation.current?.closePeek();
        changeLeftOpen((open) => !open);
        if (window.innerWidth <= 720) setRightOpen(false);
      } else if (
        (event.ctrlKey || event.metaKey) &&
        event.key.toLowerCase() === 'e' &&
        !settingsOpen &&
        !commandOpen
      ) {
        event.preventDefault();
        interaction.switchMode(
          mode === 'source' && selectedIsNote ? 'preview' : 'source',
        );
      } else if (
        event.isTrusted &&
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        event.key.toLowerCase() === 'z' &&
        !settingsOpen &&
        !commandOpen &&
        !createOpen &&
        !folderOpen
      ) {
        // Editor surfaces and forms own their own input history. Chrome focus
        // uses the same canonical editor commands, never the browser's last
        // contenteditable undo stack or a second document/history registry.
        const target = event.target;
        if (
          !(target instanceof HTMLElement) ||
          target.closest(
            'input,textarea,select,[contenteditable="true"],.cm-editor,.ProseMirror,[role="dialog"]',
          )
        )
          return;
        const app = latest.current.application;
        const state = app.snapshot();
        const editor = commands.current;
        if (
          app !== application ||
          !id ||
          state.selectedSessionId !== id ||
          state.operation ||
          state.closing ||
          state.closeUncertain ||
          !editor
        )
          return;
        event.preventDefault();
        if (!canLeave()) return;
        run(() => (event.shiftKey ? editor.redo() : editor.undo()));
      }
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  });
  const entries = useMemo(() => {
    const merged = [...snapshot.entries];
    const present = new Set(
      merged
        .filter((entry) => entry.kind === 'file')
        .map((entry) => entry.logicalPath),
    );
    for (const loaded of snapshot.loadedDocuments) {
      if (present.has(loaded.logicalPath)) continue;
      present.add(loaded.logicalPath);
      merged.push({
        kind: 'file',
        logicalPath: loaded.logicalPath,
        loadedSessionId: loaded.sessionId,
        bytes: 0,
      });
    }
    return merged;
  }, [snapshot.entries, snapshot.loadedDocuments]);
  const openEntry = (key: string) => run(() => interaction.openDocument(key));
  const recentEntries = (snapshot.recentPaths ?? []).flatMap((path) => {
    const entry = entries.find(
      (item) => item.kind === 'file' && item.logicalPath === path,
    );
    return entry ? [entry] : [];
  });
  const visibleRecentCount = 7;
  const visibleRecents = recentShowAll
    ? recentEntries
    : recentEntries.slice(0, visibleRecentCount);
  const supportsContent =
    !!application.scanContent &&
    !!application.currentContentHit &&
    !!application.verifyContentHit &&
    !!application.locateContentLink;
  const contentQuery =
    leftOpen && sidebarView === 'documents'
      ? query.trim().toLocaleLowerCase()
      : '';
  const contentTarget =
    leftOpen && sidebarView === 'connections' && selectedIsNote
      ? (sourcePath ?? null)
      : null;
  const content =
    !snapshot.inventoryStale &&
    snapshot.content?.query === contentQuery &&
    snapshot.content.targetPath === contentTarget
      ? snapshot.content
      : undefined;
  useEffect(() => {
    if (!supportsContent) return;
    if (!contentQuery && !contentTarget) {
      run(() => application.scanContent!('', null));
      return;
    }
    const timer = setTimeout(
      () => run(() => application.scanContent!(contentQuery, contentTarget)),
      contentQuery ? 180 : 0,
    );
    return () => clearTimeout(timer);
  }, [
    application,
    supportsContent,
    contentQuery,
    contentTarget,
    snapshot.vaultScope,
    run,
  ]);
  useEffect(
    () => () => {
      if (supportsContent)
        void application.scanContent?.('', null).catch(() => {});
    },
    [application, supportsContent],
  );
  function refreshContent() {
    const intent = ++contentIntent.current;
    const scope = snapshot.vaultScope;
    run(async () => {
      if (application.snapshot().inventoryStale)
        await application.refreshInventory();
      if (
        mounted.current &&
        latest.current.application === application &&
        intent === contentIntent.current &&
        application.snapshot().vaultScope === scope
      )
        await application.scanContent?.(contentQuery, contentTarget, true);
    });
  }
  function contentClickGuard() {
    const initiator = window.document.activeElement;
    const intent = ++contentIntent.current;
    const scope = snapshot.vaultScope;
    return () => {
      if (
        !mounted.current ||
        latest.current.application !== application ||
        contentIntent.current !== intent ||
        application.snapshot().vaultScope !== scope
      )
        return false;
      const active = window.document.activeElement;
      return (
        !active ||
        active === window.document.body ||
        active === initiator ||
        active === documentScroll.current?.closest('main') ||
        !!(
          active.closest('.cm-editor,.rendered-editor') &&
          documentScroll.current?.contains(active)
        )
      );
    };
  }
  function openContentHit(hit: VaultSearchHit | VaultBacklinkHit) {
    if (!application.currentContentHit?.(hit) || !canLeave()) return;
    const stillCurrent = contentClickGuard();
    run(async () => {
      const key =
        application
          .snapshot()
          .loadedDocuments.find((item) => item.logicalPath === hit.path)
          ?.sessionId ?? hit.path;
      await interaction.openDocument(key, undefined, stillCurrent);
      const selected = application.snapshot().selectedSessionId;
      if (
        !stillCurrent() ||
        !selected ||
        application.loadedDocument(selected)?.logicalPath !== hit.path
      )
        return;
      const session = application.session(selected);
      const accepted = session.witness;
      const stillOwns = () =>
        stillCurrent() &&
        application.snapshot().selectedSessionId === selected &&
        application.loadedDocument(selected)?.logicalPath === hit.path &&
        session.isCurrent(accepted);
      const position =
        'from' in hit
          ? await application.locateContentLink!(
              hit as VaultBacklinkHit,
              hit.path,
              accepted,
            )
          : null;
      const verified =
        'from' in hit
          ? position !== null
          : await application.verifyContentHit!(hit, hit.path, accepted);
      if (!stillOwns()) return;
      if (!verified) {
        notify({
          id: 'content-changed',
          message:
            'The file changed since the scan. Refresh to see current results.',
        });
        return;
      }
      if (position)
        await interaction.showSource(
          selected,
          position.from,
          accepted.source,
          stillOwns,
        );
    });
  }
  const pathMatches = useMemo(() => {
    if (!supportsContent || !contentQuery || snapshot.inventoryStale) return [];
    const projected = new Set(content?.search.map((hit) => hit.path));
    return entries.filter(
      (entry) =>
        entry.kind === 'file' &&
        entry.logicalPath.toLocaleLowerCase().includes(contentQuery) &&
        !projected.has(entry.logicalPath),
    );
  }, [
    entries,
    supportsContent,
    contentQuery,
    snapshot.inventoryStale,
    content?.search,
  ]);
  const coverage = (
    <VaultContentCoverage
      content={
        snapshot.inventoryStale
          ? {
              ...(snapshot.content ?? {
                checked: 0,
                total: 0,
                unavailable: 0,
                limited: 0,
                truncated: false,
                search: [],
                backlinks: [],
              }),
              phase: 'unavailable',
              checked: 0,
            }
          : content
      }
      onContinue={() => run(() => application.continueContent?.())}
      onRefresh={refreshContent}
    />
  );

  async function inspectImport() {
    const scope = application.snapshot().vaultScope;
    await application.refreshInventory();
    if (
      latest.current.application === application &&
      application.snapshot().vaultScope === scope
    )
      dismiss('vault-import');
  }
  function importSources(kind?: 'folder') {
    const startImport = application.importSources;
    if (!startImport || !snapshot.vaultScope || !canLeave()) return;
    const vaultScope = snapshot.vaultScope;
    const intent = ++navigationIntent.current;
    const sameVault = () =>
      mounted.current &&
      latest.current.application === application &&
      application.snapshot().vaultScope === vaultScope;
    const importStillCurrent = () =>
      sameVault() && navigationIntent.current === intent;
    const openImported = interaction.reserveDocumentOpen(preferences.mode, {
      recordRecent: true,
      stillCurrent: importStillCurrent,
    });
    const refresh = () =>
      run(async () => {
        if (sameVault()) await inspectImport();
      });
    run(async () => {
      const result = kind ? await startImport(kind) : await startImport();
      if (!sameVault() || result.status === 'cancelled') return;
      if (result.status === 'refused') {
        notify({
          id: 'vault-import',
          tone: 'error',
          message: 'Import was refused.',
          detail: result.reason,
        });
        return;
      }
      if (result.status === 'unconfirmed') {
        notify({
          id: 'vault-import',
          tone: 'error',
          message: 'Import completion could not be verified.',
          detail: 'Refresh and inspect the vault before retrying.',
          persistent: true,
          actions: [{ label: 'Refresh files', run: refresh }],
        });
        return;
      }
      const imported = result.files.filter(
        (file) => file.status === 'imported',
      );
      if (imported.length !== result.files.length) {
        const labels = {
          imported: 'Imported',
          occupied: 'Name already exists',
          refused: 'Refused',
          uncertain: 'Unconfirmed',
          unattempted: 'Unattempted',
        };
        const needsInspection = application.snapshot().importInspectionRequired;
        notify({
          id: 'vault-import',
          tone: 'info',
          message: `${imported.length} of ${result.files.length} ${result.files.length === 1 ? 'file' : 'files'} imported.`,
          detail: result.files
            .map((file) => `${labels[file.status]} · ${file.relativePath}`)
            .join('\n'),
          persistent: true,
          ...(needsInspection
            ? { actions: [{ label: 'Refresh files', run: refresh }] }
            : {}),
        });
        return;
      }
      const first =
        imported.find((file) => isMdxSource(file.relativePath)) ?? imported[0];
      if (
        first &&
        importStillCurrent() &&
        !application.snapshot().inventoryStale
      )
        await openImported(first.relativePath);
      notify({
        id: 'vault-import',
        tone: 'success',
        message:
          imported.length === 1
            ? 'One file imported.'
            : `${imported.length} files imported.`,
      });
    });
  }
  const action = (key: string) => {
    if (key === 'import') importSources();
    if (key === 'import-folder') importSources('folder');
    if (key === 'inspect-import') run(inspectImport);
    if (key === 'settings') setSettingsOpen(true);
    if (
      key === 'export-source' &&
      !exportBusy &&
      selectedIsNote &&
      document?.phase === 'open' &&
      application.exportSource &&
      canLeave()
    ) {
      const expected = document.witness;
      setExportBusy(true);
      run(async () => {
        try {
          const outcome = await application.exportSource!(expected);
          if (
            outcome === 'cancelled' ||
            latest.current.application !== application
          )
            return;
          notify({
            id: 'product-source-export',
            message:
              outcome === 'exported'
                ? 'Source copy exported.'
                : 'Export could not be confirmed. Check the destination folder.',
            persistent: outcome === 'uncertain',
          });
        } finally {
          if (mounted.current) setExportBusy(false);
        }
      });
    }
    if (
      key === 'move' &&
      id &&
      document &&
      application.moveDocument &&
      canLeave() &&
      moveReady
    ) {
      setMoveOwner({
        application,
        scope: snapshot.vaultScope,
        expected: {
          ...document.witness,
          logicalPath: document.logicalPath,
          diskRevision: document.autosave.diskRevision,
        },
      });
    }
    if (key === 'choose' && canLeave()) {
      const intent = ++navigationIntent.current;
      const previousVault = application.snapshot().vaultLabel;
      const restore = interaction.reserveDocumentOpen(preferences.mode);
      run(async () => {
        const choice = await application.chooseVault();
        const current = application.snapshot();
        if (
          !mounted.current ||
          latest.current.application !== application ||
          navigationIntent.current !== intent ||
          current.selectedSessionId !== null ||
          !current.vaultLabel ||
          (!choice && current.vaultLabel === previousVault)
        )
          return;
        setLeftOpen(true);
        const path = choice?.restorePath();
        if (path) await restore(path);
      });
    }
    if (key === 'new-folder' && application.createDirectory && canLeave()) {
      folderRequest.current++;
      folderOwner.current = {
        application,
        id: application.snapshot().selectedSessionId,
        mount: editorMount,
        mode,
        vaultLabel: application.snapshot().vaultLabel,
      };
      setFolderPath('Untitled');
      setFolderBusy(false);
      setFolderOpen(true);
    }
    if (key === 'new' && canLeave()) {
      creationRequest.current++;
      setFilename('Untitled.md');
      setCreateOpen(true);
    }
    if (key === 'close' && id && canLeave())
      run(() => application.closeDocument(id));
  };
  const allCommands: DocumentCommand[] = [
    ...documentFormattingCommands(selectedIsNote, mode),
    ...(application.moveDocument && id
      ? [
          {
            id: 'action:move',
            name: 'Move or rename document',
            description: 'Move the real file within this vault',
            icon: FileText,
            enabled: moveReady,
          },
        ]
      : []),
    ...(application.exportSource && selectedIsNote
      ? [
          {
            id: 'action:export-source',
            name: 'Export source',
            description: 'Choose a folder for a copy of this note',
            icon: Download,
            enabled: !exportBusy,
          },
        ]
      : []),
    ...entries
      .filter((entry) => entry.kind === 'file')
      .map((entry) => ({
        id: 'document:' + (entry.loadedSessionId ?? entry.logicalPath),
        name: entry.logicalPath,
        description: snapshot.vaultLabel ?? 'Local vault',
        icon: FileText,
      })),
    {
      id: 'action:source',
      name: 'Edit source',
      description: 'Edit the original document',
      icon: FileText,
      enabled: !!id,
    },
    {
      id: 'action:preview',
      name: 'Preview document',
      description: 'Edit supported Markdown directly',
      icon: BookOpen,
      enabled: selectedIsNote,
    },
    {
      id: 'action:choose',
      name: 'Choose local vault',
      description: 'Choose an authorized local folder',
      icon: FolderOpen,
      enabled: !snapshot.loadedDocuments.length,
    },
    ...(application.importSources
      ? [
          {
            id: snapshot.importInspectionRequired
              ? 'action:inspect-import'
              : 'action:import',
            name: snapshot.importInspectionRequired
              ? 'Refresh files'
              : 'Import notes or modules',
            description: snapshot.importInspectionRequired
              ? 'Inspect the vault after an unconfirmed import'
              : 'Copy local source files into this vault',
            icon: snapshot.importInspectionRequired ? RefreshCw : Upload,
            enabled:
              !!snapshot.vaultLabel && !snapshot.operation && !snapshot.closing,
          },
        ]
      : []),
    ...(application.importSources && !snapshot.importInspectionRequired
      ? [
          {
            id: 'action:import-folder',
            name: 'Import folder',
            description: 'Copy related notes and modules with their paths',
            icon: FolderInput,
            enabled:
              !!snapshot.vaultLabel && !snapshot.operation && !snapshot.closing,
          },
        ]
      : []),
    {
      id: 'action:new',
      name: 'New document',
      description: 'Create a real file in this vault',
      icon: FilePlus2,
      enabled: !!snapshot.vaultLabel,
    },
    ...(application.createDirectory
      ? [
          {
            id: 'action:new-folder',
            name: 'New folder',
            description: 'Create a real folder in this vault',
            icon: FolderPlus,
            enabled: !!snapshot.vaultLabel && !snapshot.unresolvedCleanup,
          },
        ]
      : []),
    {
      id: 'action:settings',
      name: 'Settings',
      description: 'Appearance and core plugins',
      icon: Settings2,
    },
    ...(id
      ? [
          {
            id: 'action:close',
            name: 'Close document',
            description: 'Flush and close this document session',
            icon: FileText,
          },
        ]
      : []),
  ];
  const commandResults = filterDocumentCommands(allCommands, commandQuery);
  const saved = document?.autosave;
  const saveLabel = !saved
    ? ''
    : document?.phase === 'moving'
      ? 'Moving…'
      : document?.phase === 'move-uncertain'
        ? 'Move unconfirmed · Saving paused'
        : document?.externalObservation
          ? document.externalObservation.observed &&
            !document.externalObservation.issue
            ? 'File changed · Saving paused'
            : 'File unavailable · Saving paused'
          : saved.status === 'saved' && saved.durable
            ? 'Saved to file'
            : saved.status === 'blocked'
              ? recoveryConfirmed
                ? 'Not saved · Recovery confirmed'
                : 'Not saved'
              : 'Saving…';
  return (
    <div
      className={
        'shell web-shell ' +
        (!leftOpen ? 'side-hidden ' : '') +
        (!rightOpen ? 'inspector-hidden' : '')
      }
      onPointerDownCapture={() => {
        contentIntent.current++;
      }}
      onKeyDownCapture={() => {
        contentIntent.current++;
      }}
      onClickCapture={() => {
        contentIntent.current++;
      }}
      data-editor-mode={mode}
    >
      <WorkspaceNavigation
        mode={mode}
        selectedIsNote={selectedIsNote}
        switchMode={interaction.switchMode}
        leftOpen={leftOpen}
        rightOpen={rightOpen}
        setLeftOpen={changeLeftOpen}
        setRightOpen={setRightOpen}
        sidebarView={sidebarView}
        setSidebarView={setSidebarView}
        showSettings={() => setSettingsOpen(true)}
        moveHistory={interaction.moveHistory}
        canBack={interaction.visitHistory.cursor > 0}
        canForward={
          interaction.visitHistory.cursor <
          interaction.visitHistory.entries.length - 1
        }
        controlsRef={navigation}
        connectionsEnabled={supportsContent}
      />
      <aside
        id="notes-navigation"
        className="sidebar workspace-sidebar"
        aria-label="Document navigation"
        aria-hidden={!leftOpen}
        inert={!leftOpen}
      >
        <header className="left-panel-heading">
          <h2>
            {sidebarView === 'connections' && supportsContent
              ? 'Connections'
              : 'Documents'}
          </h2>
        </header>
        {supportsContent && snapshot.vaultLabel && (
          <nav className="left-panel-tabs" aria-label="Workspace sections">
            {(['documents', 'connections'] as const).map((section) => (
              <button
                key={section}
                type="button"
                className={sidebarView === section ? 'current' : ''}
                aria-current={sidebarView === section ? 'page' : undefined}
                aria-label={
                  section === 'documents'
                    ? 'Show documents'
                    : 'Show connections'
                }
                title={section === 'documents' ? 'Documents' : 'Connections'}
                onClick={() => {
                  contentIntent.current++;
                  setSidebarView(section);
                  setQuery('');
                }}
              >
                {section === 'documents' ? (
                  <BookOpen size={17} />
                ) : (
                  <Network size={17} />
                )}
              </button>
            ))}
          </nav>
        )}
        {sidebarView === 'documents' && (
          <label className="left-panel-search">
            <Search size={15} strokeWidth={1.7} aria-hidden="true" />
            <input
              aria-label="Search documents"
              placeholder="Search notes and content…"
              value={query}
              disabled={!snapshot.vaultLabel}
              onChange={(event) => {
                contentIntent.current++;
                setQuery(event.target.value);
              }}
            />
            {query ? (
              <button
                type="button"
                aria-label="Clear sidebar search"
                onClick={() => {
                  contentIntent.current++;
                  setQuery('');
                }}
              >
                <X size={14} />
              </button>
            ) : (
              <kbd>Ctrl K</kbd>
            )}
          </label>
        )}
        <div className="left-panel-scroll">
          {sidebarView === 'connections' && supportsContent ? (
            selectedIsNote ? (
              <>
                <VaultConnections
                  outgoing={wikilinks}
                  outgoingLimited={
                    linkAnalysis.limited || !!snapshot.inventoryStale
                  }
                  content={content}
                  onIncoming={openContentHit}
                  onOutgoing={(link) => {
                    if (
                      link.status === 'resolved' &&
                      link.targetId &&
                      application.snapshot().selectedSessionId === id &&
                      !application.snapshot().inventoryStale &&
                      id &&
                      document &&
                      application.session(id).isCurrent(document.witness)
                    )
                      openEntry(
                        application
                          .snapshot()
                          .loadedDocuments.find(
                            (item) => item.logicalPath === link.targetId,
                          )?.sessionId ?? link.targetId,
                      );
                  }}
                />
                {coverage}
              </>
            ) : (
              <p>Select a Markdown or MDX note to see its connections.</p>
            )
          ) : (
            <>
              {!snapshot.vaultLabel && (
                <div className="native-sidebar-empty">
                  <p className="left-panel-empty">
                    Choose a local folder to open your notes.
                  </p>
                  <button
                    type="button"
                    className="web-button"
                    disabled={!!snapshot.operation || snapshot.closing}
                    onClick={() => action('choose')}
                  >
                    <FolderOpen size={15} /> Choose local vault
                  </button>
                </div>
              )}
              {snapshot.pendingCopies && (
                <PendingConflictCopies
                  key={'copy:' + snapshot.pendingCopies.generation}
                  inventory={snapshot.pendingCopies}
                  application={application}
                  closing={snapshot.closing}
                />
              )}
              {snapshot.pendingMoves && (
                <PendingFileMoves
                  key={'move:' + snapshot.pendingMoves.generation}
                  application={application}
                  inventory={snapshot.pendingMoves}
                  closing={
                    snapshot.closing ||
                    snapshot.closeUncertain ||
                    updateExcludesInput(snapshot.updates?.phase)
                  }
                />
              )}
              {snapshot.inventoryStale && (
                <p
                  className="web-detail-path"
                  role="status"
                  aria-label="Navigation freshness"
                >
                  Files may be out of date. Refresh to retry.
                </p>
              )}
              {supportsContent && contentQuery ? (
                <>
                  <nav
                    className="left-folder-list"
                    aria-label="Content search results"
                  >
                    {pathMatches.map((entry) => (
                      <DocumentNavigationRow
                        key={entry.logicalPath}
                        title={entry.logicalPath}
                        pathLabel={entry.logicalPath}
                        selected={entry.loadedSessionId === id && id !== null}
                        icon={FileText}
                        onOpen={() => {
                          const stillCurrent = contentClickGuard();
                          run(() =>
                            interaction.openDocument(
                              entry.loadedSessionId ?? entry.logicalPath,
                              undefined,
                              stillCurrent,
                            ),
                          );
                        }}
                      />
                    ))}
                    {content?.search.map((hit) => (
                      <DocumentNavigationRow
                        key={hit.path}
                        title={hit.path}
                        pathLabel={hit.path}
                        selected={metadata?.logicalPath === hit.path}
                        icon={FileText}
                        onOpen={() => openContentHit(hit)}
                      />
                    ))}
                  </nav>
                  {content?.phase === 'done' &&
                    !content.unavailable &&
                    !content.limited &&
                    !content.truncated &&
                    !content.search.length &&
                    !pathMatches.length && (
                      <p>No matching files in this scan.</p>
                    )}
                  {coverage}
                </>
              ) : (
                snapshot.vaultLabel && (
                  <>
                    {!query.trim() && (
                      <section
                        className="recent-section"
                        aria-label="Recent documents"
                      >
                        <SidebarSection
                          title="Recents"
                          collapsed={recentsCollapsed}
                          toggle={() => setRecentsCollapsed((value) => !value)}
                        />
                        {!recentsCollapsed && (
                          <div className="recent-list">
                            {visibleRecents.map((entry) => {
                              const path = entry.logicalPath;
                              const name = path.split('/').at(-1)!;
                              const selected = metadata?.logicalPath === path;
                              return (
                                <div
                                  key={path}
                                  className={
                                    'recent-row ' +
                                    (selected ? 'is-current' : '')
                                  }
                                >
                                  <button
                                    type="button"
                                    className="recent-open"
                                    title={path}
                                    aria-label={'Open recent ' + name}
                                    aria-current={selected ? 'page' : undefined}
                                    onClick={() =>
                                      openEntry(entry.loadedSessionId ?? path)
                                    }
                                  >
                                    <FileText size={14} strokeWidth={1.65} />
                                    <span>{name}</span>
                                  </button>
                                  <button
                                    type="button"
                                    className="recent-remove"
                                    aria-label={
                                      'Remove ' +
                                      name +
                                      ' from recent documents'
                                    }
                                    onClick={() =>
                                      run(() =>
                                        application.removeRecent?.(path),
                                      )
                                    }
                                  >
                                    <X size={14} strokeWidth={1.75} />
                                  </button>
                                </div>
                              );
                            })}
                            {recentEntries.length > visibleRecentCount && (
                              <button
                                type="button"
                                className="recent-more"
                                onClick={() =>
                                  setRecentExpandedScope(
                                    recentShowAll
                                      ? null
                                      : (snapshot.vaultScope ?? null),
                                  )
                                }
                              >
                                {recentShowAll
                                  ? 'Show less'
                                  : 'Show ' +
                                    (recentEntries.length -
                                      visibleRecentCount) +
                                    ' more'}
                              </button>
                            )}
                            {!recentEntries.length && (
                              <p className="recent-empty">
                                No recent documents
                              </p>
                            )}
                          </div>
                        )}
                      </section>
                    )}
                    <SidebarSection
                      title="Documents"
                      collapsed={documentsCollapsed}
                      toggle={() => setDocumentsCollapsed((value) => !value)}
                      actions={
                        <>
                          {application.importSources &&
                            (snapshot.importInspectionRequired ? (
                              <button
                                type="button"
                                className="pn-section-action"
                                title="Refresh files"
                                aria-label="Refresh files"
                                disabled={
                                  !!snapshot.operation || snapshot.closing
                                }
                                onClick={() => action('inspect-import')}
                              >
                                <RefreshCw size={15} strokeWidth={1.7} />
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="pn-section-action"
                                title="Import file"
                                aria-label="Import file"
                                disabled={
                                  !!snapshot.operation || snapshot.closing
                                }
                                onClick={() => action('import')}
                              >
                                <Upload size={15} strokeWidth={1.7} />
                              </button>
                            ))}
                          {application.importSources &&
                            !snapshot.importInspectionRequired && (
                              <button
                                type="button"
                                className="pn-section-action"
                                title="Import folder"
                                aria-label="Import folder"
                                disabled={
                                  !!snapshot.operation || snapshot.closing
                                }
                                onClick={() => action('import-folder')}
                              >
                                <FolderInput size={15} strokeWidth={1.7} />
                              </button>
                            )}
                          <button
                            type="button"
                            className="pn-section-action"
                            title="New document"
                            aria-label="New document"
                            disabled={!!snapshot.operation || snapshot.closing}
                            onClick={() => action('new')}
                          >
                            <FilePlus2 size={15} strokeWidth={1.7} />
                          </button>
                          {application.createDirectory && (
                            <button
                              type="button"
                              className="pn-section-action"
                              title="New folder"
                              aria-label="New folder"
                              disabled={
                                !!snapshot.operation ||
                                snapshot.closing ||
                                !!snapshot.unresolvedCleanup
                              }
                              onClick={() => action('new-folder')}
                            >
                              <FolderPlus size={15} strokeWidth={1.7} />
                            </button>
                          )}
                        </>
                      }
                    />
                    <div hidden={documentsCollapsed}>
                      <VaultDocumentTree
                        entries={entries}
                        selectedSessionId={id}
                        query={query}
                        onOpen={openEntry}
                        vaultScope={snapshot.vaultScope ?? null}
                      />
                    </div>
                  </>
                )
              )}
            </>
          )}
        </div>
        <footer className="left-panel-footer">
          {snapshot.vaultLabel && (
            <button
              type="button"
              className="left-panel-footer-row"
              title={snapshot.vaultLabel}
              disabled={
                !!snapshot.operation ||
                !!snapshot.loadedDocuments.length ||
                snapshot.closing
              }
              onClick={() => action('choose')}
            >
              <FolderOpen size={17} strokeWidth={1.7} />
              <span>Choose local vault</span>
            </button>
          )}
          {snapshot.recovery && (
            <button
              type="button"
              className="left-panel-footer-row"
              disabled={!!snapshot.operation || snapshot.closing}
              onClick={() => {
                if (canLeave()) setRecoveryOpen(true);
              }}
            >
              <span>Recover a copy</span>
            </button>
          )}
          <button
            type="button"
            className="left-panel-footer-row left-panel-settings"
            onClick={() => setSettingsOpen(true)}
          >
            <Settings2 size={17} strokeWidth={1.7} />
            <span>Settings</span>
          </button>
        </footer>
      </aside>
      <main
        className="main-panel"
        aria-label="Document workspace"
        tabIndex={-1}
      >
        <div className="main-scroll" ref={documentScroll}>
          <div className="document-wrap">
            {document && metadata && id ? (
              <>
                <div className="document-heading">
                  <div className="doc-title-row">
                    <DocumentHeader
                      title={metadata.logicalPath.split('/').at(-1)!}
                    />
                    <span role="status" aria-label="Document save status">
                      {saveLabel}
                    </span>
                    {document.phase === 'move-uncertain' && (
                      <>
                        <button
                          className="web-button"
                          disabled={
                            !!document.move?.releasePending ||
                            snapshot.closing ||
                            snapshot.closeUncertain ||
                            updateExcludesInput(snapshot.updates?.phase)
                          }
                          onClick={() =>
                            run(async () => {
                              await application.inspectDocumentMove?.(id);
                            })
                          }
                        >
                          Inspect pending move
                        </button>
                        {application.retainAndCloseMove && (
                          <button
                            className="web-button"
                            disabled={
                              document.unapplied ||
                              snapshot.closing ||
                              snapshot.closeUncertain ||
                              updateExcludesInput(snapshot.updates?.phase)
                            }
                            onClick={() =>
                              run(() => application.retainAndCloseMove!(id))
                            }
                          >
                            {document.move?.releasePending
                              ? 'Retry recovery close'
                              : 'Keep recovery and close note'}
                          </button>
                        )}
                      </>
                    )}
                    {(document.externalObservation ||
                      snapshot.uncertainConflictCopy?.sessionId === id) && (
                      <button
                        type="button"
                        className="web-button"
                        onClick={() =>
                          setReviewOwner({
                            application,
                            id,
                            vaultLabel: snapshot.vaultLabel,
                          })
                        }
                      >
                        {document.externalObservation
                          ? 'Review changes'
                          : 'Inspect pending copy'}
                      </button>
                    )}
                  </div>
                  {document.externalObservation?.issue === 'missing' && (
                    <p role="status" aria-label="Missing file location">
                      The last check found no file at {document.logicalPath}.
                    </p>
                  )}
                </div>
                <div className="editor-section">
                  <DocumentRuntime
                    renderer={services.documentRenderer}
                    input={{
                      identity: `${id}:${editorMount}`,
                      files: { [metadata.logicalPath]: source },
                      entry: metadata.logicalPath,
                      theme: preferences.theme,
                      images: [],
                      corePlugins: preferences.corePlugins,
                      showComponentSource:
                        preferences.previewPreferences?.showComponentSource,
                      enabled: false,
                    }}
                  >
                    {(runtime) => (
                      <DocumentSurface
                        key={editorMount}
                        documentId={id}
                        mode={mode}
                        fullDocument={false}
                        reactEnabled={reactEnabled}
                        runtime={runtime}
                        sourcePanelRef={sourcePanel}
                        editor={{
                          source,
                          session: application.session(id),
                          documentKey: id,
                          sourcePath: metadata.logicalPath,
                          wikilinks,
                          onOpenNote: (path) => {
                            const current = application.snapshot();
                            if (
                              !mounted.current ||
                              latest.current.application !== application ||
                              latest.current.editorMount !== editorMount ||
                              current.selectedSessionId !== id ||
                              current.inventoryStale ||
                              current.entries !== snapshot.entries ||
                              !application
                                .session(id)
                                .isCurrent(document.witness) ||
                              !wikilinks.some(
                                (link) =>
                                  link.status === 'resolved' &&
                                  link.targetId === path,
                              )
                            )
                              return;
                            openEntry(path);
                          },
                          histories,
                          commandsRef: commands,
                          onChange: () => {},
                          sourceIsCurrent: (text) =>
                            application.session(id).witness.source === text,
                          readOnly:
                            updateInputExcluded ||
                            snapshot.closing ||
                            snapshot.closeUncertain ||
                            document.phase !== 'open',
                          onPendingChange: (pending) => {
                            if (
                              !pending &&
                              !application
                                .snapshot()
                                .loadedDocuments.some(
                                  (entry) => entry.sessionId === id,
                                )
                            )
                              return;
                            application.documents.setUnapplied(id, pending);
                          },
                          onRetainAttempt: async (base, text, witness) => {
                            if (
                              !witness ||
                              witness.sessionId !== id ||
                              witness.source !== base
                            )
                              throw Error(
                                'The retained source has no matching session witness.',
                              );
                            const batch = {
                              expected: { ...witness },
                              source: text,
                            };
                            retainedAttempts.current.set(id, batch);
                            await application.retainAttempt(id, batch);
                          },
                          onKeepAttempt: async () => {
                            const batch = retainedAttempts.current.get(id);
                            if (!batch)
                              throw Error(
                                'The exact retained source is unavailable.',
                              );
                            await application.resolveAttempt(id, batch, 'keep');
                            if (retainedAttempts.current.get(id) === batch)
                              retainedAttempts.current.delete(id);
                          },
                          onDiscardAttempt: async () => {
                            const batch = retainedAttempts.current.get(id);
                            if (!batch)
                              throw Error(
                                'The exact retained source is unavailable.',
                              );
                            await application.resolveAttempt(
                              id,
                              batch,
                              'discard',
                            );
                            if (retainedAttempts.current.get(id) === batch)
                              retainedAttempts.current.delete(id);
                          },
                          rendered: selectedIsNote
                            ? {
                                active: mode === 'preview',
                                renderer:
                                  runtime.inlineRenderer ??
                                  services.inlineRenderer,
                                files: { [metadata.logicalPath]: source },
                                entry: metadata.logicalPath,
                                theme: preferences.theme,
                                images: attachmentImages,
                                stopped: !runtime.available || runtime.stopped,
                                corePlugins: preferences.corePlugins,
                                showComponentSource:
                                  preferences.previewPreferences
                                    ?.showComponentSource,
                              }
                            : undefined,
                          onShowSource: (offset, text) => {
                            run(() => interaction.showSource(id, offset, text));
                          },
                        }}
                      />
                    )}
                  </DocumentRuntime>
                </div>
              </>
            ) : (
              <div className="web-empty-state">
                <h1>Your local vault</h1>
                <p>Open a note from your vault to start writing.</p>
                {!snapshot.vaultLabel && (
                  <button
                    type="button"
                    className="web-button"
                    disabled={!!snapshot.operation}
                    onClick={() => action('choose')}
                  >
                    <FolderOpen size={15} /> Choose local vault
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </main>
      <aside
        id="notes-details"
        className="inspector blank-inspector"
        aria-label="Note details"
        aria-hidden={!rightOpen}
        inert={!rightOpen}
      >
        <div className="web-detail-panel">
          <header>
            <h2>Note details</h2>
          </header>
          {metadata && document ? (
            <ProductDocumentDetails
              logicalPath={metadata.logicalPath}
              source={document.witness.source}
              saveLabel={saveLabel}
              onMoveDocument={
                application.moveDocument ? () => action('move') : undefined
              }
              onExportSource={
                application.exportSource && selectedIsNote
                  ? () => action('export-source')
                  : undefined
              }
              exportDisabled={exportBusy}
              moveDisabled={!moveReady}
              disabled={
                !!snapshot.operation ||
                snapshot.closing ||
                snapshot.closeUncertain ||
                updateExcludesInput(snapshot.updates?.phase) ||
                document.phase !== 'open' ||
                !!document.unapplied ||
                !!document.retainedFailures.length
              }
              onCloseDocument={() => {
                if (
                  latest.current.application === application &&
                  application.snapshot().selectedSessionId === id
                )
                  action('close');
              }}
            />
          ) : (
            <p>Open a note to view its details.</p>
          )}
          {selectedIsNote && document && application.addAttachments && (
            <AttachmentGallery
              ids={attachments.ids}
              assets={attachments.assets}
              loading={attachments.ids.length > 0 && !attachments.assets}
              disabled={
                addingAttachments ||
                !!snapshot.operation ||
                snapshot.closing ||
                snapshot.closeUncertain ||
                updateExcludesInput(snapshot.updates?.phase) ||
                document.phase !== 'open' ||
                !!document.externalObservation ||
                document.autosave.status === 'blocked' ||
                !!document.unapplied ||
                !!document.retainedFailures.length
              }
              onAdd={() => {
                if (addingAttachments) return;
                setAddingAttachments(true);
                run(async () => {
                  try {
                    const inserted = await application.addAttachments!(
                      document.witness,
                    );
                    if (inserted && mounted.current)
                      setAttachmentRefresh((previous) => ({
                        application,
                        sessionId: document.witness.sessionId,
                        scope: snapshot.vaultScope,
                        sequence: (previous?.sequence ?? 0) + 1,
                      }));
                  } finally {
                    if (mounted.current) setAddingAttachments(false);
                  }
                });
              }}
              onDownload={(assetId) => {
                const asset = attachments.assets?.[assetId];
                if (asset)
                  run(() =>
                    application.exportAttachment?.(
                      document.witness,
                      assetId,
                      asset.name,
                    ),
                  );
              }}
            />
          )}
        </div>
      </aside>
      {activeMove && (
        <MoveDocumentDialog
          expected={activeMove.expected}
          onReview={
            application.reviewMoveReferences
              ? (signal) =>
                  application.reviewMoveReferences!(activeMove.expected, signal)
              : undefined
          }
          onClose={() => setMoveOwner(null)}
          onMove={(destination) => {
            const owner = activeMove;
            setMoveOwner(null);
            const app = latest.current.application;
            if (
              app !== owner.application ||
              app.snapshot().vaultScope !== owner.scope ||
              app.snapshot().selectedSessionId !== owner.expected.sessionId
            )
              return;
            run(async () => {
              const result = await app.moveDocument?.(
                owner.expected,
                destination,
              );
              if (result === 'refused')
                notify({
                  id: 'product-move',
                  message:
                    'The file was not moved. Check the destination filename and folder.',
                });
              if (result === 'uncertain')
                notify({
                  id: 'product-move',
                  message:
                    'The move is unconfirmed. Inspect the pending move before continuing this note.',
                });
            });
          }}
        />
      )}
      {commandOpen && (
        <DocumentCommandPalette
          query={commandQuery}
          index={commandIndex}
          results={commandResults}
          onQuery={setCommandQuery}
          onIndex={setCommandIndex}
          onRun={(result) =>
            interaction.runCommand(result, () => setCommandOpen(false), action)
          }
          onClose={() => setCommandOpen(false)}
        />
      )}
      {reviewOpen && document && (
        <ConflictReviewDialog
          key={`${id}:${editorMount}:${mode}`}
          application={application}
          snapshot={snapshot}
          session={document}
          shouldRestoreFocus={() => {
            const active = globalThis.document.activeElement;
            return (
              mounted.current &&
              latest.current.application === application &&
              application.snapshot().selectedSessionId === reviewOwner.id &&
              application.snapshot().vaultLabel === reviewOwner.vaultLabel &&
              interaction.shouldRestoreDialogFocus() &&
              (!active ||
                active === globalThis.document.body ||
                !!active.closest(
                  '[role="dialog"][aria-label="Review changes"]',
                ))
            );
          }}
          onUsedDisk={() => {
            interaction.requestDocumentFocus(
              reviewOwner.id,
              globalThis.document.activeElement,
              mode,
              () =>
                mounted.current &&
                latest.current.application === application &&
                latest.current.editorMount === editorMount,
            );
            setReviewOwner((current) =>
              current === reviewOwner ? null : current,
            );
          }}
          onClose={() =>
            setReviewOwner((current) =>
              current === reviewOwner ? null : current,
            )
          }
        />
      )}
      {recoveryOpen && snapshot.recovery && (
        <RecoveryCopyDialog
          application={application}
          recovery={snapshot.recovery}
          shouldRestoreFocus={interaction.shouldRestoreDialogFocus}
          onCreated={(before, path, initiator) => {
            const after = application.snapshot();
            const created = after.selectedSessionId;
            if (
              !mounted.current ||
              latest.current.application !== application ||
              before.vaultLabel !== after.vaultLabel ||
              after.closing ||
              !created ||
              before.loadedDocuments.some(
                (entry) => entry.sessionId === created,
              ) ||
              !after.loadedDocuments.some(
                (entry) =>
                  entry.sessionId === created && entry.logicalPath === path,
              )
            )
              return;
            interaction.focusCreatedDocument(created, initiator);
            changePreferences({ ...preferences, mode: 'source' });
          }}
          onClose={() => setRecoveryOpen(false)}
          report={report}
        />
      )}
      {folderOpen && application.createDirectory && (
        <ProductDialog
          title="New folder"
          shouldRestoreFocus={() => {
            const owner = folderOwner.current,
              active = globalThis.document.activeElement;
            return (
              !!owner &&
              mounted.current &&
              latest.current.application === owner.application &&
              latest.current.id === owner.id &&
              latest.current.editorMount === owner.mount &&
              owner.application.snapshot().selectedSessionId === owner.id &&
              latest.current.mode === owner.mode &&
              interaction.shouldRestoreDialogFocus() &&
              (!active ||
                active === globalThis.document.body ||
                !!active.closest('[role="dialog"][aria-label="New folder"]'))
            );
          }}
          onClose={() => {
            folderRequest.current++;
            setFolderOpen(false);
          }}
        >
          <form
            className="web-form"
            onSubmit={(event) => {
              event.preventDefault();
              const owner = folderOwner.current;
              if (
                folderBusy ||
                !owner ||
                owner.application !== application ||
                owner.id !== application.snapshot().selectedSessionId ||
                owner.mount !== editorMount ||
                owner.vaultLabel !== application.snapshot().vaultLabel ||
                !canLeave()
              )
                return;
              const app = application,
                before = app.snapshot(),
                path = folderPath,
                request = ++folderRequest.current,
                mount = editorMount;
              setFolderBusy(true);
              run(async () => {
                try {
                  const result = await app.createDirectory!(path);
                  const after = app.snapshot();
                  // Completion feedback belongs to the admitted operation. Closing
                  // its dialog does not cancel the native request or its warnings.
                  if (
                    !mounted.current ||
                    latest.current.application !== app ||
                    before.vaultLabel !== after.vaultLabel
                  )
                    return;
                  notify({
                    id: 'product-folder',
                    message: result.observed
                      ? result.durabilityWarning
                        ? 'Folder created. Durability could not be confirmed.'
                        : 'Folder created.'
                      : result.durabilityWarning
                        ? 'Folder created. Its listing and durability could not be confirmed.'
                        : 'Folder created. Its listing is currently unavailable.',
                    persistent: result.durabilityWarning || !result.observed,
                  });
                  if (
                    latest.current.editorMount !== mount ||
                    folderRequest.current !== request ||
                    latest.current.id !== before.selectedSessionId ||
                    latest.current.mode !== owner.mode ||
                    after.closing
                  )
                    return;
                  setFolderOpen(false);
                } catch (reason) {
                  if (
                    mounted.current &&
                    latest.current.application === app &&
                    before.vaultLabel === app.snapshot().vaultLabel
                  )
                    report(reason);
                } finally {
                  if (
                    mounted.current &&
                    latest.current.application === app &&
                    folderRequest.current === request
                  )
                    setFolderBusy(false);
                }
              });
            }}
          >
            <label>
              Folder path
              <input
                data-autofocus
                disabled={folderBusy}
                aria-label="Folder path"
                value={folderPath}
                onChange={(event) => setFolderPath(event.target.value)}
              />
            </label>
            {folderBusy && (
              <p role="status">
                Creating folder. Closing this dialog does not cancel creation.
              </p>
            )}
            <div className="web-form-actions">
              <button
                type="submit"
                className="web-button"
                disabled={folderBusy || !!snapshot.unresolvedCleanup}
              >
                Create folder
              </button>
              <button
                type="button"
                className="web-button"
                onClick={() => {
                  folderRequest.current++;
                  setFolderOpen(false);
                }}
              >
                {folderBusy ? 'Close' : 'Cancel'}
              </button>
            </div>
          </form>
        </ProductDialog>
      )}
      {createOpen && (
        <ProductDialog
          title="New document"
          shouldRestoreFocus={interaction.shouldRestoreDialogFocus}
          onClose={() => {
            creationRequest.current++;
            setCreateOpen(false);
          }}
        >
          <form
            className="web-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (!canLeave()) return;
              const request = ++creationRequest.current;
              const before = application.snapshot();
              const path = filename;
              const initiator = globalThis.document.activeElement;
              run(async () => {
                await application.create(path, '');
                const after = application.snapshot();
                const created = after.selectedSessionId;
                if (
                  !mounted.current ||
                  latest.current.application !== application ||
                  creationRequest.current !== request ||
                  before.vaultLabel !== after.vaultLabel ||
                  after.closing ||
                  !created ||
                  before.loadedDocuments.some(
                    (entry) => entry.sessionId === created,
                  ) ||
                  !after.loadedDocuments.some(
                    (entry) =>
                      entry.sessionId === created && entry.logicalPath === path,
                  )
                )
                  return;
                interaction.focusCreatedDocument(created, initiator);
                setCreateOpen(false);
                changePreferences({ ...preferences, mode: 'source' });
              });
            }}
          >
            <label>
              Vault-relative filename
              <input
                data-autofocus
                aria-label="Vault-relative filename"
                value={filename}
                onChange={(event) => setFilename(event.target.value)}
              />
            </label>
            <div className="web-form-actions">
              <button type="submit" className="web-button">
                Create document
              </button>
            </div>
          </form>
        </ProductDialog>
      )}
      {settingsOpen && (
        <ProductDialog
          title="Settings"
          onClose={() => {
            const phase = latest.current.application.snapshot().updates?.phase;
            if (phase !== 'preparing' && phase !== 'installing')
              setSettingsOpen(false);
          }}
          className="web-settings-dialog"
        >
          <div className="web-settings-content">
            {snapshot.context?.warning && (
              <p role="status" aria-label="Desktop preferences">
                {snapshot.context.warning}
              </p>
            )}
            {snapshot.updates &&
              application.checkForUpdates &&
              application.installUpdate && (
                <ProductUpdates
                  state={snapshot.updates}
                  onCheck={() => {
                    if (latest.current.application === application)
                      run(() => application.checkForUpdates!());
                  }}
                  onInstall={installUpdate}
                />
              )}
            <AppearanceSettings
              theme={preferences.theme}
              preferences={preferences.previewPreferences}
              onTheme={(theme) => changePreferences({ ...preferences, theme })}
              onSource={(showComponentSource) =>
                changePreferences({
                  ...preferences,
                  previewPreferences: { showComponentSource },
                })
              }
            />
            <CorePluginSettings
              plugins={preferences.corePlugins}
              onPlugin={(plugin, enabled) =>
                changePreferences({
                  ...preferences,
                  corePlugins: {
                    ...preferences.corePlugins,
                    [plugin]: enabled,
                  },
                })
              }
              onReactDisabled={() => {}}
            />
          </div>
        </ProductDialog>
      )}
    </div>
  );
}

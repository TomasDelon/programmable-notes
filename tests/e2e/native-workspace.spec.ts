import {
  expect,
  test,
  type Locator,
  type Page,
  type TestInfo,
} from '@playwright/test';

// DOM visibility alone does not detect an overlay covering the document text.
async function expectReadableText(target: Locator) {
  await expect(target).toBeVisible();
  await expect
    .poll(() =>
      target.evaluate((element) => {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        let characters = 0;
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const text = node.textContent ?? '';
          for (let offset = 0; offset < text.length; offset++) {
            if (!text.charAt(offset).trim()) continue;
            const range = document.createRange();
            range.setStart(node, offset);
            range.setEnd(node, offset + 1);
            const box = range.getBoundingClientRect();
            const x = box.left + box.width / 2;
            const y = box.top + box.height / 2;
            const hit = document.elementFromPoint(x, y);
            if (
              box.width <= 0 ||
              box.height <= 0 ||
              x < 0 ||
              y < 0 ||
              x >= innerWidth ||
              y >= innerHeight ||
              !hit ||
              !element.contains(hit)
            )
              return false;
            characters++;
          }
        }
        return characters > 0;
      }),
    )
    .toBe(true);
}

// Actual main-entry/shared-product browser coverage with simulated native IPC.
// This does not establish WebKitGTK, OS dialogs, real disk I/O or native sandboxing.
const original =
  '\uFEFFimport Counter from "./Counter"\r\n\r\n# First title\r\n\r\nA **bold** paragraph and $x^2$.\r\n\r\n<Counter />\r\n\r\n{/* preserve comment */}\r\n';
type NativeContext = {
  schema: 1;
  display: {
    mode: 'source' | 'preview';
    theme: 'light' | 'dark';
    showComponentSource: boolean;
    corePlugins: { math: boolean; react: boolean };
  };
  lastVaultHint: null | { displayPath: string; relativePath: string | null };
};
type NativeFixture = {
  context: NativeContext;
  commands: { command: string; args: Record<string, unknown> }[];
  pendingCopy?: { attemptId: string; path: string; source: string };
  browserStorageOpens: number;
  saves: { id: string; revision: string; source: string }[];
  files: Record<string, string>;
  directories: string[];
  directoryOutcome?: 'uncertain' | 'lost';
  opens: { id: string; path: string }[];
  closed: string[];
  holdRecoveryRead?: boolean;
  holdRecoveryAppend?: boolean;
  failSaves?: boolean;
  holdInventoryContinuation?: boolean;
  failInventoryContinuation?: boolean;
  holdSaves?: boolean;
  publishedRecovery: number;
  holdRecoveryList?: boolean;
  failRecoveryList?: boolean;
  offerUpdate?: boolean;
  holdUpdateInstall?: boolean;
  updateInstallOutcome?: 'cancelled' | 'lost';
};

async function nativeEntry(page: Page, context: NativeContext | null = null) {
  await page.addInitScript(
    ({ source, initialContext }) => {
      const epoch = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
      const vaultId = 'synthetic-vault';
      const fixture: NativeFixture = {
        context: initialContext ?? {
          schema: 1,
          display: {
            mode: 'source',
            theme: 'dark',
            showComponentSource: false,
            corePlugins: { math: true, react: true },
          },
          lastVaultHint: null,
        },
        directories: ['math'],
        commands: [],
        browserStorageOpens: 0,
        saves: [],
        opens: [],
        closed: [],
        publishedRecovery: 0,
        files: {
          'math/note.mdx': source,
          'other.mdx': '# Other title\r\n\r\nSecond unchanged.\r\n',
          'math/Counter.tsx':
            'export default function Counter() { return <button>Count</button>; }',
        },
      };
      let guarded = false,
        authorized = false,
        snapshotNumber = 0,
        updateSequence = 0;
      let updateTicket: string | null = null;
      const acquisitions = new Map<string, number>();
      const grants = new Map<
        string,
        { path: string; revision: string; observed?: string }
      >();
      const revisions = new Map(
        Object.keys(fixture.files).map((path) => [path, 'revision-1']),
      );
      const diskSources = new Map(Object.entries(fixture.files));
      const watches = new Map<
        string,
        { token: string; source: string | undefined }
      >();
      let externalSequence = 0;
      let watchSequence = 0;
      function currentRevision(path: string): string {
        const source = fixture.files[path];
        if (typeof source !== 'string') throw Error('Missing synthetic source');
        if (diskSources.get(path) !== source) {
          diskSources.set(path, source);
          revisions.set(path, `external-${++externalSequence}`);
        }
        return revisions.get(path)!;
      }
      const snapshots = new Map<
        string,
        { id: string; name: string; source: string }
      >();
      const heads = new Map<string, string>();
      const host = window as unknown as {
        isTauri: boolean;
        __nativeFixture: NativeFixture;
        __releaseRecovery?: () => void;
        __releaseRecoveryAppend?: () => void;
        __releaseRecoveryList?: () => void;
        __releaseUpdateInstall?: () => void;
        __releaseSave?: () => void;
        __releaseInventoryContinuation?: () => void;
        __TAURI_INTERNALS__: {
          invoke(
            command: string,
            args?: Record<string, unknown>,
          ): Promise<unknown>;
        };
      };
      const keys = (args: Record<string, unknown>, expected: string[]) => {
        if (Object.keys(args).sort().join(',') !== expected.sort().join(','))
          throw Error('Unexpected native arguments');
      };
      let inventoryToken = 0;
      const nextInventoryToken = () =>
        (++inventoryToken).toString(16).padStart(32, '0');
      const inventoryOwned = new Set<string>();
      const inventorySweeps = new Map<
        string,
        {
          entries: (
            | { kind: 'file'; logicalPath: string; bytes: number }
            | { kind: 'directory'; logicalPath: string }
          )[];
          offset: number;
          sequence: number;
          cursor: string;
        }
      >();
      host.isTauri = true;
      host.__nativeFixture = fixture;
      Object.defineProperty(indexedDB, 'open', {
        value() {
          fixture.browserStorageOpens++;
          throw Error('Native notes must not open a browser database');
        },
      });
      host.__TAURI_INTERNALS__ = {
        async invoke(command, args = {}) {
          fixture.commands.push({ command, args });
          if (command === 'enable_editor_close_guard') {
            keys(args, ['version']);
            if (guarded || fixture.commands.length !== 1 || args.version !== 1)
              throw Error('Guard must precede all native work');
            guarded = true;
            return { version: 1, epoch, phase: 'idle', request: null };
          }
          if (!guarded)
            throw Error('No native authority before close negotiation');
          if (command === 'desktop_context_read') {
            keys(args, []);
            return {
              status: initialContext ? 'ready' : 'missing',
              context: fixture.context,
              warning: null,
              writable: true,
            };
          }
          if (command === 'desktop_context_write') {
            keys(args, ['input']);
            const input = args.input as Record<string, unknown>;
            if (input.action === 'preferences') {
              keys(input, ['action', 'display']);
              fixture.context.display = structuredClone(
                input.display,
              ) as NativeContext['display'];
            } else if (input.action === 'remember') {
              keys(input, ['action', 'vaultId', 'relativePath']);
              if (!authorized || input.vaultId !== vaultId)
                throw Error('No context hint without current OS authority');
              fixture.context.lastVaultHint = {
                displayPath: '/synthetic/Notes',
                relativePath: input.relativePath as string | null,
              };
            } else throw Error('Unexpected context action');
            return { status: 'saved', warning: null };
          }
          if (command === 'editor_close_state') {
            keys(args, ['epoch']);
            if (args.epoch !== epoch) throw Error('Wrong close epoch');
            return { version: 1, epoch, phase: 'idle', request: null };
          }
          if (command === 'desktop_update_check') {
            keys(args, []);
            if (fixture.offerUpdate) {
              updateTicket = `synthetic-update-${++updateSequence}`;
              return {
                installedVersion: '0.1.2',
                state: 'available',
                availableVersion: '0.2.0',
                id: updateTicket,
              };
            }
            return {
              installedVersion: '0.1.2',
              state: 'disabled',
              message:
                'The signed desktop update channel is not configured in this testing build.',
            };
          }
          if (command === 'desktop_update_install') {
            keys(args, ['id']);
            if (
              !fixture.offerUpdate ||
              !updateTicket ||
              args.id !== updateTicket
            )
              throw Error('No synthetic update ticket');
            updateTicket = null;
            if (fixture.holdUpdateInstall)
              await new Promise<void>((resolve) => {
                host.__releaseUpdateInstall = resolve;
              });
            if (fixture.updateInstallOutcome === 'lost')
              throw Error('Synthetic lost installation reply');
            return { state: 'cancelled' };
          }
          if (command === 'set_documents_dirty') {
            keys(args, ['dirty', 'busy']);
            if (
              typeof args.dirty !== 'boolean' ||
              typeof args.busy !== 'boolean'
            )
              throw Error('Invalid close hints');
            return;
          }
          if (command === 'choose_vault') {
            if (args.restore === true) {
              keys(args, ['restore']);
              // These fixtures only contain the old display hint. The native
              // binary owns the directory identity required for automatic resume.
              return null;
            }
            keys(args, []);
            authorized = true;
            return { vaultId, displayPath: '/synthetic/Notes' };
          }
          if (command === 'vault_inventory') {
            keys(args, ['input']);
            const input = args.input as Record<string, unknown>;
            if (!authorized || !input || input.vaultId !== vaultId)
              throw Error('Vault not authorized');
            if (input.action === 'retire') {
              keys(input, ['action', 'vaultId', 'sweepId']);
              if (
                typeof input.sweepId !== 'string' ||
                !inventoryOwned.has(input.sweepId)
              )
                throw Error('Foreign inventory sweep');
              inventorySweeps.delete(input.sweepId);
              return { status: 'retired', vaultId, sweepId: input.sweepId };
            }
            if (input.action === 'continue') {
              keys(input, ['action', 'vaultId', 'sweepId', 'cursor']);
              const sweepId = input.sweepId as string;
              const capture = inventorySweeps.get(sweepId);
              if (!capture || capture.cursor !== input.cursor)
                throw Error('Foreign inventory cursor');
              // Consume the cursor before a held or rejected reply; retries must start a new sweep.
              capture.cursor = '';
              if (fixture.holdInventoryContinuation)
                await new Promise<void>((resolve) => {
                  host.__releaseInventoryContinuation = resolve;
                });
              if (fixture.failInventoryContinuation)
                throw Error('Synthetic later inventory page failed');
              const entries = capture.entries.slice(
                capture.offset,
                capture.offset + 256,
              );
              capture.offset += entries.length;
              const nextCursor =
                capture.offset < capture.entries.length
                  ? nextInventoryToken()
                  : null;
              if (nextCursor) capture.cursor = nextCursor;
              else inventorySweeps.delete(sweepId);
              return {
                status: 'page',
                vaultId,
                sweepId,
                sequence: ++capture.sequence,
                entries,
                nextCursor,
              };
            }
            keys(input, ['action', 'vaultId']);
            if (input.action !== 'start')
              throw Error('Unexpected inventory action');
            const sweepId = nextInventoryToken();
            inventoryOwned.add(sweepId);
            const entries: (
              | { kind: 'file'; logicalPath: string; bytes: number }
              | { kind: 'directory'; logicalPath: string }
            )[] = Object.entries(fixture.files).map(([logicalPath, text]) => ({
              kind: 'file' as const,
              logicalPath,
              bytes: new TextEncoder().encode(text).length,
            }));
            entries.push(
              ...fixture.directories.map((logicalPath) => ({
                kind: 'directory' as const,
                logicalPath,
              })),
            );
            const nextCursor =
              entries.length > 256 ? nextInventoryToken() : null;
            if (nextCursor)
              inventorySweeps.set(sweepId, {
                entries,
                offset: 256,
                sequence: 0,
                cursor: nextCursor,
              });
            return {
              status: 'page',
              vaultId,
              sweepId,
              sequence: 0,
              entries: entries.slice(0, 256),
              nextCursor,
            };
          }
          if (command === 'open_vault_sources') {
            keys(args, ['vaultId', 'paths']);
            if (
              !authorized ||
              args.vaultId !== vaultId ||
              !Array.isArray(args.paths) ||
              args.paths.length !== 1
            )
              throw Error('Invalid vault acquisition');
            return {
              status: 'acquired',
              vaultId,
              documents: args.paths.map((path: unknown) => {
                if (
                  typeof path !== 'string' ||
                  !Object.hasOwn(fixture.files, path)
                )
                  throw Error('Unknown scoped path');
                const count = (acquisitions.get(path) ?? 0) + 1;
                acquisitions.set(path, count);
                const id = `${path === 'math/note.mdx' ? 'note' : path === 'other.mdx' ? 'other' : 'component'}-grant-${count}`;
                const revision = currentRevision(path);
                grants.set(id, { path, revision });
                fixture.opens.push({ id, path });
                return {
                  id,
                  revision,
                  name: path.split('/').at(-1),
                  logicalPath: path,
                  displayPath: '/synthetic/Notes/' + path,
                  source: fixture.files[path],
                  durabilityWarning: false,
                };
              }),
            };
          }
          if (command === 'create_vault_directory') {
            keys(args, ['input']);
            const input = args.input as Record<string, unknown>;
            keys(input, ['vaultId', 'operationId', 'path']);
            if (
              !authorized ||
              input.vaultId !== vaultId ||
              typeof input.operationId !== 'string' ||
              !/^[a-f0-9]{32}$/.test(input.operationId) ||
              typeof input.path !== 'string'
            )
              throw Error('Invalid directory authority');
            const { operationId, path } = input;
            const parts = path.split('/');
            if (path in fixture.files || fixture.directories.includes(path))
              return {
                status: 'refused',
                vaultId,
                operationId,
                path,
                code: 'conflict',
              };
            if (
              parts.length > 16 ||
              new TextEncoder().encode(path).length > 4096 ||
              path.includes('\\') ||
              path.includes('\0') ||
              parts.some(
                (part) =>
                  !part ||
                  [
                    '.',
                    '..',
                    '.git',
                    'node_modules',
                    '.programmable-notes',
                  ].includes(part),
              ) ||
              parts
                .slice(0, -1)
                .some(
                  (_, index) =>
                    !fixture.directories.includes(
                      parts.slice(0, index + 1).join('/'),
                    ),
                )
            )
              return {
                status: 'refused',
                vaultId,
                operationId,
                path,
                code: 'rejected',
              };
            fixture.directories.push(path);
            if (fixture.directoryOutcome === 'lost')
              throw Error('Synthetic lost directory reply');
            if (fixture.directoryOutcome === 'uncertain')
              return { status: 'uncertain', vaultId, operationId, path };
            return {
              status: 'created',
              vaultId,
              operationId,
              directory: { logicalPath: path, durabilityWarning: false },
            };
          }
          if (command === 'create_vault_source') {
            keys(args, ['vaultId', 'path', 'source']);
            if (
              !authorized ||
              args.vaultId !== vaultId ||
              typeof args.path !== 'string' ||
              typeof args.source !== 'string'
            )
              throw Error('Invalid create authority');
            const path = args.path;
            if (path in fixture.files)
              return { status: 'refused', vaultId, path, code: 'conflict' };
            if (
              !/\.(md|mdx|tsx?|jsx?)$/i.test(path) ||
              path
                .split('/')
                .some(
                  (part) =>
                    !part ||
                    [
                      '.',
                      '..',
                      '.git',
                      'node_modules',
                      '.programmable-notes',
                    ].includes(part),
                ) ||
              path.includes('\\')
            )
              return { status: 'refused', vaultId, path, code: 'rejected' };
            fixture.files[path] = args.source;
            diskSources.set(path, args.source);
            const id = 'created-grant-' + path,
              revision = 'created-revision';
            revisions.set(path, revision);
            grants.set(id, { path, revision });
            return {
              status: 'acquired',
              vaultId,
              document: {
                id,
                revision,
                logicalPath: path,
                name: path.split('/').at(-1),
                displayPath: '/synthetic/Notes/' + path,
                source: args.source,
                durabilityWarning: false,
              },
            };
          }
          if (command === 'observe_document' || command === 'watch_document') {
            keys(args, ['id', 'revision']);
            const grant = typeof args.id === 'string' && grants.get(args.id);
            if (
              !grant ||
              (args.revision !== grant.revision &&
                args.revision !== grant.observed)
            )
              throw Error('Unknown observation grant/revision');
            if (command === 'watch_document') {
              if (!watches.has(args.id as string))
                watches.set(args.id as string, {
                  token: (++watchSequence).toString(16).padStart(32, '0'),
                  source: fixture.files[grant.path],
                });
              return watches.get(args.id as string)!.token;
            }
            if (!Object.hasOwn(fixture.files, grant.path))
              return { status: 'unavailable', reason: 'missing' };
            const revision = currentRevision(grant.path);
            if (revision === args.revision)
              return { status: 'unchanged', revision };
            grant.observed = revision;
            return {
              status: 'changed',
              baselineRevision: args.revision,
              revision,
              source: fixture.files[grant.path],
            };
          }
          if (
            command === 'poll_document_watch' ||
            command === 'unwatch_document'
          ) {
            keys(args, ['id', 'watchId']);
            const grant = typeof args.id === 'string' && grants.get(args.id);
            const watch = typeof args.id === 'string' && watches.get(args.id);
            if (!grant || !watch || args.watchId !== watch.token)
              throw Error('Unknown watch scope');
            if (command === 'unwatch_document') {
              watches.delete(args.id as string);
              return;
            }
            const source = fixture.files[grant.path];
            const changed = watch.source !== source;
            watch.source = source;
            return changed;
          }
          if (command === 'save_document') {
            keys(args, ['id', 'revision', 'source']);
            const grant = typeof args.id === 'string' && grants.get(args.id);
            if (
              !grant ||
              (grant.revision !== args.revision &&
                grant.observed !== args.revision) ||
              currentRevision(grant.path) !== args.revision ||
              typeof args.source !== 'string'
            )
              throw Error('Stale or unknown native grant');
            if (fixture.holdSaves)
              await new Promise<void>((resolve) => {
                host.__releaseSave = resolve;
              });
            if (fixture.failSaves)
              throw Error('Synthetic original save refused');
            fixture.saves.push({
              id: args.id as string,
              revision: args.revision as string,
              source: args.source,
            });
            fixture.files[grant.path] = args.source;
            diskSources.set(grant.path, args.source);
            grant.observed = undefined;
            grant.revision = `revision-${fixture.saves.length + 1}`;
            revisions.set(grant.path, grant.revision);
            return { revision: grant.revision, durable: true };
          }
          if (command === 'close_document') {
            keys(args, ['id']);
            if (typeof args.id !== 'string' || !grants.delete(args.id))
              throw Error('Unknown close grant');
            watches.delete(args.id);
            fixture.closed.push(args.id);
            return;
          }
          if (
            command === 'recovery_draft' &&
            args.action === 'conflict-copy-recovery'
          ) {
            keys(args, ['action', 'input']);
            const input = args.input as Record<string, unknown>;
            if (!authorized || input.vaultId !== vaultId)
              throw Error('Wrong recovery vault');
            const entry = fixture.pendingCopy;
            if (input.action === 'list') {
              keys(input, ['action', 'vaultId']);
              return {
                action: 'list',
                vaultId,
                entries: entry
                  ? [{ attemptId: entry.attemptId, path: entry.path }]
                  : [],
              };
            }
            keys(input, ['action', 'vaultId', 'attemptId']);
            if (!entry || input.attemptId !== entry.attemptId)
              throw Error('Unknown copy');
            if (input.action === 'inspect')
              return {
                action: 'inspect',
                vaultId,
                entry: { ...entry, contents: 'different' },
              };
            if (input.action === 'acknowledge') {
              fixture.pendingCopy = undefined;
              return { ...input };
            }
            throw Error('Unknown copy recovery request');
          }
          if (command === 'recovery_draft') {
            const retained = {
              id: 'b'.repeat(64),
              file: `${'a'.repeat(32)}-00000000000000000001-${'b'.repeat(64)}.pnrec`,
              metadata: {
                schema: 1,
                documentId: 'a'.repeat(32),
                name: 'retained.mdx',
                baseline: null,
                parent: null,
                generation: 1,
                createdAtMs: 1,
                sourceBytes: new TextEncoder().encode(source).length,
              },
            };
            if (args.action === 'list') {
              keys(args, ['action']);
              if (fixture.holdRecoveryList)
                await new Promise<void>((resolve) => {
                  host.__releaseRecoveryList = resolve;
                });
              if (fixture.failRecoveryList)
                throw Error('Synthetic recovery discovery unavailable.');
              return {
                snapshots: [null, retained],
                errors: [
                  {
                    file: 'damaged.pnrec',
                    message: 'synthetic corrupt version',
                  },
                ],
                capacityExceeded: true,
              };
            }
            if (
              args.action === 'restore-version' &&
              args.file === retained.file
            ) {
              keys(args, ['action', 'file']);
              if (fixture.holdRecoveryRead)
                await new Promise<void>((resolve) => {
                  host.__releaseRecovery = resolve;
                });
              return {
                name: retained.metadata.name,
                source,
                snapshot: retained,
              };
            }
            if (args.action === 'append') {
              keys(args, ['action', 'input']);
              const input = args.input as {
                documentId: string;
                name: string;
                baseline: string | null;
                parent: string | null;
                source: string;
              };
              keys(input as unknown as Record<string, unknown>, [
                'documentId',
                'name',
                'baseline',
                'parent',
                'source',
              ]);
              if (
                typeof input.source !== 'string' ||
                !Object.keys(fixture.files).some(
                  (path) => path.split('/').at(-1) === input.name,
                ) ||
                input.parent !== (heads.get(input.documentId) ?? null)
              )
                throw Error('Invalid recovery scope');
              const id = `snapshot-${++snapshotNumber}`,
                file = id + '.json';
              snapshots.set(file, {
                id,
                name: input.name,
                source: input.source,
              });
              heads.set(input.documentId, id);
              fixture.publishedRecovery++;
              if (fixture.holdRecoveryAppend)
                await new Promise<void>((resolve) => {
                  host.__releaseRecoveryAppend = resolve;
                });
              return {
                snapshot: {
                  file,
                  id,
                  metadata: {
                    schema: 1,
                    documentId: input.documentId,
                    name: input.name,
                    baseline: input.baseline,
                    parent: input.parent,
                    generation: snapshotNumber,
                    createdAtMs: Date.now(),
                    sourceBytes: new TextEncoder().encode(input.source).length,
                  },
                },
                durable: true,
                warning: null,
              };
            }
            if (args.action === 'restore-version') {
              keys(args, ['action', 'file']);
              const snapshot =
                typeof args.file === 'string' && snapshots.get(args.file);
              if (!snapshot) throw Error('Unknown recovery version');
              return { name: snapshot.name, source: snapshot.source };
            }
          }
          // Runtime, arbitrary file paths, legacy acquisition and update installation are
          // intentionally not faked into success by this native-entry fixture.
          throw Error(`Unexpected native authority: ${command}`);
        },
      };
    },
    { source: original, initialContext: context },
  );
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-runtime', 'native');
  await expect(
    page.getByRole('heading', { name: 'Your local vault' }),
  ).toBeVisible();
  await expect(page.locator('.native-workspace-shell')).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'MDX source' })).toHaveCount(
    0,
  );
}
async function fixture(page: Page) {
  return page.evaluate(
    () =>
      (window as unknown as { __nativeFixture: NativeFixture }).__nativeFixture,
  );
}
async function capture(page: Page, info: TestInfo, name: string) {
  const path = info.outputPath(name + '.png');
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  await page.screenshot({ path, fullPage: true, animations: 'disabled' });
  await info.attach(name, { path, contentType: 'image/png' });
}
async function mode(page: Page, name: 'Source' | 'Preview') {
  const { width, height } = page.viewportSize()!;
  const handle = page.getByRole('button', { name: 'Show document modes' });
  await page.mouse.move(width / 2, 1);
  await expect(handle).toHaveAttribute('aria-expanded', 'true');
  await page.getByRole('button', { name, exact: true }).click();
  await page.mouse.move(width * 0.65, height * 0.65);
  await expect(handle).toHaveAttribute('aria-expanded', 'false');
}
async function navigation(page: Page) {
  const open = page.getByRole('button', {
    name: 'Open navigation',
    exact: true,
  });
  if (await open.isVisible()) await open.click();
}
async function dismissNavigation(page: Page) {
  const close = page.getByRole('button', {
    name: 'Close navigation',
    exact: true,
  });
  if (await close.isVisible()) await close.click();
}
async function openNote(page: Page) {
  await page
    .getByRole('button', { name: 'Choose local vault', exact: true })
    .click();
  await navigation(page);
  await page
    .getByRole('button', { name: 'Open math/note.mdx', exact: true })
    .click();
  await expect(page.getByRole('textbox', { name: 'MDX source' })).toBeVisible();
}
async function saved(page: Page, source: string) {
  await expect
    .poll(async () => (await fixture(page)).files['math/note.mdx'])
    .toBe(source);
  await expect(
    page.getByRole('status', { name: 'Document save status' }),
  ).toHaveText('Saved to file');
}
async function expectOperationDetails(page: Page, expected: string) {
  const notice = page.locator('[data-notification-id="product-operation"]');
  await expect(notice).toHaveAttribute('role', 'alert');
  await expect(
    notice.getByText('The operation could not finish.', { exact: true }),
  ).toBeVisible();
  await notice.getByRole('button', { name: 'Details', exact: true }).click();
  const details = page.getByRole('dialog', {
    name: 'Notification details',
    exact: true,
  });
  await expect(details.locator('pre')).toHaveText(expected);
  await details
    .getByRole('button', { name: 'Close details', exact: true })
    .click();
  await expect(details).toBeHidden();
}
async function openSettings(page: Page) {
  await page.keyboard.press('Control+k');
  await page
    .getByRole('textbox', { name: 'Search commands and notes' })
    .fill('Settings');
  await page
    .getByRole('button', { name: /Settings Appearance and core plugins/ })
    .click();
  return page.getByRole('dialog', { name: 'Settings' });
}

for (const display of ['Source', 'Preview'] as const) {
  test(`advertised navigation shortcut preserves the owning ${display} surface and Source history`, async ({
    page,
  }) => {
    await nativeEntry(page);
    await openNote(page);
    await dismissNavigation(page);
    const source = page.getByRole('textbox', { name: 'MDX source' });
    await source.focus();
    await page.keyboard.press('Control+End');
    await page.keyboard.insertText(' Shortcut.');
    const edited = original + ' Shortcut.';
    await saved(page, edited);
    if (display === 'Preview') await mode(page, 'Preview');
    const surface = page.getByRole('textbox', {
      name: display === 'Source' ? 'MDX source' : 'Editable document',
    });
    await surface.focus();
    const owner = await surface.elementHandle();
    const before = await fixture(page);
    for (const modifier of ['Control', 'Meta']) {
      for (const expanded of [true, false]) {
        await page.keyboard.press(`${modifier}+Backslash`);
        await expect(
          page.getByRole('button', {
            name: expanded ? 'Close navigation' : 'Open navigation',
            exact: true,
          }),
        ).toHaveAttribute('aria-expanded', String(expanded));
        await expect(surface).toBeFocused();
        expect(
          await owner!.evaluate((node) => node === document.activeElement),
        ).toBe(true);
        const current = await fixture(page);
        expect(current.files['math/note.mdx']).toBe(edited);
        expect(current.opens).toEqual(before.opens);
        expect(current.saves).toEqual(before.saves);
      }
    }
    const settings = await openSettings(page);
    await expect(settings).toBeVisible();
    await page.keyboard.press('Control+Backslash');
    await expect(settings).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Open navigation', exact: true }),
    ).toHaveAttribute('aria-expanded', 'false');
    await settings
      .getByRole('button', { name: 'Close Settings', exact: true })
      .click();
    if (display === 'Preview') await mode(page, 'Source');
    await source.focus();
    await page.keyboard.press('Control+z');
    await saved(page, original);
    await page.keyboard.press('Control+Shift+z');
    await saved(page, edited);
  });
}

for (const profile of [
  { channel: 'DOM', version: 125 },
  { channel: 'editContext', version: 150 },
] as const) {
  test.describe(`Source composition through the ${profile.channel} browser channel`, () => {
    test.use({
      userAgent: `Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${profile.version}.0.0.0 Mobile Safari/537.36`,
    });
    test('keeps close dirty through composition, accepts exact Unicode and preserves separate keyboard undo', async ({
      page,
      browserName,
    }, info) => {
      await nativeEntry(page);
      await openNote(page);
      await dismissNavigation(page);
      const source = page.getByRole('textbox', { name: 'MDX source' });
      await source.focus();
      await page.keyboard.press('Control+End');
      await page.keyboard.insertText(' Before');
      const before = original + ' Before';
      await saved(page, before);
      const dirty = async () =>
        (await fixture(page)).commands
          .filter(({ command }) => command === 'set_documents_dirty')
          .at(-1)?.args.dirty;
      await expect.poll(dirty).toBe(false);
      const channel = await source.evaluate((node) => {
        const context = (
          node as HTMLElement & { editContext?: EventTarget | null }
        ).editContext;
        (context ?? node).dispatchEvent(
          new CompositionEvent('compositionstart', { bubbles: true }),
        );
        return context ? 'editContext' : 'DOM';
      });
      if (browserName === 'chromium') expect(channel).toBe(profile.channel);
      await expect.poll(dirty).toBe(true);
      await page.keyboard.insertText('確定🌱');
      const composed = before + '確定🌱';
      await expect
        .poll(async () => (await fixture(page)).files['math/note.mdx'])
        .toBe(composed);
      await expect.poll(dirty).toBe(true);
      await source.evaluate((node) => {
        const context = (
          node as HTMLElement & { editContext?: EventTarget | null }
        ).editContext;
        (context ?? node).dispatchEvent(
          new CompositionEvent('compositionend', {
            bubbles: true,
            data: '確定🌱',
          }),
        );
      });
      await expect.poll(dirty).toBe(false);
      await saved(page, composed);
      await capture(page, info, 'native-source-composition-settled');
      await page.keyboard.press('Control+z');
      await saved(page, before);
      await page.keyboard.press('Control+z');
      await saved(page, original);
      expect((await fixture(page)).browserStorageOpens).toBe(0);
    });
  });
}

test('opening a native note with Enter transfers keyboard focus to its readable source', async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await nativeEntry(page);
  await page
    .getByRole('button', { name: 'Choose local vault', exact: true })
    .click();
  const note = page.getByRole('button', {
    name: 'Open math/note.mdx',
    exact: true,
  });
  await note.focus();
  await page.keyboard.press('Enter');
  const source = page.getByRole('textbox', { name: 'MDX source', exact: true });
  await expectReadableText(
    page.getByRole('heading', { name: 'Document title', exact: true }),
  );
  await expect(source).toBeFocused();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('Keyboard open edit.');
  await saved(page, original + 'Keyboard open edit.');
  await page.keyboard.press('Control+z');
  await saved(page, original);
});

test('opening and creating native notes leaves readable document text at 800 pixels', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await nativeEntry(page);
  await openNote(page);
  const title = page.getByRole('heading', {
    name: 'Document title',
    exact: true,
  });
  await expectReadableText(title);
  const source = page.getByRole('textbox', { name: 'MDX source' });
  const line = source.locator('.cm-line').filter({ hasText: '# First title' });
  await expectReadableText(line);
  await line.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' source');
  await saved(page, original.replace('# First title', '# First title source'));
  await page.keyboard.press('Control+z');
  await saved(page, original);
  await mode(page, 'Preview');
  const heading = page
    .getByRole('textbox', { name: 'Editable document' })
    .locator('h1');
  await expectReadableText(heading);
  await heading.click();
  await page.keyboard.press('End');
  await page.keyboard.insertText(' preview');
  const edited = original.replace('# First title', '# First title preview');
  await saved(page, edited);
  await page.keyboard.press('Control+z');
  await saved(page, original);
  await page.keyboard.press('Control+Shift+z');
  await saved(page, edited);
  await mode(page, 'Source');
  await expectReadableText(
    source.locator('.cm-line').filter({ hasText: '# First title preview' }),
  );
  await page.keyboard.press('Control+z');
  await saved(page, original);
  await page
    .getByRole('button', { name: 'Open right panel', exact: true })
    .click();
  await expectReadableText(
    page.getByRole('heading', { name: 'Note details', exact: true }),
  );
  await capture(page, info, 'native-details-readable-800');
  await page
    .getByRole('button', { name: 'Close right panel', exact: true })
    .click();
  await capture(page, info, 'native-readable-open-800');

  await page
    .getByRole('button', { name: 'Open navigation', exact: true })
    .click();
  await page.getByRole('button', { name: 'New document', exact: true }).click();
  const dialog = page.getByRole('dialog', {
    name: 'New document',
    exact: true,
  });
  await dialog
    .getByRole('textbox', { name: 'Vault-relative filename' })
    .fill('readable.mdx');
  await dialog
    .getByRole('button', { name: 'Create document', exact: true })
    .click();
  await expect(title).toHaveText('readable.mdx');
  await expectReadableText(title);
  await expect(source).toBeFocused();
  await page.keyboard.type('# Created readable');
  await expect
    .poll(async () => (await fixture(page)).files['readable.mdx'])
    .toBe('# Created readable');
  const createdLine = source
    .locator('.cm-line')
    .filter({ hasText: '# Created readable' });
  await expectReadableText(createdLine);
  await createdLine.click();
  await page.keyboard.press('Home');
  await page.keyboard.insertText('Edited ');
  await expect
    .poll(async () => (await fixture(page)).files['readable.mdx'])
    .toBe('Edited # Created readable');
  await page.keyboard.press('Control+z');
  await expect
    .poll(async () => (await fixture(page)).files['readable.mdx'])
    .toBe('# Created readable');
  expect((await fixture(page)).files['math/note.mdx']).toBe(original);
  expect((await fixture(page)).browserStorageOpens).toBe(0);
  await capture(page, info, 'native-readable-created-800');
});

test('actual native entry uses the shared editor, autosaves scoped grants and preserves history without browser persistence', async ({
  page,
}, info) => {
  await nativeEntry(page);
  await capture(page, info, 'native-shared-empty-before');
  const initial = await fixture(page);
  expect(initial.browserStorageOpens).toBe(0);
  expect(initial.opens).toEqual([]);
  expect(initial.commands[0]).toEqual({
    command: 'enable_editor_close_guard',
    args: { version: 1 },
  });
  await openNote(page);
  await mode(page, 'Preview');
  const editor = page.getByRole('textbox', { name: 'Editable document' }),
    heading = editor.locator('h1');
  await expect(heading).toHaveText('First title');
  await expect(editor.locator('input,textarea,.cm-editor')).toHaveCount(0);
  await capture(page, info, 'native-shared-preview-before');
  await heading.click();
  await page.keyboard.press('End');
  await page.keyboard.insertText(' revised');
  const revised = original.replace('# First title', '# First title revised');
  await saved(page, revised);
  expect((await fixture(page)).saves[0]).toEqual({
    id: 'note-grant-1',
    revision: 'revision-1',
    source: revised,
  });
  await page.keyboard.press('Control+z');
  await saved(page, original);
  await page.keyboard.press('Control+Shift+z');
  await saved(page, revised);
  // Synthetic DOM key events do not authorize canonical changes. Real keyboard
  // history must still work when a trusted app control, rather than text, owns focus.
  const control = page.getByRole('button', {
    name: 'Open right panel',
    exact: true,
  });
  await control.focus();
  const beforeSynthetic = (await fixture(page)).saves.length;
  await control.evaluate((button) =>
    button.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }),
    ),
  );
  expect((await fixture(page)).files['math/note.mdx']).toBe(revised);
  expect((await fixture(page)).saves.length).toBe(beforeSynthetic);
  await page.keyboard.press('Control+z');
  await saved(page, original);
  await page.keyboard.press('Control+Shift+z');
  await saved(page, revised);
  // A real form field owns its native undo; the chrome fallback must not
  // interpret that shortcut as permission to change the note behind the dialog.
  await page.keyboard.press('Control+k');
  await page
    .getByRole('textbox', { name: 'Search commands and notes' })
    .fill('New document');
  await page
    .getByRole('button', { name: /New document Create a real file/ })
    .click();
  const filename = page.getByRole('textbox', {
    name: 'Vault-relative filename',
  });
  await filename.press('Control+a');
  await page.keyboard.type('draft.mdx');
  const beforeFormUndo = await fixture(page);
  await page.keyboard.press('Control+z');
  await expect(filename).not.toHaveValue('draft.mdx');
  await page.keyboard.press('Escape');
  await expect(heading).toHaveText('First title revised');
  expect((await fixture(page)).files).toEqual(beforeFormUndo.files);
  expect((await fixture(page)).saves).toEqual(beforeFormUndo.saves);
  await navigation(page);
  await page
    .getByRole('button', { name: 'Open other.mdx', exact: true })
    .click();
  await expect(editor.locator('h1')).toHaveText('Other title');
  await navigation(page);
  await page
    .getByRole('button', { name: 'Open math/note.mdx', exact: true })
    .click();
  await expect(heading).toHaveText('First title revised');
  await mode(page, 'Source');
  const raw = page.getByRole('textbox', { name: 'MDX source' });
  await raw.click();
  await page.keyboard.press('Control+End');
  await page.keyboard.insertText('Tail from Source.');
  const edited = revised + 'Tail from Source.';
  await saved(page, edited);
  await mode(page, 'Preview');
  await expect(editor).toContainText('Tail from Source.');
  await page.keyboard.press('Control+k');
  await page
    .getByRole('textbox', { name: 'Search commands and notes' })
    .fill('Close document');
  await page
    .getByRole('button', { name: /Close document Flush and close/ })
    .click();
  await expect
    .poll(async () => (await fixture(page)).closed)
    .toContain('note-grant-1');
  await navigation(page);
  await page
    .getByRole('button', { name: 'Open math/note.mdx', exact: true })
    .click();
  await expect(editor.locator('h1')).toHaveText('First title revised');
  await expect(editor).toContainText('Tail from Source.');
  expect(
    (await fixture(page)).opens
      .filter(({ path }) => path === 'math/note.mdx')
      .map(({ id }) => id),
  ).toEqual(['note-grant-1', 'note-grant-2']);
  await expect(page.locator('iframe')).toHaveCount(0);
  expect((await fixture(page)).browserStorageOpens).toBe(0);
  for (const { command, args } of (await fixture(page)).commands) {
    if (command === 'save_document')
      expect(Object.keys(args).sort()).toEqual(['id', 'revision', 'source']);
    expect([
      'open_documents',
      'open_notes_folder',
      'start_preview',
      'stop_preview',
      'reopen_document',
    ]).not.toContain(command);
  }
  await capture(page, info, 'native-shared-preview-after');
});

test('native React stays unavailable and Settings checks the inactive signed update channel without installation', async ({
  page,
}, info) => {
  await nativeEntry(page);
  await openNote(page);
  await mode(page, 'Preview');
  const editor = page.getByRole('textbox', { name: 'Editable document' });
  await expect(
    editor.getByText('React preview is unavailable.', { exact: true }),
  ).toBeVisible();
  await expect(
    editor.getByRole('button', { name: 'Count', exact: true }),
  ).toHaveCount(0);
  const settings = await openSettings(page);
  await expect(
    settings.getByRole('heading', { name: 'Core plugins' }),
  ).toBeVisible();
  const checkUpdates = settings.getByRole('button', {
    name: 'Check for updates',
    exact: true,
  });
  await expect(checkUpdates).toBeVisible();
  expect(
    (await fixture(page)).commands.filter(({ command }) =>
      command.startsWith('desktop_update_'),
    ),
  ).toEqual([]);
  await checkUpdates.click();
  await expect(settings.getByRole('status')).toContainText(
    'The signed desktop update channel is not configured',
  );
  const updateCalls = (await fixture(page)).commands.filter(({ command }) =>
    command.startsWith('desktop_update_'),
  );
  expect(updateCalls).toEqual([{ command: 'desktop_update_check', args: {} }]);
  await expect(
    settings.getByRole('button', { name: 'Download and install', exact: true }),
  ).toHaveCount(0);
  await capture(page, info, 'shared-inactive-update-settings');
  await settings
    .getByRole('button', { name: 'Close Settings', exact: true })
    .click();
  const before = await fixture(page);
  await page.evaluate(async () => {
    await new Promise<void>((resolve) => {
      window.addEventListener('message', () => resolve(), { once: true });
      window.postMessage(
        {
          type: 'save',
          path: '/outside-vault/forged.mdx',
          source: 'OVERWRITE ATTEMPT',
        },
        '*',
      );
    });
  });
  expect((await fixture(page)).files).toEqual(before.files);
  expect((await fixture(page)).saves).toEqual(before.saves);
  await expect(page.locator('iframe')).toHaveCount(0);
  expect((await fixture(page)).browserStorageOpens).toBe(0);
  expect(
    (await fixture(page)).commands.some(
      ({ command }) =>
        command === 'start_preview' ||
        command === 'stop_preview' ||
        command.startsWith('plugin:fs|') ||
        command.startsWith('plugin:shell|') ||
        command.startsWith('plugin:updater|') ||
        command === 'desktop_update_install',
    ),
  ).toBe(false);
});

test('shared Settings automatically enables installation after original and recovery readiness settle', async ({
  page,
}) => {
  await nativeEntry(page);
  await openNote(page);
  await page.evaluate(() => {
    const fixture = (window as unknown as { __nativeFixture: NativeFixture })
      .__nativeFixture;
    fixture.offerUpdate = true;
    fixture.holdSaves = true;
    fixture.holdRecoveryAppend = true;
  });
  const source = page.getByRole('textbox', { name: 'MDX source', exact: true });
  await source.focus();
  await page.keyboard.press('Control+End');
  await page.keyboard.insertText(' Readiness sentinel');
  await expect
    .poll(async () => (await fixture(page)).publishedRecovery)
    .toBeGreaterThan(0);
  await expect
    .poll(async () =>
      (await fixture(page)).commands.some(
        ({ command }) => command === 'save_document',
      ),
    )
    .toBe(true);
  const settings = await openSettings(page);
  await settings
    .getByRole('button', { name: 'Check for updates', exact: true })
    .click();
  const install = settings.getByRole('button', {
    name: 'Download and install',
    exact: true,
  });
  await expect(install).toBeDisabled();
  await page.evaluate(() => {
    const release = (window as unknown as { __releaseSave?: () => void })
      .__releaseSave;
    if (!release) throw Error('Held save was not reached');
    release();
  });
  await saved(page, original + ' Readiness sentinel');
  await expect(install).toBeDisabled();
  await page.evaluate(() => {
    const release = (
      window as unknown as { __releaseRecoveryAppend?: () => void }
    ).__releaseRecoveryAppend;
    if (!release) throw Error('Held recovery was not reached');
    release();
  });
  await expect(install).toBeEnabled();
  expect(
    (await fixture(page)).commands.filter(
      ({ command }) => command === 'desktop_update_check',
    ),
  ).toHaveLength(1);
  expect(
    (await fixture(page)).commands.filter(
      ({ command }) => command === 'desktop_update_install',
    ),
  ).toHaveLength(0);
  expect((await fixture(page)).files['math/note.mdx']).toBe(
    original + ' Readiness sentinel',
  );
});

// These are simulated IPC outcomes, not PackageKit or configured upgrade acceptance.
for (const outcome of ['cancelled', 'lost'] as const) {
  test(`shared Settings preserves exact source and excludes input across a ${outcome} update reply`, async ({
    page,
  }, info) => {
    await nativeEntry(page);
    await openNote(page);
    let source = page.getByRole('textbox', { name: 'MDX source', exact: true });
    await source.focus();
    await page.keyboard.press('Control+End');
    await page.keyboard.insertText(' Update sentinel');
    const edited = original + ' Update sentinel';
    await saved(page, edited);
    await page.evaluate((outcome) => {
      const host = window as unknown as { __nativeFixture: NativeFixture };
      host.__nativeFixture.offerUpdate = true;
      host.__nativeFixture.holdUpdateInstall = true;
      host.__nativeFixture.updateInstallOutcome = outcome;
    }, outcome);
    const settings = await openSettings(page);
    await settings
      .getByRole('button', { name: 'Check for updates', exact: true })
      .click();
    const install = settings.getByRole('button', {
      name: 'Download and install',
      exact: true,
    });
    await expect(install).toBeEnabled();
    await install.click();
    const installs = async () =>
      (await fixture(page)).commands.filter(
        ({ command }) => command === 'desktop_update_install',
      );
    await expect.poll(async () => (await installs()).length).toBe(1);
    const editableSource = () =>
      page.evaluate(() => {
        const node = document.querySelector('[aria-label="MDX source"]');
        return node instanceof HTMLElement && node.isContentEditable;
      });
    await expect.poll(editableSource).toBe(false);
    await page.keyboard.press('Escape');
    await expect(settings).toBeVisible();
    expect((await fixture(page)).files['math/note.mdx']).toBe(edited);
    const calls = await installs();
    expect(calls).toEqual([
      {
        command: 'desktop_update_install',
        args: { id: 'synthetic-update-1' },
      },
    ]);
    expect(JSON.stringify(calls)).not.toContain('Update sentinel');
    await page.evaluate(() => {
      (
        window as unknown as { __releaseUpdateInstall?: () => void }
      ).__releaseUpdateInstall?.();
    });
    await expect(settings.getByRole('status')).toContainText(
      outcome === 'cancelled' ? /cancelled/i : /unconfirmed/i,
    );
    await settings
      .getByRole('button', { name: 'Close Settings', exact: true })
      .click();
    if (outcome === 'cancelled') {
      source = page.getByRole('textbox', { name: 'MDX source', exact: true });
      await expect(source).toBeEditable();
      await source.focus();
      await page.keyboard.press('Control+z');
      await saved(page, original);
      await page.keyboard.press('Control+Shift+z');
      await saved(page, edited);
    } else {
      source = page.getByRole('textbox', { name: 'MDX source', exact: true });
      await expect(source).toBeVisible();
      await expect(source).toContainText('Update sentinel');
      await expectReadableText(source.locator('.cm-line').last());
      await expect.poll(editableSource).toBe(false);
      await source.focus();
      await page.keyboard.press('Control+z');
      expect((await fixture(page)).files['math/note.mdx']).toBe(edited);
      await capture(page, info, 'shared-unconfirmed-update-readable-source');
      await page.mouse.move(1, 200);
      await page
        .getByRole('button', { name: 'Open settings', exact: true })
        .click();
      const reopened = page.getByRole('dialog', { name: 'Settings' });
      await expect(
        reopened.getByRole('button', {
          name: 'Check for updates',
          exact: true,
        }),
      ).toBeDisabled();
      await expect(
        reopened.getByRole('button', {
          name: 'Download and install',
          exact: true,
        }),
      ).toHaveCount(0);
    }
    expect(await installs()).toEqual(calls);
    expect(
      (await fixture(page)).opens.filter(
        ({ path }) => path === 'math/note.mdx',
      ),
    ).toHaveLength(1);
    expect((await fixture(page)).browserStorageOpens).toBe(0);
  });
}

test('shared native candidate keeps two document modes, autosave and navigation usable at tablet and mobile widths', async ({
  page,
}, info) => {
  await nativeEntry(page);
  await openNote(page);
  for (const [name, width, height] of [
    ['tablet', 820, 1180],
    ['mobile', 390, 844],
  ] as const) {
    await page.setViewportSize({ width, height });
    const close = page.getByRole('button', {
      name: 'Close navigation',
      exact: true,
    });
    if (await close.isVisible()) await close.click();
    await expect
      .poll(() =>
        page
          .locator('#notes-navigation')
          .evaluate((node) => node.getBoundingClientRect().right),
      )
      .toBeLessThanOrEqual(0);
    await mode(page, 'Preview');
    const editor = page.getByRole('textbox', { name: 'Editable document' });
    await expect(editor).toBeVisible();
    await expect(
      page.getByRole('status', { name: 'Document save status' }),
    ).toHaveText('Saved to file');
    await expect(
      page.getByRole('button', { name: 'Split', exact: true }),
    ).toHaveCount(0);
    await expect(page.locator('.mode-island-actions')).not.toContainText(
      'Split',
    );
    await expect(page.locator('.mode-island-actions button')).toHaveCount(2);
    await expect(editor.locator('input,textarea,.cm-editor')).toHaveCount(0);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
    const main = await page
      .getByRole('main', { name: 'Document workspace' })
      .boundingBox();
    expect(main).not.toBeNull();
    expect(main!.height).toBeLessThanOrEqual(height + 1);
    await page
      .getByRole('button', { name: 'Open navigation', exact: true })
      .click();
    await expect(
      page.getByRole('button', { name: 'Open math/note.mdx', exact: true }),
    ).toBeVisible();
    await dismissNavigation(page);
    await page.mouse.move(width * 0.65, height * 0.7);
    await expect
      .poll(() =>
        page
          .locator('#notes-navigation')
          .evaluate((node) => node.getBoundingClientRect().right),
      )
      .toBeLessThanOrEqual(0);
    await capture(page, info, `native-shared-${name}-browser-adapter`);
  }
  expect((await fixture(page)).files['math/note.mdx']).toBe(original);
  expect((await fixture(page)).browserStorageOpens).toBe(0);
});

test('native recovery explicitly creates a lossless new copy and preserves originals and versions', async ({
  page,
}, testInfo) => {
  await nativeEntry(page);
  await page
    .getByRole('button', { name: 'Choose local vault' })
    .first()
    .click();
  await page
    .getByRole('button', { name: 'Recover a copy', exact: true })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Recover a copy' });
  await expect(dialog.getByRole('status')).toContainText(
    'Some recovery versions',
  );
  await dialog.getByLabel('Recovery version').selectOption({ index: 1 });
  await dialog.getByLabel('Recovered copy filename').fill('recovered.mdx');
  for (const [name, width, height] of [
    ['desktop', 1280, 720],
    ['tablet', 820, 1180],
    ['mobile', 390, 844],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect
      .poll(() =>
        dialog.evaluate((panel) => {
          const select = panel.querySelector('select')!;
          const input = panel.querySelector('input')!;
          const button = panel.querySelector('button[type="submit"]')!;
          const bounds = panel.getBoundingClientRect();
          const controls = [select, input, button].map((control) =>
            control.getBoundingClientRect(),
          );
          return (
            controls.every(
              (box) =>
                box.left >= bounds.left + 16 &&
                box.right <= bounds.right - 16 &&
                box.bottom <= bounds.bottom - 16,
            ) &&
            input.closest('label')!.getBoundingClientRect().top >=
              select.getBoundingClientRect().bottom + 8 &&
            panel.scrollWidth <= panel.clientWidth
          );
        }),
      )
      .toBe(true);
    await dialog.screenshot({
      path: testInfo.outputPath(`native-recovery-dialog-${name}.png`),
      animations: 'disabled',
    });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
  }
  await page.setViewportSize({ width: 800, height: 600 });
  await dialog.getByRole('button', { name: 'Create recovered copy' }).click();
  await expect(dialog).toBeHidden();
  await expectReadableText(
    page.getByRole('heading', { name: 'Document title', exact: true }),
  );
  await expectReadableText(
    page
      .getByRole('textbox', { name: 'MDX source' })
      .locator('.cm-line')
      .filter({ hasText: '# First title' }),
  );
  await page.keyboard.press('Control+End');
  await page.keyboard.type('Recovered typing.');
  await expect
    .poll(async () => (await fixture(page)).files['recovered.mdx'])
    .toBe(original + 'Recovered typing.');
  const result = await page.evaluate(
    () =>
      (window as unknown as { __nativeFixture: NativeFixture }).__nativeFixture,
  );
  expect(result.files['recovered.mdx']).toBe(original + 'Recovered typing.');
  expect(result.files['math/note.mdx']).toBe(original);
  expect(
    result.commands.filter(
      ({ command, args }) =>
        command === 'recovery_draft' &&
        ['delete-version', 'migrate'].includes(String(args.action)),
    ),
  ).toEqual([]);
  expect(
    result.commands.filter(({ command }) => command === 'create_vault_source'),
  ).toHaveLength(1);
});

test('closing recovery during a held native read creates zero files', async ({
  page,
}) => {
  await nativeEntry(page);
  await page
    .getByRole('button', { name: 'Choose local vault' })
    .first()
    .click();
  await page.evaluate(() => {
    (
      window as unknown as { __nativeFixture: NativeFixture }
    ).__nativeFixture.holdRecoveryRead = true;
  });
  await page
    .getByRole('button', { name: 'Recover a copy', exact: true })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Recover a copy' });
  await dialog.getByLabel('Recovery version').selectOption({ index: 1 });
  await dialog.getByLabel('Recovered copy filename').fill('cancelled.mdx');
  await dialog.getByRole('button', { name: 'Create recovered copy' }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          typeof (window as unknown as { __releaseRecovery?: () => void })
            .__releaseRecovery,
      ),
    )
    .toBe('function');
  await dialog.getByRole('button', { name: 'Close Recover a copy' }).click();
  await page.evaluate(() =>
    (
      window as unknown as { __releaseRecovery?: () => void }
    ).__releaseRecovery?.(),
  );
  await expect(
    page.getByRole('button', { name: 'Recover a copy', exact: true }),
  ).toBeEnabled();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (
            window as unknown as { __nativeFixture: NativeFixture }
          ).__nativeFixture.commands
            .filter(({ command }) => command === 'set_documents_dirty')
            .at(-1)?.args.busy,
      ),
    )
    .toBe(false);
  expect(
    await page.evaluate(
      () =>
        (
          window as unknown as { __nativeFixture: NativeFixture }
        ).__nativeFixture.commands.filter(
          ({ command }) => command === 'create_vault_source',
        ).length,
    ),
  ).toBe(0);
});

test('recovery modal owns shortcuts while filename native undo and the closed-modal palette still work', async ({
  page,
}) => {
  await nativeEntry(page);
  await openNote(page);
  const editor = page.getByRole('textbox', { name: 'MDX source' });
  await editor.click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('Modal history witness.');
  const revised = original + 'Modal history witness.';
  await saved(page, revised);
  await navigation(page);
  await page
    .getByRole('button', { name: 'Recover a copy', exact: true })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Recover a copy' });
  const filename = dialog.getByLabel('Recovered copy filename');
  await expect(filename).toBeEnabled();
  await filename.fill('copy.mdx');
  await filename.press('End');
  await page.keyboard.type('x');
  await page.keyboard.press('Control+z');
  await expect(filename).toHaveValue('copy.mdx');
  await page.keyboard.press('Control+k');
  await expect(
    page.getByRole('dialog', { name: 'Command palette' }),
  ).toBeHidden();
  await page.keyboard.press('Control+e');
  await expect(page.locator('[data-editor-mode]')).toHaveAttribute(
    'data-editor-mode',
    'source',
  );
  // Even a newer background control must not route canonical history while modal.
  await page
    .getByRole('button', { name: 'Open right panel', exact: true })
    .focus();
  await page.keyboard.press('Control+z');
  expect((await fixture(page)).files['math/note.mdx']).toBe(revised);
  await dialog.getByRole('button', { name: 'Close Recover a copy' }).click();
  await page.keyboard.press('Control+k');
  await expect(
    page.getByRole('dialog', { name: 'Command palette' }),
  ).toBeVisible();
  await page.keyboard.press('Control+k');
  await expect(
    page.getByRole('dialog', { name: 'Command palette' }),
  ).toBeHidden();
  await page
    .getByRole('button', { name: 'Open right panel', exact: true })
    .focus();
  await page.keyboard.press('Control+z');
  await saved(page, original);
});

test('recovery discovery shows pending and failure, preserves cached options, and retries explicitly', async ({
  page,
}, testInfo) => {
  await nativeEntry(page);
  await page
    .getByRole('button', { name: 'Choose local vault' })
    .first()
    .click();
  await page.evaluate(() => {
    (
      window as unknown as { __nativeFixture: NativeFixture }
    ).__nativeFixture.holdRecoveryList = true;
  });
  await page
    .getByRole('button', { name: 'Recover a copy', exact: true })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Recover a copy' });
  await expect(dialog.getByText('Loading recovery versions…')).toBeVisible();
  await expect(
    dialog.getByText('No retained versions are available.'),
  ).toBeHidden();
  await expect(
    dialog.getByRole('button', { name: 'Close Recover a copy' }),
  ).toBeFocused();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          typeof (window as unknown as { __releaseRecoveryList?: () => void })
            .__releaseRecoveryList,
      ),
    )
    .toBe('function');
  await page.evaluate(() => {
    const host = window as unknown as {
      __nativeFixture: NativeFixture;
      __releaseRecoveryList?: () => void;
    };
    host.__nativeFixture.holdRecoveryList = false;
    host.__releaseRecoveryList?.();
  });
  const version = dialog.getByLabel('Recovery version');
  await expect(version).toBeEnabled();
  await version.selectOption({ index: 1 });
  const selected = await version.inputValue();
  await page.evaluate(() => {
    (
      window as unknown as { __nativeFixture: NativeFixture }
    ).__nativeFixture.failRecoveryList = true;
  });
  await dialog.getByRole('button', { name: 'Refresh versions' }).click();
  await expect(
    dialog.getByText('Recovery versions could not be refreshed.'),
  ).toBeVisible();
  await expect(
    dialog.getByText('No retained versions are available.'),
  ).toBeHidden();
  await expect(version).toHaveValue(selected);
  await expect(page.getByRole('alert')).toContainText(
    'The operation could not finish.',
  );
  await dialog.screenshot({
    path: testInfo.outputPath('native-recovery-discovery-failure.png'),
    animations: 'disabled',
  });
  await page.evaluate(() => {
    (
      window as unknown as { __nativeFixture: NativeFixture }
    ).__nativeFixture.failRecoveryList = false;
  });
  await dialog.getByRole('button', { name: 'Retry discovery' }).click();
  await expect(
    dialog.getByText('Recovery versions could not be refreshed.'),
  ).toBeHidden();
  await expect(version).toBeEnabled();
  await expect(version).toHaveValue(selected);
  const commands = (await fixture(page)).commands;
  expect(
    commands.filter(
      ({ command, args }) =>
        command === 'recovery_draft' && args.action === 'list',
    ),
  ).toHaveLength(3);
  expect(
    commands.filter(({ command }) => command === 'create_vault_source'),
  ).toHaveLength(0);
});

test('failed save confirms current recovery only after the published snapshot receives its durable acknowledgement', async ({
  page,
}, info) => {
  await nativeEntry(page);
  await openNote(page);
  await dismissNavigation(page);
  await page.evaluate(() => {
    const host = window as unknown as { __nativeFixture: NativeFixture };
    host.__nativeFixture.failSaves = true;
    host.__nativeFixture.holdRecoveryAppend = true;
  });
  const editor = page.getByRole('textbox', { name: 'MDX source' });
  await editor.click();
  await page.keyboard.press('Control+End');
  await page.keyboard.insertText('Pending recovery.');
  const pending = original + 'Pending recovery.';
  const status = page.getByRole('status', { name: 'Document save status' });
  await expect(status).toHaveText('Not saved');
  await expect
    .poll(async () => (await fixture(page)).publishedRecovery)
    .toBeGreaterThan(0);
  await expect(status).not.toContainText('Recovery confirmed');
  expect((await fixture(page)).files['math/note.mdx']).toBe(original);
  await page.evaluate(() => {
    const host = window as unknown as {
      __nativeFixture: NativeFixture;
      __releaseRecoveryAppend?: () => void;
    };
    host.__nativeFixture.holdRecoveryAppend = false;
    host.__releaseRecoveryAppend?.();
  });
  await expect(status).toHaveText('Not saved · Recovery confirmed');
  await expect(editor).toBeFocused();
  const state = await fixture(page);
  expect(state.files['math/note.mdx']).toBe(original);
  expect(
    state.commands
      .filter(
        (entry) =>
          entry.command === 'recovery_draft' && entry.args.action === 'append',
      )
      .at(-1)?.args.input,
  ).toMatchObject({ source: pending });
  await expect(editor).toContainText('Pending recovery.');
  await capture(page, info, 'native-recovery-confirmed');
});

test('automatically observes external source and preserves keyboard history and the next exact save precondition', async ({
  page,
}, info) => {
  await nativeEntry(page);
  await openNote(page);
  await dismissNavigation(page);
  const editor = page.getByRole('textbox', { name: 'MDX source' });
  await editor.click();
  await page.keyboard.press('Control+End');
  const external = original
    .replace('First title', 'External title')
    .replace(
      'A **bold** paragraph',
      'An externally changed **bold** paragraph',
    );
  await page.evaluate((source) => {
    (
      window as unknown as { __nativeFixture: NativeFixture }
    ).__nativeFixture.files['math/note.mdx'] = source;
  }, external);
  await expect(editor).toContainText('External title');
  await expect(editor).toBeFocused();
  expect((await fixture(page)).saves).toHaveLength(0);
  await page.keyboard.insertText('Typed after disk.');
  await saved(page, external + 'Typed after disk.');
  expect((await fixture(page)).saves[0]?.revision).toMatch(/^external-/);
  await page.keyboard.press('Control+z');
  await saved(page, external);
  await page.keyboard.press('Control+z');
  await saved(page, original);
  expect((await fixture(page)).browserStorageOpens).toBe(0);
  await capture(page, info, 'external-source-history');
});

test('automatically refreshes unopened vault paths without disturbing focused source or history', async ({
  page,
}, info) => {
  await nativeEntry(page);
  await openNote(page);
  const editor = page.getByRole('textbox', { name: 'MDX source' });
  await expect(editor).toBeFocused();
  await page.keyboard.press('Control+End');
  await page.keyboard.insertText('Local inventory history.');
  const edited = original + 'Local inventory history.';
  await saved(page, edited);
  const owningEditor = await editor.elementHandle();
  const baseline = await fixture(page);
  const paths = page.locator('#notes-navigation');
  const freshness = paths.getByRole('status', {
    name: 'Navigation freshness',
    includeHidden: true,
  });
  await expect(paths).toHaveAttribute('aria-hidden', 'true');
  await expect(
    paths.locator('button[aria-label="Open other.mdx"]'),
  ).toHaveCount(1);

  // Later-page failure must retain the last complete list while the editor keeps ownership.
  await page.evaluate(() => {
    const state = (window as unknown as { __nativeFixture: NativeFixture })
      .__nativeFixture;
    state.holdInventoryContinuation = true;
    state.failInventoryContinuation = true;
    state.files['independent.mdx'] = '# Independent\r\n';
    for (let index = 0; index < 258; index++)
      state.files[`unopened/note-${index}.mdx`] = '# Unopened\r\n';
  });
  await expect
    .poll(async () =>
      (await fixture(page)).commands.some(
        ({ command, args }) =>
          command === 'vault_inventory' &&
          (args.input as { action?: string })?.action === 'continue',
      ),
    )
    .toBe(true);
  await expect(
    paths.locator('button[aria-label="Open independent.mdx"]'),
  ).toHaveCount(0);
  await expect(
    paths.locator('button[aria-label="Open other.mdx"]'),
  ).toHaveCount(1);
  await expect(editor).toBeFocused();
  expect(
    await owningEditor!.evaluate(
      (node) => node === document.querySelector('[aria-label="MDX source"]'),
    ),
  ).toBe(true);
  await page.evaluate(() => {
    const host = window as unknown as {
      __nativeFixture: NativeFixture;
      __releaseInventoryContinuation?: () => void;
    };
    host.__nativeFixture.holdInventoryContinuation = false;
    host.__releaseInventoryContinuation?.();
  });
  // Navigation stays hidden while Source keeps focus, including its freshness status.
  await expect(freshness).toHaveText(
    'Files may be out of date. Refresh to retry.',
  );
  await expect(
    paths.locator('button[aria-label="Open independent.mdx"]'),
  ).toHaveCount(0);
  await expect(editor).toBeFocused();
  expect(await editor.locator('.cm-line').allTextContents()).toEqual(
    edited.replaceAll('\r\n', '\n').split('\n'),
  );
  expect((await fixture(page)).files['math/note.mdx']).toBe(edited);
  await page.evaluate(() => {
    (
      window as unknown as { __nativeFixture: NativeFixture }
    ).__nativeFixture.failInventoryContinuation = false;
  });
  await expect(
    paths.locator('button[aria-label="Open independent.mdx"]'),
  ).toHaveCount(1);
  await expect(freshness).toHaveCount(0);
  await expect(
    paths.locator('button[aria-label="Open unopened/note-257.mdx"]'),
  ).toHaveCount(1);
  await page.evaluate(() => {
    const files = (window as unknown as { __nativeFixture: NativeFixture })
      .__nativeFixture.files;
    files['archive/renamed.mdx'] = files['other.mdx']!;
    delete files['other.mdx'];
  });
  await expect(
    paths.locator('button[aria-label="Open archive/renamed.mdx"]'),
  ).toHaveCount(1);
  await expect(
    paths.locator('button[aria-label="Open other.mdx"]'),
  ).toHaveCount(0);
  await page.evaluate(() => {
    delete (window as unknown as { __nativeFixture: NativeFixture })
      .__nativeFixture.files['independent.mdx'];
  });
  await expect(
    paths.locator('button[aria-label="Open independent.mdx"]'),
  ).toHaveCount(0);

  await expect(paths).toHaveAttribute('aria-hidden', 'true');
  await expect(editor).toBeFocused();
  expect(
    await owningEditor!.evaluate(
      (node) => node === document.querySelector('[aria-label="MDX source"]'),
    ),
  ).toBe(true);
  expect(await editor.locator('.cm-line').allTextContents()).toEqual(
    edited.replaceAll('\r\n', '\n').split('\n'),
  );
  await expect(
    page.getByRole('heading', { name: 'Document title', exact: true }),
  ).toHaveText('note.mdx');
  const refreshed = await fixture(page);
  expect(refreshed.files['math/note.mdx']).toBe(edited);
  expect(refreshed.opens).toEqual(baseline.opens);
  expect(refreshed.closed).toEqual(baseline.closed);
  expect(refreshed.saves).toEqual(baseline.saves);
  expect(
    refreshed.commands.filter(
      ({ command }) => command === 'create_vault_source',
    ),
  ).toEqual([]);
  expect(refreshed.browserStorageOpens).toBe(0);

  await page.keyboard.press('Control+z');
  await saved(page, original);
  await page.keyboard.press('Control+Shift+z');
  await saved(page, edited);
  await expect(editor).toBeFocused();
  expect((await fixture(page)).saves.slice(-2)).toEqual([
    { id: baseline.opens[0]!.id, revision: 'revision-2', source: original },
    { id: baseline.opens[0]!.id, revision: 'revision-3', source: edited },
  ]);
  await capture(page, info, 'automatic-inventory-preserves-owning-source');
});

test('keeps source visible and writing paused while the external file is missing, then confirms its return', async ({
  page,
}, info) => {
  await nativeEntry(page);
  await openNote(page);
  await dismissNavigation(page);
  const editor = page.getByRole('textbox', { name: 'MDX source' });
  await expect(editor).toBeFocused();
  await page.evaluate(() => {
    const files = (window as unknown as { __nativeFixture: NativeFixture })
      .__nativeFixture.files;
    files['moved-primary.mdx'] = files['math/note.mdx']!;
    delete files['math/note.mdx'];
  });
  await expect(
    page.getByRole('status', { name: 'Document save status' }),
  ).toHaveText('File unavailable · Saving paused');
  await expect(
    page.getByRole('status', { name: 'Missing file location' }),
  ).toHaveText('The last check found no file at math/note.mdx.');
  await expect(editor).toContainText('First title');
  const paths = page.locator('#notes-navigation');
  await expect(
    paths.locator('button[aria-label="Open moved-primary.mdx"]'),
  ).toHaveCount(1);
  await expect(
    paths.locator('button[aria-label="Open math/note.mdx"]'),
  ).toHaveCount(1);
  await expect(editor).toBeFocused();
  await expect(
    page.getByRole('heading', { name: 'Document title', exact: true }),
  ).toHaveText('note.mdx');
  const missing = await fixture(page);
  expect(missing.saves).toHaveLength(0);
  expect(missing.opens).toEqual([
    { id: 'note-grant-1', path: 'math/note.mdx' },
  ]);
  expect(missing.closed).toEqual([]);
  expect(missing.files['math/note.mdx']).toBeUndefined();
  expect(missing.files['moved-primary.mdx']).toBe(original);
  expect(
    missing.commands.filter(({ command }) => command === 'create_vault_source'),
  ).toEqual([]);
  await capture(page, info, 'external-missing-source-retained');
  await page.evaluate((source) => {
    (
      window as unknown as { __nativeFixture: NativeFixture }
    ).__nativeFixture.files['math/note.mdx'] = source;
  }, original);
  await expect(
    page.getByRole('status', { name: 'Document save status' }),
  ).toHaveText('Saved to file');
  await expect(
    page.getByRole('status', { name: 'Missing file location' }),
  ).toHaveCount(0);
  await expect(editor).toContainText('First title');
  expect((await fixture(page)).saves).toHaveLength(0);
});

test('keeps each background external revision and earlier typing as separate keyboard history', async ({
  page,
}, info) => {
  await nativeEntry(page);
  await openNote(page);
  await dismissNavigation(page);
  let editor = page.getByRole('textbox', { name: 'MDX source' });
  await editor.click();
  await page.keyboard.press('Control+End');
  await page.keyboard.insertText('Local before background.');
  const local = original + 'Local before background.';
  await saved(page, local);
  await page
    .getByRole('button', { name: 'Open navigation', exact: true })
    .click();
  await navigation(page);
  await page
    .getByRole('button', { name: 'Open other.mdx', exact: true })
    .click();
  await expect(editor).toContainText('Other title');
  const one = local.replace('First title', 'External one');
  const two = one.replace('\r\n', '\n');
  const three = two.replace('External one', 'External three 🌱');
  for (const [index, source] of [one, two, three].entries()) {
    await page.evaluate((source) => {
      (
        window as unknown as { __nativeFixture: NativeFixture }
      ).__nativeFixture.files['math/note.mdx'] = source;
    }, source);
    // A later checked read with the adopted baseline proves the background
    // canonical transaction completed before the next independent publication.
    await expect
      .poll(async () =>
        (await fixture(page)).commands.some(
          ({ command, args }) =>
            command === 'observe_document' &&
            args.id === 'note-grant-1' &&
            args.revision === `external-${index + 1}`,
        ),
      )
      .toBe(true);
    await expect(editor).toContainText('Other title');
  }
  await navigation(page);
  await page
    .getByRole('button', { name: 'Open math/note.mdx', exact: true })
    .click();
  await dismissNavigation(page);
  editor = page.getByRole('textbox', { name: 'MDX source' });
  await expect(editor).toContainText('External three 🌱');
  await editor.click();
  for (const source of [two, one, local, original]) {
    await page.keyboard.press('Control+z');
    await saved(page, source);
  }
  await page.evaluate(() => {
    const host = window as unknown as {
      __historyKeyEvents: {
        key: string;
        ctrl: boolean;
        shift: boolean;
        code: string;
      }[];
    };
    host.__historyKeyEvents = [];
    window.addEventListener(
      'keydown',
      (event) => {
        if (
          event.ctrlKey &&
          event.key.toLowerCase() === 'z' &&
          host.__historyKeyEvents.length < 16
        )
          host.__historyKeyEvents.push({
            key: event.key,
            ctrl: event.ctrlKey,
            shift: event.shiftKey,
            code: event.code,
          });
      },
      true,
    );
  });
  try {
    for (const source of [local, one, two, three]) {
      await page.keyboard.press('Control+Shift+Z');
      await saved(page, source);
    }
  } finally {
    const keys = await page.evaluate(
      () =>
        (window as unknown as { __historyKeyEvents: unknown[] })
          .__historyKeyEvents,
    );
    await info.attach('history-key-events', {
      body: Buffer.from(JSON.stringify(keys)),
      contentType: 'application/json',
    });
    expect(keys).toEqual(
      Array.from({ length: 4 }, () => ({
        key: 'Z',
        ctrl: true,
        shift: true,
        code: 'KeyZ',
      })),
    );
  }
  expect(
    (await fixture(page)).commands.filter(
      ({ command, args }) =>
        command === 'watch_document' && args.id === 'note-grant-1',
    ),
  ).toHaveLength(1);
});

const restoredContext: NativeContext = {
  schema: 1,
  display: {
    mode: 'preview',
    theme: 'light',
    showComponentSource: false,
    corePlugins: { math: true, react: true },
  },
  lastVaultHint: {
    displayPath: '/synthetic/Notes',
    relativePath: 'math/note.mdx',
  },
};

test('restored display and note hint require fresh OS authorization and preserve ordinary Preview and Source history', async ({
  page,
}, info) => {
  await nativeEntry(page, restoredContext);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  const startup = await fixture(page);
  expect(startup.commands[0]?.command).toBe('enable_editor_close_guard');
  expect(
    startup.commands.filter(
      ({ command }) => command === 'desktop_context_read',
    ),
  ).toHaveLength(1);
  expect(
    startup.commands.some(
      ({ command, args }) =>
        command === 'choose_vault' && args.restore !== true,
    ),
  ).toBe(false);
  expect(startup.opens).toEqual([]);
  expect(startup.saves).toEqual([]);
  await page
    .getByRole('button', { name: 'Choose local vault', exact: true })
    .click();
  const preview = page.locator('.rendered-editor .ProseMirror');
  await expect(preview.locator('h1')).toHaveText('First title');
  await expect(preview).toBeFocused();
  await expectReadableText(preview.locator('h1'));
  expect((await fixture(page)).files['math/note.mdx']).toBe(original);
  expect((await fixture(page)).saves).toEqual([]);
  expect(
    (await fixture(page)).opens.filter(({ path }) => path === 'math/note.mdx'),
  ).toHaveLength(1);
  await mode(page, 'Source');
  const source = page.getByRole('textbox', { name: 'MDX source' });
  await expect(source).toBeFocused();
  await page.keyboard.press('Control+End');
  await page.keyboard.insertText(' Restored input');
  await saved(page, original + ' Restored input');
  await page.keyboard.press('Control+z');
  await saved(page, original);
  await page.keyboard.press('Control+Shift+z');
  await saved(page, original + ' Restored input');
  expect((await fixture(page)).browserStorageOpens).toBe(0);
  await capture(page, info, 'native-restored-context-source');
});

test('a newer navigation search defeats a held inventory restoration without acquiring a source', async ({
  page,
}) => {
  await nativeEntry(page, restoredContext);
  await page.evaluate(() => {
    const fixture = (window as unknown as { __nativeFixture: NativeFixture })
      .__nativeFixture;
    for (let i = 0; i < 270; i++) fixture.files[`extra/${i}.md`] = '# Unopened';
    fixture.holdInventoryContinuation = true;
  });
  await page
    .getByRole('button', { name: 'Choose local vault', exact: true })
    .click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          typeof (
            window as unknown as { __releaseInventoryContinuation?: unknown }
          ).__releaseInventoryContinuation,
      ),
    )
    .toBe('function');
  await navigation(page);
  const search = page.getByRole('textbox', {
    name: 'Search documents',
    exact: true,
  });
  await search.fill('other');
  await page.evaluate(() => {
    const host = window as unknown as {
      __nativeFixture: NativeFixture;
      __releaseInventoryContinuation?: () => void;
    };
    host.__nativeFixture.holdInventoryContinuation = false;
    host.__releaseInventoryContinuation?.();
  });
  await expect(
    page.getByRole('button', { name: 'Open other.mdx', exact: true }),
  ).toBeVisible();
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('other');
  expect((await fixture(page)).context.lastVaultHint).toEqual(
    restoredContext.lastVaultHint,
  );
  expect((await fixture(page)).opens).toEqual([]);
  expect((await fixture(page)).saves).toEqual([]);
  expect((await fixture(page)).files['math/note.mdx']).toBe(original);
});

test('a missing saved note stays unopened and its passive path survives fresh vault authorization', async ({
  page,
}) => {
  const missing = {
    ...restoredContext,
    lastVaultHint: {
      displayPath: '/synthetic/Notes',
      relativePath: 'missing.mdx',
    },
  };
  await nativeEntry(page, missing);
  await page
    .getByRole('button', { name: 'Choose local vault', exact: true })
    .click();
  await expect(
    page.getByRole('button', { name: 'Open other.mdx', exact: true }),
  ).toBeVisible();
  const current = await fixture(page);
  expect(current.context.lastVaultHint).toEqual(missing.lastVaultHint);
  expect(current.opens).toEqual([]);
  expect(current.saves).toEqual([]);
  expect(current.files['math/note.mdx']).toBe(original);
  expect(
    current.commands.some(({ command }) => command === 'create_vault_source'),
  ).toBe(false);
});

test('shared Settings and confirmed note selection produce only display and passive hints for a fresh entry', async ({
  page,
  context,
}) => {
  await nativeEntry(page);
  await openNote(page);
  const settings = await openSettings(page);
  await settings.getByRole('button', { name: 'Light', exact: true }).click();
  await settings.getByLabel('Show component source in Preview').check();
  await settings
    .getByRole('button', { name: 'Close Settings', exact: true })
    .click();
  await mode(page, 'Preview');
  await expect
    .poll(async () => (await fixture(page)).context)
    .toEqual({
      schema: 1,
      display: {
        mode: 'preview',
        theme: 'light',
        showComponentSource: true,
        corePlugins: { math: true, react: true },
      },
      lastVaultHint: {
        displayPath: '/synthetic/Notes',
        relativePath: 'math/note.mdx',
      },
    });
  const before = await fixture(page);
  expect(before.files['math/note.mdx']).toBe(original);
  expect(before.saves).toEqual([]);
  for (const { command, args } of before.commands.filter(
    ({ command }) => command === 'desktop_context_write',
  )) {
    expect(command).toBe('desktop_context_write');
    const input = args.input as Record<string, unknown>;
    expect(Object.keys(input).sort()).toEqual(
      input.action === 'preferences'
        ? ['action', 'display']
        : ['action', 'relativePath', 'vaultId'],
    );
  }
  const restarted = await context.newPage();
  await nativeEntry(restarted, before.context);
  await expect(restarted.locator('html')).toHaveAttribute(
    'data-theme',
    'light',
  );
  expect((await fixture(restarted)).opens).toEqual([]);
  expect(
    (await fixture(restarted)).commands.some(
      ({ command, args }) =>
        command === 'choose_vault' && args.restore !== true,
    ),
  ).toBe(false);
  await restarted
    .getByRole('button', { name: 'Choose local vault', exact: true })
    .click();
  const preview = restarted.locator('.rendered-editor .ProseMirror');
  await expect(preview.locator('h1')).toHaveText('First title');
  await expect(preview).toBeFocused();
  expect((await fixture(restarted)).files['math/note.mdx']).toBe(original);
  expect((await fixture(restarted)).saves).toEqual([]);
  expect((await fixture(restarted)).browserStorageOpens).toBe(0);
});

test('creates an observed folder and a relative note without replacing the current Source owner or history', async ({
  page,
}) => {
  await nativeEntry(page);
  await openNote(page);
  await dismissNavigation(page);
  const source = page.getByRole('textbox', { name: 'MDX source' }),
    handle = await source.elementHandle();
  await source.click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('Before folder.');
  await saved(page, original + 'Before folder.');
  await navigation(page);
  await page.getByRole('button', { name: 'New folder', exact: true }).click();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect(
    (await fixture(page)).commands.filter(
      (value) => value.command === 'create_vault_directory',
    ),
  ).toHaveLength(0);
  await page.getByRole('button', { name: 'New folder', exact: true }).click();
  await page.getByRole('textbox', { name: 'Folder path' }).fill('Projects');
  await page
    .getByRole('button', { name: 'Create folder', exact: true })
    .click();
  await expect(page.getByRole('dialog', { name: 'New folder' })).toBeHidden();
  await expect(
    page.getByLabel('Folder Projects', { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Open Projects', exact: true }),
  ).toHaveCount(0);
  expect(
    await source.evaluate((element, previous) => element === previous, handle),
  ).toBe(true);
  await page.getByRole('button', { name: 'New folder', exact: true }).click();
  await page.getByRole('textbox', { name: 'Folder path' }).fill('Projects');
  await page
    .getByRole('button', { name: 'Create folder', exact: true })
    .click();
  await expectOperationDetails(
    page,
    'Folder creation refused (conflict). No directory was created.',
  );
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await dismissNavigation(page);
  await source.click();
  await page.keyboard.press('Control+z');
  await saved(page, original);
  await page.keyboard.press('Control+Shift+z');
  await saved(page, original + 'Before folder.');
  const before = await fixture(page);
  expect(before.opens).toHaveLength(1);
  expect(before.closed).toHaveLength(0);
  expect(before.directories.filter((path) => path === 'Projects')).toHaveLength(
    1,
  );
  const requests = before.commands
    .filter((value) => value.command === 'create_vault_directory')
    .map((value) => value.args.input as { operationId: string; path: string });
  expect(requests).toHaveLength(2);
  expect(requests[0]!.operationId).toMatch(/^[a-f0-9]{32}$/);
  expect(requests[1]!.operationId).not.toBe(requests[0]!.operationId);
  await navigation(page);
  await page.getByRole('button', { name: 'New document', exact: true }).click();
  await page
    .getByRole('textbox', { name: 'Vault-relative filename' })
    .fill('Projects/note.mdx');
  await page
    .getByRole('button', { name: 'Create document', exact: true })
    .click();
  await expect(
    page.getByRole('heading', { name: 'Document title' }),
  ).toHaveText('note.mdx');
  await expect(page.getByRole('textbox', { name: 'MDX source' })).toBeFocused();
  const after = await fixture(page);
  expect(after.files['Projects/note.mdx']).toBe('');
  expect(after.files['math/note.mdx']).toBe(original + 'Before folder.');
});
for (const outcome of ['uncertain', 'lost'] as const)
  test(`does not infer folder success or retry after ${outcome} mkdir while ordinary Source autosave and history continue`, async ({
    page,
  }) => {
    await nativeEntry(page);
    await openNote(page);
    await page.evaluate((value) => {
      (
        window as unknown as { __nativeFixture: NativeFixture }
      ).__nativeFixture.directoryOutcome = value;
    }, outcome);
    const source = page.getByRole('textbox', { name: 'MDX source' }),
      handle = await source.elementHandle();
    await navigation(page);
    await page.getByRole('button', { name: 'New folder', exact: true }).click();
    await page
      .getByRole('textbox', { name: 'Folder path' })
      .fill('Unconfirmed');
    await page
      .getByRole('button', { name: 'Create folder', exact: true })
      .click();
    await expectOperationDetails(
      page,
      'Folder creation is unconfirmed. Do not retry; native completion must be resolved. Existing document editing remains available.',
    );
    await expect(
      page.getByRole('button', { name: 'Create folder', exact: true }),
    ).toBeDisabled();
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(
      page.getByLabel('Folder Unconfirmed', { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'New folder', exact: true }),
    ).toBeDisabled();
    expect(
      await source.evaluate(
        (element, previous) => element === previous,
        handle,
      ),
    ).toBe(true);
    await dismissNavigation(page);
    await source.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('After uncertain folder.');
    await saved(page, original + 'After uncertain folder.');
    await page.keyboard.press('Control+z');
    await saved(page, original);
    await page.keyboard.press('Control+Shift+z');
    await saved(page, original + 'After uncertain folder.');
    const state = await fixture(page);
    expect(
      state.commands.filter(
        (value) => value.command === 'create_vault_directory',
      ),
    ).toHaveLength(1);
    expect(state.opens).toHaveLength(1);
    expect(state.closed).toHaveLength(0);
  });

test('Mathematics setting preserves mixed source and editing history across the toggle', async ({
  page,
}) => {
  await nativeEntry(page);
  await openNote(page);
  await mode(page, 'Preview');
  const editor = page.getByRole('textbox', { name: 'Editable document' });
  const heading = editor.locator('h1');
  const afterFirst = original.replace('First title', 'First title!');
  const afterSecond = afterFirst.replace('First title!', 'First title!?');
  await heading.click();
  await page.keyboard.press('End');
  await page.keyboard.insertText('!');
  await saved(page, afterFirst);
  const beforeToggle = await fixture(page);
  const settings = await openSettings(page);
  await settings.getByRole('checkbox', { name: 'Mathematics' }).uncheck();
  await settings.getByRole('button', { name: 'Close Settings' }).click();
  await expect(editor).toContainText('$x^2$');
  expect((await fixture(page)).saves).toEqual(beforeToggle.saves);
  await expect
    .poll(async () => (await fixture(page)).context.display.corePlugins)
    .toEqual({ math: false, react: true });
  await heading.click();
  await page.keyboard.press('End');
  await page.keyboard.insertText('?');
  await saved(page, afterSecond);
  for (const expected of [afterFirst, original]) {
    await page.keyboard.press('Control+z');
    await saved(page, expected);
  }
  for (const expected of [afterFirst, afterSecond]) {
    await page.keyboard.press('Control+Shift+z');
    await saved(page, expected);
  }
  await page.keyboard.press('Control+k');
  await page
    .getByRole('textbox', { name: 'Search commands and notes' })
    .fill('Close document');
  await page
    .getByRole('button', { name: /Close document Flush and close/ })
    .click();
  await expect
    .poll(async () => (await fixture(page)).closed)
    .toContain('note-grant-1');
  await navigation(page);
  await page
    .getByRole('button', { name: 'Open math/note.mdx', exact: true })
    .click();
  await expect(heading).toHaveText('First title!?');
  await saved(page, afterSecond);
  await expect(
    (await openSettings(page)).getByRole('checkbox', { name: 'Mathematics' }),
  ).not.toBeChecked();
});

test('a freshly selected vault shows the retained copy text before opening any note', async ({
  page,
}) => {
  await nativeEntry(page);
  const retained = '\uFEFF# Local copy\r\n<Counter />\r\n';
  await page.evaluate((source) => {
    (
      window as unknown as { __nativeFixture: NativeFixture }
    ).__nativeFixture.pendingCopy = {
      attemptId: 'd'.repeat(32),
      path: 'rescued.mdx',
      source,
    };
  }, retained);
  await page
    .getByRole('button', { name: 'Choose local vault', exact: true })
    .click();
  await navigation(page);
  await page.getByRole('button', { name: 'Inspect rescued.mdx' }).click();
  const evidence = page.getByLabel('Retained local text');
  expect(await evidence.textContent()).toBe(retained);
  await page.getByRole('button', { name: 'Dismiss recovery entry' }).click();
  await expect(
    page.getByRole('button', { name: 'Inspect rescued.mdx' }),
  ).toHaveCount(0);
  const changes = await page.evaluate(() => {
    const state = (window as unknown as { __nativeFixture: NativeFixture })
      .__nativeFixture;
    return { opens: state.opens.length, saves: state.saves.length };
  });
  expect(changes).toEqual({ opens: 0, saves: 0 });
});

for (const extension of ['md', 'mdx']) {
  test(`continues normal writing after a final formula in a native ${extension} note`, async ({
    page,
  }) => {
    await nativeEntry(page);
    const path = 'writing.' + extension;
    const source =
      '\uFEFF# Writing\r\n\r\n<NeverRun value={1} />\r\n\r\nFirst\r\nsecond\r\nthird\r\nfourth\r\n$x$ suffix\r\n\r\n$x$\r\n';
    await page.evaluate(
      ({ path, source }) => {
        (
          window as unknown as { __nativeFixture: NativeFixture }
        ).__nativeFixture.files[path] = source;
      },
      { path, source },
    );
    await page
      .getByRole('button', { name: 'Choose local vault', exact: true })
      .click();
    await navigation(page);
    await page
      .getByRole('button', { name: 'Open ' + path, exact: true })
      .click();
    await mode(page, 'Preview');
    const editor = page.getByRole('textbox', { name: 'Editable document' });
    await editor.locator('.rendered-math-render').last().click();
    await page.keyboard.press('End');
    await page.keyboard.type(' ');
    await expect(page.getByRole('alert')).toHaveCount(0);
    await page.keyboard.type('next');
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(editor).toContainText('next');
    const exact = source.replace(/\$x\$\r\n$/, () => '$x$&#32;next\r\n');
    await expect
      .poll(async () => (await fixture(page)).files[path])
      .toBe(exact);
    await expect(
      page.getByRole('status', { name: 'Document save status' }),
    ).toHaveText('Saved to file');
    const versions = [exact];
    while (versions.at(-1) !== source && versions.length < 8) {
      await page.keyboard.press('Control+z');
      await expect
        .poll(async () => (await fixture(page)).files[path])
        .not.toBe(versions.at(-1));
      versions.push((await fixture(page)).files[path]!);
    }
    expect(versions.at(-1)).toBe(source);
    for (const version of versions.slice(0, -1).reverse()) {
      await page.keyboard.press('Control+Shift+z');
      await expect
        .poll(async () => (await fixture(page)).files[path])
        .toBe(version);
    }
    await expect(page.getByRole('alert')).toHaveCount(0);
  });
}

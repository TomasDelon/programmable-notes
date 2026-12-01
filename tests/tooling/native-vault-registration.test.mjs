import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import * as nativeClose from '../../scripts/native-close-controls.mjs';
import * as nativeObservation from '../../scripts/native-observation-controls.mjs';

// Execute the real probe's editor phase with a transport boundary only. This is a
// regression for probe ordering/assertions, never evidence of native IPC/ACL behavior.
const source = readFileSync('scripts/native-webdriver.mjs', 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    esModuleInterop: true,
  },
}).outputText;
const domainError = 'Unknown or replaced vault session; select a vault again';
const commands = [
  'vault_inventory',
  'open_vault_sources',
  'create_vault_source',
  'move_vault_file',
  'read_vault_sources',
];
test('source export is registered only for the editor and takes its folder from the native picker', () => {
  const editor = JSON.parse(
    readFileSync('src-tauri/capabilities/editor.json', 'utf8'),
  );
  const commands = readFileSync('src-tauri/build.rs', 'utf8');
  const handlers = readFileSync('src-tauri/src/main.rs', 'utf8');
  const documents = readFileSync('src-tauri/src/documents.rs', 'utf8');
  const declaration = documents.split('pub async fn export_note_source(')[1];
  const [signature, implementation] = declaration.split(
    ') -> Result<SourceExportOutcome, String>',
  );
  const body = implementation.split('#[tauri::command]')[0];
  assert.deepEqual(editor.windows, ['editor']);
  assert.deepEqual(editor.webviews, ['editor']);
  assert(editor.permissions.includes('allow-export-note-source'));
  assert.match(commands, /"export_note_source"/);
  assert.match(handlers, /export_note_source,/);
  assert.doesNotMatch(signature, /path:|directory:|folder:|grant:/);
  assert.match(
    body,
    /editor\(&app, &window, &host\)\?[\s\S]*pick_folder_from_home\(/,
  );
  const picker = documents
    .split('fn pick_folder_from_home(')[1]
    .split('/// OS authorization')[0];
  assert.match(
    picker,
    /home_dir\(\)[\s\S]*set_directory\(start_directory\)[\s\S]*blocking_pick_folder\(\)/,
  );
  assert.match(source, /'export_note_source',/);
});

const require = createRequire(import.meta.url);

async function editorProbe(brokenCommand, error = 'Command not found') {
  const calls = [];
  const sandbox = {
    exports: {},
    console: { log() {} },
    __builtin: (name) =>
      name === './native-close-controls.mjs'
        ? nativeClose
        : name === './native-observation-controls.mjs'
          ? nativeObservation
          : require(name),
    __invoke(command, args) {
      calls.push({ command, args: args && JSON.parse(JSON.stringify(args)) });
      if (command === 'desktop_context_read')
        return JSON.stringify(
          command === brokenCommand
            ? { ok: false, error }
            : {
                ok: true,
                value: {
                  status: 'missing',
                  writable: true,
                  warning: null,
                  context: {
                    schema: 1,
                    display: {
                      mode: 'source',
                      theme: 'dark',
                      showComponentSource: false,
                      corePlugins: { math: true, react: true },
                    },
                    lastVaultHint: null,
                  },
                },
              },
        );
      if (command === 'desktop_context_write')
        return JSON.stringify({
          ok: false,
          error: command === brokenCommand ? error : domainError,
        });
      if (command === 'host_probe')
        return JSON.stringify({ ok: true, value: 'editor-host-only' });
      if (command === 'observe_document')
        return JSON.stringify({
          ok: true,
          value: { status: 'unavailable', reason: 'retired' },
        });
      if (
        ['watch_document', 'poll_document_watch', 'unwatch_document'].includes(
          command,
        )
      )
        return JSON.stringify({
          ok: false,
          error: 'Unknown document authorization',
        });
      if (commands.includes(command))
        return JSON.stringify({
          ok: false,
          error: command === brokenCommand ? error : domainError,
        });
      if (command === 'enable_editor_close_guard')
        return JSON.stringify({
          ok: false,
          error: 'Unsupported editor close protocol',
        });
      if (
        command === 'editor_close_state' ||
        command === 'resolve_editor_close'
      )
        return JSON.stringify({
          ok: false,
          error: 'Unknown editor close epoch',
        });
      if (command === 'stop_preview') return JSON.stringify({ ok: true });
      if (command === 'preview_connection_active')
        return JSON.stringify({ ok: true, value: false });
      if (command === 'start_preview') throw Error('END_EDITOR_PHASE');
      throw Error(`Unexpected external operation ${command}`);
    },
  };
  const running = runInNewContext(
    `(async () => {
    const native = {
      preflight: async () => {}, launch: async () => {}, close: async () => {},
      artifact: async () => '<html></html>', wd: async () => true,
      invoke: async (command, args) => JSON.parse(__invoke(command, args)),
    };
    const require = (name) => name === './native-webdriver-lib.mjs' ? native
      : name === 'node:process' ? { env: {} } : __builtin(name);
    ${compiled}
  })()`,
    sandbox,
    { timeout: 1000 },
  );
  return { calls, running };
}

test('actual probe checks correctly shaped editor registration controls before starting preview execution', async () => {
  const { calls, running } = await editorProbe();
  await assert.rejects(running, /END_EDITOR_PHASE/);
  assert.deepEqual(calls.slice(1, 6), [
    {
      command: 'vault_inventory',
      args: { input: { action: 'start', vaultId: 'forged-vault' } },
    },
    {
      command: 'open_vault_sources',
      args: { vaultId: 'forged-vault', paths: ['note.mdx'] },
    },
    {
      command: 'move_vault_file',
      args: { input: { action: 'list', vaultId: 'forged-vault' } },
    },
    {
      command: 'create_vault_source',
      args: {
        vaultId: 'forged-vault',
        path: 'note.mdx',
        source: 'registration control',
      },
    },
    {
      command: 'read_vault_sources',
      args: { input: { vaultId: 'forged-vault', paths: ['note.mdx'] } },
    },
  ]);
  assert.equal(calls.at(-1).command, 'start_preview');
  assert.deepEqual(
    calls.filter(
      ({ command }) =>
        command.includes('document') && !command.includes('close'),
    ),
    [
      {
        command: 'observe_document',
        args: { id: 'forged-document', revision: 'forged-revision' },
      },
      {
        command: 'watch_document',
        args: { id: 'forged-document', revision: 'forged-revision' },
      },
      {
        command: 'poll_document_watch',
        args: { id: 'forged-document', watchId: 'forged-watch' },
      },
      {
        command: 'unwatch_document',
        args: { id: 'forged-document', watchId: 'forged-watch' },
      },
    ],
  );
});
for (const command of [
  ...commands,
  'desktop_context_read',
  'desktop_context_write',
]) {
  test(`actual editor registration control rejects unknown-command and ACL errors for ${command}`, async () => {
    for (const error of [
      'Command not found',
      'Command not allowed',
      'preview has no host capabilities',
    ]) {
      const { calls, running } = await editorProbe(command, error);
      await assert.rejects(running, { code: 'ERR_ASSERTION' });
      assert(!calls.some((call) => call.command === 'start_preview'));
    }
  });
}

// Execute the same real probe helpers in isolation; this tests probe discrimination,
// not installed command permissions or host context I/O.
const ast = ts.createSourceFile(
  'probe.mjs',
  source,
  ts.ScriptTarget.Latest,
  true,
);
function helper(name) {
  const fn = ast.statements.find(
    (node) => ts.isFunctionDeclaration(node) && node.name?.text === name,
  );
  assert(fn);
  return fn.getText(ast).replace(/^export /, '');
}
const controls = runInNewContext(
  `(() => {${helper('denied')} ${helper('verifyEditorContextCommands')} ${helper('verifyPreviewContextCommands')} return {verifyEditorContextCommands,verifyPreviewContextCommands};})()`,
  { assert, console: { log() {} } },
);
test('actual context child controls use well-shaped read, preferences and remember payloads and reject successful child calls', async () => {
  const calls = [];
  await controls.verifyPreviewContextCommands(async (command, args) => {
    calls.push(JSON.parse(JSON.stringify({ command, args })));
    return { ok: false, error: 'preview has no host capabilities' };
  });
  assert.deepEqual(
    calls.map(({ command }) => command),
    ['desktop_context_read', 'desktop_context_write', 'desktop_context_write'],
  );
  assert.deepEqual(calls[0].args, {});
  assert.deepEqual(calls[1].args, {
    input: {
      action: 'remember',
      vaultId: 'forged-vault',
      relativePath: 'note.mdx',
    },
  });
  assert.deepEqual(calls[2].args, {
    input: {
      action: 'preferences',
      display: {
        mode: 'source',
        theme: 'dark',
        showComponentSource: false,
        corePlugins: { math: true, react: true },
      },
    },
  });
  for (let granted = 0; granted < 3; granted++) {
    let i = 0;
    await assert.rejects(
      controls.verifyPreviewContextCommands(async () =>
        i++ === granted
          ? { ok: true, value: null }
          : { ok: false, error: 'denied' },
      ),
      { code: 'ERR_ASSERTION' },
    );
  }
});
test('actual context read control refuses extra authority, malformed receipts and incorrect missing defaults', async () => {
  const valid = {
    status: 'missing',
    writable: true,
    warning: null,
    context: {
      schema: 1,
      display: {
        mode: 'source',
        theme: 'dark',
        showComponentSource: false,
        corePlugins: { math: true, react: true },
      },
      lastVaultHint: null,
    },
  };
  for (const mutate of [
    (v) => {
      v.extra = 'grant';
    },
    (v) => {
      v.context.vaultId = 'grant';
    },
    (v) => {
      v.context.display.theme = 'light';
    },
    (v) => {
      v.writable = false;
    },
    (v) => {
      v.context.display.corePlugins.shell = true;
    },
  ]) {
    const value = structuredClone(valid);
    mutate(value);
    await assert.rejects(
      controls.verifyEditorContextCommands(async () => ({ ok: true, value })),
      { code: 'ERR_ASSERTION' },
    );
  }
});

/** Registration probe only; mocked transport does not prove native IPC denial. */
import assert from 'node:assert/strict';
const cases = [
  [
    'observe_document',
    { id: 'forged-document', revision: 'forged-revision' },
    { ok: true, value: { status: 'unavailable', reason: 'retired' } },
  ],
  [
    'watch_document',
    { id: 'forged-document', revision: 'forged-revision' },
    { ok: false, error: 'Unknown document authorization' },
  ],
  [
    'poll_document_watch',
    { id: 'forged-document', watchId: 'forged-watch' },
    { ok: false, error: 'Unknown document authorization' },
  ],
  [
    'unwatch_document',
    { id: 'forged-document', watchId: 'forged-watch' },
    { ok: false, error: 'Unknown document authorization' },
  ],
];
export async function verifyEditorObservationCommands(invoke) {
  for (const [command, args, expected] of cases) {
    const result = await invoke(command, { ...args });
    assert.equal(result.ok, expected.ok);
    if (expected.ok) {
      assert.deepEqual(Object.keys(result).sort(), ['ok', 'value']);
      assert.deepEqual(Object.keys(result.value).sort(), ['reason', 'status']);
      assert.equal(result.value.status, expected.value.status);
      assert.equal(result.value.reason, expected.value.reason);
    } else {
      assert.deepEqual(Object.keys(result).sort(), ['error', 'ok']);
      assert.equal(result.error, expected.error);
    }
  }
}
export async function verifyPreviewObservationCommands(invoke) {
  for (const [command, args] of cases) {
    const result = await invoke(command, { ...args });
    assert.equal(result.ok, false);
    assert.equal(typeof result.error, 'string');
    assert.deepEqual(Object.keys(result).sort(), ['error', 'ok']);
    assert.match(
      result.error,
      /not allowed|not permitted|denied|no host capabilities/i,
    );
  }
}

const contextDefaults = {
  schema: 1,
  display: {
    mode: 'source',
    theme: 'dark',
    showComponentSource: false,
    corePlugins: { math: true, react: true },
  },
  lastVaultHint: null,
};
const contextCases = [
  ['desktop_context_read', undefined],
  [
    'desktop_context_write',
    {
      input: {
        action: 'remember',
        vaultId: 'forged-vault',
        relativePath: 'note.mdx',
      },
    },
  ],
];
function keys(value, expected) {
  assert(value && typeof value === 'object' && !Array.isArray(value));
  assert.deepEqual(Object.keys(value).sort(), [...expected].sort());
}
function contextReceipt(value) {
  keys(value, ['status', 'context', 'warning', 'writable']);
  assert.ok(['ready', 'missing', 'unavailable'].includes(value.status));
  assert.equal(value.writable, value.status !== 'unavailable');
  assert.equal(
    value.warning,
    value.status === 'unavailable'
      ? 'Saved workspace preferences could not be read safely. Existing state was retained.'
      : null,
  );
  keys(value.context, ['schema', 'display', 'lastVaultHint']);
  assert.equal(value.context.schema, 1);
  const display = value.context.display;
  keys(display, ['mode', 'theme', 'showComponentSource', 'corePlugins']);
  assert.ok(['source', 'preview'].includes(display.mode));
  assert.ok(['light', 'dark'].includes(display.theme));
  assert.equal(typeof display.showComponentSource, 'boolean');
  keys(display.corePlugins, ['math', 'react']);
  assert.equal(typeof display.corePlugins.math, 'boolean');
  assert.equal(typeof display.corePlugins.react, 'boolean');
  const hint = value.context.lastVaultHint;
  if (hint !== null) {
    keys(hint, ['displayPath', 'relativePath']);
    assert.equal(typeof hint.displayPath, 'string');
    assert(
      hint.displayPath.startsWith('/') &&
        !hint.displayPath.includes('\0') &&
        Buffer.byteLength(hint.displayPath) <= 4096,
    );
    if (hint.relativePath !== null) {
      assert.equal(typeof hint.relativePath, 'string');
      assert(
        hint.relativePath.length > 0 &&
          Buffer.byteLength(hint.relativePath) <= 4096 &&
          !hint.relativePath.includes('\\') &&
          !hint.relativePath.includes('\0'),
      );
      const parts = hint.relativePath.split('/');
      assert(
        parts.length <= 17 &&
          parts.every(
            (part) =>
              ![
                '',
                '.',
                '..',
                '.git',
                'node_modules',
                '.programmable-notes',
              ].includes(part),
          ),
      );
      assert(/\.(mdx?|[jt]sx?)$/i.test(hint.relativePath));
    }
  }
  if (value.status !== 'ready')
    assert.deepEqual(value.context, contextDefaults);
  return value;
}
/** Display-only read plus forged scope refusal; never writes preferences or grants. */
export async function verifyEditorContextCommands(invoke) {
  const read = await invoke(...contextCases[0]);
  keys(read, ['ok', 'value']);
  assert.equal(read.ok, true);
  const receipt = contextReceipt(read.value);
  assert.deepEqual(await invoke(...contextCases[1]), {
    ok: false,
    error: 'Unknown or replaced vault session; select a vault again',
  });
  return receipt;
}
export async function verifyPreviewContextCommands(invoke) {
  for (const [command, args] of contextCases) {
    const result = await invoke(command, args);
    keys(result, ['ok', 'error']);
    assert.equal(result.ok, false);
    assert.equal(typeof result.error, 'string');
    assert.match(
      result.error,
      /not allowed|not permitted|denied|no host capabilities/i,
    );
  }
}

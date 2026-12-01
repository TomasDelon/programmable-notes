import assert from 'node:assert/strict';
import test from 'node:test';
import {
  verifyEditorObservationCommands,
  verifyPreviewObservationCommands,
} from '../../scripts/native-observation-controls.mjs';

import * as contextControls from '../../scripts/native-observation-controls.mjs';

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
const missingContext = {
  ok: true,
  value: {
    status: 'missing',
    context: contextDefaults,
    warning: null,
    writable: true,
  },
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
const scopeRefusal = {
  ok: false,
  error: 'Unknown or replaced vault session; select a vault again',
};
const controls = [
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
test('editor controls reach exact safe domain outcomes for all four registered observation commands', async () => {
  const calls = [];
  await verifyEditorObservationCommands(async (command, args) => {
    calls.push([command, args]);
    return controls.find(([name]) => name === command)[2];
  });
  assert.deepEqual(
    calls,
    controls.map(([command, args]) => [command, args]),
  );
});
for (const [broken] of controls) {
  test(`editor observation registration rejects missing or denied handler: ${broken}`, async () => {
    for (const error of [
      'Command not found',
      'Command not allowed',
      'preview has no host capabilities',
    ]) {
      await assert.rejects(
        verifyEditorObservationCommands(async (command) =>
          command === broken
            ? { ok: false, error }
            : controls.find(([name]) => name === command)[2],
        ),
        { code: 'ERR_ASSERTION' },
      );
    }
  });
  test(`preview observation probe rejects admitted or absent handler: ${broken}`, async () => {
    for (const admitted of [
      { ok: true, value: {} },
      { ok: false, error: 'Unknown document authorization' },
      { ok: false, error: 'Command not found' },
    ]) {
      await assert.rejects(
        verifyPreviewObservationCommands(async (command) =>
          command === broken ? admitted : { ok: false, error: 'not allowed' },
        ),
        { code: 'ERR_ASSERTION' },
      );
    }
  });
}
test('preview controls use all correct argument shapes and require authorization refusals', async () => {
  const calls = [];
  await verifyPreviewObservationCommands(async (command, args) => {
    calls.push([command, args]);
    return { ok: false, error: 'preview has no host capabilities' };
  });
  assert.deepEqual(
    calls,
    controls.map(([command, args]) => [command, args]),
  );
});

test('context editor controls call noarg read and safe forged remember with exact closed receipts', async () => {
  const calls = [];
  const result = await contextControls.verifyEditorContextCommands(
    async (command, args) => {
      calls.push([command, args]);
      return command === 'desktop_context_read' ? missingContext : scopeRefusal;
    },
  );
  assert.deepEqual(calls, contextCases);
  assert.equal(result.status, 'missing');
});
for (const [broken] of contextCases) {
  test(`context editor registration rejects unknown or ACL refusal: ${broken}`, async () => {
    for (const error of [
      'Command not found',
      'Command not allowed',
      'preview has no host capabilities',
    ])
      await assert.rejects(
        contextControls.verifyEditorContextCommands(async (command) =>
          command === broken
            ? { ok: false, error }
            : command === 'desktop_context_read'
              ? missingContext
              : scopeRefusal,
        ),
        { code: 'ERR_ASSERTION' },
      );
  });
  test(`context child control rejects admitted, missing or scope-only handler: ${broken}`, async () => {
    for (const result of [
      { ok: true, value: {} },
      { ok: false, error: 'Command not found' },
      scopeRefusal,
    ])
      await assert.rejects(
        contextControls.verifyPreviewContextCommands(async (command) =>
          command === broken
            ? result
            : { ok: false, error: 'preview has no host capabilities' },
        ),
        { code: 'ERR_ASSERTION' },
      );
  });
}
test('context preview controls send the same well-shaped arguments', async () => {
  const calls = [];
  await contextControls.verifyPreviewContextCommands(async (command, args) => {
    calls.push([command, args]);
    return { ok: false, error: 'preview has no host capabilities' };
  });
  assert.deepEqual(calls, contextCases);
});
test('context read rejects unknown authority, incomplete DTOs, warning/writability mismatch and altered fallback defaults', async () => {
  for (const mutate of [
    (v) => {
      v.extra = true;
    },
    (v) => {
      v.value.context.vaultId = 'forged';
    },
    (v) => {
      delete v.value.context.lastVaultHint;
    },
    (v) => {
      v.value.context.display.corePlugins.shell = true;
    },
    (v) => {
      v.value.context.display.theme = 'light';
    },
    (v) => {
      v.value.warning = 'private path';
    },
    (v) => {
      v.value.writable = false;
    },
    (v) => {
      v.value.status = 'unknown';
    },
    (v) => {
      v.value.context.lastVaultHint = {
        displayPath: '/label',
        relativePath: null,
        grant: 'forged',
      };
    },
  ]) {
    const value = structuredClone(missingContext);
    mutate(value);
    await assert.rejects(
      contextControls.verifyEditorContextCommands(async (command) =>
        command === 'desktop_context_read' ? value : scopeRefusal,
      ),
      { code: 'ERR_ASSERTION' },
    );
  }
});
test('context reader accepts closed ready and unavailable receipts with correct fallback semantics', async () => {
  for (const status of ['ready', 'unavailable']) {
    const value = structuredClone(missingContext);
    value.value.status = status;
    if (status === 'ready')
      value.value.context.lastVaultHint = {
        displayPath: '/display-only',
        relativePath: 'note.mdx',
      };
    else {
      value.value.warning =
        'Saved workspace preferences could not be read safely. Existing state was retained.';
      value.value.writable = false;
    }
    assert.equal(
      (
        await contextControls.verifyEditorContextCommands(async (command) =>
          command === 'desktop_context_read' ? value : scopeRefusal,
        )
      ).status,
      status,
    );
  }
});

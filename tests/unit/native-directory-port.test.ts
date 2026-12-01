import { expect, it, vi } from 'vitest';
const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
import { nativeDocuments } from '../../src/documents/native';
it('uses only the closed directory input under the fixed native command', async () => {
  const input = {
    vaultId: 'vault',
    operationId: 'a'.repeat(32),
    path: 'Projects',
  };
  invoke.mockResolvedValueOnce({ status: 'uncertain', ...input });
  await expect(nativeDocuments.createVaultDirectory(input)).resolves.toEqual({
    status: 'uncertain',
    ...input,
  });
  expect(invoke).toHaveBeenCalledExactlyOnceWith('create_vault_directory', {
    input,
  });
});

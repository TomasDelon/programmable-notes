import { createHash, webcrypto } from 'node:crypto';
import { File as NodeFile } from 'node:buffer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  appendAttachmentReferences,
  importVaultAttachments,
  readVaultAttachment,
  type AttachmentAction,
  type AttachmentBytesRequest,
} from '../../src/documents/vaultAttachments';
import { attachmentReferences } from '../../src/web/previewAssets';

const pdf = new TextEncoder().encode(
  '%PDF-1.7\r\n1 0 obj\r\nendobj\r\n%%EOF\r\n',
);
const id = `sha256:${createHash('sha256').update(pdf).digest('hex')}`;
const token = 'a'.repeat(32);
const original = '\ufeffFirst\r\nSecond\r\n';

function wireBytes(data: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(data.byteLength);
  new Uint8Array(buffer).set(data);
  return buffer;
}

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('File', NodeFile);
});
afterEach(() => vi.unstubAllGlobals());

function transport() {
  return {
    choose: vi.fn(async () => ({
      token,
      files: [
        {
          id,
          mime: 'application/pdf',
          name: 'Report.pdf',
          byteLength: pdf.length,
        },
      ],
    })),
    bytes: vi.fn<(input: AttachmentBytesRequest) => Promise<unknown>>(
      async () => wireBytes(pdf),
    ),
    finish: vi.fn<(input: AttachmentAction) => Promise<null>>(async () => null),
    export: vi.fn(),
  };
}

it('verifies exact native bytes before one reference change, preserving BOM and CRLF', async () => {
  const native = transport();
  const result = await importVaultAttachments(
    native,
    (files) => appendAttachmentReferences(original, files, 'Note.md'),
    () => {},
  );
  expect(result).toBe(original + `\r\n\r\n[Report.pdf](attachment:${id})\r\n`);
  expect(native.bytes).toHaveBeenCalledExactlyOnceWith({
    kind: 'selection',
    index: 0,
    token,
  });
  expect(native.finish).toHaveBeenCalledExactlyOnceWith({
    action: 'publish',
    token,
  });
  await expect(
    readVaultAttachment(native, id, 'Report.pdf'),
  ).resolves.toMatchObject({
    id,
    mime: 'application/pdf',
    name: 'Report.pdf',
    byteLength: pdf.length,
  });
});

it('cancels the whole native selection when matching-length original bytes differ', async () => {
  const native = transport();
  const changed = pdf.slice();
  changed[7] = 54;
  native.bytes.mockResolvedValue(wireBytes(changed));
  const prepareSource = vi.fn();
  await expect(
    importVaultAttachments(native, prepareSource, () => {}),
  ).rejects.toThrow('Attachment identity changed');
  expect(prepareSource).not.toHaveBeenCalled();
  expect(native.finish).toHaveBeenCalledExactlyOnceWith({
    action: 'cancel',
    token,
  });
});

it('does not deliver source when its owner changes after native publication', async () => {
  const native = transport();
  let live = true;
  native.finish.mockImplementation(async () => {
    live = false;
    return null;
  });
  await expect(
    importVaultAttachments(
      native,
      (files) => appendAttachmentReferences(original, files, 'Note.md'),
      () => {
        if (!live) throw Error('Note changed.');
      },
    ),
  ).rejects.toThrow('Note changed.');
  expect(native.finish).toHaveBeenCalledExactlyOnceWith({
    action: 'publish',
    token,
  });
});

it('validates byte arrays from the Tauri fallback without coercing invalid entries', async () => {
  const native = transport();
  native.bytes.mockResolvedValue(Array.from(pdf));
  await expect(
    readVaultAttachment(native, id, 'Report.pdf'),
  ).resolves.toMatchObject({ id });
  native.bytes.mockResolvedValue([37, '80', 256]);
  await expect(readVaultAttachment(native, id, 'Report.pdf')).rejects.toThrow(
    'bytes could not be verified',
  );
});

it('cancels selection when appended references would be hidden inside a fenced block', async () => {
  const native = transport();
  await expect(
    importVaultAttachments(
      native,
      (files) =>
        appendAttachmentReferences('```\nunclosed\n', files, 'Note.md'),
      () => {},
    ),
  ).rejects.toThrow('Finish the Markdown block');
  expect(native.finish).toHaveBeenCalledExactlyOnceWith({
    action: 'cancel',
    token,
  });
});

it('retains the original sanitized display name after Markdown reload', async () => {
  const native = transport();
  const name = '*Report* &copy; $100.pdf';
  const asset = await readVaultAttachment(native, id, name);
  const source = appendAttachmentReferences(original, [asset], 'Note.md');
  expect(attachmentReferences(source, 'Note.md')).toEqual([
    expect.objectContaining({ id, label: name, isImage: false }),
  ]);
});

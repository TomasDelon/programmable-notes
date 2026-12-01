import {
  attachmentMarkdown,
  MAX_ASSET_TOTAL_BYTES,
  MEDIA_POLICY,
  prepareAttachment,
  type StoredAsset,
} from '../assets/catalog';
import { type MediaMime } from '../assets/inspection';
import { attachmentReferences } from '../web/previewAssets';

export interface VaultAttachmentNote {
  readonly vaultId: string;
  readonly documentId: string;
}

export type AttachmentBytesRequest =
  | { kind: 'selection'; token: string; index: number }
  | { kind: 'stored'; id: string };
export type AttachmentAction = { action: 'publish' | 'cancel'; token: string };
export interface NoteAttachmentTransport {
  choose(): Promise<unknown>;
  bytes(input: AttachmentBytesRequest): Promise<unknown>;
  finish(input: AttachmentAction): Promise<unknown>;
  export(id: string, name: string): Promise<unknown>;
}

const digestPattern = /^sha256:[a-f0-9]{64}$/;
const tokenPattern = /^[a-f0-9]{32}$/;
const supported = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'application/pdf',
]);

interface SelectedAttachment {
  readonly id: string;
  readonly name: string;
  readonly mime: MediaMime;
  readonly byteLength: number;
}

function decodeSelection(value: unknown): {
  token: string;
  files: SelectedAttachment[];
} {
  if (!value || typeof value !== 'object')
    throw Error('Attachment selection could not be verified.');
  const { token, files } = value as { token?: unknown; files?: unknown };
  if (
    typeof token !== 'string' ||
    !tokenPattern.test(token) ||
    !Array.isArray(files) ||
    !files.length ||
    files.length > 16
  )
    throw Error('Attachment selection could not be verified.');
  let total = 0;
  const metadata = files.map((item: unknown) => {
    if (!item || typeof item !== 'object')
      throw Error('Attachment metadata could not be verified.');
    const { id, name, mime, byteLength } = item as Partial<SelectedAttachment>;
    if (
      typeof id !== 'string' ||
      !digestPattern.test(id) ||
      typeof name !== 'string' ||
      !name ||
      new TextEncoder().encode(name).byteLength > 255 ||
      !mime ||
      !supported.has(mime) ||
      typeof byteLength !== 'number' ||
      !Number.isSafeInteger(byteLength) ||
      byteLength < 1 ||
      byteLength >
        (mime === 'application/pdf'
          ? MEDIA_POLICY.maxPdfBytes
          : MEDIA_POLICY.maxImageBytes)
    )
      throw Error('Attachment metadata could not be verified.');
    total += byteLength;
    return { id, name, mime, byteLength };
  });
  if (total > MAX_ASSET_TOTAL_BYTES)
    throw Error('The attachment selection exceeds 16 MiB.');
  return { token, files: metadata };
}

function checkedBytes(bytes: unknown): ArrayBuffer {
  if (
    Array.isArray(bytes) &&
    bytes.length > 0 &&
    bytes.length <= MEDIA_POLICY.maxPdfBytes
  ) {
    // Tauri may deliver a JSON array when its custom IPC protocol is unavailable.
    const copy = new Uint8Array(bytes.length);
    for (let index = 0; index < bytes.length; index++) {
      const byte: unknown = bytes[index];
      if (
        !Object.hasOwn(bytes, index) ||
        typeof byte !== 'number' ||
        !Number.isInteger(byte) ||
        byte < 0 ||
        byte > 255
      )
        throw Error('Attachment bytes could not be verified.');
      copy[index] = byte;
    }
    return copy.buffer;
  }
  if (
    !(bytes instanceof ArrayBuffer) ||
    !bytes.byteLength ||
    bytes.byteLength > MEDIA_POLICY.maxPdfBytes
  )
    throw Error('Attachment bytes could not be verified.');
  return bytes;
}

/** Publish original bytes only after inspecting the whole selection and verifying
 * the current target. The caller verifies the same source again before editing. */
export async function importVaultAttachments(
  transport: NoteAttachmentTransport,
  prepareSource: (files: readonly StoredAsset[]) => string,
  checkCurrent: () => void,
): Promise<string | null> {
  const selected = await transport.choose();
  if (selected === null) return null;
  const { token, files } = decodeSelection(selected);
  let publishing = false;
  try {
    const prepared: StoredAsset[] = [];
    for (const [index, item] of files.entries()) {
      checkCurrent();
      const bytes = checkedBytes(
        await transport.bytes({ kind: 'selection', index, token }),
      );
      if (bytes.byteLength !== item.byteLength)
        throw Error('Attachment bytes changed during selection.');
      const asset = await prepareAttachment(
        new File([bytes], item.name, { type: item.mime }),
      );
      if (asset.id !== item.id || asset.mime !== item.mime)
        throw Error('Attachment identity changed during selection.');
      prepared.push(asset);
    }
    checkCurrent();
    const source = prepareSource(prepared);
    publishing = true;
    const result = await transport.finish({ action: 'publish', token });
    if (result !== null && result !== undefined)
      throw Error('Attachment storage could not be verified.');
    checkCurrent();
    return source;
  } finally {
    if (!publishing)
      await transport.finish({ action: 'cancel', token }).catch(() => {});
  }
}

export function appendAttachmentReferences(
  source: string,
  files: readonly StoredAsset[],
  path: string,
): string {
  const bom = source.startsWith('\ufeff') ? '\ufeff' : '';
  const text = source.slice(bom.length);
  const eol = text.match(/\r\n|\r|\n/)?.[0] ?? '\n';
  const updated =
    bom +
    text +
    (text ? eol + eol : '') +
    files.map(attachmentMarkdown).join(eol + eol) +
    eol;
  const newReferences = attachmentReferences(updated, path).filter(
    ({ from }) => from >= source.length,
  );
  if (
    newReferences.length !== files.length ||
    newReferences.some(({ id }, index) => id !== files[index]?.id)
  )
    throw Error(
      'Finish the Markdown block at the end of the note before adding attachments.',
    );
  return updated;
}

export async function readVaultAttachment(
  transport: Pick<NoteAttachmentTransport, 'bytes'>,
  id: string,
  label: string,
): Promise<StoredAsset> {
  if (!digestPattern.test(id)) throw Error('Invalid attachment identity.');
  const bytes = checkedBytes(await transport.bytes({ kind: 'stored', id }));
  const asset = await prepareAttachment(
    new File([bytes], label || 'attachment'),
  );
  if (asset.id !== id)
    throw Error('Attachment identity could not be verified.');
  return asset;
}

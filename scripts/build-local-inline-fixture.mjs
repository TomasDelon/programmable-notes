// Build-time trusted fixture only. No supplied document is accepted or evaluated.
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { compileFixture } from './native-inline-react-v1/compile.mjs';

if (process.argv.length !== 3) throw Error('Expected Cargo output directory');
if (process.version !== `v${(await readFile('.nvmrc', 'utf8')).trim()}`)
  throw Error('Pinned Node required');
const { html, manifest } = await compileFixture();
const receipt = JSON.parse(manifest);
if (
  !Buffer.isBuffer(html) ||
  !html.length ||
  html.length > 4 * 1024 * 1024 ||
  !Buffer.isBuffer(manifest) ||
  !manifest.length ||
  manifest.length > 16384 ||
  receipt.profile !== 'inline-react-guarded-v2' ||
  receipt.nativeTested !== false ||
  receipt.generatedCodeEvaluatedOnHost !== false ||
  receipt.artifacts.htmlBytes !== html.length ||
  receipt.artifacts.htmlSha256 !==
    createHash('sha256').update(html).digest('hex')
)
  throw Error('Invalid fixed build');
const length = Buffer.alloc(4);
length.writeUInt32BE(manifest.length);
await writeFile(join(process.argv[2], 'fixture.html'), html, { mode: 0o600 });
await writeFile(
  join(process.argv[2], 'fixture-evidence.bin'),
  Buffer.concat([
    Buffer.from('PN_INLINE_REACT_GUARDED_V2_BUILD\0'),
    length,
    manifest,
    Buffer.from('\0PN_INLINE_REACT_GUARDED_V2_BUILD_END\0'),
  ]),
  { mode: 0o600 },
);

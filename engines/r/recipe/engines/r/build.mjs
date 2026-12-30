#!/usr/bin/env node
// E8 R: makes the served files of engines/r/dist from the webR package on npm (GNU R built for WebAssembly by the webR
// project) and prints the pins for engines.yaml. No R or webR code is changed: the build adds the meter to R.wasm and
// packs a few more of the package's files, and the R package codetools, which webR leaves out and setRefClass needs
// (it is all R code, so Ubuntu's build of it serves). Both downloads are checked against downloads.json.
//
// usage: node engines/r/build.mjs <out dir> [folder with the two downloads]      (needs dpkg-deb)
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import { pack } from '../../lib/emscripten/pack.mjs';
import { FILES } from '../../lib/r/assets.mjs';
import { RUN_PAGES } from '../../lib/r/engine.mjs';
import { meterBinary } from '../../tools/lib/meter-binary.mjs';
import { untar } from '../../tools/lib/swift-assets.mjs';
import { split } from '../kotlin/pack.mjs';

const here = dirname(fileURLToPath(import.meta.url)), [out, downloads] = process.argv.slice(2);
if (!out) throw new Error('usage: node engines/r/build.mjs <out dir> [downloads]');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const pinned = JSON.parse(await readFile(join(here, 'downloads.json'), 'utf8'));

async function download({ url, sha256: expected }) {
  let bytes;
  if (downloads) bytes = await readFile(join(downloads, basename(url)));
  else {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status} fetching ${url}`);
    bytes = Buffer.from(await response.arrayBuffer());
  }
  if (sha256(bytes) !== expected) throw new Error(`${url}: SHA-256 differs from downloads.json`);
  return bytes;
}
const tgz = await download(pinned.webr);
const webr = untar(tgz), dist = name => webr['package/dist/' + name] ?? (() => { throw new Error(`webr has no dist/${name}`); })();

const files = {}, LIBRARY = 'usr/lib/R/library/';
/** Files of one of the images webR mounts over R's folders. */
function image(folder, wanted) {
  const data = gunzipSync(dist(`vfs/${folder}.data.gz`));
  for (const { filename, start, end } of JSON.parse(dist(`vfs/${folder}.js.metadata`)).files)
    if (wanted.test(filename)) files[folder + filename] = data.subarray(start, end);
}
image('usr/lib/R/share', /^\/zoneinfo\//);
// What plot() opens before it draws to Rplots.pdf, as Rscript does; Adobe's note (MustRead.html) goes with its files.
image(LIBRARY + 'grDevices/enc', /./);
image(LIBRARY + 'grDevices/afm', /^\/(Helvetica|Symbol|MustRead)[^/]*$/);
const codetools = untar(gzipSync(execFileSync('dpkg-deb', ['--fsys-tarfile', '-'], { input: await download(pinned.codetools), maxBuffer: 1 << 26 })));
for (const [path, bytes] of Object.entries(codetools)) if (/^usr\/lib\/R\/library\/codetools\/(DESCRIPTION|NAMESPACE|INDEX|Meta\/|R\/)/.test(path)) files[path] = bytes;
for (const name of ['libRblas.so', 'libRlapack.so']) files['usr/lib/R/lib/' + name] = dist(name);

const whole = {
  [FILES.r]: Buffer.from(meterBinary(dist('R.wasm'), { prefix: '__r_', maxPages: RUN_PAGES }).bytes),
  [FILES.files]: Buffer.from(pack(files)),
};
await mkdir(out, { recursive: true });
const pins = { sha256: {}, split: {} };
for (const [name, bytes] of Object.entries(whole)) {
  const cut = split(name, bytes);
  pins.split[name] = cut.split;
  for (const [part, gz] of Object.entries(cut.parts)) { await writeFile(join(out, part), gz); pins.sha256[part] = sha256(gz); }
}
await writeFile(join(out, 'BUILD-INFO.txt'), [
  `package=webr@${pinned.webr.version} sha256:${pinned.webr.sha256}`, `codetools=${pinned.codetools.url} sha256:${pinned.codetools.sha256}`, `r=${pinned.r}`,
  `R.wasm=${dist('R.wasm').length} bytes sha256:${sha256(dist('R.wasm'))}`, `files=${Object.keys(files).length}`,
  ...Object.entries(whole).map(([name, bytes]) => `${name}=${bytes.length} bytes sha256:${sha256(bytes)}`), '',
].join('\n'));
console.log(JSON.stringify(pins, null, 2));

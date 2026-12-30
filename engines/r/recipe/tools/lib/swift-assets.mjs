// E16 Swift: the Node side of the engine's assets (lib/swift/assets.mjs). Every served file is derived from two pinned
// downloads, and every step is checked against engines.yaml `swift`:
//   npm @swiftbrowser/wasm-tools (package-lock integrity, and sha256 of each file used)
//     swift-frontend.wasm.br, wasm-ld.wasm.br -> brotli-decompressed, custom sections dropped -> module_sha256
//   the Swift SDK for WebAssembly from swift.org (sdk.url, sdk.sha256)
//     -> the files engines/swift/sdk-files.txt lists, packed into swift-sdk.pack -> module_sha256
// Each of the three is cut into parts of at most 20 MiB and gzipped deterministically (as the Clang engine's parts),
// each part pinned in derived_sha256. Derived files are cached in node_modules/.cache/pb-swift by digest, and the SDK
// download in its sdk/ folder, so the gate derives and downloads once.
// The app stages the same parts with this module from its vendored copy (pinsFromManifest), so it imports nothing
// the runtime export leaves out (problem.mjs, clang-assets.mjs).
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { brotliDecompressSync, constants as zlibConstants, gunzipSync, gzipSync } from 'node:zlib';
import { FILES, loadAsset, pack } from '../../lib/swift/assets.mjs';
import { PART_BYTES } from '../../lib/cpp/assets.mjs';

const sha256 = data => createHash('sha256').update(data).digest('hex');

/** The same bytes as clang-assets.mjs deterministicGzip (level 9, MTIME 0, OS 0xff); tests/swift.test.mjs checks it. */
export function deterministicGzip(bytes) {
  const raw = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const gz = Buffer.from(gzipSync(raw, { level: 9, memLevel: 8, windowBits: 15, strategy: zlibConstants.Z_DEFAULT_STRATEGY }));
  if (gz.length < 18 || gz[0] !== 0x1f || gz[1] !== 0x8b || gz[2] !== 0x08 || gz[3] !== 0x00) throw new Error('Unexpected gzip header');
  gz[4] = 0; gz[5] = 0; gz[6] = 0; gz[7] = 0;
  gz[9] = 0xff;
  return gz;
}

export const SDK_FILES = 'engines/swift/sdk-files.txt';
const NPM_FILES = { [FILES.frontend]: 'swift-frontend.wasm.br', [FILES.linker]: 'wasm-ld.wasm.br' };
const NPM_NAMES = [...Object.values(NPM_FILES), 'LICENSE.txt'];
const MAX_SDK_BYTES = 512 * 1024 * 1024;

export const cacheDir = modules => join(modules, 'node_modules/.cache/pb-swift');
export const sdkCachePath = (modules, url) => join(cacheDir(modules), 'sdk', basename(new URL(url).pathname));
const partNames = (name, derived) => Object.keys(derived).filter(part => part.startsWith(`${name}.part`))
  .sort((a, b) => Number(a.slice(name.length + 5, -3)) - Number(b.slice(name.length + 5, -3)));

async function readIfPresent(read, path) {
  try { return await read(path); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

async function writeAtomic(path, bytes) {
  await mkdir(join(path, '..'), { recursive: true });
  const temp = `${path}.${randomUUID()}`;
  try { await writeFile(temp, bytes); await rename(temp, path); } finally { await rm(temp, { force: true }).catch(() => {}); }
}

/** A Wasm module without its custom sections (names, producers): the code is unchanged and 40% of the size goes. */
export function stripCustomSections(bytes) {
  const leb = p => { let value = 0, shift = 0, byte; do { byte = bytes[p++]; value += (byte & 0x7f) * 2 ** shift; shift += 7; } while (byte & 0x80); return [value, p]; };
  if (bytes.length < 8 || bytes[0] !== 0 || bytes[1] !== 0x61 || bytes[2] !== 0x73 || bytes[3] !== 0x6d) throw new Error('Not a Wasm module');
  const kept = [bytes.subarray(0, 8)];
  let p = 8;
  while (p < bytes.length) {
    const start = p, id = bytes[p++];
    let size; [size, p] = leb(p);
    if (p + size > bytes.length) throw new Error('Truncated Wasm module');
    if (id !== 0) kept.push(bytes.subarray(start, p + size));
    p += size;
  }
  return Buffer.concat(kept);
}

/** The regular files of a .tar.gz as { path: bytes } (ustar, with pax and GNU long names). Links are refused. */
export function untar(gz) {
  const tar = gunzipSync(gz, { maxOutputLength: MAX_SDK_BYTES });
  const files = Object.create(null);
  const text = (at, n) => { const s = tar.subarray(at, at + n); const end = s.indexOf(0); return s.subarray(0, end < 0 ? n : end).toString('utf8'); };
  let p = 0, longName = null;
  while (p + 512 <= tar.length) {
    if (tar.subarray(p, p + 512).every(b => b === 0)) break;
    const size = parseInt(text(p + 124, 12).trim() || '0', 8);
    const type = String.fromCharCode(tar[p + 156] || 0x30);
    const data = tar.subarray(p + 512, p + 512 + size);
    const prefix = text(p + 345, 155);
    let name = longName ?? (prefix ? `${prefix}/${text(p, 100)}` : text(p, 100));
    longName = null;
    p += 512 + Math.ceil(size / 512) * 512;
    if (type === 'L') { longName = data.toString('utf8').replace(/\0+$/, ''); continue; }
    if (type === 'x') { const m = /\d+ path=([^\n]*)\n/.exec(data.toString('utf8')); if (m) longName = m[1]; continue; }
    if (type === 'g' || type === '5') continue;
    if (type !== '0') throw new Error(`Unexpected tar entry type ${type} for ${name}`);
    if (name.startsWith('./')) name = name.slice(2);
    files[name] = data;
  }
  return files;
}

/** engines/swift/sdk-files.txt as [{ kind: 'open' | 'stat', path }]. A stat-only file is packed empty. */
export function sdkFileList(text) {
  return String(text).split('\n').filter(line => line.trim()).map(line => {
    const m = /^(open|stat) ([A-Za-z0-9_.+/-]+)$/.exec(line);
    if (!m) throw new Error(`${SDK_FILES}: unexpected line ${line}`);
    return { kind: m[1], path: m[2] };
  });
}

/** swift-sdk.pack from the SDK tarball's bytes. */
export function packSdk(tarball, list, root) {
  const all = untar(tarball);
  const files = {};
  for (const { kind, path } of list) {
    const bytes = all[`${root}/${path}`];
    if (!bytes) throw new Error(`The Swift SDK has no ${path}`);
    files[path] = kind === 'open' ? bytes : new Uint8Array(0);
  }
  return pack(files);
}

/** The SDK tarball from the cache, or downloaded once and checked against engines.yaml. */
export async function sdkTarball(modules, sdk, { read = readFile, fetchFn = fetch } = {}) {
  const path = sdkCachePath(modules, sdk.url);
  const cached = await readIfPresent(read, path);
  if (cached) {
    if (sha256(cached) !== sdk.sha256) throw new Error(`${path}: SHA-256 differs from engines.yaml swift.sdk.sha256`);
    return cached;
  }
  const response = await fetchFn(sdk.url);
  if (!response.ok) throw new Error(`HTTP ${response.status} fetching ${sdk.url}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (sha256(bytes) !== sdk.sha256) throw new Error(`${sdk.url}: SHA-256 differs from engines.yaml swift.sdk.sha256`);
  await writeAtomic(path, bytes);
  return bytes;
}

/** One asset whole, derived from its source and checked against module_sha256. */
async function deriveWhole(name, { root, modules, pins, read, fetchFn }) {
  const swift = pins.swift;
  let bytes;
  if (name === FILES.sdk) {
    const list = sdkFileList(await read(join(root, SDK_FILES)));
    bytes = packSdk(await sdkTarball(modules, swift.sdk, { read, fetchFn }), list, swift.sdk.root);
  } else {
    const br = await read(join(modules, 'node_modules', swift.package, NPM_FILES[name]));
    if (sha256(br) !== swift.sha256[NPM_FILES[name]]) throw new Error(`${NPM_FILES[name]}: SHA-256 differs from engines.yaml`);
    bytes = stripCustomSections(brotliDecompressSync(br));
  }
  if (sha256(bytes) !== swift.module_sha256[name]) throw new Error(`${name}: SHA-256 differs from engines.yaml swift.module_sha256`);
  return bytes;
}

/**
 * Every gzipped part of every asset, from the cache or derived (and cached): { [part]: bytes }. Each is checked
 * against derived_sha256. `only` limits it to one asset's parts.
 */
export async function swiftParts({ root, modules = root, pins, read = readFile, fetchFn = fetch, only = null }) {
  const derivedPins = pins.swift.derived_sha256;
  const out = {};
  for (const name of only ? [only] : Object.values(FILES)) {
    const parts = partNames(name, derivedPins);
    const cached = await Promise.all(parts.map(part => readIfPresent(read, join(cacheDir(modules), `${part}.${derivedPins[part]}`))));
    if (parts.length && cached.every((bytes, i) => bytes && sha256(bytes) === derivedPins[parts[i]])) {
      parts.forEach((part, i) => { out[part] = cached[i]; });
      continue;
    }
    const whole = await deriveWhole(name, { root, modules, pins, read, fetchFn });
    const count = Math.ceil(whole.length / PART_BYTES);
    if (count !== parts.length) throw new Error(`${name}: ${count} parts, engines.yaml swift.derived_sha256 pins ${parts.length}`);
    for (let i = 0; i < count; i++) {
      const part = `${name}.part${i}.gz`;
      const gz = deterministicGzip(whole.subarray(i * PART_BYTES, (i + 1) * PART_BYTES));
      if (sha256(gz) !== derivedPins[part]) throw new Error(`${part}: SHA-256 differs from engines.yaml swift.derived_sha256`);
      await writeAtomic(join(cacheDir(modules), `${part}.${derivedPins[part]}`), gz);
      out[part] = gz;
    }
  }
  return out;
}

/**
 * ENGINE_FILES.swift. Checks the npm files and the SDK download against engines.yaml and derives the served parts
 * (from the cache when it holds them). `paths` name each part's source, so a changed byte there is refused.
 */
export async function describeSwift({ root, modules, read, files, pins }) {
  const swift = pins.swift;
  const npm = await files.npm(swift.package, String(swift.version), NPM_NAMES);
  for (const name of NPM_NAMES) if (npm.files[name] !== swift.sha256?.[name]) throw new Error(`Swift ${name}: SHA-256 differs from engines.yaml`);
  if (Object.keys(swift.sha256).length !== NPM_NAMES.length) throw new Error('engines.yaml swift.sha256 pins a file the engine does not use');
  if (Object.keys(swift.module_sha256 ?? {}).sort().join() !== Object.values(FILES).sort().join())
    throw new Error('engines.yaml swift.module_sha256 must pin exactly the three Swift assets');
  const sdkPath = sdkCachePath(modules, swift.sdk.url);
  const tarball = await readIfPresent(read, sdkPath);
  if (tarball && sha256(tarball) !== swift.sdk.sha256) throw new Error(`${sdkPath}: SHA-256 differs from engines.yaml swift.sdk.sha256`);

  const derived = await swiftParts({ root, modules, pins, read });
  const assets = {}, paths = {}, split = {};
  for (const name of Object.values(FILES)) {
    const parts = partNames(name, swift.derived_sha256);
    if (!parts.length) throw new Error(`engines.yaml swift.derived_sha256 has no parts of ${name}`);
    parts.forEach((part, i) => { if (part !== `${name}.part${i}.gz`) throw new Error(`engines.yaml swift.derived_sha256: unexpected ${part}`); });
    split[name] = { parts, sha256: swift.module_sha256[name], gzip: true };
    for (const part of parts) {
      assets[part] = sha256(derived[part]);
      paths[part] = name === FILES.sdk ? (tarball ? sdkPath : null) : npm.paths[NPM_FILES[name]];
    }
  }
  if (Object.keys(swift.derived_sha256).length !== Object.keys(assets).length) throw new Error('Unexpected Swift derived asset pin');
  const inputs = await files.hashes(root, [SDK_FILES, 'engines/swift/NOTICES.txt', 'lib/swift/assets.mjs',
    'lib/swift/compiler.mjs', 'lib/swift/engine.mjs', 'lib/swift/meter.mjs', 'lib/swift/runner.mjs', 'lib/swift/wasi.mjs',
    'lib/cpp/assets.mjs', 'lib/cpp/text.mjs', 'tools/lib/swift-assets.mjs', 'tools/lib/swiftworker.mjs']);
  return {
    assets, inputs, paths, derived,
    exported: { 'engines/swift/NOTICES.txt': inputs['engines/swift/NOTICES.txt'] },
    pins: {
      npm: { [swift.package]: npm.pin }, swift: swift.swift, files: { ...swift.sha256 },
      sdk: { url: swift.sdk.url, sha256: swift.sdk.sha256, root: swift.sdk.root }, split,
    },
  };
}

/**
 * The engines.yaml `swift` pins rebuilt from a runtime manifest entry, for swiftParts outside the bank (the app's
 * stage:engines): every value comes from the entry, which the export checks against engines.yaml.
 */
export function pinsFromManifest(entry) {
  const [[pkg, npm]] = Object.entries(entry.pins.npm);
  return {
    swift: {
      package: pkg, version: npm.version, swift: entry.pins.swift, sha256: { ...entry.pins.files }, sdk: { ...entry.pins.sdk },
      module_sha256: Object.fromEntries(Object.entries(entry.pins.split).map(([name, split]) => [name, split.sha256])),
      derived_sha256: { ...entry.assets },
    },
  };
}

/** The worker's loader: each asset from its cached or freshly derived parts, checked as the browser checks them. */
export function nodeAssetLoader(root, entry, pins) {
  const parts = new Map();
  return name => loadAsset(entry, name, async part => {
    const asset = Object.values(FILES).find(file => part.startsWith(`${file}.part`));
    if (!asset) throw new Error('Unknown Swift part ' + part);
    if (!parts.has(asset)) parts.set(asset, swiftParts({ root, pins, only: asset }));
    return (await parts.get(asset))[part];
  });
}

// E16 Swift: the engine's three files, the same in the gate and the browser. Each is served as gzipped parts of at
// most 20 MiB and checked part by part and whole against the engine's pins (lib/cpp/assets.mjs loadAsset), so a
// changed byte stops the engine before it runs.
//   swift-frontend.wasm  the Swift 6.4 compiler, from npm @swiftbrowser/wasm-tools (brotli-decompressed, custom
//                        sections dropped)
//   wasm-ld.wasm         LLD 21 for WebAssembly, from the same package
//   swift-sdk.pack       the files of the Swift SDK for WebAssembly (swift.org, 6.4.0-RELEASE, wasm32-unknown-wasip1)
//                        that compiling and linking a program opens (engines/swift/sdk-files.txt), in one file
import { loadAsset } from '../cpp/assets.mjs';

export const FILES = Object.freeze({ frontend: 'swift-frontend.wasm', linker: 'wasm-ld.wasm', sdk: 'swift-sdk.pack' });
export const ASSET_NAMES = Object.freeze(Object.values(FILES));
export { loadAsset };

const MAGIC = 'E16PACK1';
const enc = new TextEncoder();

/**
 * One pack from { path: bytes } (paths relative to the SDK root, sorted for a stable result): "E16PACK1", the
 * manifest's length (u32 little endian), the manifest (JSON [[path, size], ...]), then each file's bytes in order.
 */
export function pack(files) {
  const names = Object.keys(files).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const manifest = enc.encode(JSON.stringify(names.map(name => [name, files[name].length])));
  const total = 12 + manifest.length + names.reduce((n, name) => n + files[name].length, 0);
  const out = new Uint8Array(total);
  out.set(enc.encode(MAGIC), 0);
  new DataView(out.buffer).setUint32(8, manifest.length, true);
  out.set(manifest, 12);
  let at = 12 + manifest.length;
  for (const name of names) { out.set(files[name], at); at += files[name].length; }
  return out;
}

/** The files of a pack as { path: bytes } (views into `bytes`, not copies). Throws on a malformed pack. */
export function unpack(bytes) {
  const bad = () => { throw new Error('Malformed Swift SDK pack'); };
  if (bytes.length < 12 || new TextDecoder().decode(bytes.subarray(0, 8)) !== MAGIC) bad();
  const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(8, true);
  if (12 + length > bytes.length) bad();
  let manifest;
  try { manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(12, 12 + length))); } catch { bad(); }
  if (!Array.isArray(manifest)) bad();
  const files = Object.create(null);
  let at = 12 + length;
  for (const entry of manifest) {
    if (!Array.isArray(entry) || typeof entry[0] !== 'string' || !Number.isInteger(entry[1]) || entry[1] < 0) bad();
    const [name, size] = entry;
    if (!/^[A-Za-z0-9_.+-]+(?:\/[A-Za-z0-9_.+-]+)*$/.test(name) || name.split('/').some(p => p === '.' || p === '..')
      || Object.hasOwn(files, name) || at + size > bytes.length) bad();
    files[name] = bytes.subarray(at, at + size);
    at += size;
  }
  if (at !== bytes.length) bad();
  return files;
}

/** Compile the two tools and unpack the SDK. `load(name)` returns a verified asset's bytes. */
export async function loadTools(load) {
  const [frontend, linker, sdk] = await Promise.all(ASSET_NAMES.map(name => load(name)));
  const [frontendModule, linkerModule] = await Promise.all([WebAssembly.compile(frontend), WebAssembly.compile(linker)]);
  return { frontend: frontendModule, linker: linkerModule, sdk: unpack(sdk) };
}

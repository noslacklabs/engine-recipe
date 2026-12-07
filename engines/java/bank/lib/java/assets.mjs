// Browser- and Node-safe asset loader for E3 Java (TeaVM-built OpenJDK javac + TeaVM Wasm-GC).
// Every downloaded asset is SHA-256 verified against the pinned manifest entry before use.
// The derived CSP-safe runtime glue (java-runtime-glue.mjs) is statically bundled from the
// verified bank/vendor export and digest-checked against the pinned manifest entry: no second
// unverified URL fetch or dynamic import is ever executed (no eval, data:, or blob:).
import * as bundledRuntimeGlue from '../../engines/java/java-runtime-glue.mjs';

export const PART_BYTES = 20 * 1024 * 1024;
export const JAVA_ASSETS = Object.freeze({
  compiler: 'compiler-e3.wasm',
  sdk: 'compile-classlib-e3.bin',
  runtime: 'runtime-classlib-e3.bin',
  glue: 'java-runtime-glue.mjs',
});
export const GLUE_FILES = Object.freeze({ runtime: JAVA_ASSETS.glue });

// Minimal Wasm-GC + legacy EH feature probe:
// (module (type (struct)) (type (func)) (func (type 1) try end) (tag (type 1)))
const WASM_GC_EH_PROBE = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  0x01, 0x06, 0x02, 0x5f, 0x00, 0x60, 0x00, 0x00,
  0x03, 0x02, 0x01, 0x01,
  0x0d, 0x03, 0x01, 0x00, 0x01,
  0x0a, 0x07, 0x01, 0x05, 0x00, 0x06, 0x40, 0x0b, 0x0b,
]);

/** True when the host supports Wasm-GC + legacy Wasm EH (Chrome/Edge 119+, Firefox 120+, Safari 18.2+, Node 24+). */
export function supportsWasmGc() {
  try {
    return typeof WebAssembly === 'object' && WebAssembly.validate(WASM_GC_EH_PROBE);
  } catch {
    return false;
  }
}

function toBytes(value) {
  if (value instanceof Uint8Array) return value;
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  return new Uint8Array(value);
}

export async function checkDigest(name, bytes, expected) {
  if (typeof expected !== 'string' || !/^[a-f0-9]{64}$/.test(expected)) {
    throw new Error(name + ': missing or malformed SHA-256 pin');
  }
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const hex = Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
  if (hex !== expected) throw new Error(name + ': SHA-256 differs from the pinned engine');
}

export async function loadAsset(entry, name, readPart) {
  if (!Object.hasOwn(entry.assets ?? {}, name)) throw new Error('Unknown Java asset: ' + name);
  const bytes = toBytes(await readPart(name));
  if (!bytes.length || bytes.length > PART_BYTES) throw new Error('Invalid asset size: ' + name);
  await checkDigest(name, bytes, entry.assets[name]);
  return bytes;
}

export function createHttpAssetLoader(entry, base, fetchImpl = fetch) {
  const baseUrl = new URL(base, globalThis.location?.href);
  const readPart = async part => {
    const response = await fetchImpl(new URL(part, baseUrl));
    if (!response.ok) throw new Error(`HTTP ${response.status} fetching ${part}`);
    return response.arrayBuffer();
  };
  const load = name => loadAsset(entry, name, readPart);
  load.url = name => new URL(name, baseUrl).href;
  return load;
}

export async function loadRuntimeGlue(load) {
  await load(JAVA_ASSETS.glue);
  if (typeof bundledRuntimeGlue.load !== 'function') throw new Error('Unexpected Java runtime glue module');
  return bundledRuntimeGlue;
}

export async function loadCompilerAssets(load, base) {
  const [runtimeGlue, compilerWasm, sdkBin, runtimeBin] = await Promise.all([
    loadRuntimeGlue(load, base),
    load(JAVA_ASSETS.compiler),
    load(JAVA_ASSETS.sdk),
    load(JAVA_ASSETS.runtime),
  ]);
  return { runtimeGlue, compilerWasm, sdkBin, runtimeBin };
}

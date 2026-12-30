// A browser supplies readPart = part => fetch(new URL(part, base)).then(r => r.arrayBuffer()),
// or uses createHttpAssetLoader(entry, base). base is /engines/clang/<assets_id>/.
// Fetch only entry.assets keys. Split files (entry.pins.split) and gzipped single files
// (entry.pins.gzip) verify every compressed part digest before decompressing, then verify
// the joined uncompressed file digest. Adapted JS glue modules (GLUE_FILES) are digest-checked
// and imported from plain same-origin URLs (file:// in Node) with no eval, data:, or blob:.
export const PART_BYTES = 20 * 1024 * 1024;
export const CORE_FILES = ['llvm.core.wasm', 'llvm.core2.wasm', 'llvm.core3.wasm', 'llvm.core4.wasm', 'llvm-resources.tar'];
export const PCH = 'e4-O0.pch';
export const GLUE_FILES = Object.freeze({ clang: 'clang-glue.mjs', wabt: 'wabt-glue.mjs' });

const isNode = () => typeof process === 'object' && process.release?.name === 'node';
let nodeGunzip;

function toBytes(value) {
  if (value instanceof Uint8Array) return value;
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  return new Uint8Array(value);
}

async function gunzipBytes(bytes, maxBytes = PART_BYTES) {
  if (isNode()) {
    if (!nodeGunzip) {
      const { gunzip } = await import(/* @vite-ignore */ 'node:' + 'zlib');
      nodeGunzip = (buf, limit) => new Promise((resolve, reject) =>
        gunzip(buf, { maxOutputLength: limit }, (err, out) => (err ? reject(err) : resolve(out))));
    }
    const out = await nodeGunzip(bytes, maxBytes);
    return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
  }
  if (typeof DecompressionStream !== 'function') {
    throw new Error('DecompressionStream is required to decompress Clang assets');
  }
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  }).pipeThrough(new DecompressionStream('gzip'));
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const part = value instanceof Uint8Array ? value : new Uint8Array(value);
      total += part.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error('Decompressed asset exceeds size limit');
      }
      chunks.push(part);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export async function checkDigest(name, bytes, expected) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const hex = Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
  if (hex !== expected) throw new Error(name + ': SHA-256 differs from the pinned engine');
}

export async function loadAsset(entry, name, readPart) {
  const split = entry.pins?.split?.[name];
  if (split) {
    const chunks = [];
    let length = 0;
    for (const part of split.parts) {
      const bytes = toBytes(await readPart(part));
      if (!bytes.length || bytes.length > PART_BYTES) throw new Error('Invalid asset size: ' + part);
      await checkDigest(part, bytes, entry.assets[part]);
      const chunk = split.gzip ? await gunzipBytes(bytes, PART_BYTES) : bytes;
      if (!chunk.length || chunk.length > PART_BYTES) throw new Error('Invalid asset size: ' + part);
      chunks.push(chunk);
      length += chunk.length;
    }
    const joined = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      joined.set(chunk, offset);
      offset += chunk.length;
    }
    await checkDigest(name, joined, split.sha256);
    if (Object.hasOwn(entry.assets, name)) await checkDigest(name, joined, entry.assets[name]);
    return joined;
  }
  const gz = entry.pins?.gzip?.[name];
  if (gz) {
    const bytes = toBytes(await readPart(gz.file));
    if (!bytes.length || bytes.length > PART_BYTES) throw new Error('Invalid asset size: ' + gz.file);
    await checkDigest(gz.file, bytes, entry.assets[gz.file]);
    const out = await gunzipBytes(bytes, PART_BYTES);
    if (!out.length || out.length > PART_BYTES) throw new Error('Invalid asset size: ' + name);
    await checkDigest(name, out, gz.sha256);
    if (Object.hasOwn(entry.assets, name)) await checkDigest(name, out, entry.assets[name]);
    return out;
  }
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

function resolveModuleUrl(load, name, base) {
  const raw = base
    ? new URL(name, base).href
    : typeof load?.url === 'function'
      ? load.url(name)
      : load?.base
        ? new URL(name, load.base).href
        : null;
  if (!raw) throw new Error('Missing module URL for ' + name);
  const parsed = new URL(raw, globalThis.location?.href);
  if (!['http:', 'https:', 'file:'].includes(parsed.protocol)) {
    throw new Error('Disallowed module protocol for ' + name + ': ' + parsed.protocol);
  }
  if (globalThis.location?.origin && globalThis.location.origin !== 'null' && parsed.origin !== globalThis.location.origin) {
    throw new Error('Cross-origin module URL for ' + name);
  }
  return parsed.href;
}

// Only pinned derived glue modules are imported as JavaScript, from plain same-origin URLs
// (or file:// in Node) after verifying their SHA-256 digests. Learner text only enters Clang's
// virtual tree. The factory keeps YoWASP's resident modules local to one engine instance.
export async function loadCompiler(load, base) {
  await load(GLUE_FILES.clang);
  const { create } = await import(/* @vite-ignore */ resolveModuleUrl(load, GLUE_FILES.clang, base));
  if (typeof create !== 'function') throw new Error('Unexpected Clang glue module');
  const compiler = await create(async url => {
    const name = url.pathname.slice('/clang/'.length);
    if (!CORE_FILES.includes(name) || url.href !== 'file:///clang/' + name) throw new Error('Unknown Clang asset');
    const bytes = await load(name);
    return new Response(bytes, {
      headers: {
        'content-type': name.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream',
        'content-length': String(bytes.length),
      },
    });
  });
  await compiler.runLLVM(null, {}, { fetchProgress() {} });
  return compiler;
}

export async function loadWabt(load, base) {
  await load(GLUE_FILES.wabt);
  const mod = await import(/* @vite-ignore */ resolveModuleUrl(load, GLUE_FILES.wabt, base));
  if (typeof mod.default !== 'function') throw new Error('Unexpected WABT glue module');
  return mod.default();
}

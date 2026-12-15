// Pure-JS in-memory file system store and host bridge for GraalVM Web Image (WasmGC).
// Works identically in browsers (including Web Workers) and Node.js: no Node-only imports.

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder('utf-8');

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

/** Standard IEEE 802.3 CRC-32 (unsigned 32-bit integer). */
export function crc32(bytes) {
  const view = toUint8Array(bytes);
  let crc = 0xffffffff;
  for (let i = 0; i < view.length; i++) {
    crc = CRC32_TABLE[(crc ^ view[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Normalize a string or Uint8Array/ArrayBuffer into a fresh Uint8Array view. */
export function toUint8Array(input) {
  if (input instanceof Uint8Array) return input;
  if (typeof input === 'string') return TEXT_ENCODER.encode(input);
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  throw new TypeError('Expected Uint8Array, ArrayBuffer, TypedArray, or string');
}

/**
 * Normalize a POSIX path to canonical absolute form ("/a/b/c", or "/").
 * Rejects NUL bytes; collapses duplicate slashes; resolves "." and "..".
 */
export function normalizePosixPath(rawPath) {
  if (typeof rawPath !== 'string' || rawPath.length === 0) {
    throw new RangeError('Path must be a non-empty string');
  }
  if (rawPath.includes('\0')) {
    throw new RangeError(`Path must not contain NUL bytes: ${JSON.stringify(rawPath)}`);
  }
  const parts = rawPath.split('/');
  const stack = [];
  for (const seg of parts) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (stack.length > 0) stack.pop();
    } else {
      stack.push(seg);
    }
  }
  return '/' + stack.join('/');
}

/** Return the parent directory of a normalized POSIX path, or null for "/". */
export function parentPosixPath(normalizedPath) {
  const p = normalizePosixPath(normalizedPath);
  if (p === '/') return null;
  const idx = p.lastIndexOf('/');
  return idx <= 0 ? '/' : p.slice(0, idx);
}

/**
 * Pack a byte buffer into big-endian signed 32-bit ints (4 bytes per int).
 * Matches Web Image WasmGC int[] proxy range [-2147483648, 2147483647].
 */
export function packBytesToInt32(bytes) {
  const view = toUint8Array(bytes);
  const wordCount = Math.ceil(view.length / 4);
  const words = new Int32Array(wordCount);
  for (let i = 0; i < wordCount; i++) {
    const off = i * 4;
    const b0 = off < view.length ? view[off] : 0;
    const b1 = off + 1 < view.length ? view[off + 1] : 0;
    const b2 = off + 2 < view.length ? view[off + 2] : 0;
    const b3 = off + 3 < view.length ? view[off + 3] : 0;
    words[i] = (b0 << 24) | (b1 << 16) | (b2 << 8) | b3;
  }
  return words;
}

/**
 * Unpack big-endian signed 32-bit ints (Int32Array, JS array, or Web Image int[] proxy)
 * into an exact-length Uint8Array.
 */
export function unpackInt32ToBytes(words, byteLength) {
  if (!Number.isInteger(byteLength) || byteLength < 0) {
    throw new RangeError(`Invalid byteLength: ${byteLength}`);
  }
  const out = new Uint8Array(byteLength);
  const wordCount = Math.ceil(byteLength / 4);
  for (let i = 0; i < wordCount; i++) {
    const w = words[i] | 0;
    const off = i * 4;
    if (off < byteLength) out[off] = (w >>> 24) & 0xff;
    if (off + 1 < byteLength) out[off + 1] = (w >>> 16) & 0xff;
    if (off + 2 < byteLength) out[off + 2] = (w >>> 8) & 0xff;
    if (off + 3 < byteLength) out[off + 3] = w & 0xff;
  }
  return out;
}

/**
 * Build a minimal PKZIP archive using method 0 (STORED / uncompressed) entries.
 * GraalVM Web Image stubs java.util.zip.Inflater/Deflater/CRC32, so STORED zips
 * are readable by java.util.zip.ZipFile without native zlib.
 *
 * @param {Array<{name: string, data: Uint8Array | string}>} entries
 * @returns {Uint8Array}
 */
export function buildStoredZip(entries) {
  const prepared = entries.map((entry) => {
    if (!entry || typeof entry.name !== 'string' || entry.name.length === 0) {
      throw new RangeError('Each ZIP entry must have a non-empty name');
    }
    const nameBytes = TEXT_ENCODER.encode(entry.name.replace(/^\/+/, ''));
    const dataBytes = toUint8Array(entry.data ?? new Uint8Array(0));
    const checksum = crc32(dataBytes);
    return { nameBytes, dataBytes, checksum };
  });

  let localTotal = 0;
  let centralTotal = 0;
  for (const item of prepared) {
    localTotal += 30 + item.nameBytes.length + item.dataBytes.length;
    centralTotal += 46 + item.nameBytes.length;
  }
  const totalSize = localTotal + centralTotal + 22;
  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);

  const offsets = [];
  let cursor = 0;
  for (const item of prepared) {
    offsets.push(cursor);
    // Local file header (30 bytes + name)
    view.setUint32(cursor, 0x04034b50, true); // signature
    view.setUint16(cursor + 4, 20, true);     // version needed (2.0)
    view.setUint16(cursor + 6, 0x0800, true); // general purpose bit flag: UTF-8 filename
    view.setUint16(cursor + 8, 0, true);      // compression method: 0 = STORED
    view.setUint16(cursor + 10, 0, true);     // mod time
    view.setUint16(cursor + 12, 0x21, true);  // mod date (1980-01-01)
    view.setUint32(cursor + 14, item.checksum, true);
    view.setUint32(cursor + 18, item.dataBytes.length, true); // compressed size
    view.setUint32(cursor + 22, item.dataBytes.length, true); // uncompressed size
    view.setUint16(cursor + 26, item.nameBytes.length, true); // file name length
    view.setUint16(cursor + 28, 0, true);                     // extra field length
    out.set(item.nameBytes, cursor + 30);
    cursor += 30 + item.nameBytes.length;
    out.set(item.dataBytes, cursor);
    cursor += item.dataBytes.length;
  }

  const centralOffset = cursor;
  for (let i = 0; i < prepared.length; i++) {
    const item = prepared[i];
    // Central directory header (46 bytes + name)
    view.setUint32(cursor, 0x02014b50, true); // signature
    view.setUint16(cursor + 4, 20, true);     // version made by
    view.setUint16(cursor + 6, 20, true);     // version needed
    view.setUint16(cursor + 8, 0x0800, true); // UTF-8 flag
    view.setUint16(cursor + 10, 0, true);     // method: STORED
    view.setUint16(cursor + 12, 0, true);     // mod time
    view.setUint16(cursor + 14, 0x21, true);  // mod date
    view.setUint32(cursor + 16, item.checksum, true);
    view.setUint32(cursor + 20, item.dataBytes.length, true);
    view.setUint32(cursor + 24, item.dataBytes.length, true);
    view.setUint16(cursor + 28, item.nameBytes.length, true);
    view.setUint16(cursor + 30, 0, true);     // extra length
    view.setUint16(cursor + 32, 0, true);     // comment length
    view.setUint16(cursor + 34, 0, true);     // disk number
    view.setUint16(cursor + 36, 0, true);     // internal attrs
    view.setUint32(cursor + 38, 0, true);     // external attrs
    view.setUint32(cursor + 42, offsets[i], true);
    out.set(item.nameBytes, cursor + 46);
    cursor += 46 + item.nameBytes.length;
  }

  // End of central directory record (22 bytes)
  view.setUint32(cursor, 0x06054b50, true);
  view.setUint16(cursor + 4, 0, true);
  view.setUint16(cursor + 6, 0, true);
  view.setUint16(cursor + 8, prepared.length, true);
  view.setUint16(cursor + 10, prepared.length, true);
  view.setUint32(cursor + 12, centralTotal, true);
  view.setUint32(cursor + 16, centralOffset, true);
  view.setUint16(cursor + 20, 0, true);

  return out;
}

/**
 * Create a pure-JS in-memory filesystem store that holds preloaded inputs
 * (files + empty directories) and captures outputs written back from Web Image.
 */
export function createMemoryFs(initialFiles = {}) {
  /** @type {Map<string, Uint8Array>} */
  const files = new Map();
  /** @type {Set<string>} */
  const dirs = new Set(['/']);
  /** @type {Map<string, Uint8Array>} */
  const outputs = new Map();

  function ensureParents(normalizedPath) {
    let cur = parentPosixPath(normalizedPath);
    while (cur && !dirs.has(cur)) {
      dirs.add(cur);
      cur = parentPosixPath(cur);
    }
  }

  function mkdir(path) {
    const p = normalizePosixPath(path);
    if (files.has(p)) {
      throw new Error(`Cannot create directory; file exists at ${p}`);
    }
    dirs.add(p);
    ensureParents(p);
    return p;
  }

  function writeFile(path, content) {
    const p = normalizePosixPath(path);
    if (p === '/' || dirs.has(p)) {
      throw new Error(`Cannot write file; directory exists at ${p}`);
    }
    ensureParents(p);
    const view = toUint8Array(content);
    files.set(p, new Uint8Array(view)); // defensive copy
    return p;
  }

  function readFile(path) {
    const p = normalizePosixPath(path);
    const data = files.get(p);
    if (!data) throw new Error(`File not found: ${p}`);
    return new Uint8Array(data);
  }

  function readText(path) {
    return TEXT_DECODER.decode(readFile(path));
  }

  function listDir(path) {
    const dir = normalizePosixPath(path);
    if (!dirs.has(dir)) throw new Error(`Directory not found: ${dir}`);
    const prefix = dir === '/' ? '/' : `${dir}/`;
    const children = new Set();
    for (const p of files.keys()) {
      if (p.startsWith(prefix)) {
        const rest = p.slice(prefix.length);
        const slash = rest.indexOf('/');
        children.add(slash === -1 ? rest : rest.slice(0, slash));
      }
    }
    for (const d of dirs) {
      if (d !== dir && d.startsWith(prefix)) {
        const rest = d.slice(prefix.length);
        const slash = rest.indexOf('/');
        children.add(slash === -1 ? rest : rest.slice(0, slash));
      }
    }
    return [...children].sort();
  }

  function preloadTree(tree) {
    if (tree instanceof Map) {
      for (const [k, v] of tree.entries()) writeFile(k, v);
    } else if (tree && typeof tree === 'object') {
      for (const [k, v] of Object.entries(tree)) writeFile(k, v);
    }
  }

  function clearOutputs() {
    outputs.clear();
  }

  function getOutput(path) {
    const p = normalizePosixPath(path);
    const data = outputs.get(p);
    return data ? new Uint8Array(data) : undefined;
  }

  function getOutputText(path) {
    const data = getOutput(path);
    return data === undefined ? undefined : TEXT_DECODER.decode(data);
  }

  function listOutputs() {
    return [...outputs.keys()].sort();
  }

  /**
   * Build the host bridge object read by Java's KotlinVfs @JS methods
   * via globalThis.__pbKotlinFs.
   */
  function createHostBridge() {
    return {
      dirPaths() {
        return [...dirs].filter((d) => d !== '/').sort();
      },
      filePaths() {
        return [...files.keys()].sort();
      },
      fileSize(path) {
        const data = files.get(normalizePosixPath(path));
        return data ? data.length : -1;
      },
      readFileWords(path, dstWords) {
        const data = files.get(normalizePosixPath(path));
        if (!data) throw new Error(`Host preload missing file: ${path}`);
        const words = packBytesToInt32(data);
        for (let i = 0; i < words.length; i++) {
          dstWords[i] = words[i];
        }
      },
      clearOutputs() {
        outputs.clear();
      },
      writeOutputWords(path, byteLen, srcWords) {
        const p = normalizePosixPath(path);
        const bytes = unpackInt32ToBytes(srcWords, byteLen);
        outputs.set(p, bytes);
      },
    };
  }

  preloadTree(initialFiles);

  return {
    mkdir,
    writeFile,
    readFile,
    readText,
    listDir,
    preloadTree,
    clearOutputs,
    getOutput,
    getOutputText,
    listOutputs,
    createHostBridge,
  };
}

export const HOST_BRIDGE_KEY = '__pbKotlinFs';

/**
 * Install the memory FS bridge onto globalThis.__pbKotlinFs and return a restore() callback.
 */
export function installHostBridge(fs, globalObj = globalThis) {
  const hadOwn = Object.prototype.hasOwnProperty.call(globalObj, HOST_BRIDGE_KEY);
  const previous = globalObj[HOST_BRIDGE_KEY];
  globalObj[HOST_BRIDGE_KEY] = fs.createHostBridge();
  return () => {
    if (hadOwn) {
      globalObj[HOST_BRIDGE_KEY] = previous;
    } else {
      delete globalObj[HOST_BRIDGE_KEY];
    }
  };
}

#!/usr/bin/env node
// E14 Kotlin: packs the kotlinc Web Image build (kotlinc-image.sh) and Kotlin/Wasm WASI stdlib into the served files
// of engines/kotlin/dist:
//   kotlinc.js                    the Web Image JavaScript launcher as an ES module
//   kotlinc.js.wasm.partN.gz      kotlinc.js.wasm with Wasm custom sections stripped, cut into 20 MiB deterministic gzip
//                                 parts (Cloudflare Pages serves at most 25 MiB per file)
//   kotlin-stdlib-wasm-wasi.klib  the Kotlin/Wasm WASI standard library archive
//   BUILD-INFO.txt                build pins and byte/digest record
// and prints the pins for engines.yaml.
//
// usage: node engines/kotlin/pack.mjs <kotlinc out dir> <stdlib klib path> <out dir>
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { constants as zlibConstants, gzipSync } from 'node:zlib';
import { PART_BYTES } from '../../lib/cpp/assets.mjs';

// Supply the same lexical environment as the raw image harness. Import the pinned
// module from its asset URL so the worker never needs eval or an inline script.
export function launcherModule(source) {
  return Buffer.concat([
    Buffer.from('export function createLauncher(globalThis, console, WebAssembly, require, __filename, __dirname, document, self) {\n'),
    source,
    Buffer.from('\nreturn GraalVM;\n}\n'),
  ]);
}

/** Level 9, MTIME 0, OS byte 0xff: matches tools/lib/clang-assets.mjs deterministicGzip. */
export function gzip(bytes) {
  const raw = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const gz = Buffer.from(gzipSync(raw, { level: 9, memLevel: 8, windowBits: 15, strategy: zlibConstants.Z_DEFAULT_STRATEGY }));
  if (gz.length < 18 || gz[0] !== 0x1f || gz[1] !== 0x8b || gz[2] !== 0x08 || gz[3] !== 0x00) {
    throw new Error('Unexpected gzip header');
  }
  gz[4] = 0; gz[5] = 0; gz[6] = 0; gz[7] = 0;
  gz[9] = 0xff;
  return gz;
}

/** Drop Wasm custom sections (section id 0, e.g. name/producers): code is unchanged while shrinking kotlinc.js.wasm. */
export function stripCustomSections(bytes) {
  const leb = p => {
    let value = 0, shift = 0, byte;
    do { byte = bytes[p++]; value += (byte & 0x7f) * 2 ** shift; shift += 7; } while (byte & 0x80);
    return [value, p];
  };
  if (bytes.length < 8 || bytes[0] !== 0 || bytes[1] !== 0x61 || bytes[2] !== 0x73 || bytes[3] !== 0x6d) {
    throw new Error('Not a Wasm module');
  }
  const kept = [bytes.subarray(0, 8)];
  let p = 8;
  while (p < bytes.length) {
    const start = p, id = bytes[p++];
    let size;
    [size, p] = leb(p);
    if (p + size > bytes.length) throw new Error('Truncated Wasm module');
    if (id !== 0) kept.push(bytes.subarray(start, p + size));
    p += size;
  }
  return Buffer.concat(kept);
}

/** Cut `bytes` into PART_BYTES pieces and gzip each: { parts: { name: gz }, split: { parts, sha256, gzip } }. */
export function split(name, bytes) {
  const parts = {};
  for (let i = 0; i * PART_BYTES < bytes.length; i++) {
    parts[`${name}.part${i}.gz`] = gzip(bytes.subarray(i * PART_BYTES, (i + 1) * PART_BYTES));
  }
  return { parts, split: { parts: Object.keys(parts), sha256: sha256(bytes), gzip: true } };
}

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [kotlincDir, klibPath, out] = process.argv.slice(2);
  if (!out) throw new Error('usage: node engines/kotlin/pack.mjs <kotlinc out dir> <stdlib klib path> <out dir>');
  await mkdir(out, { recursive: true });

  const js = launcherModule(await readFile(join(kotlincDir, 'kotlinc.js')));
  const wasmRaw = await readFile(join(kotlincDir, 'kotlinc.js.wasm'));
  const wasmStripped = stripCustomSections(wasmRaw);
  const stdlib = await readFile(klibPath);

  const pins = { sha256: {}, split: {}, build_sha256: { 'kotlinc.js.wasm': sha256(wasmRaw) } };
  await writeFile(join(out, 'kotlinc.js'), js);
  pins.sha256['kotlinc.js'] = sha256(js);
  await writeFile(join(out, 'kotlin-stdlib-wasm-wasi.klib'), stdlib);
  pins.sha256['kotlin-stdlib-wasm-wasi.klib'] = sha256(stdlib);

  const { parts, split: wasmSplit } = split('kotlinc.js.wasm', wasmStripped);
  for (const [part, gz] of Object.entries(parts)) {
    await writeFile(join(out, part), gz);
    pins.sha256[part] = sha256(gz);
  }
  pins.split['kotlinc.js.wasm'] = wasmSplit;

  const info = [
    'graal_repo=https://github.com/oracle/graal',
    'graal_commit=95ce1499c8c96ab7d5a6697c5b4bf42160f3b68b',
    'openjdk_tag=jvmci-25.4-b23',
    'kotlin_version=2.4.21',
    'kotlin_sha256=7cc140e76daf416a0424a5557f99afd7ca89ebd463ea1101261e3e01c33e75cd',
    'binaryen_version=version_119',
    'kotlinc_launcher=es_module',
    `kotlinc_js_bytes=${js.length}`,
    `kotlinc_js_sha256=${pins.sha256['kotlinc.js']}`,
    `kotlinc_wasm_raw_bytes=${wasmRaw.length}`,
    `kotlinc_wasm_raw_sha256=${pins.build_sha256['kotlinc.js.wasm']}`,
    `kotlinc_wasm_stripped_bytes=${wasmStripped.length}`,
    `kotlinc_wasm_stripped_sha256=${wasmSplit.sha256}`,
    `kotlin_stdlib_klib_bytes=${stdlib.length}`,
    `kotlin_stdlib_klib_sha256=${pins.sha256['kotlin-stdlib-wasm-wasi.klib']}`,
    ...Object.entries(parts).flatMap(([name, bytes]) => [
      `${name}_bytes=${bytes.length}`,
      `${name}_sha256=${pins.sha256[name]}`,
    ]),
    '',
  ].join('\n');
  await writeFile(join(out, 'BUILD-INFO.txt'), info);

  console.log(JSON.stringify(pins, null, 2));
}

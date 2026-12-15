// Node harness for the GraalVM Web Image (WasmGC) Kotlin FS probe.
// Compiles nothing itself: loads a built Web Image JS wrapper (+ adjacent .wasm),
// preloads virtual files via bridge.mjs, runs the probe, and checks all results.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildStoredZip,
  createMemoryFs,
  installHostBridge,
} from './bridge.mjs';

/**
 * Load a GraalVM Web Image launcher JS file in a CommonJS-like wrapper so
 * feature-detection.js sees `require` and `__filename` cleanly without leaking globals.
 */
export function loadWebImageLauncher(jsPath) {
  const resolvedJsPath = resolve(jsPath);
  const source = readFileSync(resolvedJsPath, 'utf8');
  const req = createRequire(resolvedJsPath);
  const factory = new Function(
    'require',
    '__filename',
    '__dirname',
    `${source}\nreturn typeof GraalVM !== 'undefined' ? GraalVM : globalThis.GraalVM;`,
  );
  const launcher = factory(req, resolvedJsPath, dirname(resolvedJsPath));
  if (!launcher || typeof launcher.run !== 'function') {
    throw new Error(`Web Image launcher at ${resolvedJsPath} did not define GraalVM.run`);
  }
  return launcher;
}

/** Build the standard fixture set used by FsProbe (a, b, c, d). */
export function createProbeFixtures() {
  const binBytes = new Uint8Array(256);
  for (let i = 0; i < 256; i++) binBytes[i] = i;

  const expectedOutBin = new Uint8Array(256);
  for (let i = 0; i < 256; i++) expectedOutBin[i] = i ^ 0x5a;

  const zipBytes = buildStoredZip([
    { name: 'dir/message.txt', data: 'Hello from stored ZIP in Jimfs!' },
    { name: 'bin/data.bin', data: binBytes },
  ]);

  const fs = createMemoryFs({
    '/work/hello.txt': 'Hello from JS preload! (utf-8: π=3.14)',
    '/work/folder/alpha.txt': 'alpha',
    '/work/folder/beta.txt': 'beta',
    '/work/folder/sub/gamma.txt': 'gamma',
    '/work/archive.zip': zipBytes,
  });
  fs.mkdir('/work/empty-dir');

  return {
    fs,
    binBytes,
    expectedOutBin,
    expectedSummary:
      'synced=5\n' +
      'hello=Hello from JS preload! (utf-8: π=3.14)\n' +
      'folder=alpha.txt,beta.txt,sub\n' +
      'zipEntries=bin/data.bin,dir/message.txt\n' +
      'zipText=Hello from stored ZIP in Jimfs!\n' +
      'zipBinLen=256\n',
  };
}

/**
 * Load a built Web Image FsProbe JS/Wasm pair, preload files into the in-memory FS bridge,
 * run the probe, and verify all four checks (read file, list dir, read ZipFile, read back written files).
 */
export async function runFsProbe({ jsPath, wasmPath, args = [] }) {
  const launcher = loadWebImageLauncher(jsPath);
  const fixtures = createProbeFixtures();
  const { fs, expectedSummary, expectedOutBin } = fixtures;

  const prevExitCode = process.exitCode;
  const restore = installHostBridge(fs);
  let vm;
  try {
    const config = typeof launcher.Config === 'function' ? new launcher.Config() : {};
    if (wasmPath) {
      config.wasm_path = resolve(wasmPath);
    }
    vm = await launcher.run(args, config);
  } finally {
    restore();
    process.exitCode = prevExitCode;
  }

  const exitCode = vm && typeof vm.exitCode === 'number' ? vm.exitCode : 0;
  assert.equal(exitCode, 0, `FsProbe exited with non-zero code: ${exitCode}`);

  const outputs = fs.listOutputs();
  assert.deepEqual(outputs, ['/out/output.bin', '/out/result.txt']);

  const resultText = fs.getOutputText('/out/result.txt');
  assert.equal(resultText, expectedSummary);

  const outBin = fs.getOutput('/out/output.bin');
  assert.ok(outBin instanceof Uint8Array, 'Missing /out/output.bin');
  assert.equal(outBin.length, expectedOutBin.length);
  assert.deepEqual(Array.from(outBin), Array.from(expectedOutBin));

  return {
    exitCode,
    outputs,
    resultText,
    outputBinLength: outBin.length,
  };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const argv = process.argv.slice(2);
  const sepIdx = argv.indexOf('--');
  const ownArgs = sepIdx === -1 ? argv : argv.slice(0, sepIdx);
  const probeArgs = sepIdx === -1 ? [] : argv.slice(sepIdx + 1);
  const jsPath = ownArgs[0];
  const wasmPath = ownArgs[1];
  if (!jsPath) {
    console.error('Usage: node --experimental-wasm-exnref engines/kotlin/fs/harness.mjs <fsprobe.js> [fsprobe.js.wasm] [-- <probeArgs...>]');
    process.exit(2);
  }
  const t0 = performance.now();
  const report = await runFsProbe({ jsPath, wasmPath, args: probeArgs });
  const elapsedMs = Math.round((performance.now() - t0) * 100) / 100;
  console.log('HARNESS_PASS', JSON.stringify({ ...report, elapsedMs }));
}

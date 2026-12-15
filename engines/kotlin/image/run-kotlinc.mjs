// Runs the kotlinc Web Image (engines/kotlin/kotlinc-image.sh) in Node on one Kotlin source file: preloads the
// source and the unpacked standard library into the in-memory file system, compiles in kotlinc's two Kotlin/Wasm
// steps, writes the program's main.wasm and main.mjs to <work-dir>, and runs it with the given stdin.
// Usage: node --experimental-wasm-exnref engines/kotlin/image/run-kotlinc.mjs <image-dir> <main.kt> <work-dir> [stdin]
//        (Node 25 or later needs no flag.)
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMemoryFs, installHostBridge } from '../fs/bridge.mjs';
import { loadWebImageLauncher } from '../fs/harness.mjs';

const STDLIB = '/klib/stdlib';
// -kotlin-home: without it kotlinc looks for its own jar (PathUtil.getResourcePathForClass), which an image has not.
const WASI = ['-kotlin-home', '/klib', '-Xwasm-target=wasm-wasi', '-libraries', STDLIB, '-ir-output-name', 'main'];
export const KOTLINC_ARGS = [
  // -nopack: the klib is written as a folder; a packed one is a zip, and Web Image has no zlib.
  ...WASI, '-nopack', '-ir-output-dir', '/work/klib', '/src/main.kt', '--then',
  ...WASI, '-Xir-produce-js', '-Xinclude=/work/klib', '-ir-output-dir', '/out',
];

function readTree(root, prefix) {
  const files = {};
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else files[`${prefix}/${relative(root, p).split('\\').join('/')}`] = new Uint8Array(readFileSync(p));
    }
  };
  walk(root);
  return files;
}

export async function compileKotlin({ imageDir, source, stdlibFiles }) {
  const launcher = loadWebImageLauncher(join(imageDir, 'kotlinc.js'));
  const fs = createMemoryFs({ ...stdlibFiles, '/src/main.kt': source });
  const restore = installHostBridge(fs);
  const prevExitCode = process.exitCode;
  const t0 = performance.now();
  let vm;
  try {
    const config = typeof launcher.Config === 'function' ? new launcher.Config() : {};
    config.wasm_path = resolve(imageDir, 'kotlinc.js.wasm');
    vm = await launcher.run(KOTLINC_ARGS, config);
  } finally {
    restore();
    process.exitCode = prevExitCode;
  }
  const ms = Math.round(performance.now() - t0);
  const exitCode = vm && typeof vm.exitCode === 'number' ? vm.exitCode : 0;
  return { exitCode, ms, wasm: fs.getOutput('/out/main.wasm'), mjs: fs.getOutput('/out/main.mjs'), outputs: fs.listOutputs() };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const [imageDir, srcPath, workDir, stdin = ''] = process.argv.slice(2);
  if (!workDir) {
    console.error('usage: run-kotlinc.mjs <image-dir> <main.kt> <work-dir> [stdin]');
    process.exit(2);
  }
  const t0 = performance.now();
  const stdlibFiles = readTree(join(imageDir, 'klib', 'stdlib'), STDLIB);
  const loadMs = Math.round(performance.now() - t0);
  const r = await compileKotlin({ imageDir, source: readFileSync(srcPath, 'utf8'), stdlibFiles });
  console.log(`stdlib files: ${Object.keys(stdlibFiles).length} (read in ${loadMs} ms); kotlinc exit ${r.exitCode} in ${r.ms} ms; outputs ${JSON.stringify(r.outputs)}`);
  if (r.exitCode !== 0 || !r.wasm || !r.mjs) process.exit(1);
  mkdirSync(workDir, { recursive: true });
  writeFileSync(join(workDir, 'main.wasm'), r.wasm);
  writeFileSync(join(workDir, 'main.mjs'), r.mjs);
  const out = execFileSync(process.execPath, [...process.execArgv, '--no-warnings', join(workDir, 'main.mjs')], { input: stdin });
  process.stdout.write(`program output:\n${out}`);
}

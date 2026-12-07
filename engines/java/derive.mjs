// Rebuilds the four Java engine files served on prep.noslacklabs.com from the upstream npm package and checks them.
//
//   mkdir work && cd work && npm install --ignore-scripts --no-save @live-codes/java-wasm@0.1.0
//   node ../derive.mjs --modules . [--out served]
//
// bank/ holds the derivation code exactly as the problem bank runs it, in the same relative layout.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  adaptJavaCompiler, adaptJavaRuntime, adaptJavaSdk, buildJavaGlue, upstreamAssetPath,
} from './bank/tools/lib/java-assets.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const args = process.argv.slice(2);
const option = name => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const modules = resolve(option('--modules') ?? '.');
const out = option('--out') ? resolve(option('--out')) : null;
const upstream = name => readFile(upstreamAssetPath(modules, name));

const served = {
  'compiler-e3.wasm': adaptJavaCompiler(await upstream('compiler.wasm')),
  'compile-classlib-e3.bin': adaptJavaSdk(await upstream('compile-classlib-teavm.bin')),
  'runtime-classlib-e3.bin': adaptJavaRuntime(await upstream('runtime-classlib-teavm.bin')),
  ...(await buildJavaGlue(join(here, 'bank'), { modules })),
};

const pins = new Map((await readFile(join(here, 'SERVED.sha256'), 'utf8'))
  .split('\n').filter(Boolean).map(line => line.split(/\s+/).reverse()));
let wrong = 0;
for (const [name, bytes] of Object.entries(served)) {
  const digest = createHash('sha256').update(bytes).digest('hex');
  const ok = pins.get(name) === digest;
  if (!ok) wrong++;
  console.log(`${ok ? 'ok      ' : 'MISMATCH'} ${digest}  ${name}`);
  if (out) {
    await mkdir(out, { recursive: true });
    await writeFile(join(out, name), bytes);
  }
}
if (wrong || pins.size !== Object.keys(served).length) process.exit(1);

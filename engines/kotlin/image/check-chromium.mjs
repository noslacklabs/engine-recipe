// Compiles one Kotlin file with the kotlinc Web Image inside Chromium (Playwright): serves the image, the unpacked
// standard library and the file-system bridge from a local server, runs kotlinc's two steps in the page with the
// same arguments as run-kotlinc.mjs, writes the program's main.wasm and main.mjs to <work-dir> and runs it in Node.
// Usage: node engines/kotlin/image/check-chromium.mjs <image-dir> <main.kt> <work-dir> <dir-with-playwright> [stdin]
//        <dir-with-playwright> is a folder whose node_modules has playwright, e.g. the app checkout.
//        The program run uses Node's own WASI, which on Windows cannot read stdin: run that part on Linux/WSL. The
//        engine itself runs programs under lib/kotlin's WASI shim on E3's meter, not Node's WASI.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { KOTLINC_ARGS } from './run-kotlinc.mjs';

const [imageDir, srcPath, workDir, pwDir, stdin = ''] = process.argv.slice(2);
if (!pwDir) {
  console.error('usage: check-chromium.mjs <image-dir> <main.kt> <work-dir> <dir-with-playwright> [stdin]');
  process.exit(2);
}
const { chromium } = createRequire(join(resolve(pwDir), 'package.json'))('playwright');
const here = dirname(fileURLToPath(import.meta.url));
const stdlibRoot = resolve(imageDir, 'klib', 'stdlib');
const stdlib = [];
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else stdlib.push(relative(stdlibRoot, p).split(sep).join('/'));
  }
})(stdlibRoot);

const PAGE = `<!doctype html><meta charset="utf-8"><title>kotlinc check</title>
<script type="module">
import { createMemoryFs, installHostBridge } from './bridge.mjs';
const bytes = async (url) => new Uint8Array(await (await fetch(url)).arrayBuffer());
const script = (src) => new Promise((ok, fail) => {
  const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = fail; document.head.append(s);
});
window.compile = async (args) => {
  const t0 = performance.now();
  const list = await (await fetch('manifest.json')).json();
  const files = { '/src/main.kt': await (await fetch('main.kt')).text() };
  await Promise.all(list.map(async (rel) => { files['/klib/stdlib/' + rel] = await bytes('stdlib/' + rel); }));
  const fs = createMemoryFs(files);
  installHostBridge(fs);
  await script('kotlinc.js');
  const t1 = performance.now();
  const config = new GraalVM.Config();
  config.wasm_path = 'kotlinc.js.wasm';
  const vm = await GraalVM.run(args, config);
  const t2 = performance.now();
  const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };
  const wasm = fs.getOutput('/out/main.wasm');
  const mjs = fs.getOutput('/out/main.mjs');
  return {
    exitCode: vm && typeof vm.exitCode === 'number' ? vm.exitCode : 0,
    loadMs: Math.round(t1 - t0), compileMs: Math.round(t2 - t1),
    heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null,
    outputs: fs.listOutputs(), wasm: wasm ? b64(wasm) : null, mjs: mjs ? b64(mjs) : null,
  };
};
window.ready = true;
</script>`;

const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json' };
const routes = {
  '/index.html': { body: PAGE },
  '/manifest.json': { body: JSON.stringify(stdlib) },
  '/main.kt': { file: resolve(srcPath) },
  '/bridge.mjs': { file: join(here, '..', 'fs', 'bridge.mjs') },
  '/kotlinc.js': { file: resolve(imageDir, 'kotlinc.js') },
  '/kotlinc.js.wasm': { file: resolve(imageDir, 'kotlinc.js.wasm') },
};
const server = http.createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let route = routes[path];
  if (!route && path.startsWith('/stdlib/')) {
    const f = resolve(stdlibRoot, path.slice('/stdlib/'.length));
    if (f.startsWith(stdlibRoot + sep) && existsSync(f)) route = { file: f };
  }
  if (!route) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': types[extname(path)] || 'application/octet-stream' });
  if (route.body !== undefined) res.end(route.body);
  else createReadStream(route.file).pipe(res);
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  const log = [];
  page.on('console', (m) => log.push(m.text()));
  page.on('pageerror', (e) => log.push(`[pageerror] ${e.message}`));
  await page.goto(`http://127.0.0.1:${server.address().port}/index.html`);
  await page.waitForFunction(() => window.ready === true);
  const r = await page.evaluate((args) => window.compile(args), KOTLINC_ARGS);
  console.log(`chromium ${browser.version()}: stdlib ${stdlib.length} files + image loaded in ${r.loadMs} ms; ` +
    `kotlinc exit ${r.exitCode} in ${r.compileMs} ms; JS heap ${r.heapMB} MB; outputs ${JSON.stringify(r.outputs)}`);
  if (log.length) console.log(`kotlinc console:\n${log.join('\n')}`);
  if (r.exitCode !== 0 || !r.wasm || !r.mjs) process.exitCode = 1;
  else {
    const wasm = Buffer.from(r.wasm, 'base64');
    mkdirSync(workDir, { recursive: true });
    writeFileSync(join(workDir, 'main.wasm'), wasm);
    writeFileSync(join(workDir, 'main.mjs'), Buffer.from(r.mjs, 'base64'));
    console.log(`main.wasm ${wasm.length} bytes, sha256 ${createHash('sha256').update(wasm).digest('hex')}`);
    const out = execFileSync(process.execPath, ['--no-warnings', join(workDir, 'main.mjs')], { input: stdin });
    process.stdout.write(`program output (Node):\n${out}`);
  }
} finally {
  await browser.close();
  server.close();
}

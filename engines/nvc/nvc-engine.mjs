// Driver for E7: NVC 1.23.1 (VHDL-2008) in WebAssembly (engines/nvc, report .beta-status/e7-trial.md).
// The same file runs in a module Web Worker (browser) and in Node (CI), against the same files in ./dist, so a
// problem verified in CI behaves identically for users.
//
// One simulation is one fresh WebAssembly instance (NVC's main is not re-entrant, and nothing may carry over between
// grades) running `nvc -a <sources> -e <top> -g... -r`. The compiled WebAssembly.Module and the precompiled std,
// ieee and nvc libraries are cached, so only the first run pays for them. The libraries are copied into the
// instance's memory file system on every run, read only by NVC.
//
// Limits: NVC counts interpreter instructions (E7_FUEL, exit 124) and subprogram call depth (E7_DEPTH, exit 125);
// both are patches in engines/nvc/patches. NVC's own heap is capped at 16 MB (its default) and the module's memory at
// 512 MB. Output and files are capped as in engines/icarus/ivl-engine.mjs. The worker host adds the wall clock.

const isNode = typeof process !== 'undefined' && !!process.versions?.node;
const DIST = new URL('./dist/', import.meta.url);

/** Interpreter instructions per simulation: about 2.7 s on the desktop and 12 s at 4x CPU throttling, under 20 s. */
export const FUEL = 1_000_000_000;
/** Subprogram call depth. Chromium's worker stack overflows between 2,000 and 2,400 NVC frames (report section 5). */
export const DEPTH = 1000;
/** The fixed and floating point packages are a separate download, fetched only for sources that name them. */
const FIXED_UNITS = /\b(?:fixed_pkg|float_pkg|fixed_generic_pkg|float_generic_pkg|fixed_float_types)\b/i;
const LIBS = { core: 'nvc-libs-core.bin', fixed: 'nvc-libs-fixed.bin' };
const WORK = '/nvc/work';

const OUTPUT_CAP = 1 << 20; // stdout and stderr together
// Files a simulation writes (file_open), and the work library NVC writes: bytes and entries over what the run started
// with. Past the cap a write or a new file fails with ENOSPC, as on a full disk.
const FILE_CAP = { bytes: 16 * 1024 * 1024, entries: 256 };

const cache = new Map(); // name -> Promise

function once(name, load) {
  if (!cache.has(name)) cache.set(name, load());
  return cache.get(name);
}

async function bytes(name) {
  const url = new URL(name, DIST);
  if (isNode) {
    const { readFile } = await import('node:fs/promises');
    return new Uint8Array(await readFile(url));
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`could not load ${name}: HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

const wasmModule = () => once('wasm', async () => {
  if (isNode) return WebAssembly.compile(await bytes('nvc.wasm'));
  return WebAssembly.compileStreaming(fetch(new URL('nvc.wasm', DIST)));
});
const factory = () => once('factory', () => import(new URL('nvc.mjs', DIST).href).then(m => m.default));
const libs = kind => once(`libs:${kind}`, async () => unpackLibs(await bytes(LIBS[kind])));

/** A packed library file (engines/nvc/pack-libs.mjs): u32 LE header length, JSON [[path, size]], then the bytes. */
export function unpackLibs(buf) {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const head = view.getUint32(0, true);
  const index = JSON.parse(new TextDecoder().decode(buf.subarray(4, 4 + head)));
  let at = 4 + head;
  return index.map(([path, size]) => {
    const data = buf.subarray(at, at + size);
    at += size;
    return { path, data };
  });
}

/** Compile the module and load the core libraries ahead of time. Returns milliseconds. */
export async function preload() {
  const t0 = performance.now();
  await Promise.all([wasmModule(), factory(), libs('core')]);
  return { nvc: performance.now() - t0 };
}

// --- Output: the same cap and protocol reserve as engines/icarus/ivl-engine.mjs (keep the two the same). -----------
const PROTOCOL_CAP = 1 << 16; // past OUTPUT_CAP, keep up to 64 KiB of testbench TEST lines
const RESULT_CAP = 128; // includes the newline; pb_tb.vhd prints two integer counts and a 16-hex-digit nonce
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
const scratch = new Uint8Array(OUTPUT_CAP);

function fitLine(line, room) {
  const { read, written } = encoder.encodeInto(line, scratch.subarray(0, room - 1));
  const complete = read === line.length;
  return { text: complete ? line : decoder.decode(scratch.subarray(0, written)), bytes: written + 1, complete };
}

function lateResult(line) {
  const fit = fitLine(line, RESULT_CAP - 4);
  if (fit.complete) return fit.text;
  const tail = line.slice(fit.text.length).trimEnd();
  if (!tail) return fit.text;
  return fit.text + (/\s/.test(tail) ? ' ...' : '...');
}

class Output {
  constructor() { this.text = ''; this.truncated = false; this.room = OUTPUT_CAP; this.testRoom = PROTOCOL_CAP; this.lateResults = 0; }
  push(line) {
    if (this.room > 0) {
      const fit = fitLine(line, this.room);
      if (fit.complete) {
        this.text += line + '\n';
        this.room -= fit.bytes;
        return;
      }
      if (!line.startsWith('RESULT ') && !line.startsWith('TEST ')) this.text += fit.text + '\n';
      this.room = 0;
    }
    this.truncated = true;
    if (line.startsWith('RESULT ') && this.lateResults < 2) {
      this.lateResults++;
      this.text += lateResult(line) + '\n';
    } else if (line.startsWith('TEST ') && line.length < this.testRoom) {
      const fit = fitLine(line, this.testRoom);
      if (fit.complete) {
        this.text += line + '\n';
        this.testRoom -= fit.bytes;
      }
    }
  }
}

class DesignCrash extends Error {}

/**
 * Cap what MEMFS holds under / while NVC runs (FILE_CAP), as fileQuota in engines/icarus/ivl-engine.mjs does. The
 * running count only grows between recounts, so it is recounted exactly before anything is refused.
 */
function fileQuota(FS, ENOSPC) {
  const ops = FS.filesystems.MEMFS.ops_table;
  let active = false, base = null, used = null, peak = null;
  const utf8 = value => encoder.encode(String(value ?? '')).length;
  const measure = () => {
    const total = { bytes: 0, entries: 0 };
    const visit = dir => {
      for (const child of Object.values(dir.contents ?? {})) {
        total.entries++;
        total.bytes += utf8(child.name);
        if (FS.isDir(child.mode)) visit(child);
        else if (FS.isFile(child.mode)) total.bytes += child.usedBytes ?? 0;
        else if (FS.isLink(child.mode)) total.bytes += utf8(child.link);
      }
    };
    visit(FS.lookupPath('/').node);
    return total;
  };
  const over = (b, e) => used.bytes - base.bytes + b > FILE_CAP.bytes || used.entries - base.entries + e > FILE_CAP.entries;
  const charge = (b, e) => {
    if (over(b, e)) {
      used = measure();
      if (over(b, e)) throw new FS.ErrnoError(ENOSPC);
    }
    used = { bytes: used.bytes + b, entries: used.entries + e };
    peak = { bytes: Math.max(peak.bytes, used.bytes), entries: Math.max(peak.entries, used.entries) };
  };
  const hook = (table, name, cost) => {
    const real = table[name];
    table[name] = function (...args) {
      if (active && cost.node(...args)) charge(...cost.charge(...args));
      return real.apply(this, args);
    };
  };
  const write = { node: stream => stream.node,
    charge: (stream, buffer, offset, length, position) => [Math.max(0, position + length - (stream.node.usedBytes ?? 0)), 0] };
  hook(ops.file.stream, 'write', write);
  if (FS.filesystems.MEMFS.stream_ops.write !== ops.file.stream.write) hook(FS.filesystems.MEMFS.stream_ops, 'write', write);
  hook(ops.file.node, 'setattr', { node: (node, attr) => attr?.size != null && node,
    charge: (node, attr) => [Math.max(0, attr.size - (node.usedBytes ?? 0)), 0] });
  hook(ops.dir.node, 'mknod', { node: parent => parent, charge: (parent, name) => [utf8(name), 1] });
  hook(ops.dir.node, 'symlink', { node: parent => parent, charge: (parent, name, target) => [utf8(name) + utf8(target), 1] });
  hook(ops.dir.node, 'rename', { node: (node, dir) => dir,
    charge: (node, dir, name) => [Math.max(0, utf8(name) - utf8(node.name)), 0] });
  return {
    begin() { base = measure(); used = { ...base }; peak = { ...base }; active = true; },
    end() {
      active = false;
      const final = measure();
      return { file_count: Math.max(peak.entries, final.entries) - base.entries, file_bytes: Math.max(peak.bytes, final.bytes) - base.bytes };
    },
  };
}

// --- What learner files may not contain (report section 7). ------------------------------------------------------

/** VHDL text with comments, string literals and character literals blanked out, lower-cased. */
export function vhdlCode(text) {
  return String(text)
    .replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, ' ')
    .replace(/"(?:[^"\n]|"")*"/g, '""')
    .replace(/(?<![\w)\]])'[^\n]'/g, "' '")
    .toLowerCase();
}

const UNIT = /\b(entity|package\s+body|package|configuration|context)\s+([a-z][\w]*)\s+is\b/g;
const SECONDARY = /\b(architecture|configuration)\s+[a-z][\w]*\s+of\s+([a-z][\w]*)\s+is\b/g;

/**
 * Why the learner's files cannot run, or null. A learner file may not declare a design unit that a platform file
 * declares, nor an architecture or configuration of a platform entity (either would replace the testbench or the
 * pb_tb package), nor use the foreign attribute (NVC's runtime entry points). In hdl_testbench parts it may not use
 * external names either: VHDL-2008 lets `<< constant .tb.pb_nonce : string >>` read the bench's nonce.
 */
export function refusal(files, untrusted, { externalNames = false } = {}) {
  const mine = new Set(untrusted.filter(name => Object.hasOwn(files, name)));
  const platform = new Map(); // unit name -> kind, from the platform's VHDL files
  for (const [name, text] of Object.entries(files)) {
    if (mine.has(name) || typeof text !== 'string') continue;
    for (const [, kind, unit] of vhdlCode(text).matchAll(UNIT)) platform.set(unit, kind.replace(/\s+/g, ' '));
  }
  for (const name of mine) {
    const code = vhdlCode(files[name]);
    if (!externalNames && code.includes('<<'))
      return `${name}: external names (<< ... >>) are not allowed in your files`;
    if (/\battribute\s+foreign\b/.test(code)) return `${name}: the foreign attribute is not allowed`;
    for (const [, kind, unit] of code.matchAll(UNIT)) {
      const base = kind.startsWith('package') ? 'package' : kind.replace(/\s+/g, ' ');
      if (platform.has(unit)) return `${name}: ${base} ${unit} is already declared by the platform's files; rename yours`;
    }
    for (const [, kind, entity] of code.matchAll(SECONDARY))
      if (platform.get(entity) === 'entity') return `${name}: ${kind} of ${entity} is not allowed, ${entity} is the platform's`;
  }
  return null;
}

// --- Simulation --------------------------------------------------------------------------------------------------

/**
 * Analyse, elaborate and run.
 * @param {object} req
 * @param {Record<string, string|Uint8Array>} req.files   every file (sources and data files the design reads)
 * @param {string[]} req.sources        files to analyse into work, in order
 * @param {string}   req.top            the entity to elaborate and run
 * @param {Record<string, string|number>} [req.generics]  top-level generics (-gNAME=VALUE)
 * @param {string[]} [req.untrusted]    the learner's files, checked by refusal() before anything runs
 * @param {boolean}  [req.externalNames]  allow external names in the learner's files (their own bench)
 * @param {string[]} [req.artifacts]    files to read back after the run
 */
export async function simulate(req) {
  try {
    return await run(req);
  } catch (e) {
    if (!(e instanceof DesignCrash)) throw e;
    // restart_worker: the worker host replaces this worker before the next job (WebAssembly memory never shrinks).
    return { ok: false, stage: 'engine', designCrash: true, restart_worker: true, log: `engine crashed: ${e.message}`,
      logs: { compile: '', simulate: '' }, timings: {} };
  }
}

async function run(req) {
  const t0 = performance.now();
  const out = new Output();
  const result = (ok, stage, code, extra = {}) => ({
    ok, stage, exitCode: code, log: out.text,
    logs: { compile: stage === 'simulate' ? '' : out.text, simulate: stage === 'simulate' ? out.text : '' },
    logTruncated: out.truncated, timings: { total: performance.now() - t0 }, ...extra,
  });
  const files = req.files ?? {};
  const refused = refusal(files, req.untrusted ?? [], { externalNames: req.externalNames === true });
  if (refused) {
    out.push(`refused: ${refused}`);
    return result(false, 'compile', null, { refused: true });
  }
  const needFixed = req.sources.some(name => typeof files[name] === 'string' && FIXED_UNITS.test(vhdlCode(files[name])));
  const [create, mod, core, fixed] = await Promise.all([factory(), wasmModule(), libs('core'), needFixed ? libs('fixed') : []]);

  let exitStatus = null;
  const rt = await create({
    noInitialRun: true,
    print: l => out.push(l),
    printErr: l => out.push(l),
    onExit: code => { exitStatus = code; },
    preRun: [m => Object.assign(m.ENV, { E7_FUEL: String(FUEL), E7_DEPTH: String(DEPTH), NVC_COLORS: 'never', TERM: 'dumb' })],
    instantiateWasm(imports, done) {
      return done(new WebAssembly.Instance(mod, imports), mod);
    },
  });
  const { FS } = rt;
  for (const { path, data } of [...core, ...fixed]) {
    const dest = `/lib/${path}`;
    FS.mkdirTree(dest.slice(0, dest.lastIndexOf('/')));
    FS.writeFile(dest, data);
  }
  FS.mkdirTree('/nvc');
  FS.mkdirTree('/work');
  for (const [name, data] of Object.entries(files)) {
    const dest = `/work/${name}`;
    FS.mkdirTree(dest.slice(0, dest.lastIndexOf('/')) || '/');
    FS.writeFile(dest, data);
  }
  FS.chdir('/work');
  const generics = Object.entries(req.generics ?? {}).map(([k, v]) => `-g${k}=${v}`);
  // --seed: NVC seeds nvc.random from the clock unless told otherwise.
  const args = ['--seed=1', '-L', '/lib', '--std=2008', `--work=work:${WORK}`,
    '-a', ...req.sources, '-e', ...generics, req.top, '-r'];
  const quota = fileQuota(FS, rt.ERRNO_CODES?.ENOSPC ?? 51);
  quota.begin();
  const savedExit = isNode ? process.exitCode : undefined;
  let code, written;
  const s = performance.now();
  try {
    code = rt.callMain(args) ?? exitStatus ?? 0;
  } catch (e) {
    if (Number.isInteger(e?.status)) code = e.status;
    else if (e instanceof WebAssembly.RuntimeError ||
      (e instanceof RangeError && /out of memory|allocation failed|call stack size exceeded|invalid (typed )?array length/i.test(e.message)))
      throw new DesignCrash(e.message);
    else throw e;
  } finally {
    if (isNode) process.exitCode = savedExit;
    written = quota.end();
  }
  const simMs = performance.now() - s;
  const unit = String(req.top).toUpperCase();
  const exists = p => FS.analyzePath(p).exists;
  const stage = exists(`${WORK}/WORK.${unit}.elab`) ? 'simulate' : exists(`${WORK}/WORK.${unit}`) ? 'elaborate' : 'compile';
  const artifacts = {};
  if (stage === 'simulate') for (const a of req.artifacts ?? []) {
    const p = `/work/${a}`;
    if (exists(p)) artifacts[a] = FS.readFile(p);
  }
  return result(stage === 'simulate' && code === 0, stage, code, {
    ...(code === 124 ? { fuel: true } : {}), ...(code === 125 ? { depth: true } : {}),
    // A run stopped by a limit gets a fresh worker, as for every other engine (each run is a fresh instance anyway).
    ...(code === 124 || code === 125 || /\bout of memory\b/.test(out.text) ? { restart_worker: true } : {}),
    simulate_ms: simMs, artifacts, ...written,
  });
}

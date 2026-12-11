// The OpenSTA engine's runner (E13): the E4 runner (lib/cpp/runner.mjs) with Wasm exception handling added to its
// meter and its host stops, kept as OpenSTA's own copy so that no other engine's id changes (a new engine moves no
// other engine's id). It admits only OpenSTA's pinned module (./pin.mjs). The error classes and size limits are the
// E4 runner's own, so callers can treat both runners' errors alike.
import { AdmissionError, MODULE_BYTES, STACK_BYTES, WabtCrash } from '../cpp/runner.mjs';
import { decodeOutput } from '../cpp/text.mjs';
import { OPENSTA_MODULE } from './pin.mjs';

export { AdmissionError, MODULE_BYTES, STACK_BYTES, WabtCrash };

// Only admitPinned() creates runnable modules (the E4 runner's prepare() meters student programs; this runner has
// none). The appended fuel global is unreachable by original numeric indices because WABT validates the original
// before adding globals.
const wabtFailure = error => error instanceof WebAssembly.RuntimeError || error instanceof RangeError
  ? new WabtCrash('the program is too large or too deeply nested for the engine')
  : new AdmissionError(error.message);
const admitted = new WeakSet();
const OUTPUT_BYTES = 64 * 1024;
const CALL_DEPTH = 4096;
const PREVIEW1 = {
  fd_read: 'iiii', fd_write: 'iiii', fd_fdstat_get: 'ii', fd_filestat_get: 'ii',
  fd_seek: 'iIii', fd_close: 'i', fd_prestat_get: 'ii', fd_prestat_dir_name: 'iii',
  path_open: 'iiiiiIIii', args_sizes_get: 'ii', args_get: 'ii',
  environ_sizes_get: 'ii', environ_get: 'ii', clock_time_get: 'iIi', random_get: 'ii', proc_exit: 'i',
};

function checkDeclarations(wat) {
  const memories = [...wat.matchAll(/^  \(memory (.+)$/gm)];
  const range = /^\(;0;\) (\d+) (\d+)\)$/.exec(memories[0]?.[1]);
  if (memories.length !== 1 || !range || Number(range[2]) > 1024 || !wat.includes('\n  (export "memory" (memory 0))'))
    throw new AdmissionError('Expected one exported wasm32 memory with a maximum of at most 1024 pages');
  const tables = [...wat.matchAll(/^  \(table (.+)$/gm)];
  const table = /^\(;0;\) (\d+) (\d+) funcref\)$/.exec(tables[0]?.[1]);
  if (tables.length && (tables.length > 1 || !table || Number(table[2]) > 65536)) throw new AdmissionError('Unsupported table');
  if (/^  \(start /m.test(wat) || /^  \(export "__e4_(?:fuel|depth)"/m.test(wat)) throw new AdmissionError('Reserved start section or engine export');

  // WABT's unfolded numeric form gives each type and function its validated index.
  const types = new Map([...wat.matchAll(/^  \(type \(;(\d+);\) \(func(.*)\)\)$/gm)].map(m => [m[1], m[2]]));
  for (const [, declaration] of wat.matchAll(/^  \(import (.+)$/gm)) {
    const imp = /^"wasi_snapshot_preview1" "(\w+)" \(func \(;\d+;\) \(type (\d+)\)\)\)$/.exec(declaration);
    if (!imp || !Object.hasOwn(PREVIEW1, imp[1])) throw new AdmissionError('Unsupported WASI import');
    const args = [...PREVIEW1[imp[1]]].map(arg => arg === 'I' ? 'i64' : 'i32').join(' ');
    const signature = ' (param ' + args + ')' + (imp[1] === 'proc_exit' ? '' : ' (result i32)');
    if (types.get(imp[2]) !== signature) throw new AdmissionError('Invalid WASI signature: ' + imp[1]);
  }
  const start = /^  \(export "_start" \(func (\d+)\)\)/m.exec(wat);
  const funcs = new Map([...wat.matchAll(/^  \(func \(;(\d+);\) \(type (\d+)\)/gm)].map(m => [m[1], m[2]]));
  if (!start || types.get(funcs.get(start[1])) !== '') throw new AdmissionError('Expected _start with no parameters or results');
}

const charge = 'global.get $remaining\n    i32.eqz\n    if\n      i32.const -1\n      global.set $remaining\n      unreachable\n    end\n' +
  '    global.get $remaining\n    i32.const 1\n    i32.sub\n    global.set $remaining';
// Trap deep recursion at a fixed guest depth before reaching a host-specific native stack limit.
const stackStop = 'i32.const -1\n global.set $depth\n unreachable';
const enterAt = callDepth => `global.get $depth\n    i32.const ${callDepth}\n    i32.eq\n    if\n      ${stackStop}\n    end\n` +
  '    global.get $depth\n    i32.const 1\n    i32.add\n    global.set $depth';
const leave = 'global.get $depth\n    i32.const 1\n    i32.sub\n    global.set $depth';
// Bulk operations take the length last. Return it unchanged for the original instruction.
const chargeLength = `(func $charge_length (param $length i32) (result i32) (local $cost i32)
  local.get $length
  if (result i32)
    local.get $length i32.const 1 i32.sub i32.const 6 i32.shr_u i32.const 1 i32.add
  else
    i32.const 1
  end
  local.set $cost
  global.get $remaining local.get $cost i32.lt_u
  if i32.const -1 global.set $remaining unreachable end
  global.get $remaining local.get $cost i32.sub global.set $remaining
  local.get $length)`;
// Table operations move funcref elements, 100-300 times slower per element than bytes (red team 3): 1 fuel each.
const chargeTable = `(func $charge_table (param $length i32) (result i32)
  global.get $remaining local.get $length i32.const 1 local.get $length select i32.lt_u
  if i32.const -1 global.set $remaining unreachable end
  global.get $remaining local.get $length i32.const 1 local.get $length select i32.sub global.set $remaining
  local.get $length)`;

// memory.grow takes pages last: 32 fuel for the host call (even when it fails), plus 1,024 per page it can add
// (1 per 64 bytes, as for bulk memory), so growing to the 64 MiB cap costs about 1M fuel (t3t-e4-review finding 2).
// A request for more than 1,024 pages fails without allocating, so it pays only the call.
const chargeGrow = `(func $charge_grow (param $pages i32) (result i32) (local $cost i32)
  i32.const 32
  local.get $pages i32.const 10 i32.shl
  i32.const 0
  local.get $pages i32.const 1024 i32.le_u
  select
  i32.add
  local.set $cost
  global.get $remaining local.get $cost i32.lt_u
  if i32.const -1 global.set $remaining unreachable end
  global.get $remaining local.get $cost i32.sub global.set $remaining
  local.get $pages)`;

const ENABLED = new Set(['mutable_globals', 'sign_extension', 'sat_float_to_int', 'bulk_memory', 'reference_types']);
/**
 * The WABT feature flags the meter reads, writes and validates with (the build of a pinned module uses the same).
 * `exceptions` adds Wasm exception handling, for an engine built with -fwasm-exceptions (engines/opensta/meter.mjs);
 * The E4 runner's prepare() has no such flag, so a student's program still cannot use exceptions.
 */
export const meterFeatures = (wabt, { exceptions = false } = {}) =>
  Object.fromEntries(Object.keys(wabt.FEATURES).map(name => [name, ENABLED.has(name) || exceptions && name === 'exceptions']));

// With exception handling, a throw skips the depth decrements of the frames it unwinds, so a function that holds a
// handler saves the depth on entry and puts it back when a handler runs. A handler also traps at once once the host
// has stopped the run (fuel, output, exit: the host sets the fuel to -1), because catch_all also catches the host's
// own stop, and a C++ catch (...) or a noexcept frame's terminate handler would otherwise run on after it.
const SAVED_DEPTH = '$e4_saved_depth';
const handlerEntry = `global.get $depth\n    local.set ${SAVED_DEPTH}`;
const handlerStart = `local.get ${SAVED_DEPTH}\n    global.set $depth\n    global.get $remaining\n    i32.const -1\n    i32.eq\n    if\n      unreachable\n    end`;

/**
 * The metered text of a Wasm executable: every admission check, then the fuel, depth and stack rewrite.
 * engines/opensta/meter.mjs assembles it with the pinned native wat2wasm, as engines/tcl/meter.mjs does for Tcl,
 * because wabt.js is far too slow on an interpreter-sized module (e9-trial.md section 4). `callDepth` is the
 * guest call depth that traps as too deep (default CALL_DEPTH, for C and C++). An engine whose native frames are
 * larger passes a lower one, so the trap comes before every host's own stack limit (engines/tcl/meter.mjs).
 */
export function meterText(bytes, wabt, { callDepth = CALL_DEPTH, exceptions = false } = {}) {
  if (!Number.isInteger(callDepth) || callDepth < 64 || callDepth > CALL_DEPTH) throw new Error(`callDepth must be an integer from 64 to ${CALL_DEPTH}`);
  const enter = enterAt(callDepth);
  if (!(bytes instanceof Uint8Array) || bytes.length > MODULE_BYTES) throw new AdmissionError('Expected a Wasm executable of at most 8 MiB');
  const features = meterFeatures(wabt, { exceptions });
  let wat, original;
  try {
    original = wabt.readWasm(new Uint8Array(bytes), { ...features, readDebugNames: false });
    original.validate(features);
    wat = original.toText({ foldExprs: false, inlineExport: false });
  } catch (error) {
    throw wabtFailure(error);
  } finally { original?.destroy(); }
  checkDeclarations(wat);
  const stackPointer = /^  \(export "__stack_pointer" \(global (\d+)\)\)/m.exec(wat)?.[1];
  const source = wat.trimEnd().slice(0, -1).split('\n');
  // The functions that hold a handler (only an exception-handling module has any), by the line that opens them.
  const withHandler = new Set();
  if (exceptions) {
    let opened = -1;
    source.forEach((line, i) => {
      if (/^  \(func /.test(line)) opened = i;
      else if (/^\s+(?:catch|catch_all)\b/.test(line)) withHandler.add(opened);
    });
  }
  const lines = [];
  let straight = 0;
  for (let i = 0; i < source.length; i++) {
    const line = source[i];
    if (withHandler.has(i)) {
      lines.push(line);
      while (/^    \(local /.test(source[i + 1])) lines.push(source[++i]);
      lines.push(`    (local ${SAVED_DEPTH} i32)`, handlerEntry);
      straight = 0;
      continue;
    }
    const op = /^\s+([a-z][\w.]*)\b/.exec(line)?.[1];
    if (!op) straight = 0;
    else if (++straight === 64) { lines.push(charge); straight = 0; }
    if (exceptions && (op === 'catch' || op === 'catch_all')) {
      if ((line.match(/\)/g)?.length ?? 0) > (line.match(/\(/g)?.length ?? 0)) throw new AdmissionError('Unexpected handler layout');
      lines.push(line, handlerStart);
    } else if (op === 'loop') lines.push(line, charge);
    else if (op === 'call' || op === 'call_indirect') {
      const closesFunction = (line.match(/\)/g)?.length ?? 0) > (line.match(/\(/g)?.length ?? 0);
      lines.push(charge, enter, closesFunction ? line.slice(0, -1) : line, leave + (closesFunction ? ')' : ''));
    } else if (/^memory\.(?:fill|copy|init)$/.test(op)) {
      lines.push('call $charge_length', line);
    } else if (/^table\.(?:fill|copy|init|grow)$/.test(op)) {
      lines.push('call $charge_table', line);
    } else if (op === 'memory.grow') {
      lines.push('call $charge_grow', line);
    } else if (op === 'table.get' || op === 'table.set' || op === 'table.size') {
      lines.push(charge, line);
    } else if (op === 'global.set' && stackPointer !== undefined && line.trim().split(/[ )]/)[1] === stackPointer) {
      // LLVM writes a new frame pointer before using its frame. A subtraction below
      // zero wraps above the initial top. Reserve the ABI's 128-byte leaf red zone.
      const closes = line.endsWith(')');
      lines.push(closes ? line.slice(0, -1) : line,
        `global.get ${stackPointer} i32.const ${STACK_BYTES} i32.gt_u
         global.get ${stackPointer} i32.const 128 i32.lt_u i32.or
         if ${stackStop} end` + (closes ? ')' : ''));
    } else lines.push(line);
  }
  lines.push(chargeLength, chargeTable, chargeGrow, '(global $remaining (mut i32) (i32.const 0))', '(global $depth (mut i32) (i32.const 0))',
    '(export "__e4_depth" (global $depth))', '(export "__e4_fuel" (global $remaining)))');
  return lines.join('\n');
}

/** The one module this runner admits: the OpenSTA engine's, metered at build time and pinned in engines.yaml. */
const PINNED = new Map([[OPENSTA_MODULE.sha256, OPENSTA_MODULE.bytes]]);
const hex = buffer => Array.from(new Uint8Array(buffer), b => b.toString(16).padStart(2, '0')).join('');

/**
 * Admit a module that a release metered at build time (e9-trial.md section 4.1). The bytes are copied once into
 * private memory, that copy is hashed and must be one of PINNED, and that same copy is compiled, so no caller can
 * change what was checked. There is no caller-selected pin and no fallback.
 */
export async function admitPinned(bytes) {
  if (!(bytes instanceof Uint8Array)) throw new AdmissionError('Expected the engine module bytes');
  const copy = new Uint8Array(bytes);
  const digest = hex(await crypto.subtle.digest('SHA-256', copy));
  if (PINNED.get(digest) !== copy.length) throw new AdmissionError('Not a pinned engine module');
  const module = await WebAssembly.compile(copy);
  admitted.add(module);
  return module;
}

export function run(module, { stdin = '', fuel = 10_000_000 } = {}) {
  if (!admitted.has(module)) throw new Error('Expected a locally admitted and metered module');
  if (!Number.isInteger(fuel) || fuel < 0 || fuel > 0x7fffffff) throw new Error('Invalid fuel budget');
  const input = typeof stdin === 'string' ? new TextEncoder().encode(stdin) : stdin;
  if (!(input instanceof Uint8Array)) throw new Error('Expected stdin text or bytes');
  let instance, remaining, position = 0, written = 0, state = 1, exit = 0, status = 'exit';
  const cut = [false, false, false];
  const sinks = [null, new Uint8Array(OUTPUT_BYTES), new Uint8Array(OUTPUT_BYTES)], count = [0, 0, 0];
  const stopped = Symbol();
  const memory = () => instance.exports.memory.buffer;
  const view = () => new DataView(memory());
  const EFAULT = 21;
  const fits = (p, length) => (p >>> 0) + (length >>> 0) <= memory().byteLength;
  const put = (p, value) => view().setUint32(p >>> 0, value, true);
  const empty = (a, b) => {
    if (!fits(a, 4) || !fits(b, 4)) return EFAULT;
    put(a, 0); put(b, 0); return 0;
  };
  const emptyList = (a, b) => fits(a, 0) && fits(b, 0) ? 0 : EFAULT;
  // Every host stop sets the fuel to -1 before it throws, so an engine's exception handlers trap at once rather than
  // run on (meterText's `exceptions`), and anything after a stop counts as that stop.
  let halted = false, left = 0;
  function halt() {
    if (!halted) { halted = true; left = Math.max(0, remaining.value); }
    remaining.value = -1;
    throw stopped;
  }
  function bill(units) {
    if (remaining.value < units) {
      status = 'fuel'; exit = null; left = 0; halted = true; halt();
    }
    remaining.value -= units;
  }
  function stat(fd, p, size, typeIndex) {
    if (!fits(p, size)) return EFAULT;
    if ((fd >>> 0) > 2) return 8;
    const data = new Uint8Array(memory(), p >>> 0, size);
    data.fill(0);
    data[typeIndex] = 2;
    return 0;
  }
  function io(read, fd, iov, n, result) {
    if (read ? fd !== 0 : fd !== 1 && fd !== 2) return 8;
    if ((n >>> 0) > 1024) return 28;
    if (!fits(iov, n * 8) || !fits(result, 4)) return EFAULT;
    let total = 0;
    const data = view();
    const buffers = [];
    // Snapshot descriptors before reading stdin into potentially overlapping guest memory. Each call and each
    // descriptor costs 32 fuel, so 1,024 empty iovecs a call stay above the calibrated rate (red team 3).
    bill(32 * (n + 1));
    for (let i = 0; i < n; i++) {
      const ptr = (iov >>> 0) + 8 * i;
      const start = data.getUint32(ptr, true);
      const size = data.getUint32(ptr + 4, true);
      if (!fits(start, size)) return EFAULT;
      buffers.push(new Uint8Array(memory(), start, size));
    }
    for (const buf of buffers) {
      const size = buf.length;
      if (read) {
        const take = Math.min(size, input.length - position);
        bill(Math.ceil(take / 64));
        buf.set(input.subarray(position, position + take));
        position += take;
        total += take;
        if (take < size) break;
      } else {
        const take = Math.min(size, OUTPUT_BYTES - written);
        bill(Math.ceil(take / 64));
        sinks[fd].set(buf.subarray(0, take), count[fd]);
        count[fd] += take;
        written += take;
        total += take;
        if (take < size) { cut[fd] = true; status = 'output'; exit = null; halt(); }
      }
    }
    put(result, total);
    return 0;
  }
  const wasi = {
    fd_read: (...args) => io(true, ...args), fd_write: (...args) => io(false, ...args),
    fd_fdstat_get: (fd, p) => stat(fd, p, 24, 0), fd_filestat_get: (fd, p) => stat(fd, p, 64, 16),
    fd_seek: (_fd, _offset, _whence, p) => fits(p, 8) ? 70 : EFAULT,
    fd_close: () => 8, fd_prestat_get: (_fd, p) => fits(p, 8) ? 8 : EFAULT,
    fd_prestat_dir_name: (_fd, p, n) => fits(p, n) ? 8 : EFAULT,
    path_open: (_fd, _flags, p, n, _open, _rights, _inherit, _fdflags, out) =>
      fits(p, n) && fits(out, 4) ? 76 : EFAULT,
    args_sizes_get: empty, environ_sizes_get: empty, args_get: emptyList, environ_get: emptyList,
    proc_exit(code) { exit = code >>> 0; halt(); },
    clock_time_get(_id, _precision, p) {
      if (!fits(p, 8)) return EFAULT;
      view().setBigUint64(p >>> 0, 1767225600000000000n, true); return 0;
    },
    random_get(p, n) {
      if (!fits(p, n)) return EFAULT;
      // 1 fuel a byte: the shim fills bytes in a JS loop, far slower per byte than a bulk copy; programs ask for a few.
      bill(Math.max(1, n >>> 0));
      const bytes = new Uint8Array(memory(), p >>> 0, n >>> 0);
      for (let i = 0; i < bytes.length; i++) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        bytes[i] = state >>> 24;
      }
      return 0;
    },
  };
  try {
    instance = new WebAssembly.Instance(module, { wasi_snapshot_preview1: wasi });
    remaining = instance.exports.__e4_fuel;
    remaining.value = fuel;
    instance.exports._start();
  } catch (error) {
    if (error !== stopped && !halted) {
      if (!(error instanceof WebAssembly.RuntimeError || error instanceof RangeError)) throw error;
      exit = null;
      if (remaining?.value === -1) status = 'fuel';
      else if (!instance && error instanceof RangeError) status = 'memory';
      else if (instance?.exports.__e4_depth.value === -1 || error instanceof RangeError ||
        /stack overflow|call stack|recursion/i.test(error.message)) status = 'stack';
      else status = 'trap';
    }
  }
  // The cap counts raw bytes (64 KiB for both streams); a character the cap split is dropped, not replaced. Only
  // the stream the cap cut drops a trailing partial character: the other stream's ending is checked as it is.
  const out = decodeOutput(sinks[1].subarray(0, count[1]), cut[1]), err = decodeOutput(sinks[2].subarray(0, count[2]), cut[2]);
  return {
    stdout: out.text, stderr: err.text, exit, status, fuel_used: !remaining ? 0 : fuel - (halted ? left : Math.max(0, remaining.value)),
    ...(out.valid ? {} : { invalid_utf8: true }),
  };
}

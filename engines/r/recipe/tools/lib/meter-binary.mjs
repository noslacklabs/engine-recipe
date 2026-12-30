// Build-time meter for a prebuilt engine module (E8 C# and R): one pass over the binary that adds fuel and call-depth
// accounting to an interpreter we do not compile ourselves. The output is pinned by SHA-256 (engines.yaml), so this
// file runs only when an engine is built (engines/csharp/build.mjs, engines/r/build.mjs), never in a learner's
// browser. The Swift and Go meters (lib/swift/meter.mjs, lib/go/meter.mjs) cannot read these modules: Mono's uses
// SIMD, R's uses Wasm exception handling, and both import an Emscripten host.
//
// What it adds:
// - `fuel` (i32, exported): 1 unit at each function entry, at each loop header and for every 64 straight-line
//   instructions; bulk memory by size (1 unit per 64 bytes), memory.grow 1,024 a page. Below zero the module traps,
//   and stays trapped: every later charge traps again, so no handler can run on past the limit.
// - `depth` (i32, exported): the native stack left, in estimated bytes. A function that calls others takes
//   FRAME_BYTES plus the size of its parameters and locals on entry and gives it back on every exit; a function that
//   catches exceptions restores its own level when a handler starts. Below zero the module traps. The estimate is an
//   upper bound of what V8's baseline compiler puts on the stack (.beta-status/e8-csharp-r.md), so the limit comes before
//   the host's own stack overflow, whose depth differs between Node, Chromium and compiler tiers.
// - the memory's maximum becomes `maxPages`.
// - every mutable global the module does not export is exported as `<prefix>g<index>`, so a host can put the module
//   back to a snapshot.
export class MeterError extends Error {}
const fail = message => { throw new MeterError(message); };

/** Bytes charged for a frame before its locals: return address, frame pointer, instance, spill slots. */
export const FRAME_BYTES = 64;
const slotBytes = t => t === 0x7b ? 16 : t === 0x7e || t === 0x7c ? 8 : 4;

class Reader {
  constructor(b, p = 0, end = b.length) { this.b = b; this.p = p; this.end = end; }
  byte() { if (this.p >= this.end) fail('Truncated module'); return this.b[this.p++]; }
  u32() { let v = 0, s = 0, x; do { x = this.byte(); v |= (x & 0x7f) << s; s += 7; } while (x & 0x80 && s < 35); return v >>> 0; }
  s32() { let v = 0, s = 0, x; do { x = this.byte(); v |= (x & 0x7f) << s; s += 7; } while (x & 0x80 && s < 35); return s < 32 && x & 0x40 ? v | (-1 << s) : v; }
  leb() { while (this.byte() & 0x80); }
  take(n) { if (this.p + n > this.end) fail('Truncated module'); return this.b.subarray(this.p, this.p += n); }
  name() { return new TextDecoder().decode(this.take(this.u32())); }
}
class Writer {
  constructor(size = 256) { this.b = new Uint8Array(size); this.n = 0; }
  need(k) { if (this.n + k > this.b.length) { const next = new Uint8Array(Math.max(this.b.length * 2, this.n + k)); next.set(this.b.subarray(0, this.n)); this.b = next; } }
  byte(v) { this.need(1); this.b[this.n++] = v; return this; }
  u32(v) { do { let x = v & 0x7f; v >>>= 7; if (v) x |= 0x80; this.byte(x); } while (v); return this; }
  s32(v) { for (;;) { const x = v & 0x7f; v >>= 7; if ((v === 0 && !(x & 0x40)) || (v === -1 && (x & 0x40))) return this.byte(x); this.byte(x | 0x80); } }
  raw(a) { this.need(a.length); this.b.set(a, this.n); this.n += a.length; return this; }
  str(s) { const b = new TextEncoder().encode(s); return this.u32(b.length).raw(b); }
  out() { return this.b.subarray(0, this.n); }
}

const VAL = new Set([0x7f, 0x7e, 0x7d, 0x7c, 0x7b, 0x70, 0x6f, 0x69]);
const blockType = r => { if (r.b[r.p] === 0x40 || VAL.has(r.b[r.p])) r.p++; else r.leb(); };
const memarg = r => { r.u32(); r.u32(); };

/** Skip one instruction's immediates; returns the sub-opcode of a prefixed instruction. */
function immediates(r, op) {
  if (op === 0x02 || op === 0x03 || op === 0x04 || op === 0x06) return blockType(r);
  if ([0x07, 0x08, 0x09, 0x0c, 0x0d, 0x10, 0x18, 0xd2].includes(op) || (op >= 0x20 && op <= 0x26)) return void r.u32();
  if (op === 0x0e) { for (let n = r.u32(); n >= 0; n--) r.u32(); return; }
  if (op === 0x11) return void memarg(r);
  if (op === 0x1c) { for (let n = r.u32(); n > 0; n--) r.byte(); return; }
  if (op >= 0x28 && op <= 0x3e) return void memarg(r);
  if (op === 0x3f || op === 0x40 || op === 0xd0) return void r.byte();
  if (op === 0x41 || op === 0x42) return r.leb();
  if (op === 0x43) return void r.take(4);
  if (op === 0x44) return void r.take(8);
  if ([0x00, 0x01, 0x05, 0x0b, 0x0f, 0x19, 0x1a, 0x1b, 0xd1].includes(op) || (op >= 0x45 && op <= 0xc4)) return;
  if (op === 0xfc) {
    const sub = r.u32();
    if (sub <= 7) return sub;
    if (sub === 8 || sub === 10 || sub === 12 || sub === 14) { r.u32(); r.u32(); return sub; }
    if (sub === 9 || sub === 11 || sub === 13 || (sub >= 15 && sub <= 17)) { r.u32(); return sub; }
    fail(`Unsupported instruction 0xfc ${sub}`);
  }
  if (op === 0xfd) {
    const sub = r.u32();
    if (sub <= 11 || sub === 92 || sub === 93) memarg(r);
    else if (sub === 12 || sub === 13) r.take(16);
    else if (sub >= 21 && sub <= 34) r.byte();
    else if (sub >= 84 && sub <= 91) { memarg(r); r.byte(); }
    else if (sub > 255) fail(`Unsupported instruction 0xfd ${sub}`);
    return sub;
  }
  fail(`Unsupported instruction 0x${op.toString(16)}`); // tail calls, threads, GC and try_table are not expected here
}

/**
 * Meter a module. `prefix` names the added exports (`<prefix>fuel`, `<prefix>depth`, `<prefix>g<n>`). Returns the new
 * module's bytes and counts for the build log.
 */
export function meterBinary(bytes, { prefix, maxPages, straight = 64 }) {
  if (!WebAssembly.validate(bytes)) fail('Invalid Wasm module');
  const top = new Reader(bytes, 8), sections = [];
  while (top.p < top.end) { const id = top.byte(), size = top.u32(), start = top.p; top.take(size); sections.push({ id, start, end: start + size }); }
  const at = id => sections.find(s => s.id === id);
  const read = id => { const s = at(id); return s ? new Reader(bytes, s.start, s.end) : null; };
  if (at(8)) fail('Unexpected start section');

  const types = [];
  { const r = read(1); for (let n = r.u32(); n > 0; n--) { if (r.byte() !== 0x60) fail('Unsupported type'); const list = () => Array.from({ length: r.u32() }, () => r.byte()); types.push({ params: list(), results: list() }); } }
  let importedFuncs = 0, importedGlobals = 0;
  { const r = read(2); for (let n = r?.u32() ?? 0; n > 0; n--) { r.name(); r.name(); const kind = r.byte();
    if (kind === 0) { r.u32(); importedFuncs++; } else if (kind === 3) { r.byte(); r.byte(); importedGlobals++; } else if (kind === 4) { r.byte(); r.u32(); }
    else fail('The engine module must own its memory and table'); } }
  const funcTypes = []; { const r = read(3); for (let n = r.u32(); n > 0; n--) funcTypes.push(r.u32()); }
  const mutable = []; let globals = importedGlobals;
  { const r = read(6); for (let n = r.u32(); n > 0; n--) { r.byte(); if (r.byte() === 1) mutable.push(globals); globals++; for (let op; (op = r.byte()) !== 0x0b;) immediates(r, op); } }
  const exportedGlobals = new Set(); let exportsCount;
  { const r = read(7); exportsCount = r.u32(); for (let i = 0; i < exportsCount; i++) { const name = r.name(), kind = r.byte(), index = r.u32(); if (name.startsWith(prefix)) fail('Reserved engine export'); if (kind === 3) exportedGlobals.add(index); } }
  const hidden = mutable.filter(g => !exportedGlobals.has(g));

  const FUEL = globals, DEPTH = globals + 1;
  const helperType = types.length, helperBase = importedFuncs + funcTypes.length;
  const code = build => { const w = new Writer(48); build(w); return w.out().slice(); };
  const spend = n => code(w => w.byte(0x23).u32(FUEL).byte(0x41).s32(n).byte(0x6b).byte(0x24).u32(FUEL)
    .byte(0x23).u32(FUEL).byte(0x41).s32(0).byte(0x48).byte(0x04).byte(0x40).byte(0x00).byte(0x0b));
  const charge = spend(1);
  const enter = cost => code(w => w.byte(0x23).u32(DEPTH).byte(0x41).s32(cost).byte(0x6b).byte(0x24).u32(DEPTH)
    .byte(0x23).u32(DEPTH).byte(0x41).s32(0).byte(0x48).byte(0x04).byte(0x40).byte(0x00).byte(0x0b));
  const leave = cost => code(w => w.byte(0x23).u32(DEPTH).byte(0x41).s32(cost).byte(0x6a).byte(0x24).u32(DEPTH));
  const callHelper = i => code(w => w.byte(0x10).u32(helperBase + i));

  const stats = { functions: funcTypes.length, framed: 0, handlers: 0, loops: 0, hiddenGlobals: hidden.length, deepestFrame: 0 };
  const out = new Writer(bytes.length * 2);
  out.raw(bytes.subarray(0, 8));
  const emit = (id, w) => out.byte(id).u32(w.n).raw(w.out());
  /** A vector section with entries appended: the new count, the old entries, then `more`. */
  const extend = (s, extra, more) => { const r = new Reader(bytes, s.start, s.end), n = r.u32(); const w = new Writer(s.end - s.start + 256).u32(n + extra).raw(bytes.subarray(r.p, s.end)); more(w); emit(s.id, w); };
  for (const s of sections) {
    if (s.id === 0) {
      const name = new Reader(bytes, s.start, s.end).name();
      if (name === 'dylink.0') out.byte(0).u32(s.end - s.start).raw(bytes.subarray(s.start, s.end)); // the loader reads it
    } else if (s.id === 1) extend(s, 1, w => w.raw([0x60, 1, 0x7f, 1, 0x7f]));
    else if (s.id === 3) extend(s, 2, w => w.u32(helperType).u32(helperType));
    else if (s.id === 5) {
      const r = new Reader(bytes, s.start, s.end); if (r.u32() !== 1) fail('Expected one memory');
      const limits = r.byte(), min = r.u32(); if (limits > 1 || min > maxPages) fail('Unsupported memory');
      emit(5, new Writer(16).u32(1).byte(1).u32(min).u32(maxPages));
    } else if (s.id === 6) extend(s, 2, w => w.raw([0x7f, 1, 0x41, ...sleb(0x7fffffff), 0x0b, 0x7f, 1, 0x41, ...sleb(0x7fffffff), 0x0b]));
    else if (s.id === 7) extend(s, 2 + hidden.length, w => { for (const [name, g] of [['fuel', FUEL], ['depth', DEPTH], ...hidden.map(g => [`g${g}`, g])]) w.str(prefix + name).byte(3).u32(g); });
    else if (s.id === 10) emit(10, functions(s));
    else out.byte(s.id).u32(s.end - s.start).raw(bytes.subarray(s.start, s.end));
  }
  const metered = out.out().slice();
  if (!WebAssembly.validate(metered)) fail('The metered module does not validate');
  return { bytes: metered, stats };

  function functions(s) {
    const r = new Reader(bytes, s.start, s.end), n = r.u32();
    const w = new Writer((s.end - s.start) * 2).u32(n + 2);
    for (let f = 0; f < n; f++) { const size = r.u32(), end = r.p + size; const body = one(r.p, end, types[funcTypes[f]]); w.u32(body.length).raw(body); r.p = end; }
    for (const h of helpers()) w.u32(h.length).raw(h);
    return w;
  }

  function one(start, end, type) {
    const r = new Reader(bytes, start, end);
    const groups = []; let frame = FRAME_BYTES + type.params.reduce((n, t) => n + slotBytes(t), 0), locals = type.params.length;
    for (let n = r.u32(); n > 0; n--) { const count = r.u32(), t = r.byte(); groups.push([count, t]); locals += count; frame += count * slotBytes(t); }
    const bodyStart = r.p;
    let calls = false, catches = false;
    while (r.p < end) { const op = r.byte(); immediates(r, op); if (op === 0x10 || op === 0x11) calls = true; else if (op === 0x07 || op === 0x19) catches = true; else if (op === 0x03) stats.loops++; }
    const w = new Writer((end - start) * 2 + 64);
    if (catches) groups.push([1, 0x7f]);
    w.u32(groups.length); for (const [count, t] of groups) w.u32(count).byte(t);
    if (type.results.length > 1) fail('Unsupported multi-value function');
    // A function that calls gets a frame: its body runs in a block, so that every return leaves through the restore.
    const framed = calls || catches, cost = frame;
    w.raw(charge);
    if (framed) {
      stats.framed++; stats.deepestFrame = Math.max(stats.deepestFrame, cost);
      w.raw(enter(cost));
      if (catches) { stats.handlers++; w.byte(0x23).u32(DEPTH).byte(0x21).u32(locals); }
      w.byte(0x02).byte(type.results[0] ?? 0x40);
    }
    r.p = bodyStart;
    let nest = 0, run = 0;
    for (;;) {
      const p = r.p, op = r.byte(), sub = immediates(r, op), instr = bytes.subarray(p, r.p);
      // `block`, `end` and `nop` compile to nothing: counting them would charge an interpreter's dispatch, which opens
      // one block for every opcode, about ten times for each step.
      if (op !== 0x02 && op !== 0x0b && op !== 0x01 && ++run === straight) { w.raw(charge); run = 0; }
      if (op === 0x0b && nest === 0) break;
      // `delegate` ends its try block, and its label counts from the try's own surroundings: the added block changes
      // only a delegate to the caller, which then also names the block's level (a try outside of any handler).
      if (op === 0x02 || op === 0x03 || op === 0x04 || op === 0x06) nest++;
      else if (op === 0x0b || op === 0x18) nest--;
      if (op === 0x18 && framed) {
        const target = new Reader(instr, 1).u32();
        w.byte(0x18).u32(target >= nest ? target + 1 : target); // past the wrapper block, to the caller
      } else if (op === 0x0f && framed) w.byte(0x0c).u32(nest);
      else if (op === 0x03) { w.raw(instr).raw(charge); run = 0; }
      else if (op === 0x07 || op === 0x19) w.raw(instr).byte(0x20).u32(locals).byte(0x24).u32(DEPTH).raw(charge);
      else if (op === 0xfc && (sub === 8 || sub === 10 || sub === 11)) w.raw(callHelper(0)).raw(instr);
      else if (op === 0x40) w.raw(callHelper(1)).raw(instr);
      else w.raw(instr);
    }
    if (r.p !== end) fail('Function body has trailing bytes');
    if (framed) w.byte(0x0b).raw(leave(cost));
    return w.byte(0x0b).out();
  }

  function helpers() {
    const g = op => [op, ...uleb(FUEL)];
    const take = [...g(0x23), 0x20, 1, 0x6b, ...g(0x24), ...g(0x23), 0x41, 0, 0x48, 0x04, 0x40, 0x00, 0x0b, 0x20, 0, 0x0b];
    return [
      [1, 1, 0x7f, 0x20, 0, 0x41, 6, 0x76, 0x41, 1, 0x6a, 0x21, 1, ...take], // bulk memory: (length >> 6) + 1
      [1, 1, 0x7f, 0x20, 0, 0x41, ...sleb(65535), 0x71, 0x41, 10, 0x74, 0x41, 32, 0x6a, 0x21, 1, ...take], // memory.grow: 32 + 1,024 a page
    ];
  }
}
const uleb = v => [...new Writer(8).u32(v).out()];
const sleb = v => [...new Writer(8).s32(v).out()];

// The E8 R engine's host: it runs webR's R.wasm (GNU R 4.6.0 built with Emscripten, metered at build time by
// engines/r/build.mjs) without webR's JavaScript, on lib/emscripten/process.mjs.
// - R's own library is read-only data inside the module. A program can also write files in /tmp and its home directory.
// - the shared libraries R loads with dlopen (stats, methods, lapack and so on) come from the same pinned files. They
//   are linked here by hand, because the site's content security policy refuses eval(), which Emscripten's loader uses.
//
// A case does not start R again. boot() starts it once, up to the point where Rscript would read the program, and
// keeps a copy of all its state: the linear memory, the mutable globals, the files and the descriptors. run() puts
// that state back, so every case begins from the same bytes and nothing is left from the case before.
import { align, E, EmscriptenProcess, encoder, decoder, HOME, unsupported } from '../emscripten/process.mjs';

export class RHostError extends Error {}
export const PROGRAM = '/program.R';

/** The parts of an Emscripten side module's dylink.0 section the loader needs. */
function dylink(module) {
  const [section] = WebAssembly.Module.customSections(module, 'dylink.0');
  if (!section) throw new RHostError('Expected a shared library');
  const b = new Uint8Array(section), found = { memory: 0, memoryAlign: 1, table: 0, needed: [] };
  let p = 0;
  const u32 = () => { let v = 0, s = 0, x; do { x = b[p++]; v |= (x & 0x7f) << s; s += 7; } while (x & 0x80); return v >>> 0; };
  while (p < b.length) {
    const kind = b[p++], size = u32(), end = p + size;
    if (kind === 1) { found.memory = u32(); found.memoryAlign = 2 ** u32(); found.table = u32(); }
    else if (kind === 2) for (let n = u32(); n > 0; n--) { const length = u32(); found.needed.push(decoder.decode(b.subarray(p, p += length))); }
    p = end;
  }
  return found;
}

/**
 * One R process. `module` is the metered R.wasm, `files` the extra files as [path, bytes] pairs (libRblas.so,
 * libRlapack.so and the time zone files).
 */
export class RHost extends EmscriptenProcess {
  #module; #table; #program; #snapshot; #sealed = false;
  #symbols = new Map(); #got = new Map(); #libs = new Map(); #byHandle = new Map();

  constructor(module, files, { maxPages }) {
    super({ maxPages, env: ['R_ENABLE_JIT=0', 'R_HOME=/usr/lib/R'] });
    this.#module = module;
    for (const [path, bytes] of files) this._add(path, this._file(bytes));
    this.#program = this._add(PROGRAM, this._file(new Uint8Array(0)));
  }

  _host() {
    return {
      ...super._host(),
      _emscripten_fs_load_embedded_files: p => {
        for (;; p += 12) { const v = this._view, name = v.getUint32(p, true); if (!name) return; this._add(this._text(name), this._constant(v.getUint32(p + 8, true), v.getUint32(p + 4, true))); }
      },
      _dlopen_js: handle => this.#dlopen(handle),
      _dlsym_js: (handle, name) => this.#dlsym(handle, name),
      _emscripten_get_progname: (p, n) => { if (n > 1) this._put(p, encoder.encode('R\0')); },
      emscripten_asm_const_int: () => 0, // webR's console prompt and event hooks: a script has neither
      // R's last step deletes its session directory with `rm -Rf`, which the next restore does anyway.
      _emscripten_system: p => !p || /^rm -Rf '\/tmp\/Rtmp\w+'$/.test(this._text(p)) ? 0 : -E.NOSYS,
    };
  }

  // ---- linking ----
  /** A symbol R's module or a library asks for: the host's, or one some loaded library exports. */
  #resolve(name) { return this.#symbols.get(name); }
  #offset(name) {
    if (!this.#got.has(name)) this.#got.set(name, new WebAssembly.Global({ value: 'i32', mutable: true }, 0));
    return this.#got.get(name);
  }
  /** Publish a module's exports: functions and data addresses, the first definition of a name wins. */
  #publish(exports, memoryBase) {
    for (const [name, value] of Object.entries(exports)) {
      if (this.#symbols.has(name)) continue;
      const address = value instanceof WebAssembly.Global ? value.value + memoryBase : undefined;
      if (typeof value === 'function' || value instanceof WebAssembly.Tag) this.#symbols.set(name, value);
      else if (typeof address === 'number') this.#symbols.set(name, { address });
    }
  }
  #settle() {
    for (const [name, slot] of this.#got) {
      if (slot.value !== 0) continue;
      const found = this.#symbols.get(name);
      if (typeof found === 'function') slot.value = this.#address(found);
      else if (found?.address !== undefined) slot.value = found.address;
    }
  }
  #addresses = new Map();
  #address(fn) {
    if (!this.#addresses.has(fn)) { const at = this.#table.grow(1); this.#table.set(at, fn); this.#addresses.set(fn, at); }
    return this.#addresses.get(fn);
  }
  #imports(module, memoryBase, tableBase) {
    const imports = {};
    for (const { module: space, name, kind } of WebAssembly.Module.imports(module)) {
      const into = imports[space] ??= {};
      if (space === 'GOT.mem' || space === 'GOT.func') into[name] = this.#offset(name);
      else if (name === 'memory') into[name] = this._x.memory;
      else if (name === '__indirect_function_table') into[name] = this.#table;
      else if (name === '__memory_base') into[name] = memoryBase;
      else if (name === '__table_base') into[name] = tableBase;
      else if (name === '__stack_pointer') into[name] = this._x.__stack_pointer;
      else if (kind === 'tag') into[name] = this.#resolve(name);
      else if (kind === 'function') into[name] = this.#late(name);
      else throw new RHostError(`Unexpected import ${space}.${name}`);
    }
    return imports;
  }
  #mainImports(module) {
    // R's module brings its own memory, so its imports are made before there is an instance.
    const imports = {};
    for (const { module: space, name, kind } of WebAssembly.Module.imports(module)) {
      const into = imports[space] ??= {};
      if (space.startsWith('GOT.')) into[name] = this.#offset(name);
      else if (kind !== 'function') throw new RHostError(`Unexpected import ${space}.${name}`);
      else into[name] = this.#late(name);
    }
    return imports;
  }
  /** A function by name, looked up when it is called if no loaded module has it yet (R itself imports the BLAS). */
  #late(name) {
    const now = this.#resolve(name);
    return typeof now === 'function' ? now : (...args) => {
      const found = this.#resolve(name);
      return typeof found === 'function' ? found(...args) : unsupported(name)(...args);
    };
  }
  #load(path) {
    if (this.#libs.has(path)) return this.#libs.get(path);
    const { node } = this._walk(path);
    if (!node?.size) throw new RHostError(`no such library: ${path}`);
    const module = new WebAssembly.Module(this._bytes(node).slice()), needs = dylink(module);
    for (const name of needs.needed) this.#load('/usr/lib/R/lib/' + name);
    const memoryBase = needs.memory ? align(this._x.calloc(needs.memory + needs.memoryAlign, 1), needs.memoryAlign) : 0;
    const tableBase = needs.table ? this.#table.grow(needs.table) : 0;
    const { exports } = new WebAssembly.Instance(module, this.#imports(module, memoryBase, tableBase));
    const library = { exports, memoryBase };
    this.#libs.set(path, library);
    this.#publish(exports, memoryBase);
    this.#settle();
    exports.__wasm_apply_data_relocs?.();
    exports.__wasm_call_ctors?.();
    return library;
  }
  #dlError(message) { const p = this._cstring(message); this._x.__dl_seterr?.(p, 0); this._x.free(p); }
  #dlopen(handle) {
    const path = this._walk(this._text(handle + 36)).full;
    try {
      if (this.#sealed && !this.#libs.has(path)) throw new RHostError(`${path} is not available here`);
      this.#byHandle.set(handle, this.#load(path));
      return 1;
    } catch (error) {
      if (!(error instanceof RHostError) || this._halted) throw error;
      this.#dlError(error.message);
      return 0;
    }
  }
  #dlsym(handle, namePointer) {
    const name = this._text(namePointer), library = this.#byHandle.get(handle), value = library && Object.hasOwn(library.exports, name) ? library.exports[name] : undefined;
    if (typeof value === 'function') return this.#address(value); // a new table slot survives the run, and changes nothing
    if (value instanceof WebAssembly.Global) return value.value + library.memoryBase;
    this.#dlError(`symbol not found: ${name}`);
    return 0;
  }
  // ---- the process ----
  /** Start R as `R --vanilla --no-echo --file=/program.R` would, load every library, and keep a copy of its state. */
  boot({ fuel, depth, prelude = '' }) {
    for (const [name, fn] of Object.entries(this._host())) this.#symbols.set(name, fn);
    const { exports } = new WebAssembly.Instance(this.#module, this.#mainImports(this.#module));
    this._attach(exports, '__r_');
    this.#table = exports.__indirect_function_table;
    this._begin(new Uint8Array(0), fuel, depth);
    this.#publish(exports, 0);
    this.#settle();
    const x = this._x;
    try {
      x.__wasm_apply_data_relocs?.();
      x.__wasm_call_ctors();
      this.#load('/usr/lib/R/lib/libRblas.so');
      const args = ['R', '--vanilla', '--no-echo', '--file=' + PROGRAM], list = x.malloc(4 * (args.length + 1));
      args.forEach((arg, i) => this._view.setUint32(list + 4 * i, this._cstring(arg), true));
      this._view.setUint32(list + 4 * args.length, 0, true);
      x.Rf_initialize_R(args.length, list);
      x.setup_Rmainloop();
      if (prelude) this.#evaluate(prelude);
    } catch (error) {
      throw new RHostError(`R did not start: ${this._stop ? JSON.stringify(this._stop) : error}\n${decoder.decode(this._output('stderr').bytes)}`);
    }
    // A package that is attached later finds its library loaded, and looks up only its R_init function.
    for (const { exports: found } of this.#libs.values())
      for (const [name, value] of Object.entries(found)) if (/^R_init_/.test(name) && typeof value === 'function') this.#address(value);
    this.#sealed = true;
    this._walk(HOME).node.kids.clear(); // the build's LLVM writes an empty profile (default.profraw) when it starts
    this.#snapshot = this._keep();
  }
  /** Evaluate the engine's own R code, before the snapshot or before a program. */
  #evaluate(code) {
    const x = this._x, status = x.malloc(4), at = name => this._view.getUint32(x[name].value, true);
    const text = x.Rf_protect(x.Rf_mkString(this._cstring(code))), parsed = x.Rf_protect(x.R_ParseVector(text, -1, status, at('R_NilValue')));
    if (this._view.getInt32(status, true) !== 1) throw new RHostError('the engine\'s R code does not parse');
    const base = at('R_BaseEnv');
    for (let i = 0, n = x.Rf_length(parsed); i < n; i++) {
      x.R_tryEval(x.VECTOR_ELT(parsed, i), base, status);
      if (this._view.getInt32(status, true)) throw new RHostError('the engine\'s R code failed');
    }
    x.Rf_unprotect(2);
  }

  /** Run one program from the snapshot, after the engine's own code `before`: { stdout, stderr: { bytes, cut }, exit, status, fuel_used, virtual_ms }. */
  run(source, { stdin, fuel, depth, files = [], before }) {
    const kept = this.#snapshot;
    this._putBack(kept);
    this.#program.data = encoder.encode(source); this.#program.size = this.#program.data.length;
    for (const [path, text] of files) this._add(path, this._file(encoder.encode(text)));
    this._begin(stdin, fuel, depth);
    let error;
    try { if (before) this.#evaluate(before); this._x.run_Rmainloop(); } catch (thrown) { error = thrown; }
    const ended = this._ended(error);
    for (const [path] of files) { const found = this._walk(path); found.parent.kids.delete(found.name); }
    return { ...ended, stdout: this._output('stdout'), stderr: this._output('stderr'), fuel_used: fuel - this._fuelLeft(),
      virtual_ms: this._clock - kept.clock, out_of_memory: this.outOfMemory };
  }
}

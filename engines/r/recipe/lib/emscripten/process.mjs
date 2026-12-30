// The process both E8 engines run in: C#'s Mono runtime (lib/csharp/host.mjs) and R (lib/r/host.mjs) are Emscripten
// modules we did not compile, so this file stands in for Emscripten's own JavaScript, and is all their code can reach:
// - files: read-only ones the engine brings, and an in-memory /tmp and home directory. No other path exists.
// - standard input is the case's text; standard output and error are capped together at 64 KiB (as E4).
// - a virtual clock from 2026-01-01T00:00:00Z that moves a little at each reading, so a sleep ends at once and every
//   run is the same; random bytes come from a fixed sequence.
// - no sockets, no fetch, no subprocess, no JavaScript evaluation: those imports answer "not supported".
// Fuel and call depth are the module's own, added at build time (tools/lib/meter-binary.mjs).

/** The host ended the run (exit, too much output, abort): thrown through the module, never seen by a caller. */
export class HostStop extends Error { constructor() { super('stopped'); } }

export const E = Object.freeze({ ACCES: 2, BADF: 8, EXIST: 20, FAULT: 21, INVAL: 28, ISDIR: 31, NODEV: 43, NOENT: 44, NOSPC: 51, NOSYS: 52, NOTDIR: 54, NOTEMPTY: 55, NOTTY: 59, RANGE: 68, SPIPE: 70 });
/** Virtual time at the start of every run: 2026-01-01T00:00:00Z, in milliseconds. */
export const EPOCH_MS = 1767225600000;
export const OUTPUT_BYTES = 64 * 1024;
/** What a program may write to /tmp and its home directory, in all. */
export const FILE_BYTES = 16 * 1024 * 1024;
const FILE_COUNT = 1000;
export const HOME = '/home/web_user';
export const WRITABLE = ['/tmp', HOME];
const S_DIR = 0o40000, S_FILE = 0o100000, S_CHAR = 0o20000;
const O = { ACCMODE: 3, CREAT: 0o100, EXCL: 0o200, TRUNC: 0o1000, APPEND: 0o2000, DIRECTORY: 0o200000 };

export const encoder = new TextEncoder(), decoder = new TextDecoder();
export const align = (n, to) => Math.ceil(n / to) * to;

/** An import neither list has: a network call, a window, a sound. It fails as the C library expects a failure. */
export const unsupported = name => () => name.startsWith('__syscall') ? -E.NOSYS : name.startsWith('fd_') ? E.NOSYS : 0;

export class EmscriptenProcess {
  _x; _root; _fds = []; _base; _ids = 1;
  _clock = 0; _step = 0; _lastFuel = 0; _random = 1;
  _stdin = new Uint8Array(0); _at = 0; _sinks; _written = 0;
  _cwd = HOME; _umask = 0o22;
  _halted = false; _left = 0; _stop = null; outOfMemory = false;
  _env; _maxPages; _fuel; _depth;

  constructor({ env = [], maxPages }) {
    this._env = ['HOME=' + HOME, 'LANG=C.UTF-8', 'LC_ALL=C.UTF-8', 'PATH=/usr/bin', 'PWD=' + HOME, 'TMPDIR=/tmp', 'TZ=UTC', 'USER=web_user', ...env];
    this._maxPages = maxPages;
    this._root = this._directory(0o555);
    for (const dir of ['/dev', '/home', ...WRITABLE]) this._add(dir, this._directory(WRITABLE.includes(dir) ? 0o777 : 0o555));
    for (const kind of ['null', 'stdin', 'stdout', 'stderr']) this._add(`/dev/${kind}`, this._device(kind));
    this._fds = ['stdin', 'stdout', 'stderr'].map((kind, i) => ({ node: this._walk(`/dev/${kind}`).node, path: `/dev/${kind}`, flags: i ? 1 : 0, at: 0 }));
  }

  /** Take over a new instance: its exports, and the fuel and depth globals the meter added under `prefix`. */
  _attach(exports, prefix) { this._x = exports; this._fuel = exports[prefix + 'fuel']; this._depth = exports[prefix + 'depth']; }

  /** Start counting a run's output, fuel and depth. */
  _begin(stdin, fuel, depth) {
    this._sinks = Object.fromEntries(['stdout', 'stderr'].map(name => [name, { bytes: new Uint8Array(OUTPUT_BYTES), length: 0, cut: false }]));
    this._written = 0; this._stdin = stdin; this._at = 0; this._halted = false; this._stop = null; this.outOfMemory = false;
    if (this._fuel) { this._fuel.value = fuel; this._depth.value = depth; }
    this._lastFuel = fuel;
  }
  /** How a run ended, from what the module threw (undefined: it returned). Anything that is not the module's is rethrown. */
  _ended(error) {
    if (this._halted) return this._stop;
    if (error === undefined) return { status: 'exit', exit: 0 };
    if (!(error instanceof WebAssembly.RuntimeError || error instanceof RangeError || error instanceof WebAssembly.Exception)) throw error;
    if (this._fuel?.value < 0) return { status: 'fuel', exit: null };
    if (this._depth?.value < 0 || error instanceof RangeError) return { status: 'stack', exit: null };
    return { status: 'trap', exit: null };
  }
  _fuelLeft() { return this._halted ? this._left : Math.max(0, this._fuel?.value ?? 0); }
  _output(name) { const sink = this._sinks[name]; return { bytes: sink.bytes.subarray(0, sink.length), cut: sink.cut }; }

  // ---- the frozen state every run starts from ----
  /**
   * Keep everything a program can change: the linear memory up to the heap's top, the mutable globals, the files and
   * descriptors. The memory first grows to its maximum, so the allocator never has to ask for more: a run costs the
   * same fuel whatever ran before it. Untouched pages take no real memory.
   */
  _keep() {
    if (!this._fuel) throw new Error('Expected a metered module');
    if (this._written) throw new Error(`the start printed: ${decoder.decode(this._output('stdout').bytes)}${decoder.decode(this._output('stderr').bytes)}`);
    this._x.memory.grow(this._maxPages - this._x.memory.buffer.byteLength / 65536);
    const top = this._x.sbrk(0);
    return { top, memory: this._u8.slice(0, top), clock: this._clock, random: this._random, cwd: this._cwd, umask: this._umask, ids: this._ids,
      globals: Object.entries(this._x).filter(([name, g]) => (name === '__stack_pointer' || /^__[a-z]+_g\d+$/.test(name)) && g instanceof WebAssembly.Global).map(([, g]) => [g, g.value]),
      fds: this._fds.map(open => open && { ...open }), trees: WRITABLE.map(root => [this._walk(root).node, this._copy(this._walk(root).node)]) };
  }
  _putBack(kept) {
    this._fuel.value = this._depth.value = 0x7fffffff;
    const memory = this._u8, used = this._x.sbrk(0);
    memory.set(kept.memory); memory.fill(0, kept.top, used);
    for (const [global, value] of kept.globals) global.value = value;
    this._clock = kept.clock; this._random = kept.random; this._cwd = kept.cwd; this._umask = kept.umask; this._ids = kept.ids; this._step = 0;
    this._fds = kept.fds.map(open => open && { ...open }); // they point at read-only nodes and devices, which stay
    for (const [node, copy] of kept.trees) { const fresh = this._copy(copy); node.kids = fresh.kids; node.mode = fresh.mode; node.time = fresh.time; }
  }
  _copy(node) { return node.kids ? { ...node, kids: new Map([...node.kids].map(([name, kid]) => [name, this._copy(kid)])) } : { ...node, data: node.data.slice(0, node.size) }; }

  // ---- memory ----
  get _u8() { return this._base?.buffer === this._x.memory.buffer ? this._base : (this._base = new Uint8Array(this._x.memory.buffer)); }
  get _view() { return new DataView(this._x.memory.buffer); }
  _text(p) { const m = this._u8; let end = p; while (m[end]) end++; return decoder.decode(m.subarray(p, end)); }
  _put(p, bytes) { this._u8.set(bytes, p); }
  _cstring(text) { const b = encoder.encode(text + '\0'), p = this._x.malloc(b.length); this._put(p, b); return p; }

  // ---- files ----
  _walk(path, dirfd = -100) {
    const parts = [];
    for (const part of (path.startsWith('/') ? path : `${dirfd === -100 ? this._cwd : this._fds[dirfd]?.path ?? '/'}/${path}`).split('/')) {
      if (part === '..') parts.pop(); else if (part && part !== '.') parts.push(part);
    }
    const name = parts[parts.length - 1], full = '/' + parts.join('/');
    let parent = null, node = this._root;
    for (const part of parts) {
      if (!node) return { full, name, parent: null, node: null };
      if (!node.kids) return { full, name, parent: null, node: null, notdir: true };
      parent = node; node = node.kids.get(part);
    }
    return { full, name, parent, node };
  }
  _add(path, node) {
    const parts = path.split('/').filter(Boolean), name = parts.pop();
    let at = this._root;
    for (const part of parts) { if (!at.kids.has(part)) at.kids.set(part, this._directory(0o555)); at = at.kids.get(part); }
    at.kids.set(name, node);
    return node;
  }
  _directory(mode) { return { id: this._ids++, kids: new Map(), mode: S_DIR | mode, time: this._clock }; }
  _file(data, mode = 0o444) { return { id: this._ids++, data, size: data.length, mode: S_FILE | mode, time: this._clock }; }
  /** A file whose bytes are the module's own constant data, read where the module keeps them. */
  _constant(at, size) { return { id: this._ids++, at, size, mode: S_FILE | 0o444, time: 0 }; }
  _device(kind) { return { id: this._ids++, device: kind, size: 0, mode: S_CHAR | 0o666, time: 0 }; }
  _bytes(node) { return node.at === undefined ? node.data.subarray(0, node.size) : this._u8.subarray(node.at, node.at + node.size); }
  _writable(full) { return WRITABLE.some(root => full.startsWith(root + '/')); }
  _usage() { let bytes = 0, count = 0; const visit = n => { count++; bytes += n.size ?? 0; n.kids?.forEach(visit); }; for (const root of WRITABLE) visit(this._walk(root).node); return { bytes, count }; }
  _resize(node, size) {
    if (size > node.size && this._usage().bytes + size - node.size > FILE_BYTES) return -E.NOSPC;
    if (size > node.data.length) { const next = new Uint8Array(Math.min(FILE_BYTES, Math.max(size, node.data.length * 2, 256))); next.set(node.data.subarray(0, node.size)); node.data = next; }
    else if (size < node.size) node.data.fill(0, size, node.size);
    node.size = size;
    return 0;
  }
  _openAt(dirfd, path, flags, mode) {
    const found = this._walk(path, dirfd), write = (flags & O.ACCMODE) !== 0;
    if (!found.node) {
      if (!(flags & O.CREAT)) return -(found.notdir ? E.NOTDIR : E.NOENT);
      if (!found.parent) return -E.NOENT;
      if (!this._writable(found.full)) return -E.ACCES;
      if (this._usage().count >= FILE_COUNT) return -E.NOSPC;
      found.node = this._file(new Uint8Array(0), mode & ~this._umask & 0o777);
      found.parent.kids.set(found.name, found.node);
    } else {
      if (flags & O.CREAT && flags & O.EXCL) return -E.EXIST;
      if (found.node.kids && write) return -E.ISDIR;
      if (!found.node.kids && flags & O.DIRECTORY) return -E.NOTDIR;
      if (write && !found.node.device && !this._writable(found.full)) return -E.ACCES;
      if (flags & O.TRUNC && write && found.node.data) this._resize(found.node, 0);
    }
    return this._descriptor({ node: found.node, path: found.full, flags, at: 0 });
  }
  _descriptor(open, from = 0) { let fd = from; while (this._fds[fd]) fd++; if (fd >= 256) return -E.INVAL; this._fds[fd] = open; return fd; }
  _stat(node, p) {
    if (!node) return -E.NOENT;
    const v = this._view, seconds = BigInt(Math.floor((EPOCH_MS + node.time) / 1000));
    this._u8.fill(0, p, p + 96);
    v.setUint32(p, 1, true); v.setUint32(p + 4, node.mode, true); v.setUint32(p + 8, 1, true);
    v.setBigInt64(p + 24, BigInt(node.size ?? 4096), true); v.setInt32(p + 32, 4096, true); v.setInt32(p + 36, Math.ceil((node.size ?? 4096) / 512), true);
    for (const at of [40, 56, 72]) v.setBigInt64(p + at, seconds, true);
    v.setBigInt64(p + 88, BigInt(node.id), true);
    return 0;
  }

  // ---- stops ----
  /** End the run. The fuel goes below zero, so no exception handler in the module can run on after it. */
  _halt(status, exit = null) {
    if (!this._halted) { this._halted = true; this._left = Math.max(0, this._fuel?.value ?? 0); this._stop = { status, exit }; }
    if (this._fuel) this._fuel.value = -1;
    throw new HostStop();
  }
  _now() {
    // A program that waits reads the clock over and over: the clock then moves up to 0.1 ms at a time.
    const fuel = this._fuel?.value ?? 0;
    this._step = this._lastFuel - fuel < 100 && this._lastFuel >= fuel ? Math.min(this._step * 2, 0.1) : 0.001;
    this._lastFuel = fuel;
    return this._clock += this._step;
  }

  // ---- reading and writing ----
  _read(open, into) {
    const { node } = open;
    if (node.kids) return -E.ISDIR;
    if (node.device) {
      if (node.device !== 'stdin') return 0;
      const n = Math.min(into.length, this._stdin.length - this._at);
      into.set(this._stdin.subarray(this._at, this._at + n)); this._at += n; return n;
    }
    const n = Math.max(0, Math.min(into.length, node.size - open.at));
    into.set(this._bytes(node).subarray(open.at, open.at + n)); open.at += n; return n;
  }
  _write(open, from) {
    const { node } = open;
    if (node.device) {
      if (node.device !== 'stdout' && node.device !== 'stderr') return from.length;
      const n = Math.min(from.length, OUTPUT_BYTES - this._written), sink = this._sinks[node.device];
      sink.bytes.set(from.subarray(0, n), sink.length); sink.length += n; this._written += n;
      if (n < from.length) { sink.cut = true; this._halt('output'); }
      return n;
    }
    if (!node.data || !(open.flags & O.ACCMODE)) return -E.BADF;
    if (open.flags & O.APPEND) open.at = node.size;
    if (open.at + from.length > node.size) { const failed = this._resize(node, open.at + from.length); if (failed) return failed; }
    node.data.set(from, open.at); open.at += from.length; node.time = this._clock;
    return from.length;
  }
  /** Read or write a list of buffers; returns a WASI error number. */
  _vector(write, fd, list, count, result, at) {
    const open = this._fds[fd];
    if (!open) return E.BADF;
    const keep = open.at;
    if (at !== undefined) open.at = Number(at);
    let total = 0, failed = 0;
    for (let i = 0; i < count; i++) {
      const v = this._view, p = v.getUint32(list + 8 * i, true), length = v.getUint32(list + 8 * i + 4, true);
      const bytes = this._u8.subarray(p, p + length), n = write ? this._write(open, bytes) : this._read(open, bytes);
      if (n < 0) { failed = -n; break; }
      total += n;
      if (n < length) break;
    }
    if (at !== undefined) open.at = keep;
    if (failed && !total) return failed;
    this._view.setUint32(result, total, true);
    return 0;
  }
  _unlink(path, dirfd, directory) {
    const found = this._walk(path, dirfd);
    if (!found.node) return -E.NOENT;
    if (!this._writable(found.full)) return -E.ACCES;
    if (directory && !found.node.kids) return -E.NOTDIR;
    if (!directory && found.node.kids) return -E.ISDIR;
    if (found.node.kids?.size) return -E.NOTEMPTY;
    found.parent.kids.delete(found.name);
    return 0;
  }
  _utcFields(seconds, p) {
    const d = new Date(Number(seconds) * 1000), v = this._view;
    [d.getUTCSeconds(), d.getUTCMinutes(), d.getUTCHours(), d.getUTCDate(), d.getUTCMonth(), d.getUTCFullYear() - 1900, d.getUTCDay(),
      Math.floor((d.getTime() - Date.UTC(d.getUTCFullYear(), 0, 1)) / 86400000), 0, 0].forEach((n, i) => v.setInt32(p + 4 * i, n, true));
  }
  _fromFields(p) {
    const f = i => this._view.getInt32(p + 4 * i, true), seconds = Date.UTC(f(5) + 1900, f(4), f(3), f(2), f(1), f(0)) / 1000;
    this._utcFields(seconds, p);
    return BigInt(seconds);
  }

  // ---- what the module imports ----
  /** The imports both engines share, by name. An import that is in neither list answers `not supported`. */
  _host() {
    const path = (p, dirfd) => this._walk(this._text(p), dirfd);
    const vararg = p => this._view.getInt32(p, true);
    const fdNode = fd => this._fds[fd]?.node;
    const checked = (fd, then) => this._fds[fd] ? then(this._fds[fd]) : -E.BADF;
    const change = (found, then) => !found.node ? -E.NOENT : !this._writable(found.full) ? -E.ACCES : then(found.node);
    return {
      exit: code => this._halt('exit', code & 255),
      proc_exit: code => this._halt('exit', code & 255),
      _abort_js: () => this._halt('trap'),
      __assert_fail: () => this._halt('trap'),
      environ_sizes_get: (count, size) => { const v = this._view; v.setUint32(count, this._env.length, true); v.setUint32(size, this._env.reduce((n, e) => n + e.length + 1, 0), true); return 0; },
      environ_get: (list, buffer) => { for (const entry of this._env) { this._view.setUint32(list, buffer, true); list += 4; this._put(buffer, encoder.encode(entry + '\0')); buffer += entry.length + 1; } return 0; },
      // time
      emscripten_date_now: () => EPOCH_MS + Math.floor(this._now()),
      emscripten_get_now: () => 1000 + this._now(),
      clock_time_get: (id, _precision, p) => { this._view.setBigInt64(p, BigInt(Math.round(((id === 0 ? EPOCH_MS : 1000) + this._now()) * 1e6)), true); return 0; },
      clock_res_get: (_id, p) => { this._view.setBigInt64(p, 1000n, true); return 0; },
      _tzset_js: (timezone, daylight, standard, summer) => { this._view.setInt32(timezone, 0, true); this._view.setInt32(daylight, 0, true); for (const p of [standard, summer]) this._put(p, encoder.encode('UTC\0')); },
      _gmtime_js: (t, p) => this._utcFields(t, p), _localtime_js: (t, p) => this._utcFields(t, p),
      _mktime_js: p => this._fromFields(p), _timegm_js: p => this._fromFields(p),
      _setitimer_js: () => 0, emscripten_get_now_res: () => 0.001, _emscripten_get_now_is_monotonic: () => 1,
      random_get: (p, n) => { const m = this._u8; for (let i = 0; i < n; i++) { this._random = (Math.imul(this._random, 1664525) + 1013904223) >>> 0; m[p + i] = this._random >>> 24; } return 0; },
      // memory
      emscripten_get_heap_max: () => this._maxPages * 65536,
      emscripten_resize_heap: wanted => {
        const now = this._x.memory.buffer.byteLength, max = this._maxPages * 65536; wanted >>>= 0;
        if (wanted > max) { this.outOfMemory = true; return 0; }
        const next = Math.min(max, align(Math.max(wanted, now + Math.min(now * 0.2, 32 << 20)), 65536));
        try { this._x.memory.grow((next - now) / 65536); return 1; } catch { this.outOfMemory = true; return 0; }
      },
      // descriptors
      fd_read: (fd, list, n, result) => this._vector(false, fd, list, n, result), fd_write: (fd, list, n, result) => this._vector(true, fd, list, n, result),
      fd_pread: (fd, list, n, at, result) => this._vector(false, fd, list, n, result, at), fd_pwrite: (fd, list, n, at, result) => this._vector(true, fd, list, n, result, at),
      fd_close: fd => { if (!this._fds[fd]) return E.BADF; this._fds[fd] = undefined; return 0; },
      fd_sync: () => 0, __syscall_fdatasync: () => 0,
      fd_seek: (fd, offset, whence, result) => {
        const open = this._fds[fd]; if (!open) return E.BADF; if (open.node.device) return E.SPIPE;
        const at = Number(offset) + (whence === 1 ? open.at : whence === 2 ? open.node.size ?? 0 : 0); if (at < 0) return E.INVAL;
        open.at = at; open.entries = undefined; this._view.setBigInt64(result, BigInt(at), true); return 0;
      },
      fd_fdstat_get: (fd, p) => { if (!this._fds[fd]) return E.BADF; this._u8.fill(0, p, p + 24); this._u8[p] = fdNode(fd).device ? 2 : fdNode(fd).kids ? 3 : 4; return 0; },
      __syscall_dup: fd => checked(fd, open => this._descriptor(open)),
      __syscall_dup3: (fd, to) => checked(fd, open => { if (to < 0 || to >= 256 || to === fd) return -E.INVAL; this._fds[to] = open; return to; }),
      __syscall_fcntl64: (fd, command, args) => checked(fd, open => command === 0 ? this._descriptor(open, vararg(args)) : command === 3 ? open.flags : [1, 2, 4, 13, 14].includes(command) ? 0 : -E.INVAL),
      __syscall_ioctl: fd => checked(fd, () => -E.NOTTY),
      // paths
      __syscall_openat: (dirfd, p, flags, args) => this._openAt(dirfd, this._text(p), flags, args ? vararg(args) : 0),
      __syscall_faccessat: (dirfd, p, mode) => { const found = path(p, dirfd); return !found.node ? -E.NOENT : mode & 2 && !this._writable(found.full) && !WRITABLE.includes(found.full) ? -E.ACCES : 0; },
      __syscall_stat64: (p, out) => this._stat(path(p).node, out), __syscall_lstat64: (p, out) => this._stat(path(p).node, out),
      __syscall_newfstatat: (dirfd, p, out, flags) => flags & 0x1000 && !this._u8[p] ? this._stat(fdNode(dirfd), out) : this._stat(path(p, dirfd).node, out),
      __syscall_fstat64: (fd, out) => fdNode(fd) ? this._stat(fdNode(fd), out) : -E.BADF,
      __syscall_getcwd: (p, n) => { const b = encoder.encode(this._cwd + '\0'); if (b.length > n) return -E.RANGE; this._put(p, b); return b.length; },
      __syscall_chdir: p => { const found = path(p); if (!found.node) return -E.NOENT; if (!found.node.kids) return -E.NOTDIR; this._cwd = found.full; return 0; },
      __syscall_mkdirat: (dirfd, p, mode) => {
        const found = path(p, dirfd); if (found.node) return -E.EXIST; if (!found.parent) return -E.NOENT; if (!this._writable(found.full)) return -E.ACCES;
        if (this._usage().count >= FILE_COUNT) return -E.NOSPC;
        found.parent.kids.set(found.name, this._directory(mode & ~this._umask & 0o777)); return 0;
      },
      __syscall_unlinkat: (dirfd, p, flags) => this._unlink(this._text(p), dirfd, !!(flags & 0x200)),
      __syscall_rmdir: p => this._unlink(this._text(p), -100, true),
      __syscall_renameat: (from, p, to, q) => {
        const a = path(p, from), b = path(q, to); if (!a.node || !b.parent) return -E.NOENT; if (!this._writable(a.full) || !this._writable(b.full)) return -E.ACCES;
        if (b.full === a.full) return 0; if (b.full.startsWith(a.full + '/')) return -E.INVAL; if (b.node?.kids) return b.node.kids.size ? -E.NOTEMPTY : -E.ISDIR;
        a.parent.kids.delete(a.name); b.parent.kids.set(b.name, a.node); return 0;
      },
      __syscall_getdents64: (fd, out, size) => checked(fd, open => {
        if (!open.node.kids) return -E.NOTDIR;
        const entries = open.entries ??= [['.', open.node], ['..', open.node], ...open.node.kids], record = 280; let n = 0;
        for (; open.at / record < entries.length && n + record <= size; open.at += record, n += record) {
          const [name, node] = entries[open.at / record], v = this._view, p = out + n;
          v.setBigInt64(p, BigInt(node.id), true); v.setBigInt64(p + 8, BigInt(open.at + record), true); v.setInt16(p + 16, record, true);
          this._u8[p + 18] = node.kids ? 4 : node.device ? 2 : 8; this._put(p + 19, encoder.encode(name + '\0').subarray(0, 256));
        }
        return n;
      }),
      __syscall_ftruncate64: (fd, size) => checked(fd, open => open.node.data && open.flags & O.ACCMODE ? this._resize(open.node, Number(size)) : -E.INVAL),
      __syscall_truncate64: (p, size) => change(path(p), node => node.data ? this._resize(node, Number(size)) : -E.INVAL),
      __syscall_chmod: (p, mode) => change(path(p), node => { node.mode = node.mode & ~0o777 | mode & 0o777; return 0; }),
      __syscall_fchmodat2: (dirfd, p, mode) => change(path(p, dirfd), node => { node.mode = node.mode & ~0o777 | mode & 0o777; return 0; }),
      __syscall_utimensat: (dirfd, p) => p ? change(path(p, dirfd), node => { node.time = this._clock; return 0; }) : 0,
      __syscall_umask: mask => { const old = this._umask; this._umask = mask & 0o777; return old; },
      __syscall_readlinkat: (dirfd, p) => path(p, dirfd).node ? -E.INVAL : -E.NOENT,
      __syscall_poll: () => 0, __syscall_fadvise64: () => 0, __syscall_fchmod: () => 0,
      _mmap_js: () => -E.NODEV, _munmap_js: () => 0, _msync_js: () => 0,
    };
  }
}

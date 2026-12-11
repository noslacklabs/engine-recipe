// E13 driver: OpenSTA 499e6e72 with its own Tcl 8.6.18 interpreter in one WASI module, run by the E4 runner.
//
// Input on stdin (at most 16 MiB in all):
//   "E13 <nfiles> <stdin_len>\n", then per file "<path_len> <data_len>\n<path><data>", then <stdin_len> bytes of
//   the case's standard input. The first file is the learner's script; the rest are the part's given files (Liberty,
//   Verilog, SDC, SPEF). Every file goes into the module's in-memory file system under /work, the working directory.
//   A path is 1 to 255 bytes of [A-Za-z0-9_.-] segments joined by "/", none empty, "." or "..".
// The script runs as OpenSTA's `sta -no_splash -exit <script>` does: OpenSTA's commands are defined, the file is
// sourced with OpenSTA's own error report ("Error: <script>, <line> <message>", on stdout after everything the
// script printed), and the exit status is 0 when it ends, 1 after an uncaught error, or the code the script passes
// to exit (0-255). As in sta, OpenSTA's report owns both channels: reports, warnings and `puts stderr` all come out on
// stdout, line by line in program order.
// The driver's own stops write one "e13: ..." line to stderr and end with exit status 256 + reason, which no script
// can choose (E4's runner reports the full proc_exit code): 257 out of memory (Tcl's allocator or operator new),
// 258 internal error (any other Tcl panic, an uncaught C++ exception), 259 bad input frame, 260 setup failed.
// Natively the driver traps after the line instead, which the differential check pairs with the Wasm code, and works
// in E13_WORK when that is set.
//
// The boundary is the WASI import list: no network, no processes, no host files; the clock and random source are
// the runner's fixed ones. The learner gets OpenSTA's full interpreter (OpenSTA's commands live in it), so every
// file command reaches only this in-memory file system, which holds the case's own files and nothing else.
#include <cerrno>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <exception>
#include <new>
#include <string>
#include <vector>
#include <sys/stat.h>
#include <unistd.h>
#include <tcl.h>
#include "Sta.hh"
#include "StaMain.hh"

namespace sta { extern const char *tcl_inits[]; }
extern "C" int Sta_Init(Tcl_Interp *interp);
extern "C" const char e13_init_tcl[];

enum { FRAME_MAX = 16 << 20, MAX_FILES = 64, MAX_PATH = 255 };

// The working directory. Natively the cross-check (engines/opensta/native/check.mjs) gives each case a fresh folder
// in E13_WORK, which it reads back as /work.
#ifdef __EMSCRIPTEN__
static std::string WorkDir() { return "/work"; }
#else
static std::string WorkDir() {
  const char *w = getenv("E13_WORK");
  return w && *w ? w : "/work";
}
#endif
enum { STOP_MEMORY = 1, STOP_INTERNAL = 2, STOP_FRAME = 3, STOP_SETUP = 4 };

[[noreturn]] static void Stop(int reason, const char *line) {
  fputs(line, stderr);
  fflush(stderr);
#ifdef __EMSCRIPTEN__
  _exit(256 + reason);
#else
  (void) reason;
  __builtin_trap();
#endif
}

// Tcl panics when an allocation fails: that is the memory limit. Only Tcl's own allocator messages count; any other
// panic is an engine fault and prints its format only, never its arguments, so no learner text reaches the line.
static void E13Panic(const char *format, ...) {
  static const char *const oom[] = {
    "unable to alloc %u bytes", "unable to realloc %u bytes",
    "unable to alloc %u bytes, %s line %d", "unable to realloc %u bytes, %s line %d",
    "list creation failed: unable to alloc %u bytes", "unable to allocate TSDTable",
    "unable to reallocate TSDTable", nullptr,
  };
  for (int i = 0; oom[i]; i++) if (strcmp(format, oom[i]) == 0) Stop(STOP_MEMORY, "e13: out of memory\n");
  static const char prefix[] = "e13: internal error: ";
  char line[sizeof prefix + 122];
  size_t n = sizeof prefix - 1;
  memcpy(line, prefix, n);
  for (const char *p = format; *p && n < sizeof prefix - 1 + 120; p++) line[n++] = (*p >= 0x20 && *p < 0x7f) ? *p : '?';
  line[n++] = '\n';
  line[n] = 0;
  Stop(STOP_INTERNAL, line);
}
static void OutOfMemory() { Stop(STOP_MEMORY, "e13: out of memory\n"); }
static void Terminate() { Stop(STOP_INTERNAL, "e13: internal error: uncaught exception\n"); }

// `exit`: the script's code as a shell sees it (0-255), after flushing what it wrote.
static void E13Exit(ClientData cd) {
  int code = (int) (intptr_t) cd;
  Tcl_Channel out = Tcl_GetStdChannel(TCL_STDOUT), err = Tcl_GetStdChannel(TCL_STDERR);
  if (out) Tcl_Flush(out);
  if (err) Tcl_Flush(err);
  fflush(stdout);
  fflush(stderr);
  _exit(code & 0xff);
}

struct InBuf { const char *data; size_t len, pos; };
static InBuf caseIn;
static int MemClose2(ClientData, Tcl_Interp *, int) { return 0; }
static int MemInput(ClientData cd, char *buf, int size, int *err) {
  InBuf *in = (InBuf *) cd;
  size_t left = in->len - in->pos, n = left < (size_t) size ? left : (size_t) size;
  memcpy(buf, in->data + in->pos, n);
  in->pos += n;
  *err = 0;
  return (int) n;
}
static int FdOutput(ClientData cd, const char *buf, int size, int *err) {
  int fd = (int) (intptr_t) cd, done = 0;
  while (done < size) {
    ssize_t w = write(fd, buf + done, (size_t) (size - done));
    if (w <= 0) { *err = errno ? errno : EIO; return -1; }
    done += (int) w;
  }
  *err = 0;
  return size;
}
static void NoWatch(ClientData, int) {}
static int NoHandle(ClientData, int, ClientData *) { return TCL_ERROR; }
// close2Proc, not closeProc: on wasm32 the first function-table index is 1, Tcl's TCL_CLOSE2PROC sentinel (E9).
static Tcl_ChannelType memInType = {
  (char *) "e13in", TCL_CHANNEL_VERSION_5, TCL_CLOSE2PROC, MemInput, nullptr, nullptr, nullptr, nullptr, NoWatch,
  NoHandle, MemClose2, nullptr, nullptr, nullptr, nullptr, nullptr, nullptr,
};
static Tcl_ChannelType fdOutType = {
  (char *) "e13out", TCL_CHANNEL_VERSION_5, TCL_CLOSE2PROC, nullptr, FdOutput, nullptr, nullptr, nullptr, NoWatch,
  NoHandle, MemClose2, nullptr, nullptr, nullptr, nullptr, nullptr, nullptr,
};
static Tcl_Channel MakeChannel(const Tcl_ChannelType *type, const char *name, ClientData cd, int mode, int std) {
  Tcl_Channel chan = Tcl_CreateChannel(type, name, cd, mode);
  if (!chan) Stop(STOP_SETUP, "e13: setup failed\n");
  Tcl_SetStdChannel(chan, std);
  // The driver's own references, so a script that closes a standard channel cannot make Tcl close it outright.
  Tcl_RegisterChannel(nullptr, chan);
  Tcl_RegisterChannel(nullptr, chan);
  if (Tcl_SetChannelOption(nullptr, chan, "-translation", "lf") != TCL_OK
      || Tcl_SetChannelOption(nullptr, chan, "-encoding", "utf-8") != TCL_OK) Stop(STOP_SETUP, "e13: setup failed\n");
  return chan;
}

static std::string ReadAll() {
  std::string s;
  static char buf[65536];
  for (;;) {
    ssize_t r = read(0, buf, sizeof buf);
    if (r == 0) break;
    if (r < 0) { if (errno == EINTR) continue; Stop(STOP_FRAME, "e13: bad input frame\n"); }
    if (s.size() + (size_t) r > FRAME_MAX) Stop(STOP_FRAME, "e13: bad input frame\n");
    s.append(buf, (size_t) r);
  }
  return s;
}

static bool SafePath(const std::string &p) {
  if (p.empty() || p.size() > MAX_PATH) return false;
  size_t start = 0;
  for (;;) {
    size_t end = p.find('/', start);
    std::string seg = p.substr(start, end == std::string::npos ? std::string::npos : end - start);
    if (seg.empty() || seg == "." || seg == "..") return false;
    for (char c : seg)
      if (!((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_' || c == '.' || c == '-'))
        return false;
    if (end == std::string::npos) return true;
    start = end + 1;
  }
}

static std::string in;  // the whole frame; caseIn points into it until the run ends

int main() {
  std::set_new_handler(OutOfMemory);
  std::set_terminate(Terminate);
  in = ReadAll();
  size_t p = 0;
  auto num = [&](char end) -> size_t {
    uint64_t v = 0;
    size_t d = 0;
    while (p < in.size() && in[p] >= '0' && in[p] <= '9' && d < 9) { v = v * 10 + (uint64_t) (in[p++] - '0'); d++; }
    if (d == 0 || p >= in.size() || in[p] != end) Stop(STOP_FRAME, "e13: bad input frame\n");
    p++;
    return (size_t) v;
  };
  if (in.compare(0, 4, "E13 ") != 0) Stop(STOP_FRAME, "e13: bad input frame\n");
  p = 4;
  size_t nfiles = num(' '), stdinLen = num('\n');
  if (nfiles < 1 || nfiles > MAX_FILES) Stop(STOP_FRAME, "e13: bad input frame\n");
  const std::string work = WorkDir();
  if (mkdir(work.c_str(), 0755) != 0 && errno != EEXIST) Stop(STOP_SETUP, "e13: setup failed\n");
  std::vector<std::string> names;
  for (size_t i = 0; i < nfiles; i++) {
    size_t nl = num(' '), dl = num('\n');
    if (nl == 0 || nl > MAX_PATH || nl > in.size() - p || dl > in.size() - p - nl) Stop(STOP_FRAME, "e13: bad input frame\n");
    std::string rel = in.substr(p, nl);
    p += nl;
    if (!SafePath(rel)) Stop(STOP_FRAME, "e13: bad input frame\n");
    for (const std::string &n : names)
      if (n == rel || n.compare(0, rel.size() + 1, rel + "/") == 0 || rel.compare(0, n.size() + 1, n + "/") == 0)
        Stop(STOP_FRAME, "e13: bad input frame\n");
    std::string path = work + "/" + rel;
    for (size_t j = work.size() + 1; j < path.size(); j++)
      if (path[j] == '/' && mkdir(path.substr(0, j).c_str(), 0755) != 0 && errno != EEXIST) Stop(STOP_FRAME, "e13: bad input frame\n");
    FILE *f = fopen(path.c_str(), "wb");
    if (!f) Stop(STOP_FRAME, "e13: bad input frame\n");
    if (dl && fwrite(in.data() + p, 1, dl, f) != dl) Stop(STOP_MEMORY, "e13: out of memory\n");
    if (fclose(f) != 0) Stop(STOP_MEMORY, "e13: out of memory\n");
    p += dl;
    names.push_back(rel);
  }
  if (stdinLen != in.size() - p) Stop(STOP_FRAME, "e13: bad input frame\n");
  caseIn = { in.data() + p, stdinLen, 0 };

  Tcl_SetPanicProc(E13Panic);
  // No executable name (Tcl would search PATH), no encoding files and utf-8 as the system encoding, as E9.
  Tcl_FindExecutable(nullptr);
  Tcl_Obj *noDirs = Tcl_NewListObj(0, nullptr);
  Tcl_IncrRefCount(noDirs);
  if (Tcl_SetEncodingSearchPath(noDirs) != TCL_OK || Tcl_SetSystemEncoding(nullptr, "utf-8") != TCL_OK)
    Stop(STOP_SETUP, "e13: setup failed\n");
  Tcl_DecrRefCount(noDirs);
  MakeChannel(&memInType, "stdin", &caseIn, TCL_READABLE, TCL_STDIN);
  Tcl_Channel out = MakeChannel(&fdOutType, "stdout", (ClientData) (intptr_t) 1, TCL_WRITABLE, TCL_STDOUT);
  Tcl_Channel err = MakeChannel(&fdOutType, "stderr", (ClientData) (intptr_t) 2, TCL_WRITABLE, TCL_STDERR);
  if (Tcl_SetChannelOption(nullptr, err, "-buffering", "none") != TCL_OK) Stop(STOP_SETUP, "e13: setup failed\n");

  Tcl_Interp *interp = Tcl_CreateInterp();
  Tcl_SetExitProc(E13Exit);
  Tcl_SetVar(interp, "tcl_library", "/tcl/lib/tcl8.6", TCL_GLOBAL_ONLY);
  Tcl_Obj *cd = Tcl_NewListObj(0, nullptr);
  Tcl_IncrRefCount(cd);
  Tcl_ListObjAppendElement(nullptr, cd, Tcl_NewStringObj("cd", -1));
  Tcl_ListObjAppendElement(nullptr, cd, Tcl_NewStringObj(work.c_str(), -1));
  if (Tcl_Eval(interp, e13_init_tcl) != TCL_OK || Tcl_EvalObjEx(interp, cd, TCL_EVAL_GLOBAL) != TCL_OK)
    Stop(STOP_SETUP, "e13: setup failed\n");
  Tcl_DecrRefCount(cd);
  sta::initSta();
  sta::Sta *s = new sta::Sta;
  sta::Sta::setSta(s);
  s->makeComponents();
  s->setTclInterp(interp);
  s->setThreadCount(1);
  if (Sta_Init(interp) != TCL_OK) Stop(STOP_SETUP, "e13: setup failed\n");
  sta::evalTclInit(interp, sta::tcl_inits);
  if (Tcl_Eval(interp, "init_sta_cmds") != TCL_OK) Stop(STOP_SETUP, "e13: setup failed\n");
  // OpenSTA stacks its report on stdout and stderr: reports, warnings and `puts stderr` are written at once, while
  // `puts` waits in stdout's buffer. Line buffering keeps everything in program order, as sta shows it on a terminal.
  if (Tcl_SetChannelOption(nullptr, out, "-buffering", "line") != TCL_OK) Stop(STOP_SETUP, "e13: setup failed\n");

  // As sta::sourceTclFile, but its result (OpenSTA's error report) goes out on the Tcl stdout channel after what the
  // script printed there, not through C's stdout, whose buffering differs between musl and glibc.
  Tcl_Obj *source = Tcl_NewListObj(0, nullptr);
  Tcl_IncrRefCount(source);
  for (const char *word : { "sta::include_file", names[0].c_str(), "0", "0" })
    Tcl_ListObjAppendElement(nullptr, source, Tcl_NewStringObj(word, -1));
  int code = Tcl_EvalObjEx(interp, source, TCL_EVAL_GLOBAL);
  Tcl_DecrRefCount(source);
  Tcl_Obj *result = Tcl_GetObjResult(interp);
  Tcl_IncrRefCount(result);
  if (Tcl_GetCharLength(result) > 0) {
    Tcl_WriteObj(out, result);
    Tcl_WriteChars(out, "\n", 1);
  }
  Tcl_DecrRefCount(result);
  Tcl_Flush(out);
  Tcl_Flush(err);
  fflush(stdout);
  fflush(stderr);
  return code == TCL_OK ? 0 : 1;
}

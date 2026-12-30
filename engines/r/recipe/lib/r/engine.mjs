// E8 R: GNU R 4.6 for stdio_cases parts, the same code in the gate and the browser. R starts once, when the engine
// loads; every case then begins from that same frozen process (lib/r/host.mjs), so nothing is left from the case
// before and a case costs milliseconds. See .beta-status/e8-csharp-r.md.
import { boundedText, decodeOutput } from '../cpp/text.mjs';
import { encoder } from '../emscripten/process.mjs';
import { loadTools } from './assets.mjs';
import { RHost } from './host.mjs';

/** A case's wall-clock safety limit, as for Java and Go: the fuel budget stops a slow program long before it. */
export const CASE_WALL_MS = 10000;
/** Calibrated in the E8 trial: Node ran about 250,000 fuel per ms on R programs. */
export const FUEL_PER_MS = 250_000;
/** A case's default budget (tools/lib/stdio-contract.mjs DEFAULT_FUEL_BY_LANGUAGE r), about 0.6 s; a "hello" uses 0.1M. */
export const DEFAULT_FUEL = 150_000_000;
/** Bytes of call frames (tools/lib/meter-binary.mjs): past it a browser worker's own stack (500 KB) would end. */
export const DEPTH = 320_000;
/**
 * R's own just-in-time compiler is off, because here it makes a program slower (twice, on short functions) and its
 * first use costs 50 ms. But R's plain interpreter nests about 400 calls in DEPTH, and compiled R code nests on the
 * heap. So a program that nests deeper runs again from the start with the compiler on, as R itself runs it: it then
 * reaches R's own limit, 5,000 nested expressions. Both runs count against the case's fuel.
 */
const COMPILED = 'compiler::enableJIT(1L)';
/** A program's memory, R's own 50 MiB included. */
export const RUN_PAGES = 4096; // 256 MiB
const MAX_DIAGNOSTICS_BYTES = 16 * 1024;
const SOURCE = '/solution.R';

/** What every program finds ready: LAPACK (R loads it at its first use) and the attached packages' lazy parts. */
const PRELUDE = 'La_version(); lapply(c("tools", "grid", "splines", "stats4", "codetools"), loadNamespace)';
const CHECK = `found <- tryCatch({ parse("${SOURCE}", keep.source = TRUE); NULL }, error = conditionMessage)
if (!is.null(found)) { cat(gsub("${SOURCE}", "solution.R", found, fixed = TRUE), "\\n", sep = "", file = stderr()); quit(status = 3) }`;
/** How R reports an error nobody caught: the message, this line, then exit 1. */
const HALTED = /^Execution halted\n$/m;
const TOO_DEEP = /infinite recursion \/ options\(expressions=\)|node stack overflow|C stack usage/;

/** load(name) supplies verified whole assets (lib/r/assets.mjs). */
export async function createEngine(load) {
  const { module, files } = await loadTools(load);
  const host = new RHost(module, files, { maxPages: RUN_PAGES });
  host.boot({ fuel: 2 ** 31 - 1, depth: 2 ** 31 - 1, prelude: PRELUDE });

  return {
    /** Parse without running: { files: { 'solution.R': source } } -> { program (the source), diagnostics }, or
     * { error: 'compile', diagnostics } with R's own message and line. */
    compile({ files: given }) {
      const source = given['solution.R'], failed = diagnostics => ({ error: 'compile', diagnostics });
      const r = host.run(CHECK, { stdin: new Uint8Array(0), fuel: DEFAULT_FUEL, depth: DEPTH, files: [[SOURCE, source]] });
      if (r.status === 'exit' && r.exit === 0) return { program: source, diagnostics: '' };
      if (r.status === 'exit' && r.exit === 3) return failed(boundedText(r.stderr.bytes, MAX_DIAGNOSTICS_BYTES).text);
      if (r.status === 'stack' || r.status === 'exit') return failed('solution.R: the program is nested too deeply to read');
      throw new Error(`the R syntax check stopped: ${r.status}`);
    },
    /** Run one program on one stdin: { stdout, stderr, exit, status, fuel_used, virtual_ms, invalid_utf8? }. An error
     * nobody caught, which Rscript ends with exit 1, is status 'trap' (exit null), as an uncaught exception is in Java. */
    run(program, { stdin = '', fuel = DEFAULT_FUEL } = {}) {
      const input = encoder.encode(stdin);
      let r = host.run(program, { stdin: input, fuel, depth: DEPTH });
      if (r.status === 'stack') {
        const used = r.fuel_used;
        r = host.run(program, { stdin: input, fuel: fuel - used, depth: DEPTH, before: COMPILED });
        r.fuel_used += used;
      }
      const out = decodeOutput(r.stdout.bytes, r.stdout.cut), err = decodeOutput(r.stderr.bytes, r.stderr.cut);
      let { status, exit } = r;
      if (status === 'exit' && exit === 1 && HALTED.test(err.text)) { status = TOO_DEEP.test(err.text) ? 'stack' : 'trap'; exit = null; }
      if (status === 'trap' && r.out_of_memory) status = 'memory';
      return { stdout: out.text, stderr: err.text, exit, status, fuel_used: r.fuel_used, virtual_ms: r.virtual_ms, ...(out.valid ? {} : { invalid_utf8: true }) };
    },
  };
}

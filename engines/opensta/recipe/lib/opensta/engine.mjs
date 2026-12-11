// E13 OpenSTA: OpenSTA 3.2.0 with its own Tcl 8.6.18 interpreter in WebAssembly (engines/opensta), run by the E4 runner
// (lib/opensta/runner.mjs, E4's runner with exception handling) in the gate and the browser. The module is metered at build time and admitted only by its pinned
// digest (admitPinned). Each case is a fresh instance whose stdin is the driver's input frame: the learner's script and
// the part's given files (Liberty, Verilog, SDC, SPEF), then the case's stdin (engines/opensta/src/e13main.cc).
import { admitPinned, run } from './runner.mjs';
import { OPENSTA_MODULE } from './pin.mjs';

/** A case's wall-clock safety limit, as for Tcl: the fuel budget stops a slow script long before it. */
export const CASE_WALL_MS = 5000;
/**
 * The guest rate the grader reports time with (tools/lib/grade-stdio.mjs guestMs). In the E13 trial Node ran 400,000 to
 * 500,000 fuel per ms on problem runs and full path dumps (start-up and OpenSTA's own work) and 2.5M per ms on a bare
 * Tcl loop, so the slower rate is the one that bounds a case: the 500M maximum budget is about 1 s on the desktop.
 */
export const FUEL_PER_MS = 400_000;
/** The frame the driver reads: at most 16 MiB in all, at most 64 files (src/e13main.cc). */
export const MAX_FRAME_BYTES = 16 * 1024 * 1024;
export const MAX_FILES = 64;
/** The learner's script, as OpenSTA's error lines name it ("Error: solution.tcl, 3 ..."). */
export const SCRIPT_NAME = 'solution.tcl';
const PATH = /^(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/;

/** The driver's own stops (exit 256 + reason, as E9's). 257 is memory, the rest are engine faults. */
export const DRIVER_STOPS = Object.freeze({ 257: 'memory', 258: 'internal error', 259: 'bad input frame', 260: 'setup failed' });
export class OpenstaEngineStop extends Error {}

const enc = new TextEncoder();

/**
 * A case's default budget, as for stdio_cases language opensta (tools/lib/stdio-contract.mjs DEFAULT_FUEL_BY_LANGUAGE):
 * start-up alone is about 17M (interpreter and OpenSTA's Tcl init) and a problem-sized run about 22M.
 */
export const DEFAULT_FUEL = 200_000_000;

/**
 * The driver's input frame: "E13 <files> <stdin length>\n", then per file "<path length> <data length>\n<path><data>",
 * then the stdin. The script comes first as solution.tcl; `files` maps the other paths to text or bytes.
 */
export function frame(script, files = {}, stdin = '') {
  const tooBig = () => new Error('the script, files and stdin are over 16 MiB');
  const entries = [[SCRIPT_NAME, script], ...Object.entries(files)];
  if (entries.length > MAX_FILES) throw new Error(`at most ${MAX_FILES - 1} given files`);
  let estimate = stdin.length;
  for (const [path, data] of entries) {
    if (path.length > 255 || !PATH.test(path)) throw new Error(`invalid file path: ${JSON.stringify(path)}`);
    estimate += path.length + data.length;
  }
  if (new Set(entries.map(([path]) => path)).size !== entries.length) throw new Error('duplicate file path');
  if (estimate > MAX_FRAME_BYTES) throw tooBig();
  const bytes = value => typeof value === 'string' ? enc.encode(value) : value;
  const encoded = entries.map(([path, data]) => [enc.encode(path), bytes(data)]);
  const input = bytes(stdin);
  const parts = [enc.encode(`E13 ${encoded.length} ${input.length}\n`)];
  for (const [path, data] of encoded) parts.push(enc.encode(`${path.length} ${data.length}\n`), path, data);
  parts.push(input);
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  if (total > MAX_FRAME_BYTES) throw tooBig();
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
}

/**
 * One run's result in E4's terms. The grader decides by E4's status first (fuel, output, memory, stack, trap), then a
 * driver stop, then the script's exit code; it never reads stderr. A memory stop (exit 257) is the memory limit; the
 * other driver stops are engine faults and throw, as a failed worker does.
 */
export function driverResult(result) {
  if (result.status !== 'exit' || result.exit < 256) return result;
  if (result.exit === 257) return { ...result, status: 'memory', exit: null };
  throw new OpenstaEngineStop(`the OpenSTA engine stopped: ${DRIVER_STOPS[result.exit] ?? `exit ${result.exit}`}`);
}

/** load(name) returns the bytes of an engine file; admitPinned() checks the module's digest itself. */
export async function createEngine(load) {
  const module = await admitPinned(await load(OPENSTA_MODULE.file));
  return {
    /** Run one script with its files on one stdin: { stdout, stderr, exit, status, fuel_used, invalid_utf8? }. */
    run(script, { files = {}, stdin = '', fuel = DEFAULT_FUEL } = {}) {
      return driverResult(run(module, { stdin: frame(script, files, stdin), fuel }));
    },
  };
}

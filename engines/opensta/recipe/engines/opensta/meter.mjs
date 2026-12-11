#!/usr/bin/env node
// Write the E4 meter's text for the OpenSTA engine (lib/opensta/runner.mjs meterText: the admission checks, then the fuel,
// depth and stack rewrite, with Wasm exception handling), for engines/opensta/build.sh to assemble with the pinned
// native wat2wasm. OpenSTA is C++ that throws, so it is built with -fwasm-exceptions: meterText's `exceptions` admits
// that and restores the call depth in every handler (e13.md section 3).
// Usage: [WABT_JS=<wabt.js package folder>] node engines/opensta/meter.mjs <in.wasm> <out.wat>
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { meterText } from '../../lib/opensta/runner.mjs';

/**
 * The guest call depth that traps as "nesting too deep", as for Tcl (engines/tcl/meter.mjs): OpenSTA runs inside the
 * same Tcl interpreter, whose native frames are large, so the trap must come before any host's own stack limit.
 */
const OPENSTA_CALL_DEPTH = 1024;

const [input, output] = process.argv.slice(2);
if (!input || !output) {
  console.error('usage: node engines/opensta/meter.mjs <in.wasm> <out.wat>');
  process.exit(2);
}
const wabt = await createRequire(import.meta.url)(process.env.WABT_JS ?? 'wabt')();
await writeFile(output, meterText(new Uint8Array(await readFile(input)), wabt, { callDepth: OPENSTA_CALL_DEPTH, exceptions: true }));

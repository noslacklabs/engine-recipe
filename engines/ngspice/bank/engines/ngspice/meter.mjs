#!/usr/bin/env node
// Write the E4 meter's text for a Wasm executable (lib/cpp/runner.mjs meterText: the admission checks, then the
// fuel, depth and stack rewrite), for engines/ngspice/build.sh to assemble with native wat2wasm.
// Usage: [WABT_JS=<wabt.js package folder>] node engines/ngspice/meter.mjs <in.wasm> <out.wat>
//   (build.sh passes the pinned wabt.js it fetched; without WABT_JS the bank's node_modules/wabt is used)
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { meterText } from '../../lib/cpp/runner.mjs';

/**
 * The guest call depth that traps as "nesting too deep": 1,024, as for Tcl (engines/tcl/meter.mjs), whose frames are
 * of the same size. ngspice recurses only in its expression parsers and subcircuit expansion; ngspice's own limits
 * (subcircuit and .param nesting) stop a deck first at the depths a circuit reaches (e12-trial.md section 3). A
 * 3,000-deep `let` expression traps as `stack` here where native ngspice runs it: a sandbox difference.
 */
const NGSPICE_CALL_DEPTH = 1024;

const [input, output] = process.argv.slice(2);
if (!input || !output) {
  console.error('usage: node engines/ngspice/meter.mjs <in.wasm> <out.wat>');
  process.exit(2);
}
const wabt = await createRequire(import.meta.url)(process.env.WABT_JS ?? 'wabt')();
await writeFile(output, meterText(new Uint8Array(await readFile(input)), wabt, { callDepth: NGSPICE_CALL_DEPTH }));

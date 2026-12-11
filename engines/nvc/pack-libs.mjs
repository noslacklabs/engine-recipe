// Pack the compiled libraries into one file for the runtime. Usage: node pack-libs.mjs <libdir> <out.bin> --core|--fixed
// --core: everything but the VITAL, fixed point and floating point packages. --fixed: only the fixed and floating point
// packages, which nvc-engine.mjs loads for sources that name them. VITAL is not served (its files carry no licence line).
// Format: u32 LE header length, JSON [[path, size]], then the bytes.
import fs from 'node:fs'; import path from 'node:path';
const [libdir, out, flag] = process.argv.slice(2);
const FIXED = /^IEEE\.(FIXED|FLOAT)_/;
const keep = { '--core': (sub, f) => !/^IEEE\.(VITAL|FIXED|FLOAT)_/.test(f), '--fixed': (sub, f) => FIXED.test(f) }[flag];
if (!keep) throw new Error('usage: node pack-libs.mjs <libdir> <out.bin> --core|--fixed');
const index = [], parts = [];
for (const sub of ['std.08', 'ieee.08', 'nvc.08']) for (const f of fs.readdirSync(path.join(libdir, sub)).sort()) {
  if (!keep(sub, f)) continue;
  const data = fs.readFileSync(path.join(libdir, sub, f)); index.push([`${sub}/${f}`, data.length]); parts.push(data);
}
const head = Buffer.from(JSON.stringify(index)); const len = Buffer.alloc(4); len.writeUInt32LE(head.length);
fs.writeFileSync(out, Buffer.concat([len, head, ...parts]));
console.log(out, index.length, 'files', fs.statSync(out).size, 'B');

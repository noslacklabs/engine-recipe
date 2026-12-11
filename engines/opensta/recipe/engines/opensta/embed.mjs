#!/usr/bin/env node
// Embed Tcl's library/init.tcl in the driver as a C string (e13_init_tcl), so the engine needs no library folder.
// Usage: node engines/opensta/embed.mjs <tcl-source>/library/init.tcl <out.c>
import { readFile, writeFile } from 'node:fs/promises';

const [input, output] = process.argv.slice(2);
if (!input || !output) {
  console.error('usage: node engines/opensta/embed.mjs <init.tcl> <out.c>');
  process.exit(2);
}
const bytes = await readFile(input);
// Printable ASCII stays as it is, except " \ and ?, which are escaped; every other byte is a three-digit octal escape.
const escape = b => b >= 0x20 && b < 0x7f && b !== 0x22 && b !== 0x5c && b !== 0x3f ? String.fromCharCode(b)
  : '\\' + b.toString(8).padStart(3, '0');
const pieces = [];
for (let i = 0; i < bytes.length; i += 1000) pieces.push(`"${[...bytes.subarray(i, i + 1000)].map(escape).join('')}"`);
await writeFile(output, `/* Tcl 8.6.18 library/init.tcl, embedded */\nconst char e13_init_tcl[] =\n${pieces.join('\n')};\n`);

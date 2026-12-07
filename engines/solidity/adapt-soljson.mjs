// Makes the served soljson.mjs from soljson.js of the npm package solc@0.8.39, and checks both.
// Usage: node adapt-soljson.mjs <path to soljson.js> <output soljson.mjs>
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const INPUT_SHA256 = '90e9187293b8beac835a1e4809dd1d0b4d504965f3a6a84402d71ca7aed2b8c3';
const OUTPUT_SHA256 = 'cfd6d56a00829eb1e65d6e408c515e84982744f271ec86ae0e184a8ecc4c64ab';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const [input, output] = process.argv.slice(2);
if (!input || !output) {
  console.error('usage: node adapt-soljson.mjs <soljson.js> <soljson.mjs>');
  process.exit(2);
}

const source = readFileSync(input);
if (sha256(source) !== INPUT_SHA256) throw new Error(`${input} is not soljson.js of solc@0.8.39`);
const adapted = Buffer.from(`${source.toString('utf8')}\nexport default Module;\n`, 'utf8');
if (sha256(adapted) !== OUTPUT_SHA256) throw new Error('the adapted file does not match the served soljson.mjs');
writeFileSync(output, adapted);
console.log(`wrote ${output} (${OUTPUT_SHA256})`);

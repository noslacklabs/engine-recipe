import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
const file = n => new URL('../'+n,import.meta.url);
let src = await readFile(file('package/build/libv86.mjs'),'utf8');
if (createHash('sha256').update(src).digest('hex') !==
    '6027e988d9d891fadeb7799c2ad0b092c65f52dbd899e80e3a37afe068d7f2b7') throw Error('v86 pin');
function replace(needle, replacement) {
    if (src.split(needle).length !== 2) throw Error('unexpected pinned source: '+needle);
    src = src.replace(needle,replacement);
}
// A dedicated worker owns one VM. Charge the entire guest's retired x86
// instructions; idle progression happens only at a controlled tick boundary.
const clock = `
let e5ticks=0,e5raw=0,e5seed=0x71ad3f92,e5cpu=null,e5pending=[];
function e5time() {
    if(e5cpu) {
        const n=e5cpu.instruction_counter[0]>>>0;
        e5ticks+=(n-e5raw)>>>0;
        e5raw=n;
    }
    return e5ticks/25000;
}
function e5rand() {
    let x=e5seed;
    x^=x<<13; x^=x>>>17; x^=x<<5;
    return e5seed=x|0;
}
export function e5attach(cpu) { e5cpu=cpu; e5raw=cpu.instruction_counter[0]>>>0; }
export function e5state() { e5time(); return [e5ticks,e5raw,e5seed]; }
export function e5restore(state) {
    [e5ticks,e5raw,e5seed]=state;
    e5cpu.instruction_counter[0]=e5raw;
    e5pending=[];
}
export function e5step() {
    const wait=e5cpu.main_loop();
    const jobs=e5pending; e5pending=[];
    for(const fn of jobs)fn();
    if(e5cpu.in_hlt[0])e5ticks+=Math.round(25000*Math.max(0.1,Math.min(10,wait)));
}
`;
replace('element:"anyfunc",initial:1924','element:"anyfunc",initial:1924,maximum:1924');
src = clock + src.replaceAll('Date.now()', '(978307200000+Math.floor(e5time()))');
replace('a=new Date;const b=this.decode_time', 'a=new Date(978307200000+Math.floor(e5time()));const b=this.decode_time');
replace('Date.now;function Gc','Date.now;G.microtick=e5time;function Gc');
replace('get_rand_int:function(){return ca()}', 'get_rand_int:e5rand');
replace('WebAssembly.instantiate(f,{e:this.jit_imports}).then(g=>{this.wm.wasm_table.set(a+1024,g.instance.exports.f);',
    'const mod=new WebAssembly.Module(f);e5pending.push(()=>{const inst=new WebAssembly.Instance(mod,{e:this.jit_imports});this.wm.wasm_table.set(a+1024,inst.exports.f);');
await writeFile(file('b1-deterministic-v86.mjs'),src);

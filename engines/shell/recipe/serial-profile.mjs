import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
const path = name => new URL('../' + name, import.meta.url);
let src = await readFile(path('package/build/libv86.mjs'), 'utf8');
if (createHash('sha256').update(src).digest('hex') !==
    '6027e988d9d891fadeb7799c2ad0b092c65f52dbd899e80e3a37afe068d7f2b7')
    throw Error('unexpected v86 build');
// Serial-only private build for timing. Retain the chipset, PIT, UART and
// supervisor mailbox. The pinned JS has no public option for removing VGA.
for (const expr of [
    'this.devices.vga=new Y(this,b,a.screen,a.vga_memory_size||8388608),',
    'this.devices.vmware=new Qc(this,b),',
    'this.devices.parallel0=new Ic(this,888,7,0,b),',
    'this.devices.sb16=new D(this,b)'
]) {
    if (src.split(expr).length !== 2) throw Error('device constructor changed');
    // x86 routes the legacy video aperture through MMIO even without a card.
    // Match unmapped bus reads/writes without allocating a framebuffer.
    const replacement = expr.startsWith('this.devices.vga=') ?
        'this.io.mmap_register(655360,131072,()=>255,()=>{},()=>-1,()=>{}),' :
        expr.endsWith(',') ? '' : 'void 0';
    src = src.replace(expr, replacement);
}
await writeFile(path('b1-serial-v86.mjs'), src);

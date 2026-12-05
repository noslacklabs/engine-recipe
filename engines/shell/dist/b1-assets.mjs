export const pins = Object.freeze({
    'b1-v86.wasm':[2000354,'5727df73d145bf587d58772b55077b7cf81e50544aba25c0b094e86af758a2af'],
    'seabios.bin':[131072,'73e3f359102e3a9982c35fce98eb7cd08f18303ac7f1ba6ebfbe6cdc1c244d98'],
    'vgabios.bin':[36352,'a4bc0d80cc3ca028c73dafa8fee396b8d054ce87ebd8abfbd31b06b437607880'],
    'b1-bzImage':[1552896,'8c3831c9282a7770cc6b4fd7c16d7762f8f2c01aac2fb16b15c92a997df9c455'],
    'b1-initrd.gz':[8359518,'04eb85abecc300975bffc26b2da4d085c59ac9156c04b05b6acfcfc406663ecb'],
});
const node=typeof process!=='undefined' && !!process.versions?.node;
export async function readAsset(name) {
    const pin=Object.hasOwn(pins,name) && pins[name];
    if(!pin) throw Error('unexpected boot asset');
    const url=new URL(name,import.meta.url), data=new Uint8Array(pin[0]);
    let pos=0;
    if(node) {
        const fd=await (await import('node:fs/promises')).open(url,'r');
        try {
            if((await fd.stat()).size!==data.length) throw Error('boot asset size '+name);
            while(pos<data.length) {
                const {bytesRead}=await fd.read(data,pos,data.length-pos,pos);
                if(!bytesRead) throw Error('short boot asset');
                pos+=bytesRead;
            }
        } finally {await fd.close();}
    } else {
        const res=await fetch(url,{redirect:'error',credentials:'omit'});
        if(!res.ok) throw Error('boot asset '+res.status);
        const reader=res.body.getReader();
        try {
            for(;;) {
                const {done,value}=await reader.read();
                if(done) break;
                if(value.length>data.length-pos) {await reader.cancel(); throw Error('long boot asset '+name);}
                data.set(value,pos); pos+=value.length;
            }
        } finally {reader.releaseLock();}
    }
    if(pos!==data.length) throw Error('short boot asset '+name);
    const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',data));
    if(Array.from(digest,b=>b.toString(16).padStart(2,'0')).join('')!==pin[1])
        throw Error('failed boot verification '+name);
    return data.buffer;
}

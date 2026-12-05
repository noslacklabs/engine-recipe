import { V86, e5attach, e5step, e5restore, e5state } from './b1-deterministic-v86.mjs';
import { restorePages } from './recipe/restore-pages.mjs';
import {responseBytes,headerBytes,frameLength,pathFrame,runFrame,validateCase,result,guestError} from './b1-wire.mjs';
const enc = new TextEncoder(), dec = new TextDecoder();
function words(...values) {
    const buf = new Uint8Array(values.length*4), view = new DataView(buf.buffer);
    values.forEach((v,i) => view.setUint32(i*4,v,true));
    return buf;
}
function join(...parts) {
    const buf = new Uint8Array(parts.reduce((n,p)=>n+p.length,0));
    let pos=0;
    for (const part of parts) { buf.set(part,pos); pos+=part.length; }
    return buf;
}
export async function machine(read) {
    const [wasm,bios,vga,kernel,initrd] = await Promise.all(
        ['b1-v86.wasm','seabios.bin','vgabios.bin','b1-bzImage','b1-initrd.gz'].map(read));
    const module = await WebAssembly.compile(wasm);
    const vm = new V86({
        wasm_fn:async imports => (await WebAssembly.instantiate(module,imports)).exports,
        memory_size:126<<20, vga_memory_size:2<<20,
        bios:{buffer:bios}, vga_bios:{buffer:vga}, bzimage:{buffer:kernel}, initrd:{buffer:initrd},
        cmdline:'console=ttyS0 quiet loglevel=1 rdinit=/e5-sandbox-init random.trust_cpu=on',
        net_device:{type:'none'}, disable_mouse:true, disable_speaker:true,
        disable_keyboard:true, disable_jit:false, autostart:false
    });
    const received = new Uint8Array(responseBytes);
    // dirty: a request did not finish cleanly (an error response or a throw), so the guest's state is unknown until the
    // next restore. Only a request that restores first may follow.
    let available=0, kernelLimit, dirty=false;
    const denials = [null,'file bytes','volume bytes','file count','process count','memory'];
    vm.add_listener('serial0-output-byte',b=>{
        if (available>=received.length) throw Error('response exceeds cap');
        received[available++]=b;
    });
    const peek = () => dec.decode(received.subarray(0,available));
    const line = () => available>0 && received[available-1]===10;
    // A text reply that is not the expected one: the guest's "B1:error <message>" line, or something else.
    function textError(what) {
        const text=peek();
        return text.startsWith('B1:error ') ? guestError('request', text.slice(9).trimEnd()) : Error(what+' '+text);
    }
    const clock = () => performance.now();
    // This function runs only inside a disposable worker. The UI/CLI parent
    // can cancel even if the host blocks inside a WASM call.
    // A kernel denial stops a fixture import at once. A case keeps running to its response, so the
    // first excess still decides the verdict and the result carries the volume usage it reached.
    function pump(until, quota=150000000, ms=6000, stopOnLimit=true) {
        const deadline=clock()+ms;
        let used=0, count=vm.get_instruction_counter();
        while (!until()) {
            if (clock()>=deadline) throw Error('worker wall limit');
            e5step();
            if(kernelLimit && stopOnLimit) throw Error(kernelLimit+' limit');
            const next=vm.get_instruction_counter();
            used+=(next-count)>>>0;
            count=next;
            if (used>quota) throw Error('instruction limit');
        }
        return used;
    }
    async function snapshot() {
        const bytes=await vm.save_state();
        const cpu=vm.v86.cpu, heap=new Uint8Array(cpu.wasm_memory.buffer);
        const first=cpu.mem8.byteOffset, last=first+cpu.mem8.length;
        const table=cpu.wm.wasm_table;
        if(bytes.byteLength>64<<20 || heap.length>192<<20 || table.length!==1924)
            throw Error('snapshot bound');
        return {bytes,clock:e5state(),logicalPages:cpu.wm.exports.e5_logical_pages.value, first,last, prefix:heap.slice(0,first),suffix:heap.slice(last),
            functions:Array.from({length:table.length},(_,i)=>table.get(i))};
    }
    async function restore(base) {
        available=0; kernelLimit=undefined; dirty=false;
        e5restore(base.clock);
        await vm.restore_state(base.bytes);
        // Architectural restore resets v86's JIT. Its current translation and
        // profiling state affects instruction accounting; restore the matching
        // private CPU heap and generated-function table as one in-memory unit.
        const cpu=vm.v86.cpu, heap=new Uint8Array(cpu.wasm_memory.buffer), table=cpu.wm.wasm_table;
        cpu.wm.exports.e5_logical_pages.value=base.logicalPages;
        heap.set(base.prefix,0);
        heap.set(base.suffix,base.last);
        heap.fill(0,base.last+base.suffix.length);
        for(let i=0;i<table.length;i++) table.set(i,base.functions[i]??null);
        e5restore(base.clock);
    }
    try {
        await new Promise(r=>vm.add_listener('emulator-ready',r));
        const cpu=vm.v86.cpu;
        if (cpu.devices.virtio_9p || cpu.devices.net || cpu.devices.virtio_net) throw Error('device profile');
        cpu.unpack_memory=restorePages;
        cpu.io.register_write(0xea20,vm,code=>{
            if (!denials[code]) throw Error('unknown guest limit');
            kernelLimit ??= denials[code];
        });
        e5attach(cpu);
        pump(()=>available>=9 && peek().endsWith('B1:ready\n'),1500000000,30000);
        available=0;
        const clean=await snapshot();
        return {
            clean,
            stats() {
                return {heap:cpu.wasm_memory.buffer.byteLength,logicalPages:cpu.wm.exports.e5_logical_pages.value,table:cpu.wm.wasm_table.length,
                    response:received.length,snapshot:clean.bytes.byteLength,privateHeap:clean.prefix.length+clean.suffix.length};
            },
            // Trusted diagnostic. Dirty newly grown real linear memory, then verify
            // the next restore clears the extension before executing guest code.
            async exerciseGrowth(base) {
                const memory=cpu.wasm_memory, before=memory.buffer.byteLength;
                memory.grow(8);
                new Uint8Array(memory.buffer,before).fill(0xa5);
                let capped=false;
                try { memory.grow(3073-memory.buffer.byteLength/65536); }
                catch(e) { if(!(e instanceof RangeError)) throw e; capped=true; }
                if(!capped) throw Error('missing linear memory cap');
                await restore(base);
                if(new Uint8Array(memory.buffer,before).some(b=>b!==0)) throw Error('stale grown heap');
                return {before,after:memory.buffer.byteLength,capped};
            },
            // The baseline for one fixture: the clean guest, the fixture's entries, then the author's
            // setup script (for example a Git history), run once as the learner before the snapshot.
            async prepare(data,setup) {
                if (data.length>1048580) throw Error('fixture size');
                await restore(clean);
                dirty=true;
                if (data.length) {
                    vm.serial_send_bytes(0,join(enc.encode('F'),words(data.length)));
                    for (let off=0;off<data.length;off+=256) {
                        pump(()=>available>0);
                        if (available!==1 || received[0]!==43) { pump(line); throw textError('fixture acknowledgement'); }
                        available=0;
                        vm.serial_send_bytes(0,data.subarray(off,off+256));
                    }
                    pump(line);
                    if (peek()!=='B1:hydrated\n') throw textError('hydration');
                    available=0;
                }
                dirty=false;
                if (setup) {
                    const r=await this.run(null,setup,0,150000000,30000,[],{});
                    // A failed setup leaves the guest on no snapshot: refuse a run without a restore (t40 G1).
                    if (r.limit || r.termination.kind!=='exit' || r.termination.code!==0) {
                        dirty=true;
                        throw Error('fixture setup failed: '+(r.limit ? r.limit+' limit' : dec.decode(r.stderr).slice(0,500) || JSON.stringify(r.termination)));
                    }
                    available=0;
                }
                return snapshot();
            },
            // base null runs on the guest as the previous request left it (setup, inspection).
            async run(base,script,id,quota,wall,paths=[],run) {
                // Every check on the request comes before the guest is touched: a malformed one leaves it as it was.
                validateCase(script,id,paths);
                const body=enc.encode(script);
                const request=join(words(0,id,1,body.length),body,...pathFrame(paths),...runFrame(run));
                if (base) await restore(base);
                else if (dirty) throw Error('the guest needs a restore after a failed request');
                else { available=0; kernelLimit=undefined; }
                dirty=true;
                const view=new DataView(received.buffer);
                const complete=()=>available>=headerBytes && available>=frameLength(view,id);
                if (request.length<=3040) vm.serial_send_bytes(0,join(enc.encode('O'),words(request.length),request));
                else {
                    vm.serial_send_bytes(0,join(enc.encode('Q'),words(request.length)));
                    for(let off=0;off<request.length;off+=256) {
                        pump(()=>available>0);
                        if(available!==1 || received[0]!==43) {
                            // Only an error response can come instead of the acknowledgement.
                            pump(complete);
                            result(received.subarray(0,available),id,paths,0);
                            throw Error('case acknowledgement');
                        }
                        available=0;
                        vm.serial_send_bytes(0,request.subarray(off,off+256));
                    }
                }
                let used;
                try {
                    used=pump(()=>{
                        if(available<headerBytes) return false;
                        const length=frameLength(view,id);
                        if(available>length) throw Error('trailing response');
                        return available===length;
                    },quota,wall,false);
                } catch(e) { throw kernelLimit ? Error(kernelLimit+' limit') : e; }
                const r=result(received.subarray(0,available),id,paths,used);
                r.limit=kernelLimit ?? null;
                dirty=false;
                return r;
            },
            destroy:()=>vm.destroy()
        };
    } catch(e) { await vm.destroy(); throw e; }
}

const fromBase64 = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));
/**
 * One grading session on a machine, shared by the Node gate and the browser worker. A request is
 * { script, caseId, run, paths, fixture (base64 frame or ''), setup (script or ''), inspect ([scripts]) }.
 * The baseline for a fixture and setup is built once and reused; every case restores it first. Inspection
 * scripts run, in order, on the guest the case left, after every learner process has died; they are
 * skipped after a limit. Returns the case result with `inspections`.
 */
export function session(vm, {quota=150000000, wall=30000}={}) {
    let key='["",""]', baseline=vm.clean;
    return async function grade({script, caseId, run, paths=[], fixture='', setup='', inspect=[]}) {
        const next=JSON.stringify([fixture, setup]);
        if (next!==key) {
            baseline=(fixture || setup) ? await vm.prepare(fixture ? fromBase64(fixture) : new Uint8Array(), setup) : vm.clean;
            key=next;
        }
        const result=await vm.run(baseline, script, caseId, quota, wall, paths, run);
        result.inspections=[];
        // An inspection that reaches a limit ends the inspections: the case is graded on that limit.
        if (!result.limit) for (const check of inspect) {
            const seen=await vm.run(null, check, caseId, quota, wall, [], {});
            result.inspections.push(seen);
            if (seen.limit) break;
        }
        return result;
    };
}

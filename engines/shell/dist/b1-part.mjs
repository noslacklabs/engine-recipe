import {validateCase,runFrame} from './b1-wire.mjs';
const node=typeof process!=='undefined' && !!process.versions?.node;
const WorkerClass=node?(await import('node:worker_threads')).Worker:Worker;
export function part(fixture) {
    if (fixture && (!(fixture instanceof Uint8Array)||fixture.length>1048580)) throw Error('fixture size');
    if (fixture) fixture = new Uint8Array(fixture);
    let worker, pending, retiring, generation=0, busy=false;
    function discard(error) {
        const old=worker; worker=undefined;
        pending?.reject(error);
        pending=undefined;
        if(old) retiring=old.terminate();
        generation++;
    }
    function exchange(msg,ms) {
        return new Promise((resolve,reject)=>{
            const timer=setTimeout(()=>discard(Error('parent wall limit')),ms);
            pending={
                resolve(v){clearTimeout(timer);pending=undefined;resolve(v);},
                reject(e){clearTimeout(timer);pending=undefined;reject(e);}
            };
            worker.postMessage(msg);
        });
    }
    async function boot() {
        const token=generation;
        if(retiring) await retiring;
        if(token!==generation) throw Error('part stopped');
        const current=new WorkerClass(new URL('./b1-case-worker.mjs',import.meta.url),{type:'module'});
        worker=current;
        function message(data) {
            if(current!==worker) return;
            if(data.error) discard(Error(data.error));
            else pending?.resolve(data);
        }
        function failed(error) { if(current===worker) discard(error); }
        if(node) {
            current.on('message',message);
            current.on('error',failed);
            current.on('exit',code=>failed(Error('worker exit '+code)));
        } else {
            current.onmessage=e=>message(e.data);
            current.onerror=e=>failed(Error(e.message));
        }
        await exchange({type:'init',fixture},35000);
    }
    return {
        async start() {
            if(busy) throw Error('part is busy');
            busy=true;
            try {if(!worker) await boot();} finally {busy=false;}
        },
        async run(script,id=0,{quota=150000000,wall=30000,paths=[],run}={}) {
            if(busy) throw Error('part is busy');
            validateCase(script,id,paths);
            runFrame(run); // a malformed run is refused here, before the worker sees it, and keeps the worker
            paths = [...paths];
            if(!Number.isInteger(quota)||quota<1||quota>150000000||
                !Number.isInteger(wall)||wall<1||wall>30000) throw Error('case arguments');
            busy=true;
            try {
                if(!worker) await boot();
                return (await exchange({type:'run',script,id,quota,wall,paths,run},wall+5000)).result;
            } finally {busy=false;}
        },
        async diagnostic(type) {
            if (busy || !worker || !['stats','growth'].includes(type)) throw Error('diagnostic state');
            busy=true;
            try {return await exchange({type},6000);} finally {busy=false;}
        },
        stop(){discard(Error('part stopped'));}
    };
}

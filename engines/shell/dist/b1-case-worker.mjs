import { machine } from './b1-machine.mjs';
import {readAsset} from './b1-assets.mjs';
const node=typeof process!=='undefined' && !!process.versions?.node;
const port=node?(await import('node:worker_threads')).parentPort:self;
let vm,baseline;
async function handle(msg) {
    try {
        if(msg.type==='init') {
            vm=await machine(readAsset);
            baseline=msg.fixture ? await vm.prepare(msg.fixture):vm.clean;
            port.postMessage({ready:true});
        } else if(msg.type==='stats') {
            port.postMessage({...vm.stats(),host:node?process.memoryUsage():null});
        } else if(msg.type==='growth') {
            port.postMessage(await vm.exerciseGrowth(baseline));
        } else {
            const result=await vm.run(baseline,msg.script,msg.id,msg.quota,msg.wall,msg.paths,msg.run);
            port.postMessage({result});
        }
    } catch(e) {
        port.postMessage({error:e.message});
    }
}
if(node) port.on('message',handle); else port.onmessage=e=>handle(e.data);

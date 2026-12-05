// Private v86 0.5.476. The guest CPU's Rust allocator lives in snapshot memory.
 // WASM physical memory cannot shrink. Give its one memory.grow instruction a
 // restorable logical break so the allocator reuses pages left by earlier cases.
import {readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
const file=n=>new URL('../'+n,import.meta.url);
const bytes=await readFile(file('package/build/v86.wasm'));
if (createHash('sha256').update(bytes).digest('hex')!=='ae9cf3f3ce504790b51d784ead8317ce5039b4fd59d6d5e89106ba25e549294a')
    throw Error('WASM input pin');
function uleb(n) {
    const result=[];
    do {const low=n%128; n=Math.floor(n/128); result.push(low+(n?128:0));} while(n);
    return result;
}
function readUint(buf,cursor) {
    let n=0,mul=1,byte;
    do {byte=buf[cursor.pos++]; n+=(byte&127)*mul; mul*=128;} while(byte&128);
    return n;
}
const cat=(...parts)=>Buffer.concat(parts.map(x=>Buffer.from(x)));
const sized=b=>cat(uleb(b.length),b);
function append(section,item) {
    const cur={pos:0}, count=readUint(section,cur);
    return cat(uleb(count+1),section.subarray(cur.pos),item);
}
const sections=[], byId=new Map(), cur={pos:8};
while(cur.pos<bytes.length) {
    const id=bytes[cur.pos++],length=readUint(bytes,cur);
    const sec={id,start:cur.pos,data:bytes.subarray(cur.pos,cur.pos+length)};
    sections.push(sec);byId.set(id,sec);cur.pos+=length;
}
const count=id=>readUint(byId.get(id).data,{pos:0});
const imports=WebAssembly.Module.imports(await WebAssembly.compile(bytes));
const growIndex=count(3)+imports.filter(x=>x.kind==='function').length;
const pagesIndex=count(6)+imports.filter(x=>x.kind==='global').length;
const typeIndex=count(1);
function extend(id,entry) {const sec=byId.get(id);sec.data=append(sec.data,entry);}
extend(1,[0x60,1,0x7f,1,0x7f]); // (i32) -> i32
extend(3,uleb(typeIndex));
const mem=byId.get(5);
if(!mem.data.equals(Buffer.from([1,0,0x92,1]))) throw Error('unexpected memory declaration');
mem.data=Buffer.from([1,1,...uleb(146),...uleb(3072)]);
extend(6,[0x7f,1,0x41,...uleb(146),0x0b]);
extend(7,cat(sized(Buffer.from('e5_logical_pages')),[3],uleb(pagesIndex)));
const code=byId.get(10), cursor={pos:0}, bodies=[];
const total=readUint(code.data,cursor);
// Node Inspector disassembly of the SHA-pinned module finds one memory.grow and
// zero memory.size instructions. Check the original opcode at its exact offset.
const target=753975-code.start;
let patched=false;
for(let i=0;i<total;i++) {
    const size=readUint(code.data,cursor), end=cursor.pos+size;
    let body=code.data.subarray(cursor.pos,end);
    if(cursor.pos<=target && target<end) {
        const at=target-cursor.pos;
        if(body[at]!==0x40 || body[at+1]!==0) throw Error('memory.grow location');
        body=cat(body.subarray(0,at),[0x10,...uleb(growIndex)],body.subarray(at+2));
        patched=true;
    }
    bodies.push(sized(body));cursor.pos=end;
}
if(!patched || cursor.pos!==code.data.length) throw Error('WASM code section');
const getPages=[0x23,...uleb(pagesIndex)], setPages=[0x24,...uleb(pagesIndex)];
const get=i=>[0x20,i], set=i=>[0x21,i], tee=i=>[0x22,i];
const reject=[0x04,0x40,0x41,0x7f,0x0f,0x0b]; // if { return -1 }
const grow=cat(
    [1,2,0x7f], // locals 1: old page count, 2: new page count
    getPages,set(1),get(0),[0x41,...uleb(3072)],get(1),[0x6b,0x4b],reject,
    get(0),get(1),[0x6a],tee(2),[0x3f,0,0x4b,0x04,0x40], // new > physical?
    get(2),[0x3f,0,0x6b,0x40,0,0x41,0x7f,0x46],reject,[0x0b],
    get(2),setPages,get(1),[0x0b]);
code.data=cat(uleb(total+1),...bodies,sized(grow));
const output=cat(bytes.subarray(0,8),...sections.map(s=>cat([s.id],sized(s.data))));
await WebAssembly.compile(output);
await writeFile(file('b1-v86.wasm'),output);

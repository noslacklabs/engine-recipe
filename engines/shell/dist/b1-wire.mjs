export const maxPaths = 16, maxPathBytes = 240, maxObservationBytes = 256 << 10;
export const headerBytes = 36, recordBytes = 20, streamBytes = 64 << 10;
export const responseBytes = headerBytes + 2*streamBytes + maxObservationBytes + maxPaths*recordBytes;
const enc = new TextEncoder();
export function word(value) {
    const bytes = new Uint8Array(4);
    new DataView(bytes.buffer).setUint32(0,value,true);
    return bytes;
}
export function validateCase(script,id,paths) {
    if (typeof script !== 'string' || script.includes('\0') || script.length > 3000 || enc.encode(script).length > 3000 ||
        !Number.isInteger(id) || id < 0 || id > 0xffffffff) throw Error('invalid script or case ID');
    if (!Array.isArray(paths) || paths.length > maxPaths) throw Error('observation count');
    for (const path of paths) {
        if (typeof path !== 'string' || path.length > maxPathBytes || enc.encode(path).length > maxPathBytes ||
            path.includes('\0') || path.split('/').some(p=>!p || p==='.' || p==='..'))
            throw Error('observation path');
    }
}
export function pathFrame(paths) {
    const pieces = [word(paths.length)];
    for (const path of paths) {
        const bytes = enc.encode(path);
        pieces.push(word(bytes.length),bytes);
    }
    return pieces;
}
const runKeys = ['args','stdin','env','cwd','umask'];
/** A guest request or setup error (error_kind 2 or 3 in the result header): never a learner termination. */
export function guestError(kind, text) {
    const error = Error(`guest ${kind} error: ${text}`);
    error.guest = kind;
    return error;
}
export function runFrame(run={}) {
    if (run===null || typeof run!=='object' || Array.isArray(run) || Object.keys(run).some(k=>!runKeys.includes(k)))
        throw Error('invalid run');
    const {args=[], stdin=new Uint8Array(), env={}, cwd='.', umask=0o022} = run;
    if (!Array.isArray(args) || args.length>32 || !(stdin instanceof Uint8Array) || stdin.length>65536 ||
        !Number.isInteger(umask) || umask<0 || umask>0o777 ||
        !env || typeof env!=='object' || Array.isArray(env)) throw Error('invalid run');
    if (cwd!=='.') validateCase('',0,[cwd]);
    const entries=Object.entries(env);
    if (entries.length>16) throw Error('environment count');
    const pieces=[];
    function string(value) {
        if(typeof value!=='string' || value.includes('\0') || enc.encode(value).length>1024)
            throw Error('invalid run string');
        const data=enc.encode(value);
        pieces.push(word(data.length),data);
    }
    pieces.push(word(args.length));
    for(const arg of args) string(arg);
    pieces.push(word(entries.length));
    for(const [key,value] of entries) {
        if (!/^(DEPLOY_ENV|CASE_[A-Z0-9_]+)$/.test(key) || typeof value!=='string') throw Error('environment name or value');
        string(key+'='+value);
    }
    string(cwd);
    pieces.push(word(umask),word(stdin.length),stdin);
    return pieces;
}
export function frameLength(view,id) {
    const u = i=>view.getUint32(i,true);
    // An error response: kind 2 (request) or 3 (setup), the message as stdout, every other word zero. The case ID is
    // there once the guest read it; a request error can come before that (0xffffffff).
    if (u(0)===2 || u(0)===3) {
        if (u(4) || u(8)>1024 || u(12) || (u(16)!==id && !(u(0)===2 && u(16)===0xffffffff)) || u(20) || u(24) || u(28) || u(32))
            throw Error('invalid error header');
        return headerBytes + u(8);
    }
    if (u(0)>1 || u(4)>255 || u(8)>streamBytes || u(12)>streamBytes || u(16)!==id ||
        u(20)>maxObservationBytes+maxPaths*recordBytes || u(24)>2 ||
        (u(24) && (u(4)<=128 || u(4)>192)) || u(28)>(64<<20) || u(32)>(1<<20)) throw Error('invalid result header');
    return headerBytes + u(8) + u(12) + u(20);
}
export function result(bytes,id,paths,used) {
    const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    if (frameLength(view,id)!==bytes.length) throw Error('invalid result size');
    const get = i=>view.getUint32(i,true);
    if (get(0)===2 || get(0)===3)
        throw guestError(get(0)===2 ? 'request' : 'setup', new TextDecoder().decode(bytes.subarray(headerBytes)));
    if (get(0)) throw Error('output bytes limit');
    let pos = headerBytes;
    function take(n) {
        if (pos+n>bytes.length) throw Error('short result');
        const data = bytes.slice(pos,pos+n); pos += n;
        return data;
    }
    const stdout = take(get(8)), stderr = take(get(12)), observations = [];
    const kinds = ['absent','file','directory','symlink','other','blocked','oversize'];
    for (const path of paths) {
        if (pos + recordBytes > bytes.length) throw Error('short observation');
        const kind=kinds[get(pos)], mode=get(pos+4), uid=get(pos+8), gid=get(pos+12), length=get(pos+16);
        if (!kind || length>maxObservationBytes || (length && kind!=='file' && kind!=='symlink'))
            throw Error('observation metadata');
        pos+=recordBytes;
        observations.push({path,kind,mode,uid,gid,data:take(length)});
    }
    if (pos!==bytes.length) throw Error('trailing result');
    const termination = get(24)
        ? {kind:'signal',signal:get(4)-128,core_dumped:get(24)===2}
        : {kind:'exit',code:get(4)};
    // volume: what the case left on its writable volume (work and tmp), in bytes and inodes.
    return {id,limit:null,rc:get(4),termination,stdout,stderr,observations,used,volume:{bytes:get(28),files:get(32)}};
}

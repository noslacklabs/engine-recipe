// Pure-JS JVM bytecode parser, label-resolving assembler, and deterministic OpenJDK 21
// parity patches for E3 Java's TeaVM 0.14.1 runtime class library (`runtime-classlib-e3.bin`).
// All transformations are 100% deterministic and require only Node (no JDK at build/check time).

export function parseClassFile(buf) {
  let p = 0;
  if (buf.readUInt32BE(p) !== 0xcafebabe) throw new Error('Invalid JVM classfile magic');
  p += 4;
  const minor = buf.readUInt16BE(p); p += 2;
  const major = buf.readUInt16BE(p); p += 2;
  const cpCount = buf.readUInt16BE(p); p += 2;
  const cp = [null];
  for (let i = 1; i < cpCount; i++) {
    const start = p;
    const tag = buf[p++];
    if (tag === 1) {
      const len = buf.readUInt16BE(p); p += 2;
      const val = buf.subarray(p, p + len).toString('utf8'); p += len;
      cp.push({ tag, val, raw: Buffer.from(buf.subarray(start, p)) });
    } else if (tag === 3 || tag === 4) {
      p += 4; cp.push({ tag, raw: Buffer.from(buf.subarray(start, p)) });
    } else if (tag === 5 || tag === 6) {
      p += 8; cp.push({ tag, raw: Buffer.from(buf.subarray(start, p)) }); cp.push(null); i++;
    } else if (tag === 7 || tag === 8 || tag === 16 || tag === 19 || tag === 20) {
      p += 2; cp.push({ tag, raw: Buffer.from(buf.subarray(start, p)) });
    } else if (tag === 9 || tag === 10 || tag === 11 || tag === 12 || tag === 17 || tag === 18) {
      p += 4; cp.push({ tag, raw: Buffer.from(buf.subarray(start, p)) });
    } else if (tag === 15) {
      p += 3; cp.push({ tag, raw: Buffer.from(buf.subarray(start, p)) });
    } else {
      throw new Error(`Unknown JVM constant pool tag ${tag}`);
    }
  }
  const accessFlags = buf.readUInt16BE(p); p += 2;
  const thisClass = buf.readUInt16BE(p); p += 2;
  const superClass = buf.readUInt16BE(p); p += 2;
  const ifaceCount = buf.readUInt16BE(p); p += 2;
  const interfaces = Buffer.from(buf.subarray(p, p + ifaceCount * 2)); p += ifaceCount * 2;

  const readMembers = () => {
    const cnt = buf.readUInt16BE(p); p += 2;
    const list = [];
    for (let i = 0; i < cnt; i++) {
      const access = buf.readUInt16BE(p);
      const nameIdx = buf.readUInt16BE(p + 2);
      const descIdx = buf.readUInt16BE(p + 4);
      p += 6;
      const ac = buf.readUInt16BE(p); p += 2;
      const attrs = [];
      for (let j = 0; j < ac; j++) {
        const attrNameIdx = buf.readUInt16BE(p); p += 2;
        const al = buf.readUInt32BE(p); p += 4;
        const data = Buffer.from(buf.subarray(p, p + al)); p += al;
        attrs.push({ nameIdx: attrNameIdx, data });
      }
      list.push({ access, nameIdx, descIdx, attrs });
    }
    return list;
  };

  const fields = readMembers();
  const methods = readMembers();
  const rest = Buffer.from(buf.subarray(p));

  const addUtf8 = s => {
    const existing = cp.findIndex(e => e && e.tag === 1 && e.val === s);
    if (existing > 0) return existing;
    const sb = Buffer.from(s, 'utf8');
    const raw = Buffer.allocUnsafe(3 + sb.length);
    raw[0] = 1; raw.writeUInt16BE(sb.length, 1); sb.copy(raw, 3);
    cp.push({ tag: 1, val: s, raw });
    return cp.length - 1;
  };
  const addClass = name => {
    const nameIdx = addUtf8(name);
    const existing = cp.findIndex(e => e && e.tag === 7 && e.raw.readUInt16BE(1) === nameIdx);
    if (existing > 0) return existing;
    const raw = Buffer.allocUnsafe(3);
    raw[0] = 7; raw.writeUInt16BE(nameIdx, 1);
    cp.push({ tag: 7, raw });
    return cp.length - 1;
  };
  const addString = s => {
    const utfIdx = addUtf8(s);
    const existing = cp.findIndex(e => e && e.tag === 8 && e.raw.readUInt16BE(1) === utfIdx);
    if (existing > 0) return existing;
    const raw = Buffer.allocUnsafe(3);
    raw[0] = 8; raw.writeUInt16BE(utfIdx, 1);
    cp.push({ tag: 8, raw });
    return cp.length - 1;
  };
  const addInt = v => {
    const raw = Buffer.allocUnsafe(5);
    raw[0] = 3; raw.writeInt32BE(v | 0, 1);
    const existing = cp.findIndex(e => e && e.tag === 3 && e.raw.equals(raw));
    if (existing > 0) return existing;
    cp.push({ tag: 3, raw });
    return cp.length - 1;
  };
  const addFloat = v => {
    const raw = Buffer.allocUnsafe(5);
    raw[0] = 4; raw.writeFloatBE(v, 1);
    const existing = cp.findIndex(e => e && e.tag === 4 && e.raw.equals(raw));
    if (existing > 0) return existing;
    cp.push({ tag: 4, raw });
    return cp.length - 1;
  };
  const addLong = v => {
    const raw = Buffer.allocUnsafe(9);
    raw[0] = 5; raw.writeBigInt64BE(BigInt(v), 1);
    const existing = cp.findIndex(e => e && e.tag === 5 && e.raw.equals(raw));
    if (existing > 0) return existing;
    cp.push({ tag: 5, raw });
    cp.push(null);
    return cp.length - 2;
  };
  const addDouble = v => {
    const raw = Buffer.allocUnsafe(9);
    raw[0] = 6; raw.writeDoubleBE(v, 1);
    const existing = cp.findIndex(e => e && e.tag === 6 && e.raw.equals(raw));
    if (existing > 0) return existing;
    cp.push({ tag: 6, raw });
    cp.push(null);
    return cp.length - 2;
  };
  const addNameAndType = (nameIdx, descIdx) => {
    const existing = cp.findIndex(e => e && e.tag === 12 && e.raw.readUInt16BE(1) === nameIdx && e.raw.readUInt16BE(3) === descIdx);
    if (existing > 0) return existing;
    const raw = Buffer.allocUnsafe(5);
    raw[0] = 12; raw.writeUInt16BE(nameIdx, 1); raw.writeUInt16BE(descIdx, 3);
    cp.push({ tag: 12, raw });
    return cp.length - 1;
  };
  const addTaggedPair = (tag, a, b) => {
    const existing = cp.findIndex(e => e && e.tag === tag && e.raw.readUInt16BE(1) === a && e.raw.readUInt16BE(3) === b);
    if (existing > 0) return existing;
    const raw = Buffer.allocUnsafe(5);
    raw[0] = tag; raw.writeUInt16BE(a, 1); raw.writeUInt16BE(b, 3);
    cp.push({ tag, raw });
    return cp.length - 1;
  };
  const addFieldRef = (classIdx, natIdx) => addTaggedPair(9, classIdx, natIdx);
  const addMethodRef = (classIdx, natIdx) => addTaggedPair(10, classIdx, natIdx);
  const addInterfaceMethodRef = (classIdx, natIdx) => addTaggedPair(11, classIdx, natIdx);
  const memberRef = (tag, owner, name, desc) => {
    const cls = addClass(owner);
    const nat = addNameAndType(addUtf8(name), addUtf8(desc));
    return addTaggedPair(tag, cls, nat);
  };
  const findMemberRef = (tag, owner, name, desc) => {
    for (let i = 1; i < cp.length; i++) {
      const e = cp[i];
      if (!e || e.tag !== tag) continue;
      const c = cp[e.raw.readUInt16BE(1)];
      const nt = cp[e.raw.readUInt16BE(3)];
      if (
        c?.tag === 7 && cp[c.raw.readUInt16BE(1)]?.val === owner &&
        nt?.tag === 12 && cp[nt.raw.readUInt16BE(1)]?.val === name && cp[nt.raw.readUInt16BE(3)]?.val === desc
      ) return i;
    }
    return -1;
  };
  const findMethod = (name, desc) => methods.find(m => cp[m.nameIdx]?.val === name && cp[m.descIdx]?.val === desc);
  const putMethod = (access, name, desc, maxStack, maxLocals, codeBytes, exTable = []) => {
    const codeName = addUtf8('Code');
    const existing = findMethod(name, desc);
    const attr = makeCodeAttr(codeName, maxStack, maxLocals, codeBytes, exTable);
    if (existing) {
      existing.access = access;
      existing.attrs = [...existing.attrs.filter(a => cp[a.nameIdx]?.val !== 'Code'), attr];
      return existing;
    }
    const m = { access, nameIdx: addUtf8(name), descIdx: addUtf8(desc), attrs: [attr] };
    methods.push(m);
    return m;
  };
  const serialize = () => {
    const parts = [];
    const hdr = Buffer.allocUnsafe(10);
    hdr.writeUInt32BE(0xcafebabe, 0);
    hdr.writeUInt16BE(minor, 4);
    hdr.writeUInt16BE(major, 6);
    hdr.writeUInt16BE(cp.length, 8);
    parts.push(hdr);
    for (let i = 1; i < cp.length; i++) if (cp[i]) parts.push(cp[i].raw);
    const mid = Buffer.allocUnsafe(8);
    mid.writeUInt16BE(accessFlags, 0);
    mid.writeUInt16BE(thisClass, 2);
    mid.writeUInt16BE(superClass, 4);
    mid.writeUInt16BE(ifaceCount, 6);
    parts.push(mid, interfaces);
    const writeMembers = list => {
      const cntBuf = Buffer.allocUnsafe(2); cntBuf.writeUInt16BE(list.length, 0); parts.push(cntBuf);
      for (const m of list) {
        const mh = Buffer.allocUnsafe(8);
        mh.writeUInt16BE(m.access, 0); mh.writeUInt16BE(m.nameIdx, 2);
        mh.writeUInt16BE(m.descIdx, 4); mh.writeUInt16BE(m.attrs.length, 6);
        parts.push(mh);
        for (const a of m.attrs) {
          const ah = Buffer.allocUnsafe(6);
          ah.writeUInt16BE(a.nameIdx, 0); ah.writeUInt32BE(a.data.length, 2);
          parts.push(ah, a.data);
        }
      }
    };
    writeMembers(fields);
    writeMembers(methods);
    parts.push(rest);
    return Buffer.concat(parts);
  };
  return {
    cp, thisClass, fields, methods,
    addUtf8, addClass, addString, addInt, addFloat, addLong, addDouble,
    addNameAndType, addFieldRef, addMethodRef, addInterfaceMethodRef,
    memberRef, findMemberRef, findMethod, putMethod, serialize,
  };
}

/** Label-resolving JVM bytecode emitter so branch offsets are never hand-computed. */
export function jvmCode() {
  const bytes = [];
  const labels = new Map();
  const fixups = [];
  const api = {
    op(...ops) { bytes.push(...ops); return api; },
    u1(op, v) { bytes.push(op, v & 0xff); return api; },
    u2(op, idx) { bytes.push(op, (idx >> 8) & 0xff, idx & 0xff); return api; },
    iinc(idx, delta) { bytes.push(0x84, idx & 0xff, delta & 0xff); return api; },
    iface(idx, count) { bytes.push(0xb9, (idx >> 8) & 0xff, idx & 0xff, count & 0xff, 0); return api; },
    br(op, name) { const at = bytes.length; bytes.push(op, 0, 0); fixups.push({ at, name }); return api; },
    label(name) { labels.set(name, bytes.length); return api; },
    // Convenience load/store helpers (automatically pick compact _0.._3 opcodes)
    iload(n) { return n <= 3 ? api.op(0x1a + n) : api.u1(0x15, n); },
    lload(n) { return n <= 3 ? api.op(0x1e + n) : api.u1(0x16, n); },
    fload(n) { return n <= 3 ? api.op(0x22 + n) : api.u1(0x17, n); },
    dload(n) { return n <= 3 ? api.op(0x26 + n) : api.u1(0x18, n); },
    aload(n) { return n <= 3 ? api.op(0x2a + n) : api.u1(0x19, n); },
    istore(n) { return n <= 3 ? api.op(0x3b + n) : api.u1(0x36, n); },
    lstore(n) { return n <= 3 ? api.op(0x3f + n) : api.u1(0x37, n); },
    fstore(n) { return n <= 3 ? api.op(0x43 + n) : api.u1(0x38, n); },
    dstore(n) { return n <= 3 ? api.op(0x47 + n) : api.u1(0x39, n); },
    astore(n) { return n <= 3 ? api.op(0x4b + n) : api.u1(0x3a, n); },
    iconst(n) {
      if (n >= -1 && n <= 5) return api.op(0x03 + n);
      if (n >= -128 && n <= 127) return api.u1(0x10, n);
      return api.u2(0x11, n & 0xffff);
    },
    build() {
      for (const { at, name } of fixups) {
        if (!labels.has(name)) throw new Error(`Unknown bytecode label: ${name}`);
        const rel = labels.get(name) - at;
        if (rel < -32768 || rel > 32767) throw new Error(`Branch offset out of range for ${name}: ${rel}`);
        bytes[at + 1] = (rel >> 8) & 0xff;
        bytes[at + 2] = rel & 0xff;
      }
      return bytes;
    },
  };
  return api;
}

export function makeCodeAttr(codeAttrNameIdx, maxStack, maxLocals, codeBytes, exTable = []) {
  const exLen = exTable.length * 8;
  const data = Buffer.allocUnsafe(12 + codeBytes.length + exLen);
  data.writeUInt16BE(maxStack, 0);
  data.writeUInt16BE(maxLocals, 2);
  data.writeUInt32BE(codeBytes.length, 4);
  Buffer.from(codeBytes).copy(data, 8);
  data.writeUInt16BE(exTable.length, 8 + codeBytes.length);
  let off = 10 + codeBytes.length;
  for (const e of exTable) {
    data.writeUInt16BE(e.start, off);
    data.writeUInt16BE(e.end, off + 2);
    data.writeUInt16BE(e.handler, off + 4);
    data.writeUInt16BE(e.catchType, off + 6);
    off += 8;
  }
  data.writeUInt16BE(0, off);
  return { nameIdx: codeAttrNameIdx, data };
}

export function replaceMethodCallInCode(cf, method, oldOp, oldRef, newOp, newRef) {
  const codeAttr = method.attrs.find(a => cf.cp[a.nameIdx]?.val === 'Code');
  if (!codeAttr) throw new Error(`Missing Code attribute in ${cf.cp[method.nameIdx]?.val}`);
  const codeLen = codeAttr.data.readUInt32BE(4);
  const code = codeAttr.data.subarray(8, 8 + codeLen);
  const oHi = (oldRef >> 8) & 0xff, oLo = oldRef & 0xff;
  const nHi = (newRef >> 8) & 0xff, nLo = newRef & 0xff;
  let count = 0;
  for (let i = 0; i + 2 < code.length; i++) {
    if (code[i] === oldOp && code[i + 1] === oHi && code[i + 2] === oLo) {
      code[i] = newOp;
      code[i + 1] = nHi;
      code[i + 2] = nLo;
      count++;
      i += 2;
    }
  }
  return count;
}

// ============================================================================
// P1-1: TObject.clone() — fix primitive array cloning in TeaVM Wasm-GC
// ============================================================================
export function patchObjectClone(buf) {
  const cf = parseClassFile(buf);
  const cloneM = cf.findMethod('clone', '()Ljava/lang/Object;');
  if (!cloneM) throw new Error('Unexpected TObject: missing clone()');
  const cloneObjRef = cf.memberRef(10, 'org/teavm/classlib/java/lang/TObject', 'cloneObject', '()Lorg/teavm/classlib/java/lang/TObject;');
  const arraycopyRef = cf.memberRef(10, 'java/lang/System', 'arraycopy', '(Ljava/lang/Object;ILjava/lang/Object;II)V');

  // All 8 primitive 1D array types: [desc, newarray atype]
  const prims = [
    ['[I', 10],
    ['[J', 11],
    ['[C', 5],
    ['[B', 8],
    ['[D', 7],
    ['[Z', 4],
    ['[S', 9],
    ['[F', 6],
  ];
  const c = jvmCode();
  for (let idx = 0; idx < prims.length; idx++) {
    const [desc, atype] = prims[idx];
    const cls = cf.addClass(desc);
    const nextLbl = `next_${idx}`;
    // if (this instanceof T[]) { int len = ((T[])this).length; T[] dst = new T[len]; System.arraycopy(this, 0, dst, 0, len); return dst; }
    c.aload(0).u2(0xc1, cls).br(0x99, nextLbl)
      .aload(0).u2(0xc0, cls).op(0xbe).istore(1)
      .iload(1).u1(0xbc, atype).astore(2)
      .aload(0).iconst(0).aload(2).iconst(0).iload(1).u2(0xb8, arraycopyRef)
      .aload(2).op(0xb0)
      .label(nextLbl);
  }
  // All reference arrays and Cloneable objects fall through to TeaVM's Wasm-GC intrinsic
  c.aload(0).u2(0xb6, cloneObjRef).op(0xb0);
  cf.putMethod(cloneM.access, 'clone', '()Ljava/lang/Object;', 5, 3, c.build());
  return cf.serialize();
}

// ============================================================================
// P1-2: TArrays.copyOfRange() — pad with 0 / false / null when to > original.length
// ============================================================================
export function patchArraysCopyOfRange(buf) {
  const cf = parseClassFile(buf);
  const iaeCls = cf.addClass('java/lang/IllegalArgumentException');
  const iaeInit = cf.memberRef(10, 'java/lang/IllegalArgumentException', '<init>', '(Ljava/lang/String;)V');
  const aioobeCls = cf.addClass('java/lang/ArrayIndexOutOfBoundsException');
  const aioobeInit = cf.memberRef(10, 'java/lang/ArrayIndexOutOfBoundsException', '<init>', '()V');
  const arraycopyRef = cf.memberRef(10, 'java/lang/System', 'arraycopy', '(Ljava/lang/Object;ILjava/lang/Object;II)V');
  const mathMinRef = cf.memberRef(10, 'java/lang/Math', 'min', '(II)I');
  const sbCls = cf.addClass('java/lang/StringBuilder');
  const sbInit = cf.memberRef(10, 'java/lang/StringBuilder', '<init>', '()V');
  const sbAppI = cf.memberRef(10, 'java/lang/StringBuilder', 'append', '(I)Ljava/lang/StringBuilder;');
  const sbAppS = cf.memberRef(10, 'java/lang/StringBuilder', 'append', '(Ljava/lang/String;)Ljava/lang/StringBuilder;');
  const sbToStr = cf.memberRef(10, 'java/lang/StringBuilder', 'toString', '()Ljava/lang/String;');
  const gtStr = cf.addString(' > ');
  const getClassRef = cf.memberRef(10, 'java/lang/Object', 'getClass', '()Ljava/lang/Class;');
  const getCompRef = cf.memberRef(10, 'java/lang/Class', 'getComponentType', '()Ljava/lang/Class;');
  const getNameRef = cf.memberRef(10, 'java/lang/Class', 'getName', '()Ljava/lang/String;');
  const isInstRef = cf.memberRef(10, 'java/lang/Class', 'isInstance', '(Ljava/lang/Object;)Z');
  const newInstRef = cf.memberRef(10, 'java/lang/reflect/Array', 'newInstance', '(Ljava/lang/Class;I)Ljava/lang/Object;');
  const aseCls = cf.addClass('java/lang/ArrayStoreException');
  const aseInit = cf.memberRef(10, 'java/lang/ArrayStoreException', '<init>', '(Ljava/lang/String;)V');
  const cloneableCls = cf.addClass('java/lang/Cloneable');
  const serializableCls = cf.addClass('java/io/Serializable');
  const asePre = cf.addString('arraycopy: element type mismatch: can not cast one of the elements of ');
  const aseMid = cf.addString('[] to the type of the destination array, ');
  const objArrCls = cf.addClass('[Ljava/lang/Object;');

  const emitValidate = (c, lenLocal) => {
    // int newLen = to - from; if (newLen < 0) throw IAE(from + " > " + to);
    // if (from < 0 || from > orig.length) throw AIOOBE();
    c.iload(2).iload(1).op(0x64).istore(lenLocal)
      .iload(lenLocal).br(0x9c, 'len_ok')
      .u2(0xbb, iaeCls).op(0x59)
      .u2(0xbb, sbCls).op(0x59).u2(0xb7, sbInit)
      .iload(1).u2(0xb6, sbAppI)
      .u2(0x13, gtStr).u2(0xb6, sbAppS)
      .iload(2).u2(0xb6, sbAppI)
      .u2(0xb6, sbToStr)
      .u2(0xb7, iaeInit).op(0xbf)
      .label('len_ok')
      .iload(1).br(0x9b, 'bad_from')
      .iload(1).aload(0).op(0xbe).br(0xa4, 'from_ok')
      .label('bad_from')
      .u2(0xbb, aioobeCls).op(0x59).u2(0xb7, aioobeInit).op(0xbf)
      .label('from_ok');
  };

  // 8 primitive overloads
  const prims = [
    ['[Z', 4], ['[B', 8], ['[C', 5], ['[S', 9],
    ['[I', 10], ['[J', 11], ['[F', 6], ['[D', 7],
  ];
  for (const [desc, atype] of prims) {
    const mDesc = `(${desc}II)${desc}`;
    const m = cf.findMethod('copyOfRange', mDesc);
    if (!m) throw new Error(`Unexpected TArrays: missing copyOfRange${mDesc}`);
    // locals: 0=orig, 1=from, 2=to, 3=newLen, 4=copy, 5=copyLen
    const c = jvmCode();
    emitValidate(c, 3);
    c.iload(3).u1(0xbc, atype).astore(4)
      .aload(0).op(0xbe).iload(1).op(0x64).iload(3).u2(0xb8, mathMinRef).istore(5)
      .iload(5).br(0x9e, 'done')
      .aload(0).iload(1).aload(4).iconst(0).iload(5).u2(0xb8, arraycopyRef)
      .label('done')
      .aload(4).op(0xb0);
    cf.putMethod(m.access, 'copyOfRange', mDesc, 5, 6, c.build());
  }

  // 3-arg generic overload: copyOfRange(T[], int, int)
  {
    const mDesc = '([Ljava/lang/Object;II)[Ljava/lang/Object;';
    const m = cf.findMethod('copyOfRange', mDesc);
    if (!m) throw new Error(`Unexpected TArrays: missing copyOfRange${mDesc}`);
    const c = jvmCode();
    emitValidate(c, 3);
    c.aload(0).u2(0xb6, getClassRef).u2(0xb6, getCompRef).iload(3)
      .u2(0xb8, newInstRef).u2(0xc0, objArrCls).astore(4)
      .aload(0).op(0xbe).iload(1).op(0x64).iload(3).u2(0xb8, mathMinRef).istore(5)
      .iload(5).br(0x9e, 'done')
      .aload(0).iload(1).aload(4).iconst(0).iload(5).u2(0xb8, arraycopyRef)
      .label('done')
      .aload(4).op(0xb0);
    cf.putMethod(m.access, 'copyOfRange', mDesc, 5, 6, c.build());
  }

  // 4-arg generic overload: copyOfRange(U[], int, int, Class<? extends T[]>)
  {
    const mDesc = '([Ljava/lang/Object;IILjava/lang/Class;)[Ljava/lang/Object;';
    const m = cf.findMethod('copyOfRange', mDesc);
    if (!m) throw new Error(`Unexpected TArrays: missing copyOfRange${mDesc}`);
    // locals: 0=orig, 1=from, 2=to, 3=newType, 4=newLen, 5=comp, 6=copy, 7=copyLen, 8=i, 9=elem
    const c = jvmCode();
    emitValidate(c, 4);
    c.aload(3).u2(0xb6, getCompRef).astore(5)
      .aload(5).iload(4).u2(0xb8, newInstRef).u2(0xc0, objArrCls).astore(6)
      .aload(0).op(0xbe).iload(1).op(0x64).iload(4).u2(0xb8, mathMinRef).istore(7)
      .iconst(0).istore(8)
      .label('loop')
      .iload(8).iload(7).br(0xa2, 'done')
      .aload(0).iload(1).iload(8).op(0x60).op(0x32).astore(9)
      .aload(9).br(0xc6, 'store')
      .aload(5).aload(9).u2(0xb6, isInstRef).br(0x9a, 'store')
      // Arrays implement Cloneable and Serializable (TeaVM Class.isInstance misses this)
      .aload(5).u2(0x13, cloneableCls).br(0xa5, 'chk_arr')
      .aload(5).u2(0x13, serializableCls).br(0xa6, 'throw_ase')
      .label('chk_arr')
      .aload(9).u2(0xb6, getClassRef).u2(0xb6, getCompRef).br(0xc7, 'store')
      .label('throw_ase')
      .u2(0xbb, aseCls).op(0x59)
      .u2(0xbb, sbCls).op(0x59).u2(0xb7, sbInit)
      .u2(0x13, asePre).u2(0xb6, sbAppS)
      .aload(0).u2(0xb6, getClassRef).u2(0xb6, getCompRef).u2(0xb6, getNameRef).u2(0xb6, sbAppS)
      .u2(0x13, aseMid).u2(0xb6, sbAppS)
      .aload(5).u2(0xb6, getNameRef).u2(0xb6, sbAppS)
      .u2(0xb6, sbToStr).u2(0xb7, aseInit).op(0xbf)
      .label('store')
      .aload(6).iload(8).aload(9).op(0x53)
      .iinc(8, 1).br(0xa7, 'loop')
      .label('done')
      .aload(6).op(0xb0);
    cf.putMethod(m.access, 'copyOfRange', mDesc, 5, 10, c.build());
  }

  return cf.serialize();
}

// ============================================================================
// P1-3, P1-4, P2 (%g, -Infinity): TFormatter$FormatWriter
// ============================================================================
export function patchFormatterWriterClass(buf) {
  const cf = parseClassFile(buf);
  const selfName = 'org/teavm/classlib/java/util/TFormatter$FormatWriter';

  // --- 1. P1-4: Fix Long.MIN_VALUE and Integer.MIN_VALUE in formatDecimalInt ---
  // Replace Math.abs(long) -> Long.toString(val) (with substring(1) if negative),
  // and Math.abs(int) -> Integer.toString(val) (with substring(1) if negative)
  // via clean helper methods absLongStr(J) and absIntStr(I) called in place!
  const longToStr = cf.memberRef(10, 'java/lang/Long', 'toString', '(J)Ljava/lang/String;');
  const intToStr = cf.memberRef(10, 'java/lang/Integer', 'toString', '(I)Ljava/lang/String;');
  const strSub1 = cf.memberRef(10, 'java/lang/String', 'substring', '(I)Ljava/lang/String;');
  {
    // private static String absLongDecimal(long v) { String s = Long.toString(v); return v < 0 ? s.substring(1) : s; }
    const c = jvmCode()
      .lload(0).u2(0xb8, longToStr).astore(2)
      .lload(0).op(0x09, 0x94).br(0x9c, 'pos')
      .aload(2).iconst(1).u2(0xb6, strSub1).op(0xb0)
      .label('pos').aload(2).op(0xb0);
    cf.putMethod(0x000a, 'absLongDecimal', '(J)Ljava/lang/String;', 4, 3, c.build());
  }
  {
    const c = jvmCode()
      .iload(0).u2(0xb8, intToStr).astore(1)
      .iload(0).br(0x9c, 'pos')
      .aload(1).iconst(1).u2(0xb6, strSub1).op(0xb0)
      .label('pos').aload(1).op(0xb0);
    cf.putMethod(0x000a, 'absIntDecimal', '(I)Ljava/lang/String;', 2, 2, c.build());
  }
  const fmtDecM = cf.findMethod('formatDecimalInt', '(CZ)V');
  if (!fmtDecM) throw new Error('Unexpected TFormatter$FormatWriter: missing formatDecimalInt');
  const mathAbsJ = cf.findMemberRef(10, 'java/lang/Math', 'abs', '(J)J');
  const mathAbsI = cf.findMemberRef(10, 'java/lang/Math', 'abs', '(I)I');
  const origLongToStr = cf.findMemberRef(10, 'java/lang/Long', 'toString', '(J)Ljava/lang/String;');
  const origIntToStr = cf.findMemberRef(10, 'java/lang/Integer', 'toString', '(I)Ljava/lang/String;');
  const absLongRef = cf.memberRef(10, selfName, 'absLongDecimal', '(J)Ljava/lang/String;');
  const absIntRef = cf.memberRef(10, selfName, 'absIntDecimal', '(I)Ljava/lang/String;');
  if (mathAbsJ < 0 || mathAbsI < 0 || origLongToStr < 0 || origIntToStr < 0) {
    throw new Error('Unexpected TFormatter$FormatWriter constant pool for formatDecimalInt');
  }
  // In formatDecimalInt, the bytecode is literally: invokestatic Math.abs(J)J (3B) + invokestatic Long.toString(J) (3B)
  // Replace the 6 bytes with: invokestatic absLongDecimal(J) (3B) + nop nop nop (3B)! Same for int!
  {
    const codeAttr = fmtDecM.attrs.find(a => cf.cp[a.nameIdx]?.val === 'Code');
    const codeLen = codeAttr.data.readUInt32BE(4);
    const code = codeAttr.data.subarray(8, 8 + codeLen);
    const seqJ = Buffer.from([0xb8, (mathAbsJ >> 8) & 0xff, mathAbsJ & 0xff, 0xb8, (origLongToStr >> 8) & 0xff, origLongToStr & 0xff]);
    const posJ = code.indexOf(seqJ);
    if (posJ < 0) throw new Error('Unexpected TFormatter$FormatWriter: missing Long abs+toString sequence');
    code[posJ] = 0xb8; code[posJ + 1] = (absLongRef >> 8) & 0xff; code[posJ + 2] = absLongRef & 0xff;
    code[posJ + 3] = 0x00; code[posJ + 4] = 0x00; code[posJ + 5] = 0x00;

    const seqI = Buffer.from([0xb8, (mathAbsI >> 8) & 0xff, mathAbsI & 0xff, 0xb8, (origIntToStr >> 8) & 0xff, origIntToStr & 0xff]);
    const posI = code.indexOf(seqI);
    if (posI < 0) throw new Error('Unexpected TFormatter$FormatWriter: missing Int abs+toString sequence');
    code[posI] = 0xb8; code[posI + 1] = (absIntRef >> 8) & 0xff; code[posI + 2] = absIntRef & 0xff;
    code[posI + 3] = 0x00; code[posI + 4] = 0x00; code[posI + 5] = 0x00;
  }

  // --- 2. P1-3 + P2 (%g, %G, -Infinity): Route 'g'/'G' in formatValue and rewrite formatFloat ---
  const fmtValM = cf.findMethod('formatValue', '(C)V');
  if (!fmtValM) throw new Error('Unexpected TFormatter$FormatWriter: missing formatValue(C)V');
  {
    const outFld = cf.memberRef(9, selfName, 'out', 'Ljava/lang/Appendable;');
    const appCharSeq = cf.memberRef(11, 'java/lang/Appendable', 'append', '(Ljava/lang/CharSequence;)Ljava/lang/Appendable;');
    const lineSepRef = cf.memberRef(10, 'java/lang/System', 'lineSeparator', '()Ljava/lang/String;');
    const pctStr = cf.addString('%');
    const ufceCls = cf.addClass('java/util/UnknownFormatConversionException');
    const ufceInit = cf.memberRef(10, 'java/util/UnknownFormatConversionException', '<init>', '(Ljava/lang/String;)V');
    const charValOf = cf.memberRef(10, 'java/lang/String', 'valueOf', '(C)Ljava/lang/String;');
    const fmtBool = cf.memberRef(10, selfName, 'formatBoolean', '(CZ)V');
    const fmtHex = cf.memberRef(10, selfName, 'formatHex', '(CZ)V');
    const fmtStr = cf.memberRef(10, selfName, 'formatString', '(CZ)V');
    const fmtChar = cf.memberRef(10, selfName, 'formatChar', '(CZ)V');
    const fmtDec = cf.memberRef(10, selfName, 'formatDecimalInt', '(CZ)V');
    const fmtRad = cf.memberRef(10, selfName, 'formatRadixInt', '(CIZ)V');
    const fmtFlt = cf.memberRef(10, selfName, 'formatFloat', '(CZZ)V');

    const c = jvmCode();
    const cases = [
      [98, () => c.aload(0).iload(1).iconst(0).u2(0xb6, fmtBool)],      // b
      [66, () => c.aload(0).iload(1).iconst(1).u2(0xb6, fmtBool)],      // B
      [104, () => c.aload(0).iload(1).iconst(0).u2(0xb6, fmtHex)],      // h
      [72, () => c.aload(0).iload(1).iconst(1).u2(0xb6, fmtHex)],       // H
      [115, () => c.aload(0).iload(1).iconst(0).u2(0xb6, fmtStr)],      // s
      [83, () => c.aload(0).iload(1).iconst(1).u2(0xb6, fmtStr)],       // S
      [99, () => c.aload(0).iload(1).iconst(0).u2(0xb6, fmtChar)],      // c
      [67, () => c.aload(0).iload(1).iconst(1).u2(0xb6, fmtChar)],      // C
      [100, () => c.aload(0).iload(1).iconst(0).u2(0xb6, fmtDec)],      // d
      [68, () => c.aload(0).iload(1).iconst(1).u2(0xb6, fmtDec)],       // D
      [111, () => c.aload(0).iload(1).iconst(3).iconst(0).u2(0xb6, fmtRad)], // o
      [79, () => c.aload(0).iload(1).iconst(3).iconst(1).u2(0xb6, fmtRad)],  // O
      [120, () => c.aload(0).iload(1).iconst(4).iconst(0).u2(0xb6, fmtRad)], // x
      [88, () => c.aload(0).iload(1).iconst(4).iconst(1).u2(0xb6, fmtRad)],  // X
      [102, () => c.aload(0).iload(1).iconst(0).iconst(0).u2(0xb6, fmtFlt)], // f
      [101, () => c.aload(0).iload(1).iconst(0).iconst(1).u2(0xb6, fmtFlt)], // e
      [69, () => c.aload(0).iload(1).iconst(1).iconst(1).u2(0xb6, fmtFlt)],  // E
      [103, () => c.aload(0).iload(1).iconst(0).iconst(0).u2(0xb6, fmtFlt)], // g
      [71, () => c.aload(0).iload(1).iconst(1).iconst(0).u2(0xb6, fmtFlt)],  // G
      [37, () => c.aload(0).u2(0xb4, outFld).u2(0x13, pctStr).iface(appCharSeq, 2).op(0x57)], // %
      [110, () => c.aload(0).u2(0xb4, outFld).u2(0xb8, lineSepRef).iface(appCharSeq, 2).op(0x57)], // n
    ];
    for (let i = 0; i < cases.length; i++) {
      const [ch, emit] = cases[i];
      c.iload(1).iconst(ch).br(0xa0, `c_${i}`);
      emit();
      c.op(0xb1);
      c.label(`c_${i}`);
    }
    c.u2(0xbb, ufceCls).op(0x59).iload(1).u2(0xb8, charValOf).u2(0xb7, ufceInit).op(0xbf);
    cf.putMethod(fmtValM.access, 'formatValue', '(C)V', 4, 2, c.build());
  }

  // Helper: private static String formatDecimalMag(BigDecimal bd, int prec, boolean sharp, boolean group, char decSep, char grpSep)
  const bdCls = cf.addClass('java/math/BigDecimal');
  const rmCls = cf.addClass('java/math/RoundingMode');
  const rmHalfUpFld = cf.memberRef(9, 'java/math/RoundingMode', 'HALF_UP', 'Ljava/math/RoundingMode;');
  const mcCls = cf.addClass('java/math/MathContext');
  const mcInit = cf.memberRef(10, 'java/math/MathContext', '<init>', '(ILjava/math/RoundingMode;)V');
  const bdSetScale = cf.memberRef(10, 'java/math/BigDecimal', 'setScale', '(ILjava/math/RoundingMode;)Ljava/math/BigDecimal;');
  const bdRound = cf.memberRef(10, 'java/math/BigDecimal', 'round', '(Ljava/math/MathContext;)Ljava/math/BigDecimal;');
  const bdToPlain = cf.memberRef(10, 'java/math/BigDecimal', 'toPlainString', '()Ljava/lang/String;');
  const bdSignum = cf.memberRef(10, 'java/math/BigDecimal', 'signum', '()I');
  const bdPrec = cf.memberRef(10, 'java/math/BigDecimal', 'precision', '()I');
  const bdScale = cf.memberRef(10, 'java/math/BigDecimal', 'scale', '()I');
  const bdAbs = cf.memberRef(10, 'java/math/BigDecimal', 'abs', '()Ljava/math/BigDecimal;');
  const bdUnscaled = cf.memberRef(10, 'java/math/BigDecimal', 'unscaledValue', '()Ljava/math/BigInteger;');
  const bdInitStr = cf.memberRef(10, 'java/math/BigDecimal', '<init>', '(Ljava/lang/String;)V');
  const biToStr = cf.memberRef(10, 'java/math/BigInteger', 'toString', '()Ljava/lang/String;');
  const sbCls = cf.addClass('java/lang/StringBuilder');
  const sbInit = cf.memberRef(10, 'java/lang/StringBuilder', '<init>', '()V');
  const sbAppS = cf.memberRef(10, 'java/lang/StringBuilder', 'append', '(Ljava/lang/String;)Ljava/lang/StringBuilder;');
  const sbAppC = cf.memberRef(10, 'java/lang/StringBuilder', 'append', '(C)Ljava/lang/StringBuilder;');
  const sbAppI = cf.memberRef(10, 'java/lang/StringBuilder', 'append', '(I)Ljava/lang/StringBuilder;');
  const sbToStr = cf.memberRef(10, 'java/lang/StringBuilder', 'toString', '()Ljava/lang/String;');
  const strIdxOf = cf.memberRef(10, 'java/lang/String', 'indexOf', '(I)I');
  const strLen = cf.memberRef(10, 'java/lang/String', 'length', '()I');
  const strCharAt = cf.memberRef(10, 'java/lang/String', 'charAt', '(I)C');
  const strSub2 = cf.memberRef(10, 'java/lang/String', 'substring', '(II)Ljava/lang/String;');
  const zeroStr = cf.addString('0');

  {
    // formatDecimalMag(BigDecimal bd, int prec, boolean sharp, boolean group, char decSep, char grpSep) -> String
    // locals: 0=bd, 1=prec, 2=sharp, 3=group, 4=decSep, 5=grpSep, 6=plain, 7=dot, 8=intPart, 9=sb, 10=i, 11=rem
    const c = jvmCode()
      .aload(0).iload(1).u2(0xb2, rmHalfUpFld).u2(0xb6, bdSetScale).u2(0xb6, bdToPlain).astore(6)
      .aload(6).iconst(46).u2(0xb6, strIdxOf).istore(7)
      .iload(7).br(0x9b, 'no_dot_split')
      .aload(6).iconst(0).iload(7).u2(0xb6, strSub2).astore(8)
      .br(0xa7, 'have_int')
      .label('no_dot_split')
      .aload(6).astore(8)
      .label('have_int')
      .u2(0xbb, sbCls).op(0x59).u2(0xb7, sbInit).astore(9)
      .iload(3).br(0x99, 'no_grp')
      // Insert grpSep every 3 digits from right
      .aload(8).u2(0xb6, strLen).istore(11)
      .iconst(0).istore(10)
      .label('grp_loop')
      .iload(10).iload(11).br(0xa2, 'after_int')
      .iload(10).br(0x99, 'grp_char')
      .iload(11).iload(10).op(0x64).iconst(3).op(0x70).br(0x9a, 'grp_char')
      .aload(9).iload(5).u2(0xb6, sbAppC).op(0x57)
      .label('grp_char')
      .aload(9).aload(8).iload(10).u2(0xb6, strCharAt).u2(0xb6, sbAppC).op(0x57)
      .iinc(10, 1).br(0xa7, 'grp_loop')
      .label('no_grp')
      .aload(9).aload(8).u2(0xb6, sbAppS).op(0x57)
      .label('after_int')
      .iload(7).br(0x9b, 'check_sharp')
      .aload(9).iload(4).u2(0xb6, sbAppC)
      .aload(6).iload(7).iconst(1).op(0x60).u2(0xb6, strSub1).u2(0xb6, sbAppS).op(0x57)
      .br(0xa7, 'ret')
      .label('check_sharp')
      .iload(2).br(0x99, 'ret')
      .aload(9).iload(4).u2(0xb6, sbAppC).op(0x57)
      .label('ret')
      .aload(9).u2(0xb6, sbToStr).op(0xb0);
    cf.putMethod(0x000a, 'formatDecimalMag', '(Ljava/math/BigDecimal;IZZCC)Ljava/lang/String;', 4, 12, c.build());
  }

  {
    // formatSciMag(BigDecimal bd, int prec, boolean sharp, char decSep) -> String
    // locals: 0=bd, 1=prec, 2=sharp, 3=decSep, 4=re, 5=exp, 6=digits, 7=sb, 8=i, 9=dlen, 10=ae
    const c = jvmCode()
      .aload(0).u2(0xbb, mcCls).op(0x59).iload(1).iconst(1).op(0x60).u2(0xb2, rmHalfUpFld).u2(0xb7, mcInit)
      .u2(0xb6, bdRound).astore(4)
      .aload(4).u2(0xb6, bdSignum).br(0x9a, 'nonzero')
      .aload(4).u2(0xb6, bdScale).op(0x74).istore(5)
      .u2(0x13, zeroStr).astore(6)
      .br(0xa7, 'build')
      .label('nonzero')
      .aload(4).u2(0xb6, bdPrec).aload(4).u2(0xb6, bdScale).op(0x64).iconst(1).op(0x64).istore(5)
      .aload(4).u2(0xb6, bdUnscaled).u2(0xb6, biToStr).astore(6)
      .label('build')
      .u2(0xbb, sbCls).op(0x59).u2(0xb7, sbInit).astore(7)
      .aload(7).aload(6).iconst(0).u2(0xb6, strCharAt).u2(0xb6, sbAppC).op(0x57)
      .iload(1).br(0x9e, 'check_sharp')
      .aload(7).iload(3).u2(0xb6, sbAppC).op(0x57)
      .aload(6).u2(0xb6, strLen).istore(9)
      .iconst(1).istore(8)
      .label('frac_loop')
      .iload(8).iload(1).br(0xa3, 'emit_exp')
      .iload(8).iload(9).br(0xa2, 'pad_zero')
      .aload(7).aload(6).iload(8).u2(0xb6, strCharAt).u2(0xb6, sbAppC).op(0x57)
      .br(0xa7, 'frac_next')
      .label('pad_zero')
      .aload(7).iconst(48).u2(0xb6, sbAppC).op(0x57)
      .label('frac_next')
      .iinc(8, 1).br(0xa7, 'frac_loop')
      .label('check_sharp')
      .iload(2).br(0x99, 'emit_exp')
      .aload(7).iload(3).u2(0xb6, sbAppC).op(0x57)
      .label('emit_exp')
      .aload(7).iconst(101).u2(0xb6, sbAppC).op(0x57)
      .iload(5).br(0x9b, 'exp_neg')
      .aload(7).iconst(43).u2(0xb6, sbAppC).op(0x57)
      .iload(5).istore(10)
      .br(0xa7, 'exp_digits')
      .label('exp_neg')
      .aload(7).iconst(45).u2(0xb6, sbAppC).op(0x57)
      .iload(5).op(0x74).istore(10)
      .label('exp_digits')
      .iload(10).iconst(10).br(0xa2, 'exp_app')
      .aload(7).iconst(48).u2(0xb6, sbAppC).op(0x57)
      .label('exp_app')
      .aload(7).iload(10).u2(0xb6, sbAppI).op(0x57)
      .aload(7).u2(0xb6, sbToStr).op(0xb0);
    cf.putMethod(0x000a, 'formatSciMag', '(Ljava/math/BigDecimal;IZC)Ljava/lang/String;', 5, 11, c.build());
  }

  // Helper: private static BigDecimal doubleToShortestBd(double d) (for non-negative finite d)
  // Matches OpenJDK 21 FloatingDecimal/DoubleToDecimal shortest round-trip decimal with ties-to-even,
  // returning BigDecimal.ZERO (scale 0) for 0.0 so Double/Float zero stays distinct from scaled BigDecimal zero.
  {
    const bdZeroFld = cf.memberRef(9, 'java/math/BigDecimal', 'ZERO', 'Ljava/math/BigDecimal;');
    const bdInitD = cf.memberRef(10, 'java/math/BigDecimal', '<init>', '(D)V');
    const bdValOf = cf.memberRef(10, 'java/math/BigDecimal', 'valueOf', '(JI)Ljava/math/BigDecimal;');
    const bdAdd = cf.memberRef(10, 'java/math/BigDecimal', 'add', '(Ljava/math/BigDecimal;)Ljava/math/BigDecimal;');
    const bdSub = cf.memberRef(10, 'java/math/BigDecimal', 'subtract', '(Ljava/math/BigDecimal;)Ljava/math/BigDecimal;');
    const bdMul = cf.memberRef(10, 'java/math/BigDecimal', 'multiply', '(Ljava/math/BigDecimal;)Ljava/math/BigDecimal;');
    const bdCmp = cf.memberRef(10, 'java/math/BigDecimal', 'compareTo', '(Ljava/math/BigDecimal;)I');
    const rmCeilFld = cf.memberRef(9, 'java/math/RoundingMode', 'CEILING', 'Ljava/math/RoundingMode;');
    const rmFloorFld = cf.memberRef(9, 'java/math/RoundingMode', 'FLOOR', 'Ljava/math/RoundingMode;');
    const rmHalfEvenFld = cf.memberRef(9, 'java/math/RoundingMode', 'HALF_EVEN', 'Ljava/math/RoundingMode;');
    const dblToStrH = cf.memberRef(10, 'java/lang/Double', 'toString', '(D)Ljava/lang/String;');
    const dblRawBitsH = cf.memberRef(10, 'java/lang/Double', 'doubleToRawLongBits', '(D)J');
    const dblFromBitsH = cf.memberRef(10, 'java/lang/Double', 'longBitsToDouble', '(J)D');
    const expMaskLong = cf.addLong(0x7ff0000000000000n);
    const maxBitsLong = cf.addLong(0x7fefffffffffffffn);
    // 1-slot static cache (bits -> BigDecimal) so repeated formats of the same double/float avoid reallocating
    cf.fields.push(
      { access: 0x000a, nameIdx: cf.addUtf8('__e3_lastBits'), descIdx: cf.addUtf8('J'), attrs: [] },
      { access: 0x000a, nameIdx: cf.addUtf8('__e3_lastBd'), descIdx: cf.addUtf8('Ljava/math/BigDecimal;'), attrs: [] },
    );
    const lastBitsFld = cf.memberRef(9, selfName, '__e3_lastBits', 'J');
    const lastBdFld = cf.memberRef(9, selfName, '__e3_lastBd', 'Ljava/math/BigDecimal;');

    // locals: 0/1=d, 2=quick, 3/4=bits, 5=even, 6=half, 7=mid, 8=lo, 9=hi, 10=w,
    //         11=eMin, 12=eMax, 13=bestA, 14=bestB, 15=bestE, 16=low, 17=high,
    //         18=e, 19=s, 20=a, 21=b, 22=cand
    const c = jvmCode()
      .dload(0).op(0x0e, 0x97).br(0x9a, 'nonzero')
      .u2(0xb2, bdZeroFld).op(0xb0)
      .label('nonzero')
      .dload(0).u2(0xb8, dblRawBitsH).lstore(3)
      .u2(0xb2, lastBdFld).br(0xc6, 'cache_miss')
      .lload(3).u2(0xb2, lastBitsFld).op(0x94).br(0x9a, 'cache_miss')
      .u2(0xb2, lastBdFld).op(0xb0)
      .label('cache_miss')
      .u2(0xbb, bdCls).op(0x59).dload(0).u2(0xb8, dblToStrH).u2(0xb7, bdInitStr).astore(2)
      .aload(2).u2(0xb6, bdPrec).iconst(15).br(0xa2, 'exact')
      .lload(3).u2(0x14, expMaskLong).op(0x7f, 0x09, 0x94).br(0x99, 'exact')
      .aload(2).astore(22).br(0xa7, 'store_cache')
      .label('exact')
      .lload(3).op(0x0a, 0x7f, 0x09, 0x94).br(0x9a, 'odd')
      .iconst(1).br(0xa7, 'store_even')
      .label('odd').iconst(0)
      .label('store_even').istore(5)
      .iconst(5).op(0x85).iconst(1).u2(0xb8, bdValOf).astore(6)
      .u2(0xbb, bdCls).op(0x59).dload(0).u2(0xb7, bdInitD).astore(7)
      .aload(7)
      .u2(0xbb, bdCls).op(0x59).lload(3).op(0x0a, 0x65).u2(0xb8, dblFromBitsH).u2(0xb7, bdInitD)
      .u2(0xb6, bdAdd).aload(6).u2(0xb6, bdMul).astore(8)
      .lload(3).u2(0x14, maxBitsLong).op(0x94).br(0x9a, 'hi_normal')
      .aload(7).aload(7).aload(8).u2(0xb6, bdSub).u2(0xb6, bdAdd).astore(9)
      .br(0xa7, 'hi_done')
      .label('hi_normal')
      .aload(7)
      .u2(0xbb, bdCls).op(0x59).lload(3).op(0x0a, 0x61).u2(0xb8, dblFromBitsH).u2(0xb7, bdInitD)
      .u2(0xb6, bdAdd).aload(6).u2(0xb6, bdMul).astore(9)
      .label('hi_done')
      .aload(9).aload(8).u2(0xb6, bdSub).astore(10)
      .aload(10).u2(0xb6, bdPrec).aload(10).u2(0xb6, bdScale).op(0x64).iconst(2).op(0x64).istore(11)
      .aload(7).u2(0xb6, bdPrec).aload(7).u2(0xb6, bdScale).op(0x64).iconst(2).op(0x64).istore(12)
      .iload(12).iload(11).br(0xa2, 'emax_ok')
      .iload(11).istore(12)
      .label('emax_ok')
      .op(0x01).astore(13).op(0x01).astore(14)
      .iload(11).istore(15).iload(11).istore(16).iload(12).istore(17)
      .label('bs_loop')
      .iload(16).iload(17).br(0xa3, 'bs_done')
      .iload(16).iload(17).op(0x60).iconst(1).op(0x7a).istore(18)
      .iload(18).op(0x74).istore(19)
      .aload(8).iload(19).u2(0xb2, rmCeilFld).u2(0xb6, bdSetScale).astore(20)
      .iload(5).br(0x9a, 'a_ok')
      .aload(20).aload(8).u2(0xb6, bdCmp).br(0x9a, 'a_ok')
      .aload(20).op(0x0a).iload(19).u2(0xb8, bdValOf).u2(0xb6, bdAdd).astore(20)
      .label('a_ok')
      .aload(9).iload(19).u2(0xb2, rmFloorFld).u2(0xb6, bdSetScale).astore(21)
      .iload(5).br(0x9a, 'b_ok')
      .aload(21).aload(9).u2(0xb6, bdCmp).br(0x9a, 'b_ok')
      .aload(21).op(0x0a).iload(19).u2(0xb8, bdValOf).u2(0xb6, bdSub).astore(21)
      .label('b_ok')
      .aload(20).aload(21).u2(0xb6, bdCmp).br(0x9d, 'bs_fail')
      .iload(18).istore(15)
      .aload(20).astore(13)
      .aload(21).astore(14)
      .iload(18).iconst(1).op(0x60).istore(16)
      .br(0xa7, 'bs_loop')
      .label('bs_fail')
      .iload(18).iconst(1).op(0x64).istore(17)
      .br(0xa7, 'bs_loop')
      .label('bs_done')
      .aload(7).iload(15).op(0x74).u2(0xb2, rmHalfEvenFld).u2(0xb6, bdSetScale).astore(22)
      .aload(22).aload(13).u2(0xb6, bdCmp).br(0x9c, 'chk_b')
      .aload(13).astore(22).br(0xa7, 'store_cache')
      .label('chk_b')
      .aload(22).aload(14).u2(0xb6, bdCmp).br(0x9e, 'store_cache')
      .aload(14).astore(22)
      .label('store_cache')
      .lload(3).u2(0xb3, lastBitsFld)
      .aload(22).u2(0xb3, lastBdFld)
      .aload(22).op(0xb0);
    cf.putMethod(0x000a, 'doubleToShortestBd', '(D)Ljava/math/BigDecimal;', 8, 23, c.build());
  }

  // Rewrite formatFloat(char conv, boolean uppercase, boolean scientific)
  {
    const verifyFlags = cf.memberRef(10, selfName, 'verifyFlags', '(CI)V');
    const verifyFloatFlags = cf.memberRef(10, selfName, 'verifyFloatFlags', '()V');
    const fmtGivenStr = cf.memberRef(10, selfName, 'formatGivenString', '(ZLjava/lang/String;)V');
    const fmtDecMag = cf.memberRef(10, selfName, 'formatDecimalMag', '(Ljava/math/BigDecimal;IZZCC)Ljava/lang/String;');
    const fmtSciMag = cf.memberRef(10, selfName, 'formatSciMag', '(Ljava/math/BigDecimal;IZC)Ljava/lang/String;');
    const dblToShortBd = cf.memberRef(10, selfName, 'doubleToShortestBd', '(D)Ljava/math/BigDecimal;');
    const argsFld = cf.memberRef(9, selfName, 'args', '[Ljava/lang/Object;');
    const argIdxFld = cf.memberRef(9, selfName, 'argumentIndex', 'I');
    const precFld = cf.memberRef(9, selfName, 'precision', 'I');
    const widthFld = cf.memberRef(9, selfName, 'width', 'I');
    const flagsFld = cf.memberRef(9, selfName, 'flags', 'I');
    const localeFld = cf.memberRef(9, selfName, 'locale', 'Ljava/util/Locale;');
    const dblCls = cf.addClass('java/lang/Double');
    const dblVal = cf.memberRef(10, 'java/lang/Double', 'doubleValue', '()D');
    const dblIsNaN = cf.memberRef(10, 'java/lang/Double', 'isNaN', '(D)Z');
    const dblIsInf = cf.memberRef(10, 'java/lang/Double', 'isInfinite', '(D)Z');
    const dblRawBits = cf.memberRef(10, 'java/lang/Double', 'doubleToRawLongBits', '(D)J');
    const dblToStr = cf.memberRef(10, 'java/lang/Double', 'toString', '(D)Ljava/lang/String;');
    const mathAbsD = cf.memberRef(10, 'java/lang/Math', 'abs', '(D)D');
    const fltCls = cf.addClass('java/lang/Float');
    const fltVal = cf.memberRef(10, 'java/lang/Float', 'floatValue', '()F');
    const fltIsNaN = cf.memberRef(10, 'java/lang/Float', 'isNaN', '(F)Z');
    const fltIsInf = cf.memberRef(10, 'java/lang/Float', 'isInfinite', '(F)Z');
    const fltRawBits = cf.memberRef(10, 'java/lang/Float', 'floatToRawIntBits', '(F)I');
    const fltToStr = cf.memberRef(10, 'java/lang/Float', 'toString', '(F)Ljava/lang/String;');
    const mathAbsF = cf.memberRef(10, 'java/lang/Math', 'abs', '(F)F');
    const ifceCls = cf.addClass('java/util/IllegalFormatConversionException');
    const ifceInit = cf.memberRef(10, 'java/util/IllegalFormatConversionException', '<init>', '(CLjava/lang/Class;)V');
    const objGetClass = cf.memberRef(10, 'java/lang/Object', 'getClass', '()Ljava/lang/Class;');
    const dfsCls = cf.addClass('java/text/DecimalFormatSymbols');
    const dfsInit = cf.memberRef(10, 'java/text/DecimalFormatSymbols', '<init>', '(Ljava/util/Locale;)V');
    const dfsDecSep = cf.memberRef(10, 'java/text/DecimalFormatSymbols', 'getDecimalSeparator', '()C');
    const dfsGrpSep = cf.memberRef(10, 'java/text/DecimalFormatSymbols', 'getGroupingSeparator', '()C');
    const nullStr = cf.addString('null');
    const nanStr = cf.addString('NaN');
    const infStr = cf.addString('Infinity');
    const emptyStr = cf.addString('');
    const minusStr = cf.addString('-');
    const plusStr = cf.addString('+');
    const spaceStr = cf.addString(' ');
    const lparenStr = cf.addString('(');
    const rparenStr = cf.addString(')');

    // locals:
    // 0=this, 1=conv, 2=upper, 3=sci(in), 4=arg, 5=neg, 6=absBd, 7=special,
    // 8/9=double d (or 8=float f), 10=prec, 11=useExp, 12=dfs, 13=mag, 14=pre, 15=suf, 16=sb, 17=pad, 18=exp
    const c = jvmCode()
      .aload(0).iload(1).iconst(507).u2(0xb6, verifyFlags)
      .aload(0).u2(0xb6, verifyFloatFlags)
      .aload(0).u2(0xb4, argsFld).aload(0).u2(0xb4, argIdxFld).op(0x32).astore(4)
      .aload(4).br(0xc7, 'not_null')
      .aload(0).iconst(-1).u2(0xb5, precFld)
      .aload(0).iload(2).u2(0x13, nullStr).u2(0xb6, fmtGivenStr).op(0xb1)
      .label('not_null')
      .iconst(0).istore(5)
      .op(0x01).astore(6)
      .op(0x01).astore(7)
      // Check Double
      .aload(4).u2(0xc1, dblCls).br(0x99, 'not_double')
      .aload(4).u2(0xc0, dblCls).u2(0xb6, dblVal).dstore(8)
      .label('have_double')
      .dload(8).u2(0xb8, dblIsNaN).br(0x99, 'dbl_not_nan')
      .u2(0x13, nanStr).astore(7).br(0xa7, 'after_extract')
      .label('dbl_not_nan')
      .dload(8).u2(0xb8, dblRawBits).op(0x09, 0x94).br(0x9c, 'dbl_pos')
      .iconst(1).istore(5)
      .label('dbl_pos')
      .dload(8).u2(0xb8, dblIsInf).br(0x99, 'dbl_finite')
      .u2(0x13, infStr).astore(7).br(0xa7, 'after_extract')
      .label('dbl_finite')
      .dload(8).u2(0xb8, mathAbsD).u2(0xb8, dblToShortBd).astore(6)
      .br(0xa7, 'after_extract')
      // Check Float (widen to double first, matching OpenJDK Formatter)
      .label('not_double')
      .aload(4).u2(0xc1, fltCls).br(0x99, 'not_float')
      .aload(4).u2(0xc0, fltCls).u2(0xb6, fltVal).op(0x8d).dstore(8)
      .br(0xa7, 'have_double')
      // Check BigDecimal
      .label('not_float')
      .aload(4).u2(0xc1, bdCls).br(0x99, 'bad_type')
      .aload(4).u2(0xc0, bdCls).astore(6)
      .aload(6).u2(0xb6, bdSignum).br(0x9c, 'bd_pos')
      .iconst(1).istore(5)
      .label('bd_pos')
      .aload(6).u2(0xb6, bdAbs).astore(6)
      .br(0xa7, 'after_extract')
      .label('bad_type')
      .u2(0xbb, ifceCls).op(0x59).iload(1).aload(4).u2(0xb6, objGetClass).u2(0xb7, ifceInit).op(0xbf)

      .label('after_extract')
      // Compute sign prefix/suffix in locals 14/15
      .u2(0x13, emptyStr).astore(14)
      .u2(0x13, emptyStr).astore(15)
      .iload(5).br(0x99, 'sign_pos')
      .aload(0).u2(0xb4, flagsFld).iconst(128).op(0x7e).br(0x99, 'sign_minus')
      .u2(0x13, lparenStr).astore(14)
      .u2(0x13, rparenStr).astore(15)
      .br(0xa7, 'sign_done')
      .label('sign_minus')
      .u2(0x13, minusStr).astore(14)
      .br(0xa7, 'sign_done')
      .label('sign_pos')
      .aload(0).u2(0xb4, flagsFld).iconst(8).op(0x7e).br(0x99, 'sign_space')
      .u2(0x13, plusStr).astore(14)
      .br(0xa7, 'sign_done')
      .label('sign_space')
      .aload(0).u2(0xb4, flagsFld).iconst(16).op(0x7e).br(0x99, 'sign_done')
      .u2(0x13, spaceStr).astore(14)
      .label('sign_done')

      // Special NaN / Infinity
      .aload(7).br(0xc6, 'finite_path')
      .aload(0).iconst(-1).u2(0xb5, precFld)
      .aload(7).u2(0x13, nanStr).br(0xa6, 'do_inf')
      .aload(0).iload(2).aload(7).u2(0xb6, fmtGivenStr).op(0xb1)
      .label('do_inf')
      .u2(0xbb, sbCls).op(0x59).u2(0xb7, sbInit)
      .aload(14).u2(0xb6, sbAppS)
      .aload(7).u2(0xb6, sbAppS)
      .aload(15).u2(0xb6, sbAppS)
      .u2(0xb6, sbToStr).astore(13)
      .aload(0).iload(2).aload(13).u2(0xb6, fmtGivenStr).op(0xb1)

      // Finite path
      .label('finite_path')
      .aload(0).u2(0xb4, precFld).istore(10)
      .iload(10).br(0x9c, 'prec_ok')
      .iconst(6).istore(10)
      .label('prec_ok')
      .iload(3).istore(11) // useExp = scientific
      // Handle %g / %G
      .iload(1).iconst(103).br(0x9f, 'is_g')
      .iload(1).iconst(71).br(0xa0, 'not_g')
      .label('is_g')
      .iload(10).br(0x9a, 'g_sig_ok')
      .iconst(1).istore(10)
      .label('g_sig_ok')
      .aload(6).u2(0xbb, mcCls).op(0x59).iload(10).u2(0xb2, rmHalfUpFld).u2(0xb7, mcInit)
      .u2(0xb6, bdRound).astore(6)
      .aload(6).u2(0xb6, bdSignum).br(0x9a, 'g_nz')
      .aload(6).u2(0xb6, bdScale).br(0x9a, 'g_sci')
      .iconst(0).istore(18)
      .br(0xa7, 'g_exp_ready')
      .label('g_nz')
      .aload(6).u2(0xb6, bdPrec).aload(6).u2(0xb6, bdScale).op(0x64).iconst(1).op(0x64).istore(18)
      .label('g_exp_ready')
      .iload(18).iconst(-4).br(0xa1, 'g_sci')
      .iload(18).iload(10).br(0xa2, 'g_sci')
      // decimal form for %g: effPrec = max(sig - 1 - exp, 0)
      .iconst(0).istore(11)
      .iload(10).iconst(1).op(0x64).iload(18).op(0x64).istore(10)
      .iload(10).br(0x9c, 'not_g')
      .iconst(0).istore(10)
      .br(0xa7, 'not_g')
      .label('g_sci')
      .iconst(1).istore(11)
      .iload(10).iconst(1).op(0x64).istore(10)

      .label('not_g')
      .u2(0xbb, dfsCls).op(0x59).aload(0).u2(0xb4, localeFld).u2(0xb7, dfsInit).astore(12)
      .iload(11).br(0x9a, 'do_sci')
      // formatDecimalMag(absBd, prec, (flags & 4)!=0, (flags & 64)!=0, decSep, grpSep)
      .aload(6).iload(10)
      .aload(0).u2(0xb4, flagsFld).iconst(4).op(0x7e).br(0x99, 'sh0').iconst(1).br(0xa7, 'sh_end').label('sh0').iconst(0).label('sh_end')
      .aload(0).u2(0xb4, flagsFld).iconst(64).op(0x7e).br(0x99, 'gr0').iconst(1).br(0xa7, 'gr_end').label('gr0').iconst(0).label('gr_end')
      .aload(12).u2(0xb6, dfsDecSep)
      .aload(12).u2(0xb6, dfsGrpSep)
      .u2(0xb8, fmtDecMag).astore(13)
      .br(0xa7, 'have_mag')
      .label('do_sci')
      .aload(6).iload(10)
      .aload(0).u2(0xb4, flagsFld).iconst(4).op(0x7e).br(0x99, 'ssh0').iconst(1).br(0xa7, 'ssh_end').label('ssh0').iconst(0).label('ssh_end')
      .aload(12).u2(0xb6, dfsDecSep)
      .u2(0xb8, fmtSciMag).astore(13)

      .label('have_mag')
      .u2(0xbb, sbCls).op(0x59).u2(0xb7, sbInit).astore(16)
      .aload(16).aload(14).u2(0xb6, sbAppS).op(0x57)
      // Zero padding if (flags & 32) != 0
      .aload(0).u2(0xb4, flagsFld).iconst(32).op(0x7e).br(0x99, 'no_zpad')
      .aload(0).u2(0xb4, widthFld)
      .aload(14).u2(0xb6, strLen).aload(13).u2(0xb6, strLen).op(0x60).aload(15).u2(0xb6, strLen).op(0x60)
      .op(0x64).istore(17)
      .label('zpad_loop')
      .iload(17).br(0x9e, 'no_zpad')
      .aload(16).iconst(48).u2(0xb6, sbAppC).op(0x57)
      .iinc(17, -1).br(0xa7, 'zpad_loop')
      .label('no_zpad')
      .aload(16).aload(13).u2(0xb6, sbAppS).aload(15).u2(0xb6, sbAppS).op(0x57)
      .aload(0).iconst(-1).u2(0xb5, precFld)
      .aload(0).iload(2).aload(16).u2(0xb6, sbToStr).u2(0xb6, fmtGivenStr)
      .op(0xb1);

    cf.putMethod(0x0002, 'formatFloat', '(CZZ)V', 8, 19, c.build());
  }

  return cf.serialize();
}

// ============================================================================
// P1-5 + P2 (*Exact messages): TMath & TStrictMath
// ============================================================================
export function patchMathClass(buf, isStrict = false) {
  const cf = parseClassFile(buf);
  const dblBits = cf.memberRef(10, 'java/lang/Double', 'doubleToRawLongBits', '(D)J');
  const fltBits = cf.memberRef(10, 'java/lang/Float', 'floatToRawIntBits', '(F)I');
  const mathOwner = isStrict ? 'org/teavm/classlib/java/lang/TStrictMath' : 'org/teavm/classlib/java/lang/TMath';
  const copySignRef = cf.memberRef(10, mathOwner, 'copySign', '(DD)D');
  const absDRef = cf.memberRef(10, mathOwner, 'abs', '(D)D');

  // 1. round(double a): exact OpenJDK 21 bit-level algorithm
  {
    const expMask = cf.addLong(0x7ff0000000000000n);
    const sigMask = cf.addLong(0x000fffffffffffffn);
    const impBit = cf.addLong(0x0010000000000000n);
    const c1074 = cf.addLong(1074n);
    const cm64 = cf.addLong(-64n);
    // locals: 0/1=a, 2/3=longBits, 4/5=shift, 6/7=r
    const c = jvmCode()
      .dload(0).u2(0xb8, dblBits).lstore(2)
      .u2(0x14, c1074).lload(2).u2(0x14, expMask).op(0x7f).iconst(52).op(0x7b).op(0x65).lstore(4)
      .lload(4).u2(0x14, cm64).op(0x7f).op(0x09, 0x94).br(0x9a, 'fallback')
      .lload(2).u2(0x14, sigMask).op(0x7f).u2(0x14, impBit).op(0x81).lstore(6)
      .lload(2).op(0x09, 0x94).br(0x9c, 'pos')
      .lload(6).op(0x75).lstore(6)
      .label('pos')
      .lload(6).lload(4).op(0x88, 0x7b).op(0x0a, 0x61).iconst(1).op(0x7b).op(0xad)
      .label('fallback')
      .dload(0).op(0x8f, 0xad);
    cf.putMethod(0x0009, 'round', '(D)J', 6, 8, c.build());
  }

  // 2. round(float a): exact OpenJDK 21 bit-level algorithm
  {
    const expMask = cf.addInt(0x7f800000);
    const sigMask = cf.addInt(0x007fffff);
    const impBit = cf.addInt(0x00800000);
    // locals: 0=a, 1=intBits, 2=shift, 3=r
    const c = jvmCode()
      .fload(0).u2(0xb8, fltBits).istore(1)
      .iconst(149).iload(1).u2(0x13, expMask).op(0x7e).iconst(23).op(0x7a).op(0x64).istore(2)
      .iload(2).iconst(-32).op(0x7e).br(0x9a, 'fallback')
      .iload(1).u2(0x13, sigMask).op(0x7e).u2(0x13, impBit).op(0x80).istore(3)
      .iload(1).br(0x9c, 'pos')
      .iload(3).op(0x74).istore(3)
      .label('pos')
      .iload(3).iload(2).op(0x7a).iconst(1).op(0x60).iconst(1).op(0x7a).op(0xac)
      .label('fallback')
      .fload(0).op(0x8b, 0xac);
    cf.putMethod(0x0009, 'round', '(F)I', 4, 4, c.build());
  }

  // 3. rint(double a): IEEE 754 round-to-nearest-even preserving -0.0
  {
    const two52 = cf.addDouble(4503599627370496.0); // 2^52
    // locals: 0/1=a, 2/3=sign
    const c = jvmCode()
      .op(0x0f).dload(0).u2(0xb8, copySignRef).dstore(2) // sign = copySign(1.0, a)
      .dload(0).u2(0xb8, absDRef).dstore(0)             // a = abs(a)
      .dload(0).u2(0x14, two52).op(0x98).br(0x9c, 'done') // if (!(a < 2^52)) goto done
      .u2(0x14, two52).dload(0).op(0x63).u2(0x14, two52).op(0x67).dstore(0) // a = (2^52 + a) - 2^52
      .label('done')
      .dload(2).dload(0).op(0x6b, 0xaf);                // return sign * a
    cf.putMethod(0x0009, 'rint', '(D)D', 4, 4, c.build());
  }

  // 4. P2: Add OpenJDK messages ("integer overflow" / "long overflow") to *Exact methods
  const aeCls = cf.addClass('java/lang/ArithmeticException');
  const aeInitStr = cf.memberRef(10, 'java/lang/ArithmeticException', '<init>', '(Ljava/lang/String;)V');
  const intOvStr = cf.addString('integer overflow');
  const longOvStr = cf.addString('long overflow');

  const patchExactThrow = (name, desc, msgStr) => {
    const m = cf.findMethod(name, desc);
    if (!m) return;
    const codeAttr = m.attrs.find(a => cf.cp[a.nameIdx]?.val === 'Code');
    if (!codeAttr) return;
    const oldAeInit = cf.findMemberRef(10, 'java/lang/ArithmeticException', '<init>', '()V');
    if (oldAeInit < 0) return;
    // Helper static method that creates and returns ArithmeticException(msg) — 3B invokestatic replaces 3B invokespecial?
    // Even simpler: replace exact methods that exist cleanly if we want, OR add throwIntOverflow() / throwLongOverflow()!
    // Look at the bytecode pattern in TMath:
    //   new #aeCls (3B) ; dup (1B) ; invokespecial #oldAeInit (3B) ; athrow (1B) = 8 bytes!
    // Replace those 8 bytes IN PLACE with:
    //   invokestatic throwXxxOverflow()Ljava/lang/ArithmeticException; (3B) ; athrow (1B) ; nop x4 (4B) = 8 bytes!
    const helperName = msgStr === intOvStr ? '__e3_intOverflow' : '__e3_longOverflow';
    const helperDesc = '()Ljava/lang/ArithmeticException;';
    if (!cf.findMethod(helperName, helperDesc)) {
      const hc = jvmCode().u2(0xbb, aeCls).op(0x59).u2(0x13, msgStr).u2(0xb7, aeInitStr).op(0xb0);
      cf.putMethod(0x000a, helperName, helperDesc, 3, 0, hc.build());
    }
    const helperRef = cf.memberRef(10, mathOwner, helperName, helperDesc);
    const origAeCls = cf.cp.findIndex(e => e?.tag === 7 && cf.cp[e.raw.readUInt16BE(1)]?.val === 'java/lang/ArithmeticException');
    if (origAeCls < 0) return;
    const needle = Buffer.from([
      0xbb, (origAeCls >> 8) & 0xff, origAeCls & 0xff,
      0x59,
      0xb7, (oldAeInit >> 8) & 0xff, oldAeInit & 0xff,
      0xbf,
    ]);
    const codeLen = codeAttr.data.readUInt32BE(4);
    const code = codeAttr.data.subarray(8, 8 + codeLen);
    let idx = code.indexOf(needle);
    while (idx >= 0) {
      code[idx] = 0xb8; code[idx + 1] = (helperRef >> 8) & 0xff; code[idx + 2] = helperRef & 0xff;
      code[idx + 3] = 0xbf;
      code[idx + 4] = 0x00; code[idx + 5] = 0x00; code[idx + 6] = 0x00; code[idx + 7] = 0x00;
      idx = code.indexOf(needle, idx + 8);
    }
  };
  for (const [n, d] of [
    ['addExact', '(II)I'], ['subtractExact', '(II)I'], ['multiplyExact', '(II)I'],
    ['incrementExact', '(I)I'], ['decrementExact', '(I)I'], ['negateExact', '(I)I'],
    ['toIntExact', '(J)I'], ['divideExact', '(II)I'],
  ]) patchExactThrow(n, d, intOvStr);
  for (const [n, d] of [
    ['addExact', '(JJ)J'], ['subtractExact', '(JJ)J'], ['multiplyExact', '(JJ)J'],
    ['multiplyExact', '(JI)J'], ['incrementExact', '(J)J'], ['decrementExact', '(J)J'],
    ['negateExact', '(J)J'], ['divideExact', '(JJ)J'],
  ]) patchExactThrow(n, d, longOvStr);

  // 5. Exact IEEE-754 floating-point remainder helpers (__e3_drem, __e3_frem) for user bytecode rewrite
  if (!isStrict) {
    const longBitsToDbl = cf.memberRef(10, 'java/lang/Double', 'longBitsToDouble', '(J)D');
    const signMask = cf.addLong(-9223372036854775808n); // 0x8000000000000000L
    const absMask = cf.addLong(0x7fffffffffffffffn);
    const infBits = cf.addLong(0x7ff0000000000000n);
    const mantMask = cf.addLong(0x000fffffffffffffn);
    const impBit = cf.addLong(0x0010000000000000n);
    const nanDbl = cf.addDouble(Number.NaN);
    // locals: 0/1=a, 2/3=b, 4/5=ia, 6/7=ib, 8/9=sign, 10=ea/n, 11=eb
    const c = jvmCode()
      .dload(0).u2(0xb8, dblBits).lstore(4)
      .lload(4).u2(0x14, signMask).op(0x7f).lstore(8)
      .lload(4).u2(0x14, absMask).op(0x7f).lstore(4)
      .dload(2).u2(0xb8, dblBits).u2(0x14, absMask).op(0x7f).lstore(6)
      // if (ib == 0 || ia >= INF_BITS || ib > INF_BITS) return NaN
      .lload(6).op(0x09, 0x94).br(0x99, 'ret_nan')
      .lload(4).u2(0x14, infBits).op(0x94).br(0x9c, 'ret_nan')
      .lload(6).u2(0x14, infBits).op(0x94).br(0x9d, 'ret_nan')
      // if (ia < ib) return a
      .lload(4).lload(6).op(0x94).br(0x9c, 'not_lt')
      .dload(0).op(0xaf)
      .label('not_lt')
      // if (ia == ib) return copySign(0.0, a)
      .lload(4).lload(6).op(0x94).br(0x9a, 'reduce')
      .lload(8).u2(0xb8, longBitsToDbl).op(0xaf)
      .label('ret_nan')
      .u2(0x14, nanDbl).op(0xaf)
      .label('reduce')
      // ea = (int)(ia >>> 52); normalize subnormal a
      .lload(4).iconst(52).op(0x7d, 0x88).istore(10)
      .iload(10).br(0x9a, 'norm_a')
      .iconst(1).istore(10)
      .label('sub_a')
      .lload(4).u2(0x14, impBit).op(0x7f, 0x09, 0x94).br(0x9a, 'got_a')
      .lload(4).iconst(1).op(0x79).lstore(4)
      .iinc(10, -1).br(0xa7, 'sub_a')
      .label('norm_a')
      .lload(4).u2(0x14, mantMask).op(0x7f).u2(0x14, impBit).op(0x81).lstore(4)
      .label('got_a')
      // eb = (int)(ib >>> 52); normalize subnormal b
      .lload(6).iconst(52).op(0x7d, 0x88).istore(11)
      .iload(11).br(0x9a, 'norm_b')
      .iconst(1).istore(11)
      .label('sub_b')
      .lload(6).u2(0x14, impBit).op(0x7f, 0x09, 0x94).br(0x9a, 'got_b')
      .lload(6).iconst(1).op(0x79).lstore(6)
      .iinc(11, -1).br(0xa7, 'sub_b')
      .label('norm_b')
      .lload(6).u2(0x14, mantMask).op(0x7f).u2(0x14, impBit).op(0x81).lstore(6)
      .label('got_b')
      // n = ea - eb in local 10
      .iload(10).iload(11).op(0x64).istore(10)
      .label('loop')
      .iload(10).br(0x9e, 'final_step')
      .lload(4).lload(6).op(0x94).br(0x9b, 'no_sub')
      .lload(4).lload(6).op(0x65).lstore(4)
      .label('no_sub')
      .lload(4).op(0x09, 0x94).br(0x9a, 'shift_next')
      .lload(8).u2(0xb8, longBitsToDbl).op(0xaf)
      .label('shift_next')
      .lload(4).iconst(1).op(0x79).lstore(4)
      .iinc(10, -1).br(0xa7, 'loop')
      .label('final_step')
      .lload(4).lload(6).op(0x94).br(0x9b, 'check_zero')
      .lload(4).lload(6).op(0x65).lstore(4)
      .label('check_zero')
      .lload(4).op(0x09, 0x94).br(0x9a, 'norm_res')
      .lload(8).u2(0xb8, longBitsToDbl).op(0xaf)
      .label('norm_res')
      .lload(4).u2(0x14, impBit).op(0x7f, 0x09, 0x94).br(0x9a, 'repack')
      .lload(4).iconst(1).op(0x79).lstore(4)
      .iinc(11, -1).br(0xa7, 'norm_res')
      .label('repack')
      .iload(11).br(0x9e, 'repack_sub')
      .lload(8).iload(11).op(0x85).iconst(52).op(0x79, 0x81).lload(4).u2(0x14, mantMask).op(0x7f, 0x81)
      .u2(0xb8, longBitsToDbl).op(0xaf)
      .label('repack_sub')
      .lload(8).lload(4).iconst(1).iload(11).op(0x64, 0x7d, 0x81)
      .u2(0xb8, longBitsToDbl).op(0xaf);
    cf.putMethod(0x0009, '__e3_drem', '(DD)D', 6, 12, c.build());

    const dremRef = cf.memberRef(10, mathOwner, '__e3_drem', '(DD)D');
    const fc = jvmCode()
      .fload(0).op(0x8d)
      .fload(1).op(0x8d)
      .u2(0xb8, dremRef).op(0x90, 0xae);
    cf.putMethod(0x0009, '__e3_frem', '(FF)F', 4, 2, fc.build());
  }

  return cf.serialize();
}

// ============================================================================
// P1-6: TPattern.split(CharSequence, int) — skip leading empty string on 0-width match at 0
// ============================================================================
export function patchPatternSplit(buf) {
  const cf = parseClassFile(buf);
  const m = cf.findMethod('split', '(Ljava/lang/CharSequence;I)[Ljava/lang/String;');
  if (!m) throw new Error('Unexpected TPattern: missing split(CharSequence, int)');
  const alCls = cf.addClass('java/util/ArrayList');
  const alInit = cf.memberRef(10, 'java/util/ArrayList', '<init>', '()V');
  const alAdd = cf.memberRef(10, 'java/util/ArrayList', 'add', '(Ljava/lang/Object;)Z');
  const alGet = cf.memberRef(10, 'java/util/ArrayList', 'get', '(I)Ljava/lang/Object;');
  const alRem = cf.memberRef(10, 'java/util/ArrayList', 'remove', '(I)Ljava/lang/Object;');
  const alToArr = cf.memberRef(10, 'java/util/ArrayList', 'toArray', '([Ljava/lang/Object;)[Ljava/lang/Object;');
  const matcherRef = cf.memberRef(10, 'org/teavm/classlib/java/util/regex/TPattern', 'matcher', '(Ljava/lang/CharSequence;)Lorg/teavm/classlib/java/util/regex/TMatcher;');
  const findRef = cf.memberRef(10, 'org/teavm/classlib/java/util/regex/TMatcher', 'find', '()Z');
  const startRef = cf.memberRef(10, 'org/teavm/classlib/java/util/regex/TMatcher', 'start', '()I');
  const endRef = cf.memberRef(10, 'org/teavm/classlib/java/util/regex/TMatcher', 'end', '()I');
  const csLen = cf.memberRef(11, 'java/lang/CharSequence', 'length', '()I');
  const csSub = cf.memberRef(11, 'java/lang/CharSequence', 'subSequence', '(II)Ljava/lang/CharSequence;');
  const csToStr = cf.memberRef(11, 'java/lang/CharSequence', 'toString', '()Ljava/lang/String;');
  const strCls = cf.addClass('java/lang/String');
  const strArrCls = cf.addClass('[Ljava/lang/String;');
  const strLen = cf.memberRef(10, 'java/lang/String', 'length', '()I');
  const emptyStr = cf.addString('');

  // locals: 0=this, 1=input, 2=limit, 3=list, 4=m, 5=count, 6=index, 7=mStart, 8=mEnd
  const c = jvmCode()
    .aload(1).iface(csLen, 1).br(0x9a, 'nonempty')
    .iconst(1).u2(0xbd, strCls).op(0x59).iconst(0).u2(0x13, emptyStr).op(0x53).op(0xb0)
    .label('nonempty')
    .u2(0xbb, alCls).op(0x59).u2(0xb7, alInit).astore(3)
    .aload(0).aload(1).u2(0xb6, matcherRef).astore(4)
    .iconst(0).istore(5)
    .iconst(0).istore(6)
    .label('loop')
    .aload(4).u2(0xb6, findRef).br(0x99, 'after_loop')
    .iload(5).iconst(1).op(0x60).iload(2).br(0xa1, 'do_add')
    .iload(2).br(0x9d, 'after_loop')
    .label('do_add')
    .aload(4).u2(0xb6, startRef).istore(7)
    .aload(4).u2(0xb6, endRef).istore(8)
    // OpenJDK 8+: skip zero-width match at the very beginning of input (index==0 && start==0 && end==0)
    .iload(6).br(0x9a, 'not_lead_zw')
    .iload(7).br(0x9a, 'not_lead_zw')
    .iload(8).br(0x99, 'loop')
    .label('not_lead_zw')
    .aload(3).aload(1).iload(6).iload(7).iface(csSub, 3).iface(csToStr, 1).u2(0xb6, alAdd).op(0x57)
    .iload(8).istore(6)
    .iinc(5, 1)
    .br(0xa7, 'loop')
    .label('after_loop')
    .aload(3).aload(1).iload(6).aload(1).iface(csLen, 1).iface(csSub, 3).iface(csToStr, 1).u2(0xb6, alAdd).op(0x57)
    .iinc(5, 1)
    .iload(2).br(0x9a, 'finish')
    .label('trim')
    .iinc(5, -1)
    .iload(5).br(0x9b, 'finish')
    .aload(3).iload(5).u2(0xb6, alGet).u2(0xc0, strCls).u2(0xb6, strLen).br(0x9a, 'trim_done')
    .aload(3).iload(5).u2(0xb6, alRem).op(0x57)
    .br(0xa7, 'trim')
    .label('trim_done')
    .iinc(5, 1)
    .label('finish')
    .aload(3).iload(5).br(0x9c, 'sz_ok').iconst(0).br(0xa7, 'mk_arr').label('sz_ok').iload(5).label('mk_arr')
    .u2(0xbd, strCls).u2(0xb6, alToArr).u2(0xc0, strArrCls).op(0xb0);

  cf.putMethod(m.access, 'split', '(Ljava/lang/CharSequence;I)[Ljava/lang/String;', 5, 9, c.build());
  return cf.serialize();
}

// ============================================================================
// P1-7: TRandom.nextInt(int) + setSeed + TRandomGenerator.nextInt(int, int)
// ============================================================================
export function patchRandomClass(buf) {
  const cf = parseClassFile(buf);
  const selfName = 'org/teavm/classlib/java/util/TRandom';
  const nextRef = cf.memberRef(10, selfName, 'next', '(I)I');
  const seedFld = cf.memberRef(9, selfName, 'seed', 'J');
  const haveGaussFld = cf.memberRef(9, selfName, 'haveStoredGaussian', 'Z');
  const iaeCls = cf.addClass('java/lang/IllegalArgumentException');
  const iaeInit = cf.memberRef(10, 'java/lang/IllegalArgumentException', '<init>', '(Ljava/lang/String;)V');
  const boundMsg = cf.addString('bound must be positive');

  // 1. Add OpenJDK 21 Random.nextInt(int bound)
  {
    // locals: 0=this, 1=bound, 2=r, 3=m, 4=u
    const c = jvmCode()
      .iload(1).br(0x9d, 'bound_ok')
      .u2(0xbb, iaeCls).op(0x59).u2(0x13, boundMsg).u2(0xb7, iaeInit).op(0xbf)
      .label('bound_ok')
      .aload(0).iconst(31).u2(0xb6, nextRef).istore(2)
      .iload(1).iconst(1).op(0x64).istore(3)
      .iload(1).iload(3).op(0x7e).br(0x9a, 'non_pow2')
      // Power of two: (int)((bound * (long)r) >> 31)
      .iload(1).op(0x85).iload(2).op(0x85).op(0x69).iconst(31).op(0x7b).op(0x88).istore(2)
      .iload(2).op(0xac)
      .label('non_pow2')
      .iload(2).istore(4)
      .label('rej')
      .iload(4).iload(4).iload(1).op(0x70).op(0x59).istore(2).op(0x64).iload(3).op(0x60).br(0x9c, 'done')
      .aload(0).iconst(31).u2(0xb6, nextRef).istore(4)
      .br(0xa7, 'rej')
      .label('done')
      .iload(2).op(0xac);
    cf.putMethod(0x0001, 'nextInt', '(I)I', 5, 5, c.build());
  }

  // 2. Patch setSeed(long) to also clear haveStoredGaussian = false
  {
    const mult = cf.addLong(25214903917n);
    const mask = cf.addLong(281474976710655n);
    const c = jvmCode()
      .aload(0).lload(1).u2(0x14, mult).op(0x83).u2(0x14, mask).op(0x7f).u2(0xb5, seedFld)
      .aload(0).iconst(0).u2(0xb5, haveGaussFld)
      .op(0xb1);
    cf.putMethod(0x0001, 'setSeed', '(J)V', 5, 3, c.build());
  }

  // 3. Patch nextBytes(byte[]) to match OpenJDK 21 Random: consume each nextInt() 4 bytes low-first
  {
    const nextInt0Ref = cf.memberRef(10, selfName, 'nextInt', '()I');
    // locals: 0=this, 1=bytes, 2=i, 3=len, 4=rnd, 5=n
    const c = jvmCode()
      .iconst(0).istore(2)
      .aload(1).op(0xbe).istore(3)
      .label('outer')
      .iload(2).iload(3).br(0xa2, 'done')
      .aload(0).u2(0xb6, nextInt0Ref).istore(4)
      .iload(3).iload(2).op(0x64).istore(5)
      .iload(5).iconst(4).br(0xa4, 'inner')
      .iconst(4).istore(5)
      .label('inner')
      .iload(5).br(0x9e, 'outer')
      .aload(1).iload(2).iinc(2, 1).iload(4).op(0x91, 0x54)
      .iload(4).iconst(8).op(0x7a).istore(4)
      .iinc(5, -1).br(0xa7, 'inner')
      .label('done')
      .op(0xb1);
    cf.putMethod(0x0001, 'nextBytes', '([B)V', 3, 6, c.build());
  }

  return cf.serialize();
}

export function patchRandomGeneratorClass(buf) {
  const cf = parseClassFile(buf);
  const selfName = 'org/teavm/classlib/java/util/random/TRandomGenerator';
  const checkRangeRef = cf.memberRef(10, 'org/teavm/classlib/impl/RandomUtils', 'checkRange', '(II)V');
  const nextInt0Ref = cf.memberRef(11, selfName, 'nextInt', '()I');

  // OpenJDK 21 RandomSupport.boundedNextInt(this, origin, bound):
  //   checkRange(origin, bound);
  //   int r = nextInt();
  //   int n = bound - origin, m = n - 1;
  //   if ((n & m) == 0) return (r & m) + origin;
  //   if (n > 0) {
  //     for (int u = r >>> 1; u + m - (r = u % n) < 0; u = nextInt() >>> 1);
  //     return r + origin;
  //   }
  //   while (r < origin || r >= bound) r = nextInt();
  //   return r;
  // locals: 0=this, 1=origin, 2=bound, 3=r, 4=n, 5=m, 6=u
  const c = jvmCode()
    .iload(1).iload(2).u2(0xb8, checkRangeRef)
    .aload(0).iface(nextInt0Ref, 1).istore(3)
    .iload(2).iload(1).op(0x64).istore(4)
    .iload(4).iconst(1).op(0x64).istore(5)
    .iload(4).iload(5).op(0x7e).br(0x9a, 'not_pow2')
    .iload(3).iload(5).op(0x7e).iload(1).op(0x60).op(0xac)
    .label('not_pow2')
    .iload(4).br(0x9e, 'full_range')
    .iload(3).iconst(1).op(0x7c).istore(6)
    .label('rej')
    .iload(6).iload(5).op(0x60).iload(6).iload(4).op(0x70).op(0x59).istore(3).op(0x64).br(0x9c, 'ret_pos')
    .aload(0).iface(nextInt0Ref, 1).iconst(1).op(0x7c).istore(6)
    .br(0xa7, 'rej')
    .label('ret_pos')
    .iload(3).iload(1).op(0x60).op(0xac)
    .label('full_range')
    .iload(3).iload(1).br(0xa1, 'next_full')
    .iload(3).iload(2).br(0xa1, 'ret_full')
    .label('next_full')
    .aload(0).iface(nextInt0Ref, 1).istore(3)
    .br(0xa7, 'full_range')
    .label('ret_full')
    .iload(3).op(0xac);

  cf.putMethod(0x0001, 'nextInt', '(II)I', 5, 7, c.build());

  // Fix default RandomGenerator.nextBytes(byte[]) to shift rnd >>>= 8 across 8 bytes from nextLong()
  {
    const nextLong0Ref = cf.memberRef(11, selfName, 'nextLong', '()J');
    // locals: 0=this, 1=bytes, 2=i, 3=len, 4/5=rnd, 6=n
    const nb = jvmCode()
      .iconst(0).istore(2)
      .aload(1).op(0xbe).istore(3)
      .label('outer')
      .iload(2).iload(3).br(0xa2, 'done')
      .aload(0).iface(nextLong0Ref, 1).lstore(4)
      .iload(3).iload(2).op(0x64).istore(6)
      .iload(6).iconst(8).br(0xa4, 'inner')
      .iconst(8).istore(6)
      .label('inner')
      .iload(6).br(0x9e, 'outer')
      .aload(1).iload(2).iinc(2, 1).lload(4).op(0x88, 0x91, 0x54)
      .lload(4).iconst(8).op(0x7d).lstore(4)
      .iinc(6, -1).br(0xa7, 'inner')
      .label('done')
      .op(0xb1);
    cf.putMethod(0x0001, 'nextBytes', '([B)V', 4, 7, nb.build());
  }

  return cf.serialize();
}

// ============================================================================
// P1-8: THashMap (merge, compute, computeIfAbsent head-insert + Map ctor) & THashSet (JDK 21 cap)
// ============================================================================
export function extendHashMapClass(cf) {
  const selfName = 'org/teavm/classlib/java/util/THashMap';
  const entryName = 'org/teavm/classlib/java/util/THashMap$HashEntry';
  const entryDesc = `L${entryName};`;
  const elemDataFld = cf.memberRef(9, selfName, 'elementData', `[${entryDesc}`);
  const elemCntFld = cf.memberRef(9, selfName, 'elementCount', 'I');
  const modCntFld = cf.memberRef(9, selfName, 'modCount', 'I');
  const threshFld = cf.memberRef(9, selfName, 'threshold', 'I');
  const entryCls = cf.addClass(entryName);
  const entryInit = cf.memberRef(10, entryName, '<init>', '(Ljava/lang/Object;I)V');
  const entryNextFld = cf.memberRef(9, entryName, 'next', entryDesc);
  const entryValFld = cf.memberRef(9, entryName, 'value', 'Ljava/lang/Object;');
  const spreadRef = cf.memberRef(10, selfName, 'spreadHash', '(Ljava/lang/Object;)I');
  const entryByKeyRef = cf.memberRef(10, selfName, 'entryByKey', `(Ljava/lang/Object;)${entryDesc}`);
  const findNullRef = cf.memberRef(10, selfName, 'findNullKeyEntry', `()${entryDesc}`);
  const removeEntryRef = cf.memberRef(10, selfName, 'removeEntry', `(${entryDesc})V`);
  const rehash0Ref = cf.memberRef(10, selfName, 'rehash', '()V');
  const reqNonNullRef = cf.memberRef(10, 'java/util/Objects', 'requireNonNull', '(Ljava/lang/Object;)Ljava/lang/Object;');
  const biFnApply = cf.memberRef(11, 'java/util/function/BiFunction', 'apply', '(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;');
  const fnApply = cf.memberRef(11, 'java/util/function/Function', 'apply', '(Ljava/lang/Object;)Ljava/lang/Object;');
  const lhmCls = cf.addClass('org/teavm/classlib/java/util/TLinkedHashMap');
  const getRef = cf.memberRef(10, selfName, 'get', '(Ljava/lang/Object;)Ljava/lang/Object;');
  const putRef = cf.memberRef(10, selfName, 'put', '(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;');
  const removeRef = cf.memberRef(10, selfName, 'remove', '(Ljava/lang/Object;)Ljava/lang/Object;');
  const containsKeyRef = cf.memberRef(10, selfName, 'containsKey', '(Ljava/lang/Object;)Z');

  // 0. Add private boolean __e3_defaultEmpty field so default new HashMap() + putAll(small) matches OpenJDK 21 table sizing
  cf.fields.push({ access: 0x0002, nameIdx: cf.addUtf8('__e3_defaultEmpty'), descIdx: cf.addUtf8('Z'), attrs: [] });
  const defEmptyFld = cf.memberRef(9, selfName, '__e3_defaultEmpty', 'Z');
  const loadFactorFld = cf.memberRef(9, selfName, 'loadFactor', 'F');
  const calcCapRef = cf.memberRef(10, selfName, 'calculateCapacity', '(I)I');
  const newArrRef = cf.memberRef(10, selfName, 'newElementArray', `(I)[${entryDesc}`);
  const compThreshRef = cf.memberRef(10, selfName, 'computeThreshold', '()V');
  const putImplRef = cf.memberRef(10, selfName, 'putImpl', '(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;');
  const mapSize = cf.memberRef(11, 'org/teavm/classlib/java/util/TMap', 'size', '()I');
  const mapEntrySet = cf.memberRef(11, 'org/teavm/classlib/java/util/TMap', 'entrySet', '()Lorg/teavm/classlib/java/util/TSet;');
  const setIter = cf.memberRef(11, 'org/teavm/classlib/java/util/TSet', 'iterator', '()Lorg/teavm/classlib/java/util/TIterator;');
  const iterHasNext = cf.memberRef(11, 'org/teavm/classlib/java/util/TIterator', 'hasNext', '()Z');
  const iterNext = cf.memberRef(11, 'org/teavm/classlib/java/util/TIterator', 'next', '()Ljava/lang/Object;');
  const mapEntryCls = cf.addClass('org/teavm/classlib/java/util/TMap$Entry');
  const mapEntryKey = cf.memberRef(11, 'org/teavm/classlib/java/util/TMap$Entry', 'getKey', '()Ljava/lang/Object;');
  const mapEntryVal = cf.memberRef(11, 'org/teavm/classlib/java/util/TMap$Entry', 'getValue', '()Ljava/lang/Object;');
  const initInt = cf.memberRef(10, selfName, '<init>', '(I)V');
  const putAllImpl = cf.memberRef(10, selfName, 'putAllImpl', '(Lorg/teavm/classlib/java/util/TMap;)V');
  const mathCeil = cf.memberRef(10, 'java/lang/Math', 'ceil', '(D)D');
  const d075 = cf.addDouble(0.75);
  const dMaxCap = cf.addDouble(1073741824.0);

  // 0a. Patch calculateCapacity(int) so 0 -> 1 (matching OpenJDK 21 tableSizeFor(0) == 1 for new HashMap(0))
  {
    const maxCap = cf.addInt(1073741824);
    // locals: 0=x
    const c = jvmCode()
      .iload(0).u2(0x13, maxCap).br(0xa1, 'lt_max')
      .u2(0x13, maxCap).op(0xac)
      .label('lt_max')
      .iload(0).iconst(1).br(0xa3, 'gt_one')
      .iconst(1).op(0xac)
      .label('gt_one')
      .iinc(0, -1)
      .iload(0).iload(0).iconst(1).op(0x7c, 0x80).istore(0)
      .iload(0).iload(0).iconst(2).op(0x7c, 0x80).istore(0)
      .iload(0).iload(0).iconst(4).op(0x7c, 0x80).istore(0)
      .iload(0).iload(0).iconst(8).op(0x7c, 0x80).istore(0)
      .iload(0).iload(0).iconst(16).op(0x7c, 0x80).istore(0)
      .iinc(0, 1)
      .iload(0).op(0xac);
    cf.putMethod(0x000a, 'calculateCapacity', '(I)I', 3, 1, c.build());
  }

  // 0b. Patch THashMap() default constructor to mark __e3_defaultEmpty = true
  {
    const c = jvmCode()
      .aload(0).iconst(16).u2(0xb7, initInt)
      .aload(0).iconst(1).u2(0xb5, defEmptyFld)
      .op(0xb1);
    cf.putMethod(0x0001, '<init>', '()V', 2, 1, c.build());
  }

  // 1. Update THashMap(TMap) constructor to use JDK 21 sizing: tableSizeFor(ceil(size / 0.75)) with no 16-entry floor
  {
    // locals: 0=this, 1=map, 2=s/cap, 3/4=dt
    const c = jvmCode()
      .aload(1).iface(mapSize, 1).istore(2)
      .iload(2).br(0x9d, 'non_empty')
      .aload(0).iconst(16).u2(0xb7, initInt)
      .aload(0).iconst(1).u2(0xb5, defEmptyFld)
      .op(0xb1)
      .label('non_empty')
      .iload(2).op(0x87).u2(0x14, d075).op(0x6f).u2(0xb8, mathCeil).dstore(3)
      .dload(3).u2(0x14, dMaxCap).op(0x97).br(0x9b, 'lt_max')
      .iconst(1073741824).istore(2)
      .br(0xa7, 'do_init')
      .label('lt_max')
      .dload(3).op(0x8e).istore(2)
      .label('do_init')
      .aload(0).iload(2).u2(0xb7, initInt)
      .aload(0).aload(1).u2(0xb6, putAllImpl)
      .op(0xb1);
    cf.putMethod(0x0001, '<init>', '(Lorg/teavm/classlib/java/util/TMap;)V', 4, 5, c.build());
  }

  // 1b. Patch putAllImpl(TMap) to match OpenJDK 21 putMapEntries sizing on both empty and non-empty maps
  {
    // locals: 0=this, 1=map, 2=s/t, 3/4=dt, 5=it, 6=entry
    const c = jvmCode()
      .aload(1).iface(mapSize, 1).istore(2)
      .iload(2).br(0x9e, 'done')
      .aload(0).u2(0xb4, elemCntFld).br(0x9a, 'non_empty')
      .aload(0).u2(0xb4, modCntFld).br(0x9a, 'non_empty')
      // Fresh empty map (equivalent to table == null in OpenJDK 21)
      .iload(2).op(0x87).aload(0).u2(0xb4, loadFactorFld).op(0x8d, 0x6f).u2(0xb8, mathCeil).dstore(3)
      .dload(3).u2(0x14, dMaxCap).op(0x97).br(0x9b, 'pa_lt_max')
      .iconst(1073741824).istore(2)
      .br(0xa7, 'pa_calc')
      .label('pa_lt_max')
      .dload(3).op(0x8e).istore(2)
      .label('pa_calc')
      .iload(2).u2(0xb8, calcCapRef).istore(2)
      .aload(0).u2(0xb4, defEmptyFld).br(0x9a, 'pa_alloc')
      .iload(2).aload(0).u2(0xb4, elemDataFld).op(0xbe).br(0xa4, 'pa_clear_flag')
      .label('pa_alloc')
      .aload(0).aload(0).iload(2).u2(0xb6, newArrRef).u2(0xb5, elemDataFld)
      .aload(0).u2(0xb6, compThreshRef)
      .label('pa_clear_flag')
      .aload(0).iconst(0).u2(0xb5, defEmptyFld)
      .br(0xa7, 'pa_loop_init')
      .label('non_empty')
      .iload(2).aload(0).u2(0xb4, threshFld).br(0xa4, 'pa_loop_init')
      .aload(0).u2(0xb6, rehash0Ref)
      .label('pa_loop_init')
      .aload(1).iface(mapEntrySet, 1).iface(setIter, 1).astore(5)
      .label('pa_loop')
      .aload(5).iface(iterHasNext, 1).br(0x99, 'done')
      .aload(5).iface(iterNext, 1).u2(0xc0, mapEntryCls).astore(6)
      .aload(0).aload(6).iface(mapEntryKey, 1).aload(6).iface(mapEntryVal, 1).u2(0xb6, putImplRef).op(0x57)
      .br(0xa7, 'pa_loop')
      .label('done')
      .op(0xb1);
    cf.putMethod(0x0000, 'putAllImpl', '(Lorg/teavm/classlib/java/util/TMap;)V', 4, 7, c.build());
  }

  // 2. Helper: findAnyEntry(Object key) -> HashEntry (handles null key cleanly)
  {
    const c = jvmCode()
      .aload(1).br(0xc7, 'nonnull')
      .aload(0).u2(0xb6, findNullRef).op(0xb0)
      .label('nonnull')
      .aload(0).aload(1).u2(0xb6, entryByKeyRef).op(0xb0);
    cf.putMethod(0x0002, '__e3_findEntry', `(Ljava/lang/Object;)${entryDesc}`, 2, 2, c.build());
  }
  const findAnyRef = cf.memberRef(10, selfName, '__e3_findEntry', `(Ljava/lang/Object;)${entryDesc}`);

  // 3. Helper: __e3_insertHead(Object key, Object value) -> void
  // Inserts a new entry at bucket HEAD without post-insert resize (OpenJDK 21 merge/compute/computeIfAbsent
  // check `size > threshold` BEFORE lookup/insertion and only increment `size` afterwards).
  {
    // locals: 0=this, 1=key, 2=val, 3=hash, 4=idx, 5=entry
    const c = jvmCode()
      .aload(1).u2(0xb8, spreadRef).istore(3)
      .iload(3).aload(0).u2(0xb4, elemDataFld).op(0xbe).iconst(1).op(0x64).op(0x7e).istore(4)
      .u2(0xbb, entryCls).op(0x59).aload(1).iload(3).u2(0xb7, entryInit).astore(5)
      .aload(5).aload(2).u2(0xb5, entryValFld)
      .aload(5).aload(0).u2(0xb4, elemDataFld).iload(4).op(0x32).u2(0xb5, entryNextFld)
      .aload(0).u2(0xb4, elemDataFld).iload(4).aload(5).op(0x53)
      .aload(0).op(0x59).u2(0xb4, modCntFld).iconst(1).op(0x60).u2(0xb5, modCntFld)
      .aload(0).op(0x59).u2(0xb4, elemCntFld).iconst(1).op(0x60).u2(0xb5, elemCntFld)
      .op(0xb1);
    cf.putMethod(0x0002, '__e3_insertHead', '(Ljava/lang/Object;Ljava/lang/Object;)V', 4, 6, c.build());
  }
  const insertHeadRef = cf.memberRef(10, selfName, '__e3_insertHead', '(Ljava/lang/Object;Ljava/lang/Object;)V');

  // 4. merge(K key, V value, BiFunction<? super V, ? super V, ? extends V> remappingFunction) -> V
  {
    // locals: 0=this, 1=key, 2=value, 3=fn, 4=entry/old, 5=newVal
    const c = jvmCode()
      .aload(2).u2(0xb8, reqNonNullRef).op(0x57)
      .aload(3).u2(0xb8, reqNonNullRef).op(0x57)
      .aload(0).u2(0xc1, lhmCls).br(0x99, 'plain')
      // LinkedHashMap path: preserve linked-list order via get/put/remove
      .aload(0).aload(1).u2(0xb6, getRef).astore(4)
      .aload(4).br(0xc6, 'lhm_old_null')
      .aload(3).aload(4).aload(2).iface(biFnApply, 3).astore(5)
      .br(0xa7, 'lhm_have_new')
      .label('lhm_old_null')
      .aload(2).astore(5)
      .label('lhm_have_new')
      .aload(5).br(0xc6, 'lhm_rem')
      .aload(0).aload(1).aload(5).u2(0xb6, putRef).op(0x57)
      .aload(5).op(0xb0)
      .label('lhm_rem')
      .aload(0).aload(1).u2(0xb6, removeRef).op(0x57)
      .op(0x01, 0xb0)
      .label('plain')
      .aload(0).u2(0xb4, elemCntFld).aload(0).u2(0xb4, threshFld).br(0xa4, 'm_no_resize')
      .aload(0).u2(0xb6, rehash0Ref)
      .label('m_no_resize')
      .aload(0).aload(1).u2(0xb7, findAnyRef).astore(4)
      .aload(4).br(0xc6, 'absent')
      .aload(4).u2(0xb4, entryValFld).br(0xc6, 'old_null')
      .aload(3).aload(4).u2(0xb4, entryValFld).aload(2).iface(biFnApply, 3).astore(5)
      .br(0xa7, 'have_new')
      .label('old_null')
      .aload(2).astore(5)
      .label('have_new')
      .aload(5).br(0xc6, 'do_remove')
      .aload(4).aload(5).u2(0xb5, entryValFld)
      .aload(5).op(0xb0)
      .label('do_remove')
      .aload(0).aload(4).u2(0xb6, removeEntryRef)
      .op(0x01, 0xb0)
      .label('absent')
      .aload(0).aload(1).aload(2).u2(0xb7, insertHeadRef)
      .aload(2).op(0xb0);
    cf.putMethod(0x0001, 'merge', '(Ljava/lang/Object;Ljava/lang/Object;Ljava/util/function/BiFunction;)Ljava/lang/Object;', 4, 6, c.build());
  }

  // 5. compute(K key, BiFunction<? super K, ? super V, ? extends V> remappingFunction) -> V
  {
    // locals: 0=this, 1=key, 2=fn, 3=entry, 4=oldVal, 5=newVal
    const c = jvmCode()
      .aload(2).u2(0xb8, reqNonNullRef).op(0x57)
      .aload(0).u2(0xc1, lhmCls).br(0x99, 'plain')
      .aload(0).aload(1).u2(0xb6, getRef).astore(4)
      .aload(2).aload(1).aload(4).iface(biFnApply, 3).astore(5)
      .aload(5).br(0xc6, 'lhm_null')
      .aload(0).aload(1).aload(5).u2(0xb6, putRef).op(0x57)
      .aload(5).op(0xb0)
      .label('lhm_null')
      .aload(4).br(0xc7, 'lhm_rem')
      .aload(0).aload(1).u2(0xb6, containsKeyRef).br(0x99, 'lhm_ret_null')
      .label('lhm_rem')
      .aload(0).aload(1).u2(0xb6, removeRef).op(0x57)
      .label('lhm_ret_null')
      .op(0x01, 0xb0)
      .label('plain')
      .aload(0).u2(0xb4, elemCntFld).aload(0).u2(0xb4, threshFld).br(0xa4, 'c_no_resize')
      .aload(0).u2(0xb6, rehash0Ref)
      .label('c_no_resize')
      .aload(0).aload(1).u2(0xb7, findAnyRef).astore(3)
      .aload(3).br(0xc6, 'no_entry')
      .aload(3).u2(0xb4, entryValFld).astore(4)
      .br(0xa7, 'call_fn')
      .label('no_entry')
      .op(0x01).astore(4)
      .label('call_fn')
      .aload(2).aload(1).aload(4).iface(biFnApply, 3).astore(5)
      .aload(3).br(0xc6, 'was_absent')
      .aload(5).br(0xc6, 'do_remove')
      .aload(3).aload(5).u2(0xb5, entryValFld)
      .aload(5).op(0xb0)
      .label('do_remove')
      .aload(0).aload(3).u2(0xb6, removeEntryRef)
      .op(0x01, 0xb0)
      .label('was_absent')
      .aload(5).br(0xc6, 'ret_null')
      .aload(0).aload(1).aload(5).u2(0xb7, insertHeadRef)
      .aload(5).op(0xb0)
      .label('ret_null')
      .op(0x01, 0xb0);
    cf.putMethod(0x0001, 'compute', '(Ljava/lang/Object;Ljava/util/function/BiFunction;)Ljava/lang/Object;', 4, 6, c.build());
  }

  // 6. computeIfAbsent(K key, Function<? super K, ? extends V> mappingFunction) -> V
  {
    // locals: 0=this, 1=key, 2=fn, 3=entry/old, 4=newVal
    const c = jvmCode()
      .aload(2).u2(0xb8, reqNonNullRef).op(0x57)
      .aload(0).u2(0xc1, lhmCls).br(0x99, 'plain')
      .aload(0).aload(1).u2(0xb6, getRef).astore(3)
      .aload(3).br(0xc6, 'lhm_comp')
      .aload(3).op(0xb0)
      .label('lhm_comp')
      .aload(2).aload(1).iface(fnApply, 2).astore(4)
      .aload(4).br(0xc6, 'lhm_ret_null')
      .aload(0).aload(1).aload(4).u2(0xb6, putRef).op(0x57)
      .aload(4).op(0xb0)
      .label('lhm_ret_null')
      .op(0x01, 0xb0)
      .label('plain')
      .aload(0).u2(0xb4, elemCntFld).aload(0).u2(0xb4, threshFld).br(0xa4, 'cia_no_resize')
      .aload(0).u2(0xb6, rehash0Ref)
      .label('cia_no_resize')
      .aload(0).aload(1).u2(0xb7, findAnyRef).astore(3)
      .aload(3).br(0xc6, 'do_compute')
      .aload(3).u2(0xb4, entryValFld).br(0xc6, 'do_compute')
      .aload(3).u2(0xb4, entryValFld).op(0xb0)
      .label('do_compute')
      .aload(2).aload(1).iface(fnApply, 2).astore(4)
      .aload(4).br(0xc6, 'ret_null')
      .aload(3).br(0xc6, 'insert_new')
      .aload(3).aload(4).u2(0xb5, entryValFld)
      .aload(4).op(0xb0)
      .label('insert_new')
      .aload(0).aload(1).aload(4).u2(0xb7, insertHeadRef)
      .aload(4).op(0xb0)
      .label('ret_null')
      .op(0x01, 0xb0);
    cf.putMethod(0x0001, 'computeIfAbsent', '(Ljava/lang/Object;Ljava/util/function/Function;)Ljava/lang/Object;', 4, 5, c.build());
  }
}

export function patchHashSetClassJdk21(buf) {
  const cf = parseClassFile(buf);
  const ctor = cf.findMethod('<init>', '(Lorg/teavm/classlib/java/util/TCollection;)V');
  if (!ctor) throw new Error('Unexpected THashSet: missing <init>(TCollection)V');
  const hmCls = cf.addClass('org/teavm/classlib/java/util/THashMap');
  const hmInit = cf.memberRef(10, 'org/teavm/classlib/java/util/THashMap', '<init>', '(I)V');
  const hsInit = cf.memberRef(10, 'org/teavm/classlib/java/util/THashSet', '<init>', '(Lorg/teavm/classlib/java/util/THashMap;)V');
  const addRef = cf.memberRef(10, 'org/teavm/classlib/java/util/THashSet', 'add', '(Ljava/lang/Object;)Z');
  const sizeIf = cf.memberRef(11, 'org/teavm/classlib/java/util/TCollection', 'size', '()I');
  const iterIf = cf.memberRef(11, 'org/teavm/classlib/java/util/TCollection', 'iterator', '()Lorg/teavm/classlib/java/util/TIterator;');
  const hasNextIf = cf.memberRef(11, 'org/teavm/classlib/java/util/TIterator', 'hasNext', '()Z');
  const nextIf = cf.memberRef(11, 'org/teavm/classlib/java/util/TIterator', 'next', '()Ljava/lang/Object;');
  const mathCeil = cf.memberRef(10, 'java/lang/Math', 'ceil', '(D)D');
  const d075 = cf.addDouble(0.75);

  // OpenJDK 21: map = HashMap.newHashMap(Math.max(c.size(), 12)); addAll(c);
  // where calculateHashMapCapacity(n) = (int) Math.ceil(n / 0.75) (so 12 -> 16, 13 -> 18 -> table 32)
  const c = jvmCode()
    .aload(1).iface(sizeIf, 1).istore(2)
    .iload(2).iconst(12).br(0xa2, 'sz_ok')
    .iconst(12).istore(2)
    .label('sz_ok')
    .iload(2).op(0x87).u2(0x14, d075).op(0x6f).u2(0xb8, mathCeil).op(0x8e).istore(2)
    .aload(0).u2(0xbb, hmCls).op(0x59).iload(2).u2(0xb7, hmInit).u2(0xb7, hsInit)
    .aload(1).iface(iterIf, 1).astore(2)
    .label('loop')
    .aload(2).iface(hasNextIf, 1).br(0x99, 'done')
    .aload(0).aload(2).iface(nextIf, 1).u2(0xb6, addRef).op(0x57)
    .br(0xa7, 'loop')
    .label('done')
    .op(0xb1);
  cf.putMethod(ctor.access, '<init>', '(Lorg/teavm/classlib/java/util/TCollection;)V', 4, 3, c.build());
  return cf.serialize();
}

// ============================================================================
// P1-9 (+ ListIterator.add fix): TAbstractList$1 & TAbstractList$TListIteratorImpl
// ============================================================================
export function patchAbstractListIterator(buf) {
  const cf = parseClassFile(buf);
  const selfName = 'org/teavm/classlib/java/util/TAbstractList$1';
  const nextM = cf.findMethod('next', '()Ljava/lang/Object;');
  if (!nextM) throw new Error('Unexpected TAbstractList$1: missing next()');
  const checkMod = cf.memberRef(10, selfName, 'checkConcurrentModification', '()V');
  const idxFld = cf.memberRef(9, selfName, 'index', 'I');
  const szFld = cf.memberRef(9, selfName, 'size', 'I');
  const remIdxFld = cf.memberRef(9, selfName, 'removeIndex', 'I');
  const this0Fld = cf.memberRef(9, selfName, 'this$0', 'Lorg/teavm/classlib/java/util/TAbstractList;');
  const listGet = cf.memberRef(10, 'org/teavm/classlib/java/util/TAbstractList', 'get', '(I)Ljava/lang/Object;');
  const nseeCls = cf.addClass('org/teavm/classlib/java/util/TNoSuchElementException');
  const nseeInit = cf.memberRef(10, 'org/teavm/classlib/java/util/TNoSuchElementException', '<init>', '()V');

  const c = jvmCode()
    .aload(0).u2(0xb7, checkMod)
    .aload(0).u2(0xb4, idxFld).aload(0).u2(0xb4, szFld).br(0xa1, 'has')
    .u2(0xbb, nseeCls).op(0x59).u2(0xb7, nseeInit).op(0xbf)
    .label('has')
    .aload(0).aload(0).u2(0xb4, idxFld).u2(0xb5, remIdxFld)
    .aload(0).u2(0xb4, this0Fld)
    .aload(0).op(0x59).u2(0xb4, idxFld).op(0x5a).iconst(1).op(0x60).u2(0xb5, idxFld)
    .u2(0xb6, listGet).op(0xb0);
  cf.putMethod(nextM.access, 'next', '()Ljava/lang/Object;', 4, 1, c.build());
  return cf.serialize();
}

export function patchListIteratorImpl(buf) {
  const cf = parseClassFile(buf);
  const selfName = 'org/teavm/classlib/java/util/TAbstractList$TListIteratorImpl';
  const addM = cf.findMethod('add', '(Ljava/lang/Object;)V');
  if (!addM) throw new Error('Unexpected TListIteratorImpl: missing add(Object)');
  const this0Fld = cf.memberRef(9, selfName, 'this$0', 'Lorg/teavm/classlib/java/util/TAbstractList;');
  const iFld = cf.memberRef(9, selfName, 'i', 'I');
  const jFld = cf.memberRef(9, selfName, 'j', 'I');
  const szFld = cf.memberRef(9, selfName, 'sz', 'I');
  const lastModFld = cf.memberRef(9, selfName, 'lastModCount', 'I');
  const listModFld = cf.memberRef(9, 'org/teavm/classlib/java/util/TAbstractList', 'modCount', 'I');
  const listAdd = cf.memberRef(10, 'org/teavm/classlib/java/util/TAbstractList', 'add', '(ILjava/lang/Object;)V');

  const c = jvmCode()
    .aload(0).u2(0xb4, this0Fld)
    .aload(0).op(0x59).u2(0xb4, iFld).op(0x5a).iconst(1).op(0x60).u2(0xb5, iFld)
    .aload(1).u2(0xb6, listAdd)
    .aload(0).op(0x59).u2(0xb4, szFld).iconst(1).op(0x60).u2(0xb5, szFld)
    .aload(0).aload(0).u2(0xb4, this0Fld).u2(0xb4, listModFld).u2(0xb5, lastModFld)
    .aload(0).iconst(-1).u2(0xb5, jFld)
    .op(0xb1);
  cf.putMethod(addM.access, 'add', '(Ljava/lang/Object;)V', 4, 2, c.build());
  return cf.serialize();
}

// ============================================================================
// P1-10: TString.substring(int, int) — always throw StringIndexOutOfBoundsException
// ============================================================================
export function patchStringClass(buf) {
  const cf = parseClassFile(buf);
  const selfName = 'org/teavm/classlib/java/lang/TString';
  const subM = cf.findMethod('substring', `(II)L${selfName};`);
  if (!subM) throw new Error('Unexpected TString: missing substring(II)');
  const charsLenRef = cf.memberRef(10, selfName, 'charactersLength', '()I');
  const emptyFld = cf.memberRef(9, selfName, 'EMPTY', `L${selfName};`);
  const fastCharArr = cf.memberRef(10, selfName, 'fastCharArray', '()[C');
  const initChars = cf.memberRef(10, selfName, '<init>', '([CII)V');
  const sioobeCls = cf.addClass('org/teavm/classlib/java/lang/TStringIndexOutOfBoundsException');
  const sioobeInit = cf.memberRef(10, 'org/teavm/classlib/java/lang/TStringIndexOutOfBoundsException', '<init>', '()V');

  // locals: 0=this, 1=beginIndex, 2=endIndex, 3=len
  const c = jvmCode()
    .aload(0).u2(0xb6, charsLenRef).istore(3)
    .iload(1).br(0x9b, 'bad')
    .iload(1).iload(2).br(0xa3, 'bad')
    .iload(2).iload(3).br(0xa4, 'ok')
    .label('bad')
    .u2(0xbb, sioobeCls).op(0x59).u2(0xb7, sioobeInit).op(0xbf)
    .label('ok')
    .iload(1).iload(2).br(0xa0, 'not_empty')
    .u2(0xb2, emptyFld).op(0xb0)
    .label('not_empty')
    .iload(1).br(0x9a, 'copy')
    .iload(2).iload(3).br(0xa0, 'copy')
    .aload(0).op(0xb0)
    .label('copy')
    .u2(0xbb, cf.thisClass).op(0x59)
    .aload(0).u2(0xb6, fastCharArr)
    .iload(1).iload(2).iload(1).op(0x64)
    .u2(0xb7, initChars).op(0xb0);

  cf.putMethod(subM.access, 'substring', `(II)L${selfName};`, 5, 4, c.build());
  return cf.serialize();
}

// ============================================================================
// P1-11: TThrowable.init(TThrowable cause) — set message = cause == null ? null : cause.toString()
// ============================================================================
export function patchThrowableClass(buf) {
  const cf = parseClassFile(buf);
  const selfName = 'org/teavm/classlib/java/lang/TThrowable';
  const initM = cf.findMethod('init', `(L${selfName};)V`);
  if (!initM) throw new Error('Unexpected TThrowable: missing init(TThrowable)V');
  const initNative = cf.memberRef(10, selfName, 'initNativeException', '()V');
  const suppFld = cf.memberRef(9, selfName, 'suppressionEnabled', 'Z');
  const writFld = cf.memberRef(9, selfName, 'writableStackTrace', 'Z');
  const fillStack = cf.memberRef(10, selfName, 'fillInStackTrace', '()Ljava/lang/Throwable;');
  const msgFld = cf.memberRef(9, selfName, 'message', 'Ljava/lang/String;');
  const causeFld = cf.memberRef(9, selfName, 'cause', `L${selfName};`);
  const toStrRef = cf.memberRef(10, 'java/lang/Object', 'toString', '()Ljava/lang/String;');

  const c = jvmCode()
    .aload(0).u2(0xb7, initNative)
    .aload(0).iconst(1).u2(0xb5, suppFld)
    .aload(0).iconst(1).u2(0xb5, writFld)
    .aload(0).u2(0xb6, fillStack).op(0x57)
    .aload(0).aload(1).u2(0xb5, causeFld)
    .aload(0).aload(1).br(0xc6, 'null_cause')
    .aload(1).u2(0xb6, toStrRef).br(0xa7, 'set_msg')
    .label('null_cause')
    .op(0x01)
    .label('set_msg')
    .u2(0xb5, msgFld)
    .op(0xb1);

  cf.putMethod(initM.access, 'init', `(L${selfName};)V`, 2, 2, c.build());
  return cf.serialize();
}

// ============================================================================
// P1-13: TSingleSet.find / findBack — delegate to super so repeated capturing groups keep last iteration
// ============================================================================
export function patchSingleSetClass(buf) {
  const cf = parseClassFile(buf);
  const superName = 'org/teavm/classlib/java/util/regex/TJointSet';
  const mrDesc = 'Lorg/teavm/classlib/java/util/regex/TMatchResultImpl;';
  const superFind = cf.memberRef(10, superName, 'find', `(ILjava/lang/CharSequence;${mrDesc})I`);
  const superFindBack = cf.memberRef(10, superName, 'findBack', `(IILjava/lang/CharSequence;${mrDesc})I`);

  {
    const c = jvmCode().aload(0).iload(1).aload(2).aload(3).u2(0xb7, superFind).op(0xac);
    cf.putMethod(0x0001, 'find', `(ILjava/lang/CharSequence;${mrDesc})I`, 4, 4, c.build());
  }
  {
    const c = jvmCode().aload(0).iload(1).iload(2).aload(3).aload(4).u2(0xb7, superFindBack).op(0xac);
    cf.putMethod(0x0001, 'findBack', `(IILjava/lang/CharSequence;${mrDesc})I`, 5, 5, c.build());
  }
  return cf.serialize();
}

// ============================================================================
// P2: TLong — valueOf(-128..127) cache + OpenJDK parseLong NFE messages
// ============================================================================
export function patchLongClass(buf) {
  const cf = parseClassFile(buf);
  const selfName = 'org/teavm/classlib/java/lang/TLong';
  const selfDesc = `L${selfName};`;
  const arrDesc = `[${selfDesc}`;
  const selfCls = cf.thisClass;
  const selfInit = cf.memberRef(10, selfName, '<init>', '(J)V');

  // 1. Add private static TLong[] longCache field
  const cacheFldName = cf.addUtf8('longCache');
  const cacheFldDesc = cf.addUtf8(arrDesc);
  cf.fields.push({ access: 0x000a, nameIdx: cacheFldName, descIdx: cacheFldDesc, attrs: [] });
  const cacheFld = cf.addFieldRef(selfCls, cf.addNameAndType(cacheFldName, cacheFldDesc));

  // Helper: ensureLongCache()
  {
    // locals: 0=arr, 1=i
    const c = jvmCode()
      .u2(0xb2, cacheFld).br(0xc7, 'done')
      .iconst(256).u2(0xbd, selfCls).astore(0)
      .iconst(0).istore(1)
      .label('loop')
      .iload(1).iconst(256).br(0xa2, 'store')
      .aload(0).iload(1)
      .u2(0xbb, selfCls).op(0x59).iload(1).iconst(128).op(0x64).op(0x85).u2(0xb7, selfInit)
      .op(0x53)
      .iinc(1, 1).br(0xa7, 'loop')
      .label('store')
      .aload(0).u2(0xb3, cacheFld)
      .label('done')
      .op(0xb1);
    cf.putMethod(0x000a, 'ensureLongCache', '()V', 5, 2, c.build());
  }
  const ensureRef = cf.memberRef(10, selfName, 'ensureLongCache', '()V');

  // Patch valueOf(long) -> use cache for [-128, 127]
  {
    const cm128 = cf.addLong(-128n);
    const c127 = cf.addLong(127n);
    const c = jvmCode()
      .lload(0).u2(0x14, cm128).op(0x94).br(0x9b, 'uncached')
      .lload(0).u2(0x14, c127).op(0x94).br(0x9d, 'uncached')
      .u2(0xb8, ensureRef)
      .u2(0xb2, cacheFld).lload(0).op(0x88).iconst(128).op(0x60).op(0x32).op(0xb0)
      .label('uncached')
      .u2(0xbb, selfCls).op(0x59).lload(0).u2(0xb7, selfInit).op(0xb0);
    cf.putMethod(0x0009, 'valueOf', `(J)${selfDesc}`, 4, 2, c.build());
  }

  // 2. Patch parseLong(String, int) -> OpenJDK NFE messages
  const nfeName = 'org/teavm/classlib/java/lang/TNumberFormatException';
  const nfeCls = cf.addClass(nfeName);
  const nfeInit = cf.memberRef(10, nfeName, '<init>', '(Ljava/lang/String;)V');
  const parseImpl = cf.memberRef(10, selfName, 'parseLongImpl', '(Ljava/lang/CharSequence;III)J');
  const strLen = cf.memberRef(10, 'java/lang/String', 'length', '()I');
  const sbCls = cf.addClass('java/lang/StringBuilder');
  const sbInit = cf.memberRef(10, 'java/lang/StringBuilder', '<init>', '()V');
  const sbAppS = cf.memberRef(10, 'java/lang/StringBuilder', 'append', '(Ljava/lang/String;)Ljava/lang/StringBuilder;');
  const sbAppI = cf.memberRef(10, 'java/lang/StringBuilder', 'append', '(I)Ljava/lang/StringBuilder;');
  const sbToStr = cf.memberRef(10, 'java/lang/StringBuilder', 'toString', '()Ljava/lang/String;');
  const nullMsg = cf.addString('Cannot parse null string');
  const forInputPrefix = cf.addString('For input string: "');
  const quoteStr = cf.addString('"');
  const underRadix = cf.addString('" under radix ');

  {
    // locals: 0=s, 1=radix, 2=ex
    const tryStart = 14;
    const c = jvmCode()
      .aload(0).br(0xc7, 'nonnull')
      .u2(0xbb, nfeCls).op(0x59).u2(0x13, nullMsg).u2(0xb7, nfeInit).op(0xbf)
      .label('nonnull')
      .aload(0).iconst(0).aload(0).u2(0xb6, strLen).iload(1).u2(0xb8, parseImpl).op(0xad)
      .label('catch_nfe')
      .astore(2)
      .iload(1).iconst(2).br(0xa1, 'rethrow')
      .iload(1).iconst(36).br(0xa3, 'rethrow')
      .u2(0xbb, nfeCls).op(0x59)
      .u2(0xbb, sbCls).op(0x59).u2(0xb7, sbInit)
      .u2(0x13, forInputPrefix).u2(0xb6, sbAppS)
      .aload(0).u2(0xb6, sbAppS)
      .iload(1).iconst(10).br(0xa0, 'not10')
      .u2(0x13, quoteStr).u2(0xb6, sbAppS)
      .br(0xa7, 'do_throw')
      .label('not10')
      .u2(0x13, underRadix).u2(0xb6, sbAppS)
      .iload(1).u2(0xb6, sbAppI)
      .label('do_throw')
      .u2(0xb6, sbToStr).u2(0xb7, nfeInit).op(0xbf)
      .label('rethrow')
      .aload(2).op(0xbf);
    const bytes = c.build();
    // Compute exact pc of nonnull and catch_nfe
    // nonnull is right after: aload_0(1) + ifnonnull(3) + new(3) + dup(1) + ldc_w(3) + invokespecial(3) + athrow(1) = 15
    // try body: aload_0(1) + iconst_0(1) + aload_0(1) + invokevirtual(3) + iload_1(1) + invokestatic(3) + lreturn(1) = 11 -> catch at 26
    cf.putMethod(0x0009, 'parseLong', '(Ljava/lang/String;I)J', 5, 3, bytes, [
      { start: 15, end: 26, handler: 26, catchType: nfeCls },
    ]);
  }

  return cf.serialize();
}

// ============================================================================
// P2: TInteger — OpenJDK parseInt NFE messages
// ============================================================================
export function patchIntegerClass(buf) {
  const cf = parseClassFile(buf);
  const selfName = 'org/teavm/classlib/java/lang/TInteger';
  const nfeName = 'org/teavm/classlib/java/lang/TNumberFormatException';
  const nfeCls = cf.addClass(nfeName);
  const nfeInit = cf.memberRef(10, nfeName, '<init>', '(Ljava/lang/String;)V');
  const parseImpl = cf.memberRef(10, selfName, 'parseIntImpl', '(Ljava/lang/CharSequence;III)I');
  const strLen = cf.memberRef(10, 'java/lang/String', 'length', '()I');
  const sbCls = cf.addClass('java/lang/StringBuilder');
  const sbInit = cf.memberRef(10, 'java/lang/StringBuilder', '<init>', '()V');
  const sbAppS = cf.memberRef(10, 'java/lang/StringBuilder', 'append', '(Ljava/lang/String;)Ljava/lang/StringBuilder;');
  const sbAppI = cf.memberRef(10, 'java/lang/StringBuilder', 'append', '(I)Ljava/lang/StringBuilder;');
  const sbToStr = cf.memberRef(10, 'java/lang/StringBuilder', 'toString', '()Ljava/lang/String;');
  const nullMsg = cf.addString('Cannot parse null string');
  const forInputPrefix = cf.addString('For input string: "');
  const quoteStr = cf.addString('"');
  const underRadix = cf.addString('" under radix ');

  const c = jvmCode()
    .aload(0).br(0xc7, 'nonnull')
    .u2(0xbb, nfeCls).op(0x59).u2(0x13, nullMsg).u2(0xb7, nfeInit).op(0xbf)
    .label('nonnull')
    .aload(0).iconst(0).aload(0).u2(0xb6, strLen).iload(1).u2(0xb8, parseImpl).op(0xac)
    .label('catch_nfe')
    .astore(2)
    .iload(1).iconst(2).br(0xa1, 'rethrow')
    .iload(1).iconst(36).br(0xa3, 'rethrow')
    .u2(0xbb, nfeCls).op(0x59)
    .u2(0xbb, sbCls).op(0x59).u2(0xb7, sbInit)
    .u2(0x13, forInputPrefix).u2(0xb6, sbAppS)
    .aload(0).u2(0xb6, sbAppS)
    .iload(1).iconst(10).br(0xa0, 'not10')
    .u2(0x13, quoteStr).u2(0xb6, sbAppS)
    .br(0xa7, 'do_throw')
    .label('not10')
    .u2(0x13, underRadix).u2(0xb6, sbAppS)
    .iload(1).u2(0xb6, sbAppI)
    .label('do_throw')
    .u2(0xb6, sbToStr).u2(0xb7, nfeInit).op(0xbf)
    .label('rethrow')
    .aload(2).op(0xbf);
  cf.putMethod(0x0009, 'parseInt', '(Ljava/lang/String;I)I', 5, 3, c.build(), [
    { start: 15, end: 26, handler: 26, catchType: nfeCls },
  ]);
  return cf.serialize();
}

// ============================================================================
// P2: TDouble — OpenJDK parseDouble NFE messages ("empty String", "multiple points", "For input string: ...")
// ============================================================================
export function patchDoubleClass(buf) {
  const cf = parseClassFile(buf);
  const selfName = 'org/teavm/classlib/java/lang/TDouble';
  const origM = cf.findMethod('parseDouble', '(Ljava/lang/String;)D');
  if (!origM) throw new Error('Unexpected TDouble: missing parseDouble(String)D');
  // Rename original parseDouble -> __e3_parseDoubleImpl
  origM.nameIdx = cf.addUtf8('__e3_parseDoubleImpl');
  origM.access = 0x000a; // private static

  const implRef = cf.memberRef(10, selfName, '__e3_parseDoubleImpl', '(Ljava/lang/String;)D');
  const nfeCls = cf.addClass('java/lang/NumberFormatException');
  const nfeInit = cf.memberRef(10, 'java/lang/NumberFormatException', '<init>', '(Ljava/lang/String;)V');
  const npeCls = cf.addClass('java/lang/NullPointerException');
  const npeInit = cf.memberRef(10, 'java/lang/NullPointerException', '<init>', '()V');
  const strTrim = cf.memberRef(10, 'java/lang/String', 'trim', '()Ljava/lang/String;');
  const strIsEmpty = cf.memberRef(10, 'java/lang/String', 'isEmpty', '()Z');
  const strIdxOf = cf.memberRef(10, 'java/lang/String', 'indexOf', '(I)I');
  const strIdxOf2 = cf.memberRef(10, 'java/lang/String', 'indexOf', '(II)I');
  const sbCls = cf.addClass('java/lang/StringBuilder');
  const sbInit = cf.memberRef(10, 'java/lang/StringBuilder', '<init>', '()V');
  const sbAppS = cf.memberRef(10, 'java/lang/StringBuilder', 'append', '(Ljava/lang/String;)Ljava/lang/StringBuilder;');
  const sbToStr = cf.memberRef(10, 'java/lang/StringBuilder', 'toString', '()Ljava/lang/String;');
  const emptyMsg = cf.addString('empty String');
  const multiDotMsg = cf.addString('multiple points');
  const forInputPrefix = cf.addString('For input string: "');
  const quoteStr = cf.addString('"');

  // locals: 0=s, 1=ex/trimmed, 2=dot
  const c = jvmCode()
    .aload(0).br(0xc7, 'nonnull')
    .u2(0xbb, npeCls).op(0x59).u2(0xb7, npeInit).op(0xbf)
    .label('nonnull')
    // pc=12: aload_0(1) + invokestatic(3) + dreturn(1) = 5 -> catch at 17
    .aload(0).u2(0xb8, implRef).op(0xaf)
    .label('catch_nfe')
    .op(0x57) // pop ex
    .aload(0).u2(0xb6, strTrim).astore(1)
    .aload(1).u2(0xb6, strIsEmpty).br(0x99, 'not_empty')
    .u2(0xbb, nfeCls).op(0x59).u2(0x13, emptyMsg).u2(0xb7, nfeInit).op(0xbf)
    .label('not_empty')
    .aload(1).iconst(46).u2(0xb6, strIdxOf).istore(2)
    .iload(2).br(0x9b, 'for_input')
    .aload(1).iconst(46).iload(2).iconst(1).op(0x60).u2(0xb6, strIdxOf2).br(0x9b, 'for_input')
    .u2(0xbb, nfeCls).op(0x59).u2(0x13, multiDotMsg).u2(0xb7, nfeInit).op(0xbf)
    .label('for_input')
    .u2(0xbb, nfeCls).op(0x59)
    .u2(0xbb, sbCls).op(0x59).u2(0xb7, sbInit)
    .u2(0x13, forInputPrefix).u2(0xb6, sbAppS)
    .aload(0).u2(0xb6, sbAppS)
    .u2(0x13, quoteStr).u2(0xb6, sbAppS)
    .u2(0xb6, sbToStr).u2(0xb7, nfeInit).op(0xbf);
  cf.putMethod(0x0009, 'parseDouble', '(Ljava/lang/String;)D', 5, 3, c.build(), [
    { start: 12, end: 17, handler: 17, catchType: nfeCls },
  ]);
  fixDoubleMinNormal(cf);
  return cf.serialize();
}

function fixDoubleMinNormal(cf) {
  const f = cf.fields.find(fld => cf.cp[fld.nameIdx]?.val === 'MIN_NORMAL');
  if (!f) throw new Error('Unexpected Double class: missing MIN_NORMAL field');
  const cv = f.attrs.find(a => cf.cp[a.nameIdx]?.val === 'ConstantValue');
  if (!cv) throw new Error('Unexpected Double class: missing MIN_NORMAL ConstantValue');
  const newIdx = cf.addDouble(2.2250738585072014e-308); // 0x0010000000000000
  const data = Buffer.allocUnsafe(2);
  data.writeUInt16BE(newIdx, 0);
  cv.data = data;
}

/** Fix TeaVM 0.14.1 Double.MIN_NORMAL constant (was -0x1.0p1022 instead of 0x1.0p-1022). */
export function patchDoubleConstants(buf) {
  const cf = parseClassFile(buf);
  fixDoubleMinNormal(cf);
  return cf.serialize();
}

/** Fix TeaVM 0.14.1 swapped Float.MIN_VALUE (1.4E-45f) and Float.MIN_NORMAL (1.17549435E-38f). */
export function patchFloatConstants(buf) {
  const cf = parseClassFile(buf);
  const patchField = (name, val) => {
    const f = cf.fields.find(fld => cf.cp[fld.nameIdx]?.val === name);
    if (!f) throw new Error(`Unexpected Float class: missing ${name} field`);
    const cv = f.attrs.find(a => cf.cp[a.nameIdx]?.val === 'ConstantValue');
    if (!cv) throw new Error(`Unexpected Float class: missing ${name} ConstantValue`);
    const newIdx = cf.addFloat(val);
    const data = Buffer.allocUnsafe(2);
    data.writeUInt16BE(newIdx, 0);
    cv.data = data;
  };
  patchField('MIN_VALUE', 1.401298464324817e-45);   // 0x00000001
  patchField('MIN_NORMAL', 1.1754943508222875e-38); // 0x00800000
  return cf.serialize();
}

/**
 * Fix TeaVM 0.14.1 TBigDecimal.inplaceRound(TMathContext):
 * it checked `approxPrecision() - mcPrec <= 0` for early return, skipping rounding whenever
 * `approxPrecision()` underestimated exact `precision()` by 1 (e.g. 1.005 to 3 sig digits,
 * 146.98 to 4 sig digits). Replace that call with exact `precision()`.
 */
export function patchBigDecimalClass(buf) {
  const cf = parseClassFile(buf);
  const selfName = 'org/teavm/classlib/java/math/TBigDecimal';
  const m = cf.findMethod('inplaceRound', '(Lorg/teavm/classlib/java/math/TMathContext;)V');
  if (!m) throw new Error('Unexpected TBigDecimal: missing inplaceRound');
  const approxRef = cf.findMemberRef(10, selfName, 'aproxPrecision', '()I');
  const precRef = cf.findMemberRef(10, selfName, 'precision', '()I');
  if (approxRef < 0 || precRef < 0) throw new Error('Unexpected TBigDecimal constant pool');
  const count = replaceMethodCallInCode(cf, m, 0xb6, approxRef, 0xb6, precRef);
  if (count !== 1) throw new Error(`Expected 1 approxPrecision() site in TBigDecimal.inplaceRound, replaced ${count}`);
  return cf.serialize();
}

// ============================================================================
// P2: Optional, OptionalInt, OptionalLong, OptionalDouble — get message + toString
// ============================================================================
export function patchOptionalClass(buf) {
  const cf = parseClassFile(buf);
  const selfName = 'org/teavm/classlib/java/util/TOptional';
  const valFld = cf.memberRef(9, selfName, 'value', 'Ljava/lang/Object;');
  const nseeCls = cf.addClass('org/teavm/classlib/java/util/TNoSuchElementException');
  const nseeInit = cf.memberRef(10, 'org/teavm/classlib/java/util/TNoSuchElementException', '<init>', '(Ljava/lang/String;)V');
  const noValStr = cf.addString('No value present');
  const sbCls = cf.addClass('java/lang/StringBuilder');
  const sbInit = cf.memberRef(10, 'java/lang/StringBuilder', '<init>', '()V');
  const sbAppS = cf.memberRef(10, 'java/lang/StringBuilder', 'append', '(Ljava/lang/String;)Ljava/lang/StringBuilder;');
  const sbAppO = cf.memberRef(10, 'java/lang/StringBuilder', 'append', '(Ljava/lang/Object;)Ljava/lang/StringBuilder;');
  const sbToStr = cf.memberRef(10, 'java/lang/StringBuilder', 'toString', '()Ljava/lang/String;');
  const openStr = cf.addString('Optional[');
  const closeStr = cf.addString(']');
  const emptyStr = cf.addString('Optional.empty');

  {
    const c = jvmCode()
      .aload(0).u2(0xb4, valFld).br(0xc7, 'ok')
      .u2(0xbb, nseeCls).op(0x59).u2(0x13, noValStr).u2(0xb7, nseeInit).op(0xbf)
      .label('ok')
      .aload(0).u2(0xb4, valFld).op(0xb0);
    cf.putMethod(0x0001, 'get', '()Ljava/lang/Object;', 3, 1, c.build());
  }
  {
    const c = jvmCode()
      .aload(0).u2(0xb4, valFld).br(0xc6, 'empty')
      .u2(0xbb, sbCls).op(0x59).u2(0xb7, sbInit)
      .u2(0x13, openStr).u2(0xb6, sbAppS)
      .aload(0).u2(0xb4, valFld).u2(0xb6, sbAppO)
      .u2(0x13, closeStr).u2(0xb6, sbAppS)
      .u2(0xb6, sbToStr).op(0xb0)
      .label('empty')
      .u2(0x13, emptyStr).op(0xb0);
    cf.putMethod(0x0001, 'toString', '()Ljava/lang/String;', 3, 1, c.build());
  }
  return cf.serialize();
}

export function patchPrimitiveOptionalClass(buf, kind) {
  // kind: 'Int' | 'Long' | 'Double'
  const spec = {
    Int: { cls: 'TOptionalInt', getter: 'getAsInt', desc: 'I', retOp: 0xac, appDesc: '(I)Ljava/lang/StringBuilder;', open: 'OptionalInt[', empty: 'OptionalInt.empty' },
    Long: { cls: 'TOptionalLong', getter: 'getAsLong', desc: 'J', retOp: 0xad, appDesc: '(J)Ljava/lang/StringBuilder;', open: 'OptionalLong[', empty: 'OptionalLong.empty' },
    Double: { cls: 'TOptionalDouble', getter: 'getAsDouble', desc: 'D', retOp: 0xaf, appDesc: '(D)Ljava/lang/StringBuilder;', open: 'OptionalDouble[', empty: 'OptionalDouble.empty' },
  }[kind];
  const cf = parseClassFile(buf);
  const selfName = `org/teavm/classlib/java/util/${spec.cls}`;
  const valFld = cf.memberRef(9, selfName, 'value', spec.desc);
  const emptyInstFld = cf.memberRef(9, selfName, 'emptyInstance', `L${selfName};`);
  const nseeCls = cf.addClass('java/util/NoSuchElementException');
  const nseeInit = cf.memberRef(10, 'java/util/NoSuchElementException', '<init>', '(Ljava/lang/String;)V');
  const noValStr = cf.addString('No value present');
  const sbCls = cf.addClass('java/lang/StringBuilder');
  const sbInit = cf.memberRef(10, 'java/lang/StringBuilder', '<init>', '()V');
  const sbAppS = cf.memberRef(10, 'java/lang/StringBuilder', 'append', '(Ljava/lang/String;)Ljava/lang/StringBuilder;');
  const sbAppV = cf.memberRef(10, 'java/lang/StringBuilder', 'append', spec.appDesc);
  const sbToStr = cf.memberRef(10, 'java/lang/StringBuilder', 'toString', '()Ljava/lang/String;');
  const openStr = cf.addString(spec.open);
  const closeStr = cf.addString(']');
  const emptyStr = cf.addString(spec.empty);

  {
    const c = jvmCode()
      .aload(0).u2(0xb2, emptyInstFld).br(0xa6, 'ok')
      .u2(0xbb, nseeCls).op(0x59).u2(0x13, noValStr).u2(0xb7, nseeInit).op(0xbf)
      .label('ok')
      .aload(0).u2(0xb4, valFld).op(spec.retOp);
    cf.putMethod(0x0001, spec.getter, `()${spec.desc}`, 3, 1, c.build());
  }
  {
    const c = jvmCode()
      .aload(0).u2(0xb2, emptyInstFld).br(0xa5, 'empty')
      .u2(0xbb, sbCls).op(0x59).u2(0xb7, sbInit)
      .u2(0x13, openStr).u2(0xb6, sbAppS)
      .aload(0).u2(0xb4, valFld).u2(0xb6, sbAppV)
      .u2(0x13, closeStr).u2(0xb6, sbAppS)
      .u2(0xb6, sbToStr).op(0xb0)
      .label('empty')
      .u2(0x13, emptyStr).op(0xb0);
    cf.putMethod(0x0001, 'toString', '()Ljava/lang/String;', 4, 1, c.build());
  }
  return cf.serialize();
}

// ============================================================================
// P2: Int/Long/DoubleSummaryStatistics.toString()
// ============================================================================
export function patchSummaryStatisticsClass(buf, kind) {
  const spec = {
    Int: {
      cls: 'TIntSummaryStatistics',
      fmt: 'IntSummaryStatistics{count=%d, sum=%d, min=%d, average=%f, max=%d}',
      sumDesc: 'J', minDesc: 'I', maxDesc: 'I',
    },
    Long: {
      cls: 'TLongSummaryStatistics',
      fmt: 'LongSummaryStatistics{count=%d, sum=%d, min=%d, average=%f, max=%d}',
      sumDesc: 'J', minDesc: 'J', maxDesc: 'J',
    },
    Double: {
      cls: 'TDoubleSummaryStatistics',
      fmt: 'DoubleSummaryStatistics{count=%d, sum=%f, min=%f, average=%f, max=%f}',
      sumDesc: 'D', minDesc: 'D', maxDesc: 'D',
    },
  }[kind];
  const cf = parseClassFile(buf);
  const selfName = `org/teavm/classlib/java/util/${spec.cls}`;
  const getCount = cf.memberRef(10, selfName, 'getCount', '()J');
  const getSum = cf.memberRef(10, selfName, 'getSum', `()${spec.sumDesc}`);
  const getMin = cf.memberRef(10, selfName, 'getMin', `()${spec.minDesc}`);
  const getAvg = cf.memberRef(10, selfName, 'getAverage', '()D');
  const getMax = cf.memberRef(10, selfName, 'getMax', `()${spec.maxDesc}`);
  const boxLong = cf.memberRef(10, 'java/lang/Long', 'valueOf', '(J)Ljava/lang/Long;');
  const boxInt = cf.memberRef(10, 'java/lang/Integer', 'valueOf', '(I)Ljava/lang/Integer;');
  const boxDbl = cf.memberRef(10, 'java/lang/Double', 'valueOf', '(D)Ljava/lang/Double;');
  const strFmt = cf.memberRef(10, 'java/lang/String', 'format', '(Ljava/lang/String;[Ljava/lang/Object;)Ljava/lang/String;');
  const objCls = cf.addClass('java/lang/Object');
  const fmtStr = cf.addString(spec.fmt);
  const boxFor = d => d === 'I' ? boxInt : d === 'J' ? boxLong : boxDbl;

  const c = jvmCode()
    .u2(0x13, fmtStr)
    .iconst(5).u2(0xbd, objCls)
    .op(0x59).iconst(0).aload(0).u2(0xb6, getCount).u2(0xb8, boxLong).op(0x53)
    .op(0x59).iconst(1).aload(0).u2(0xb6, getSum).u2(0xb8, boxFor(spec.sumDesc)).op(0x53)
    .op(0x59).iconst(2).aload(0).u2(0xb6, getMin).u2(0xb8, boxFor(spec.minDesc)).op(0x53)
    .op(0x59).iconst(3).aload(0).u2(0xb6, getAvg).u2(0xb8, boxDbl).op(0x53)
    .op(0x59).iconst(4).aload(0).u2(0xb6, getMax).u2(0xb8, boxFor(spec.maxDesc)).op(0x53)
    .u2(0xb8, strFmt).op(0xb0);
  cf.putMethod(0x0001, 'toString', '()Ljava/lang/String;', 6, 1, c.build());
  return cf.serialize();
}

// ============================================================================
// P2: TArrayList.checkIndex(int) — "Index X out of bounds for length Y"
// ============================================================================
export function patchArrayListClass(buf) {
  const cf = parseClassFile(buf);
  const selfName = 'org/teavm/classlib/java/util/TArrayList';
  const sizeFld = cf.memberRef(9, selfName, 'size', 'I');
  const ioobeCls = cf.addClass('org/teavm/classlib/java/lang/TIndexOutOfBoundsException');
  const ioobeInit = cf.memberRef(10, 'org/teavm/classlib/java/lang/TIndexOutOfBoundsException', '<init>', '(Ljava/lang/String;)V');
  const sbCls = cf.addClass('java/lang/StringBuilder');
  const sbInit = cf.memberRef(10, 'java/lang/StringBuilder', '<init>', '()V');
  const sbAppS = cf.memberRef(10, 'java/lang/StringBuilder', 'append', '(Ljava/lang/String;)Ljava/lang/StringBuilder;');
  const sbAppI = cf.memberRef(10, 'java/lang/StringBuilder', 'append', '(I)Ljava/lang/StringBuilder;');
  const sbToStr = cf.memberRef(10, 'java/lang/StringBuilder', 'toString', '()Ljava/lang/String;');
  const s1 = cf.addString('Index ');
  const s2 = cf.addString(' out of bounds for length ');

  const c = jvmCode()
    .iload(1).br(0x9b, 'bad')
    .iload(1).aload(0).u2(0xb4, sizeFld).br(0xa1, 'ok')
    .label('bad')
    .u2(0xbb, ioobeCls).op(0x59)
    .u2(0xbb, sbCls).op(0x59).u2(0xb7, sbInit)
    .u2(0x13, s1).u2(0xb6, sbAppS)
    .iload(1).u2(0xb6, sbAppI)
    .u2(0x13, s2).u2(0xb6, sbAppS)
    .aload(0).u2(0xb4, sizeFld).u2(0xb6, sbAppI)
    .u2(0xb6, sbToStr).u2(0xb7, ioobeInit).op(0xbf)
    .label('ok')
    .op(0xb1);
  cf.putMethod(0x0002, 'checkIndex', '(I)V', 5, 2, c.build());
  return cf.serialize();
}

// ============================================================================
// P2: TEnum.valueOf — "No enum constant <class>.<name>"
// ============================================================================
export function patchEnumClass(buf) {
  const cf = parseClassFile(buf);
  const selfName = 'org/teavm/classlib/java/lang/TEnum';
  const desc = '(Lorg/teavm/classlib/java/lang/TClass;Lorg/teavm/classlib/java/lang/TString;)Lorg/teavm/classlib/java/lang/TEnum;';
  const m = cf.findMethod('valueOf', desc);
  if (!m) throw new Error('Unexpected TEnum: missing valueOf');
  const getConsts = cf.memberRef(10, 'org/teavm/classlib/java/lang/TClass', 'getEnumConstants', '()[Ljava/lang/Object;');
  const getName = cf.memberRef(10, 'org/teavm/classlib/java/lang/TClass', 'getName', '()Ljava/lang/String;');
  const enumArrCls = cf.addClass(`[L${selfName};`);
  const enumName = cf.memberRef(10, selfName, 'name', '()Lorg/teavm/classlib/java/lang/TString;');
  const strEq = cf.memberRef(10, 'org/teavm/classlib/java/lang/TString', 'equals', '(Ljava/lang/Object;)Z');
  const strToStr = cf.memberRef(10, 'java/lang/Object', 'toString', '()Ljava/lang/String;');
  const npeCls = cf.addClass('java/lang/NullPointerException');
  const npeInit = cf.memberRef(10, 'java/lang/NullPointerException', '<init>', '(Ljava/lang/String;)V');
  const iaeCls = cf.addClass('org/teavm/classlib/java/lang/TIllegalArgumentException');
  const iaeInit = cf.memberRef(10, 'org/teavm/classlib/java/lang/TIllegalArgumentException', '<init>', '(Ljava/lang/String;)V');
  const sbCls = cf.addClass('java/lang/StringBuilder');
  const sbInit = cf.memberRef(10, 'java/lang/StringBuilder', '<init>', '()V');
  const sbAppS = cf.memberRef(10, 'java/lang/StringBuilder', 'append', '(Ljava/lang/String;)Ljava/lang/StringBuilder;');
  const sbToStr = cf.memberRef(10, 'java/lang/StringBuilder', 'toString', '()Ljava/lang/String;');
  const nullNameMsg = cf.addString('Name is null');
  const notEnumMsg = cf.addString('Class does not represent enum');
  const prefixMsg = cf.addString('No enum constant ');
  const dotStr = cf.addString('.');

  // locals: 0=enumClass, 1=name, 2=consts, 3=i, 4=e
  const c = jvmCode()
    .aload(1).br(0xc7, 'name_ok')
    .u2(0xbb, npeCls).op(0x59).u2(0x13, nullNameMsg).u2(0xb7, npeInit).op(0xbf)
    .label('name_ok')
    .aload(0).u2(0xb6, getConsts).u2(0xc0, enumArrCls).astore(2)
    .aload(2).br(0xc7, 'is_enum')
    .u2(0xbb, iaeCls).op(0x59).u2(0x13, notEnumMsg).u2(0xb7, iaeInit).op(0xbf)
    .label('is_enum')
    .iconst(0).istore(3)
    .label('loop')
    .iload(3).aload(2).op(0xbe).br(0xa2, 'not_found')
    .aload(2).iload(3).op(0x32).astore(4)
    .aload(4).u2(0xb6, enumName).aload(1).u2(0xb6, strEq).br(0x99, 'next')
    .aload(4).op(0xb0)
    .label('next')
    .iinc(3, 1).br(0xa7, 'loop')
    .label('not_found')
    .u2(0xbb, iaeCls).op(0x59)
    .u2(0xbb, sbCls).op(0x59).u2(0xb7, sbInit)
    .u2(0x13, prefixMsg).u2(0xb6, sbAppS)
    .aload(0).u2(0xb6, getName).u2(0xb6, sbAppS)
    .u2(0x13, dotStr).u2(0xb6, sbAppS)
    .aload(1).u2(0xb6, strToStr).u2(0xb6, sbAppS)
    .u2(0xb6, sbToStr).u2(0xb7, iaeInit).op(0xbf);
  cf.putMethod(m.access, 'valueOf', desc, 5, 5, c.build());
  return cf.serialize();
}

// ============================================================================
// P2: TScanner.inputMismatch(String) — null message matching OpenJDK 21
// ============================================================================
export function patchScannerClass(buf) {
  const cf = parseClassFile(buf);
  const imeName = 'org/teavm/classlib/java/util/TInputMismatchException';
  const imeCls = cf.addClass(imeName);
  const imeInit = cf.memberRef(10, imeName, '<init>', '()V');
  const desc = `(Ljava/lang/String;)L${imeName};`;
  const m = cf.findMethod('inputMismatch', desc);
  if (!m) throw new Error('Unexpected TScanner: missing inputMismatch(String)');
  const c = jvmCode().u2(0xbb, imeCls).op(0x59).u2(0xb7, imeInit).op(0xb0);
  cf.putMethod(m.access, 'inputMismatch', desc, 2, 2, c.build());
  return cf.serialize();
}

// ============================================================================
// P2: Immutable collections — List.of.contains(null) NPE & Map.of duplicate key IAE
// ============================================================================
export function patchAbstractImmutableListClass(buf) {
  const cf = parseClassFile(buf);
  const superName = 'org/teavm/classlib/java/util/TAbstractList';
  const reqNonNull = cf.memberRef(10, 'java/util/Objects', 'requireNonNull', '(Ljava/lang/Object;)Ljava/lang/Object;');
  const superContains = cf.memberRef(10, superName, 'contains', '(Ljava/lang/Object;)Z');
  const superIndexOf = cf.memberRef(10, superName, 'indexOf', '(Ljava/lang/Object;)I');
  const superLastIndexOf = cf.memberRef(10, superName, 'lastIndexOf', '(Ljava/lang/Object;)I');

  for (const [name, desc, ref] of [
    ['contains', '(Ljava/lang/Object;)Z', superContains],
    ['indexOf', '(Ljava/lang/Object;)I', superIndexOf],
    ['lastIndexOf', '(Ljava/lang/Object;)I', superLastIndexOf],
  ]) {
    const c = jvmCode()
      .aload(1).u2(0xb8, reqNonNull).op(0x57)
      .aload(0).aload(1).u2(0xb7, ref).op(0xac);
    cf.putMethod(0x0001, name, desc, 2, 2, c.build());
  }
  return cf.serialize();
}

export function patchTwoEntriesMapClass(buf) {
  const cf = parseClassFile(buf);
  const selfName = 'org/teavm/classlib/java/util/TTemplateCollections$TwoEntriesMap';
  const superInit = cf.memberRef(10, 'org/teavm/classlib/java/util/TTemplateCollections$AbstractImmutableMap', '<init>', '()V');
  const entryCls = cf.addClass('org/teavm/classlib/java/util/TTemplateCollections$ImmutableEntry');
  const entryInit = cf.memberRef(10, 'org/teavm/classlib/java/util/TTemplateCollections$ImmutableEntry', '<init>', '(Ljava/lang/Object;Ljava/lang/Object;)V');
  const firstFld = cf.memberRef(9, selfName, 'first', 'Lorg/teavm/classlib/java/util/TMap$Entry;');
  const secondFld = cf.memberRef(9, selfName, 'second', 'Lorg/teavm/classlib/java/util/TMap$Entry;');
  const reqNonNull = cf.memberRef(10, 'java/util/Objects', 'requireNonNull', '(Ljava/lang/Object;)Ljava/lang/Object;');
  const objEquals = cf.memberRef(10, 'java/lang/Object', 'equals', '(Ljava/lang/Object;)Z');
  const iaeCls = cf.addClass('java/lang/IllegalArgumentException');
  const iaeInit = cf.memberRef(10, 'java/lang/IllegalArgumentException', '<init>', '(Ljava/lang/String;)V');
  const sbCls = cf.addClass('java/lang/StringBuilder');
  const sbInit = cf.memberRef(10, 'java/lang/StringBuilder', '<init>', '()V');
  const sbAppS = cf.memberRef(10, 'java/lang/StringBuilder', 'append', '(Ljava/lang/String;)Ljava/lang/StringBuilder;');
  const sbAppO = cf.memberRef(10, 'java/lang/StringBuilder', 'append', '(Ljava/lang/Object;)Ljava/lang/StringBuilder;');
  const sbToStr = cf.memberRef(10, 'java/lang/StringBuilder', 'toString', '()Ljava/lang/String;');
  const dupMsg = cf.addString('duplicate key: ');

  const ctorDesc = '(Ljava/lang/Object;Ljava/lang/Object;Ljava/lang/Object;Ljava/lang/Object;)V';
  const c = jvmCode()
    .aload(0).u2(0xb7, superInit)
    .aload(1).u2(0xb8, reqNonNull).op(0x57)
    .aload(2).u2(0xb8, reqNonNull).op(0x57)
    .aload(3).u2(0xb8, reqNonNull).op(0x57)
    .aload(4).u2(0xb8, reqNonNull).op(0x57)
    .aload(1).aload(3).u2(0xb6, objEquals).br(0x99, 'ok')
    .u2(0xbb, iaeCls).op(0x59)
    .u2(0xbb, sbCls).op(0x59).u2(0xb7, sbInit)
    .u2(0x13, dupMsg).u2(0xb6, sbAppS)
    .aload(1).u2(0xb6, sbAppO)
    .u2(0xb6, sbToStr).u2(0xb7, iaeInit).op(0xbf)
    .label('ok')
    .aload(0).u2(0xbb, entryCls).op(0x59).aload(1).aload(2).u2(0xb7, entryInit).u2(0xb5, firstFld)
    .aload(0).u2(0xbb, entryCls).op(0x59).aload(3).aload(4).u2(0xb7, entryInit).u2(0xb5, secondFld)
    .op(0xb1);
  cf.putMethod(0x0000, '<init>', ctorDesc, 5, 5, c.build());
  return cf.serialize();
}

export function patchNEntriesMapClass(buf) {
  const cf = parseClassFile(buf);
  const selfName = 'org/teavm/classlib/java/util/TTemplateCollections$NEtriesMap';
  const m = cf.findMethod('toEntryArray', '([Lorg/teavm/classlib/java/util/TMap$Entry;)[Lorg/teavm/classlib/java/util/TMap$Entry;');
  if (!m) throw new Error('Unexpected NEtriesMap: missing toEntryArray');
  // Replace bare `new IAE(); athrow` with `"duplicate key: " + entry.getKey()` (matches OpenJDK 21)
  const iaeCls = cf.addClass('java/lang/IllegalArgumentException');
  const iaeInitStr = cf.memberRef(10, 'java/lang/IllegalArgumentException', '<init>', '(Ljava/lang/String;)V');
  const sbCls = cf.addClass('java/lang/StringBuilder');
  const sbInit = cf.memberRef(10, 'java/lang/StringBuilder', '<init>', '()V');
  const sbAppS = cf.memberRef(10, 'java/lang/StringBuilder', 'append', '(Ljava/lang/String;)Ljava/lang/StringBuilder;');
  const sbAppO = cf.memberRef(10, 'java/lang/StringBuilder', 'append', '(Ljava/lang/Object;)Ljava/lang/StringBuilder;');
  const sbToStr = cf.memberRef(10, 'java/lang/StringBuilder', 'toString', '()Ljava/lang/String;');
  const entryGetKey = cf.memberRef(11, 'org/teavm/classlib/java/util/TMap$Entry', 'getKey', '()Ljava/lang/Object;');
  const oldIaeInit = cf.findMemberRef(10, 'java/lang/IllegalArgumentException', '<init>', '()V');
  const origIaeCls = cf.cp.findIndex(e => e?.tag === 7 && cf.cp[e.raw.readUInt16BE(1)]?.val === 'java/lang/IllegalArgumentException');
  if (oldIaeInit < 0 || origIaeCls < 0) return cf.serialize();
  const dupMsg = cf.addString('duplicate key: ');
  const hc = jvmCode()
    .u2(0xbb, iaeCls).op(0x59)
    .u2(0xbb, sbCls).op(0x59).u2(0xb7, sbInit)
    .u2(0x13, dupMsg).u2(0xb6, sbAppS)
    .aload(0).iface(entryGetKey, 1).u2(0xb6, sbAppO)
    .u2(0xb6, sbToStr).u2(0xb7, iaeInitStr).op(0xb0);
  const hDesc = '(Lorg/teavm/classlib/java/util/TMap$Entry;)Ljava/lang/IllegalArgumentException;';
  cf.putMethod(0x000a, '__e3_dupKey', hDesc, 5, 1, hc.build());
  const hRef = cf.memberRef(10, selfName, '__e3_dupKey', hDesc);
  const codeAttr = m.attrs.find(a => cf.cp[a.nameIdx]?.val === 'Code');
  const codeLen = codeAttr.data.readUInt32BE(4);
  const code = codeAttr.data.subarray(8, 8 + codeLen);
  const needle = Buffer.from([
    0xbb, (origIaeCls >> 8) & 0xff, origIaeCls & 0xff,
    0x59,
    0xb7, (oldIaeInit >> 8) & 0xff, oldIaeInit & 0xff,
    0xbf,
  ]);
  let idx = code.indexOf(needle);
  let replaced = 0;
  while (idx >= 0) {
    // Local 6 holds the current TMap$Entry being inserted into the table.
    code[idx] = 0x19; code[idx + 1] = 0x06;
    code[idx + 2] = 0xb8; code[idx + 3] = (hRef >> 8) & 0xff; code[idx + 4] = hRef & 0xff;
    code[idx + 5] = 0xbf;
    code[idx + 6] = 0x00; code[idx + 7] = 0x00;
    replaced++;
    idx = code.indexOf(needle, idx + 8);
  }
  if (replaced !== 2) throw new Error(`Expected 2 duplicate-key throw sites in NEtriesMap.toEntryArray, replaced ${replaced}`);
  return cf.serialize();
}

// ============================================================================
// P2: TTimeZone.getDefault() — default timezone ID "UTC" (matches docs & -Duser.timezone=UTC)
// ============================================================================
export function patchTimeZoneClass(buf) {
  const cf = parseClassFile(buf);
  const selfName = 'org/teavm/classlib/java/util/TTimeZone';
  const defFld = cf.memberRef(9, selfName, 'defaultTz', `L${selfName};`);
  const cloneRef = cf.memberRef(10, selfName, 'clone', '()Ljava/lang/Object;');
  const ianaCls = cf.addClass('org/teavm/classlib/java/util/TIANATimeZone');
  const ianaInit = cf.memberRef(10, 'org/teavm/classlib/java/util/TIANATimeZone', '<init>', '(Lorg/teavm/classlib/impl/tz/DateTimeZone;)V');
  const fixedCls = cf.addClass('org/teavm/classlib/impl/tz/FixedDateTimeZone');
  const fixedInit = cf.memberRef(10, 'org/teavm/classlib/impl/tz/FixedDateTimeZone', '<init>', '(Ljava/lang/String;II)V');
  const utcStr = cf.addString('UTC');

  const c = jvmCode()
    .u2(0xb2, defFld).br(0xc7, 'ready')
    .u2(0xbb, ianaCls).op(0x59)
    .u2(0xbb, fixedCls).op(0x59).u2(0x13, utcStr).iconst(0).iconst(0).u2(0xb7, fixedInit)
    .u2(0xb7, ianaInit).u2(0xb3, defFld)
    .label('ready')
    .u2(0xb2, defFld).u2(0xb6, cloneRef).u2(0xc0, cf.thisClass).op(0xb0);
  cf.putMethod(0x0009, 'getDefault', `()L${selfName};`, 6, 0, c.build());
  return cf.serialize();
}

// ============================================================================
// P2: TCharset.toString() — return canonical charset name (e.g. "UTF-8")
// ============================================================================
export function patchCharsetClass(buf) {
  const cf = parseClassFile(buf);
  const nameRef = cf.memberRef(10, 'org/teavm/classlib/java/nio/charset/TCharset', 'name', '()Ljava/lang/String;');
  const c = jvmCode().aload(0).u2(0xb6, nameRef).op(0xb0);
  cf.putMethod(0x0011, 'toString', '()Ljava/lang/String;', 1, 1, c.build());
  return cf.serialize();
}

// ============================================================================
// P2: TAbstractStringBuilder.reverse() — preserve UTF-16 surrogate pairs
// ============================================================================
export function patchAbstractStringBuilderClass(buf) {
  const cf = parseClassFile(buf);
  const selfName = 'org/teavm/classlib/java/lang/TAbstractStringBuilder';
  const bufFld = cf.memberRef(9, selfName, 'buffer', '[C');
  const lenFld = cf.memberRef(9, selfName, 'length', 'I');
  const isHigh = cf.memberRef(10, 'java/lang/Character', 'isHighSurrogate', '(C)Z');
  const isLow = cf.memberRef(10, 'java/lang/Character', 'isLowSurrogate', '(C)Z');
  const surLo = cf.addInt(0xd800);
  const surHi = cf.addInt(0xdfff);

  // locals: 0=this, 1=n, 2=j/i, 3=cj/c1, 4=ck/c2, 5=hasSurrogates, 6=k
  const c = jvmCode()
    .aload(0).u2(0xb4, lenFld).iconst(1).op(0x64).istore(1) // n = length - 1
    .iconst(0).istore(5) // hasSurrogates = false
    .iload(1).iconst(1).op(0x64).iconst(1).op(0x7a).istore(2) // j = (n - 1) >> 1
    .label('rev_loop')
    .iload(2).br(0x9b, 'check_sur')
    .iload(1).iload(2).op(0x64).istore(6) // k = n - j
    .aload(0).u2(0xb4, bufFld).iload(2).op(0x34).istore(3) // cj = buffer[j]
    .aload(0).u2(0xb4, bufFld).iload(6).op(0x34).istore(4) // ck = buffer[k]
    .aload(0).u2(0xb4, bufFld).iload(2).iload(4).op(0x55)  // buffer[j] = ck
    .aload(0).u2(0xb4, bufFld).iload(6).iload(3).op(0x55)  // buffer[k] = cj
    .iload(3).u2(0x13, surLo).br(0xa1, 'chk_ck')
    .iload(3).u2(0x13, surHi).br(0xa3, 'chk_ck')
    .iconst(1).istore(5).br(0xa7, 'rev_next')
    .label('chk_ck')
    .iload(4).u2(0x13, surLo).br(0xa1, 'rev_next')
    .iload(4).u2(0x13, surHi).br(0xa3, 'rev_next')
    .iconst(1).istore(5)
    .label('rev_next')
    .iinc(2, -1).br(0xa7, 'rev_loop')
    // Reverse any swapped valid surrogate pairs back to (high, low)
    .label('check_sur')
    .iload(5).br(0x99, 'done')
    .iconst(0).istore(2) // i = 0
    .label('sur_loop')
    .iload(2).iload(1).br(0xa2, 'done') // i < length - 1
    .aload(0).u2(0xb4, bufFld).iload(2).op(0x34).istore(3) // c2 = buffer[i]
    .iload(3).u2(0xb8, isLow).br(0x99, 'sur_next')
    .aload(0).u2(0xb4, bufFld).iload(2).iconst(1).op(0x60).op(0x34).istore(4) // c1 = buffer[i + 1]
    .iload(4).u2(0xb8, isHigh).br(0x99, 'sur_next')
    .aload(0).u2(0xb4, bufFld).iload(2).iload(4).op(0x55)
    .aload(0).u2(0xb4, bufFld).iload(2).iconst(1).op(0x60).iload(3).op(0x55)
    .iinc(2, 1)
    .label('sur_next')
    .iinc(2, 1).br(0xa7, 'sur_loop')
    .label('done')
    .aload(0).op(0xb0);
  cf.putMethod(0x0001, 'reverse', `()L${selfName};`, 4, 7, c.build());
  return cf.serialize();
}

// ============================================================================
// P2: TCollectors.joining — handle empty string as first element ("", "#", "##")
// ============================================================================
export function patchCollectorsClass(buf) {
  const cf = parseClassFile(buf);
  const sbLen = cf.memberRef(10, 'java/lang/StringBuilder', 'length', '()I');
  const sbAppC = cf.memberRef(10, 'java/lang/StringBuilder', 'append', '(C)Ljava/lang/StringBuilder;');
  const sbAppCS = cf.memberRef(10, 'java/lang/StringBuilder', 'append', '(Ljava/lang/CharSequence;)Ljava/lang/StringBuilder;');
  const sbAppCS3 = cf.memberRef(10, 'java/lang/StringBuilder', 'append', '(Ljava/lang/CharSequence;II)Ljava/lang/StringBuilder;');
  const sbSub1 = cf.memberRef(10, 'java/lang/StringBuilder', 'substring', '(I)Ljava/lang/String;');
  const sbCls = cf.addClass('java/lang/StringBuilder');
  const sbInit = cf.memberRef(10, 'java/lang/StringBuilder', '<init>', '()V');
  const sbAppS = cf.memberRef(10, 'java/lang/StringBuilder', 'append', '(Ljava/lang/String;)Ljava/lang/StringBuilder;');
  const sbToStr = cf.memberRef(10, 'java/lang/StringBuilder', 'toString', '()Ljava/lang/String;');

  // lambda$joining$1(CharSequence delim, StringBuilder sb, CharSequence elem)
  {
    const c = jvmCode()
      .aload(1).u2(0xb6, sbLen).br(0x9d, 'has_prev')
      .aload(1).iconst(0).u2(0xb6, sbAppC).op(0x57)
      .br(0xa7, 'append_elem')
      .label('has_prev')
      .aload(1).aload(0).u2(0xb6, sbAppCS).op(0x57)
      .label('append_elem')
      .aload(1).aload(2).u2(0xb6, sbAppCS).op(0x57)
      .op(0xb1);
    cf.putMethod(0x100a, 'lambda$joining$1', '(Ljava/lang/CharSequence;Ljava/lang/StringBuilder;Ljava/lang/CharSequence;)V', 3, 3, c.build());
  }
  // lambda$joining$2(CharSequence delim, StringBuilder a, StringBuilder b) -> StringBuilder
  {
    const c = jvmCode()
      .aload(2).u2(0xb6, sbLen).br(0x9d, 'b_nonempty')
      .aload(1).op(0xb0)
      .label('b_nonempty')
      .aload(1).u2(0xb6, sbLen).br(0x9d, 'both')
      .aload(2).op(0xb0)
      .label('both')
      .aload(1).aload(0).u2(0xb6, sbAppCS)
      .aload(2).iconst(1).aload(2).u2(0xb6, sbLen).u2(0xb6, sbAppCS3)
      .op(0xb0);
    cf.putMethod(0x100a, 'lambda$joining$2', '(Ljava/lang/CharSequence;Ljava/lang/StringBuilder;Ljava/lang/StringBuilder;)Ljava/lang/StringBuilder;', 5, 3, c.build());
  }
  // lambda$joining$3(CharSequence prefix, CharSequence suffix, StringBuilder sb) -> String
  {
    const c = jvmCode()
      .u2(0xbb, sbCls).op(0x59).u2(0xb7, sbInit)
      .aload(0).u2(0xb6, sbAppCS)
      .aload(2).u2(0xb6, sbLen).br(0x9e, 'empty_sb')
      .aload(2).iconst(1).u2(0xb6, sbSub1).u2(0xb6, sbAppS)
      .label('empty_sb')
      .aload(1).u2(0xb6, sbAppCS)
      .u2(0xb6, sbToStr).op(0xb0);
    cf.putMethod(0x100a, 'lambda$joining$3', '(Ljava/lang/CharSequence;Ljava/lang/CharSequence;Ljava/lang/StringBuilder;)Ljava/lang/String;', 4, 3, c.build());
  }
  return cf.serialize();
}

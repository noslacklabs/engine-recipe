// Node-side asset verification, deterministic classlib patching, and CSP-safe glue derivation
// for E3 Java (@live-codes/java-wasm: OpenJDK javac + TeaVM 0.14.1 Wasm-GC).
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { constants as zlibConstants, gunzipSync, gzipSync } from 'node:zlib';
import { GLUE_FILES, JAVA_ASSETS, loadAsset } from '../../lib/java/assets.mjs';
import {
  extendHashMapClass, jvmCode, makeCodeAttr, parseClassFile, patchAbstractImmutableListClass,
  patchAbstractListIterator, patchAbstractStringBuilderClass, patchArrayListClass,
  patchArraysCopyOfRange, patchBigDecimalClass, patchCharsetClass, patchCollectorsClass,
  patchDoubleClass, patchDoubleConstants, patchEnumClass, patchFloatConstants,
  patchFormatterWriterClass, patchHashSetClassJdk21, patchIntegerClass,
  patchListIteratorImpl, patchLongClass, patchMathClass, patchNEntriesMapClass,
  patchObjectClone, patchOptionalClass, patchPatternSplit, patchPrimitiveOptionalClass,
  patchRandomClass, patchRandomGeneratorClass, patchScannerClass, patchSingleSetClass,
  patchStringClass, patchSummaryStatisticsClass, patchThrowableClass, patchTimeZoneClass,
  patchTwoEntriesMapClass, replaceMethodCallInCode,
} from './java-classlib-patches.mjs';
// Local rather than from problem.mjs, so the app can import this module from its vendored copy.
const sha256 = data => createHash('sha256').update(data).digest('hex');

export const GZIP_LEVEL = 9;
export const GZIP_OS = 0xff; // RFC 1952 unknown OS, identical across Windows, Linux, and macOS

export const UPSTREAM_ASSET_NAMES = Object.freeze([
  'compiler.wasm',
  'compile-classlib-teavm.bin',
  'runtime-classlib-teavm.bin',
  'compiler.wasm-runtime.js',
]);

export const SERVED_ASSET_NAMES = Object.freeze([
  JAVA_ASSETS.compiler,
  JAVA_ASSETS.sdk,
  JAVA_ASSETS.runtime,
  JAVA_ASSETS.glue,
]);

export const JAVA_NOTICE_FILES = Object.freeze([
  'engines/java/notices/GPL-2.0-CLASSPATH-EXCEPTION.txt',
  'engines/java/notices/APACHE-2.0.txt',
  'engines/java/notices/TEAVM-NOTICE.txt',
  'engines/java/notices/WRITTEN-OFFER.txt',
]);

export const JAVA_INPUTS = Object.freeze([
  'lib/java/assets.mjs',
  'lib/java/compiler.mjs',
  'lib/java/engine.mjs',
  'lib/java/meter.mjs',
  'lib/java/runner.mjs',
  'lib/java/text.mjs',
  'tools/lib/java-assets.mjs',
  'tools/lib/java-classlib-patches.mjs',
  'tools/build-java-glue.mjs',
  'tools/lib/javaworker.mjs',
  'tools/lib/java-host.mjs',
  'tools/lib/worker-host.mjs',
  ...JAVA_NOTICE_FILES,
]);

const memoryDerivedCache = new Map();

export function upstreamAssetPath(modules, name) {
  return join(modules, 'node_modules/@live-codes/java-wasm/dist/teavm', name);
}

export function glueAssetPath(root, name = GLUE_FILES.runtime) {
  return join(root, 'engines/java', name);
}

/** Deterministic RFC 1952 gzip: fixed level, fixed mtime=0, no extra headers, fixed OS byte. */
export function deterministicGzip(bytes) {
  const raw = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const gz = Buffer.from(gzipSync(raw, {
    level: GZIP_LEVEL,
    memLevel: 8,
    windowBits: 15,
    strategy: zlibConstants.Z_DEFAULT_STRATEGY,
  }));
  if (gz.length < 18 || gz[0] !== 0x1f || gz[1] !== 0x8b || gz[2] !== 0x08 || gz[3] !== 0x00) {
    throw new Error('Unexpected gzip header');
  }
  gz[3] = 0x00;
  gz[4] = 0; gz[5] = 0; gz[6] = 0; gz[7] = 0;
  gz[9] = GZIP_OS;
  return gz;
}

// --- TeaVM classlib archive (uint16_be nameLen + utf8 name + uint32_be dataLen + data, gzipped) ---
function unpackClasslib(gzBytes) {
  const raw = gunzipSync(gzBytes);
  const entries = [];
  let off = 0;
  while (off < raw.length) {
    const nl = raw.readUInt16BE(off); off += 2;
    const name = raw.subarray(off, off + nl).toString('utf8'); off += nl;
    const dl = raw.readUInt32BE(off); off += 4;
    const data = raw.subarray(off, off + dl); off += dl;
    entries.push({ name, data });
  }
  return entries;
}

function packClasslib(entries) {
  let total = 0;
  const encoded = entries.map(({ name, data }) => {
    const nb = Buffer.from(name, 'utf8');
    total += 2 + nb.length + 4 + data.length;
    return { nb, data };
  });
  const out = Buffer.allocUnsafe(total);
  let off = 0;
  for (const { nb, data } of encoded) {
    out.writeUInt16BE(nb.length, off); off += 2;
    nb.copy(out, off); off += nb.length;
    out.writeUInt32BE(data.length, off); off += 4;
    data.copy(out, off); off += data.length;
  }
  return deterministicGzip(out);
}

// --- Pure-JS JVM .class helpers imported from ./java-classlib-patches.mjs ---
function makeImportAnnotation(cf, modName, fnName) {
  const rvaIdx = cf.addUtf8('RuntimeVisibleAnnotations');
  const typeIdx = cf.addUtf8('Lorg/teavm/interop/Import;');
  const modKeyIdx = cf.addUtf8('module');
  const modValIdx = cf.addUtf8(modName);
  const nameKeyIdx = cf.addUtf8('name');
  const nameValIdx = cf.addUtf8(fnName);
  const data = Buffer.allocUnsafe(16);
  let o = 0;
  data.writeUInt16BE(1, o); o += 2;
  data.writeUInt16BE(typeIdx, o); o += 2;
  data.writeUInt16BE(2, o); o += 2;
  data.writeUInt16BE(modKeyIdx, o); o += 2;
  data[o++] = 0x73; // 's'
  data.writeUInt16BE(modValIdx, o); o += 2;
  data.writeUInt16BE(nameKeyIdx, o); o += 2;
  data[o++] = 0x73; // 's'
  data.writeUInt16BE(nameValIdx, o); o += 2;
  return { nameIdx: rvaIdx, data };
}

function patchSdkSystemClass(buf) {
  const cf = parseClassFile(buf);
  const hasExit = cf.methods.some(m => cf.cp[m.nameIdx]?.val === 'exit' && cf.cp[m.descIdx]?.val === '(I)V');
  if (!hasExit) {
    const exitName = cf.addUtf8('exit');
    const exitDesc = cf.addUtf8('(I)V');
    const codeName = cf.addUtf8('Code');
    cf.methods.push({
      access: 0x0009, // public static
      nameIdx: exitName,
      descIdx: exitDesc,
      attrs: [makeCodeAttr(codeName, 0, 1, [0xb1])],
    });
  }
  return cf.serialize();
}

function patchRuntimeSystemClass(buf) {
  const cf = parseClassFile(buf);
  const codeName = cf.addUtf8('Code');
  // 1. System.exit(int) -> teavmProcess.exit(int)
  const exitNative = cf.addUtf8('exitWasmGC');
  const exitDesc = cf.addUtf8('(I)V');
  cf.methods.push({
    access: 0x010a, // private static native
    nameIdx: exitNative,
    descIdx: exitDesc,
    attrs: [makeImportAnnotation(cf, 'teavmProcess', 'exit')],
  });
  const exitMref = cf.addMethodRef(cf.thisClass, cf.addNameAndType(exitNative, exitDesc));
  const exitCode = [0x1a, 0xb8, (exitMref >> 8) & 0xff, exitMref & 0xff, 0xb1];
  const existingExit = cf.findMethod('exit', '(I)V');
  if (existingExit) {
    existingExit.attrs = [makeCodeAttr(codeName, 1, 1, exitCode)];
  } else {
    cf.methods.push({
      access: 0x0009,
      nameIdx: cf.addUtf8('exit'),
      descIdx: exitDesc,
      attrs: [makeCodeAttr(codeName, 1, 1, exitCode)],
    });
  }
  // 2. System.nanoTime() -> teavmDate.nanoTime() so Thread.sleep(ms) advances nanoTime deterministically
  const nanoNative = cf.addUtf8('nanoTimeWasmGC');
  const nanoDesc = cf.addUtf8('()J');
  cf.methods.push({
    access: 0x010a,
    nameIdx: nanoNative,
    descIdx: nanoDesc,
    attrs: [makeImportAnnotation(cf, 'teavmDate', 'nanoTime')],
  });
  const nanoMref = cf.addMethodRef(cf.thisClass, cf.addNameAndType(nanoNative, nanoDesc));
  const existingNano = cf.findMethod('nanoTime', '()J');
  if (!existingNano) throw new Error('Unexpected TSystem: missing nanoTime()J');
  existingNano.attrs = [makeCodeAttr(codeName, 2, 0, [0xb8, (nanoMref >> 8) & 0xff, nanoMref & 0xff, 0xad])];
  return cf.serialize();
}

function patchRuntimeExitClass(buf, isStatic) {
  const cf = parseClassFile(buf);
  const nativeName = cf.addUtf8('exitWasmGC');
  const exitDesc = cf.addUtf8('(I)V');
  const codeName = cf.addUtf8('Code');
  cf.methods.push({
    access: 0x010a, // private static native
    nameIdx: nativeName,
    descIdx: exitDesc,
    attrs: [makeImportAnnotation(cf, 'teavmProcess', 'exit')],
  });
  const natIdx = cf.addNameAndType(nativeName, exitDesc);
  const mrefIdx = cf.addMethodRef(cf.thisClass, natIdx);
  const code = [isStatic ? 0x1a : 0x1b, 0xb8, (mrefIdx >> 8) & 0xff, mrefIdx & 0xff, 0xb1];
  const exitName = cf.addUtf8('exit');
  const existing = cf.methods.find(m => cf.cp[m.nameIdx]?.val === 'exit' && cf.cp[m.descIdx]?.val === '(I)V');
  if (existing) {
    existing.attrs = [makeCodeAttr(codeName, 1, isStatic ? 1 : 2, code)];
  } else {
    cf.methods.push({
      access: isStatic ? 0x0009 : 0x0001,
      nameIdx: exitName,
      descIdx: exitDesc,
      attrs: [makeCodeAttr(codeName, 1, isStatic ? 1 : 2, code)],
    });
  }
  return cf.serialize();
}

function patchLocaleDefaultUs(buf) {
  const cf = parseClassFile(buf);
  const clinit = cf.findMethod('<clinit>', '()V');
  if (!clinit) throw new Error('Unexpected TLocale: missing <clinit>');
  const codeAttr = clinit.attrs.find(a => cf.cp[a.nameIdx]?.val === 'Code');
  if (!codeAttr) throw new Error('Unexpected TLocale: missing <clinit> Code');
  const usField = cf.findMemberRef(9, 'org/teavm/classlib/java/util/TLocale', 'US', 'Lorg/teavm/classlib/java/util/TLocale;');
  const defField = cf.findMemberRef(9, 'org/teavm/classlib/java/util/TLocale', 'defaultLocale', 'Lorg/teavm/classlib/java/util/TLocale;');
  const cldrGet = cf.findMemberRef(10, 'org/teavm/classlib/impl/unicode/CLDRHelper', 'getDefaultLocale', '()Lorg/teavm/platform/metadata/StringResource;');
  if (usField < 0 || defField < 0 || cldrGet < 0) {
    throw new Error(`Unexpected TLocale constant pool (US=${usField}, defaultLocale=${defField}, CLDR=${cldrGet})`);
  }
  const maxStack = codeAttr.data.readUInt16BE(0);
  const maxLocals = codeAttr.data.readUInt16BE(2);
  const codeLen = codeAttr.data.readUInt32BE(4);
  const orig = codeAttr.data.subarray(8, 8 + codeLen);
  const needle = Buffer.from([0xb8, (cldrGet >> 8) & 0xff, cldrGet & 0xff]);
  const pos = orig.indexOf(needle);
  if (pos < 0 || orig[orig.length - 1] !== 0xb1) {
    throw new Error('Unexpected TLocale.<clinit> bytecode layout');
  }
  const tail = Buffer.from([
    0xb2, (usField >> 8) & 0xff, usField & 0xff,   // getstatic TLocale.US
    0xb3, (defField >> 8) & 0xff, defField & 0xff, // putstatic TLocale.defaultLocale
    0xb1,                                          // return
  ]);
  const newCode = Buffer.concat([orig.subarray(0, pos), tail]);
  clinit.attrs = [makeCodeAttr(cf.addUtf8('Code'), Math.max(maxStack, 1), maxLocals, newCode)];
  return cf.serialize();
}

function patchClassAssertionsOff(buf) {
  const cf = parseClassFile(buf);
  const m = cf.findMethod('desiredAssertionStatus', '()Z');
  if (!m) throw new Error('Unexpected TClass: missing desiredAssertionStatus()Z');
  const codeAttr = m.attrs.find(a => cf.cp[a.nameIdx]?.val === 'Code');
  if (!codeAttr) throw new Error('Unexpected TClass: missing desiredAssertionStatus Code');
  const codeLen = codeAttr.data.readUInt32BE(4);
  const orig = codeAttr.data.subarray(8, 8 + codeLen);
  if (orig.length !== 2 || orig[0] !== 0x04 || orig[1] !== 0xac) {
    throw new Error('Unexpected TClass.desiredAssertionStatus bytecode');
  }
  m.attrs = [makeCodeAttr(cf.addUtf8('Code'), 1, 1, [0x03, 0xac])]; // iconst_0; ireturn
  return cf.serialize();
}

function patchRuntimeThreadClass(buf) {
  const cf = parseClassFile(buf);
  const codeName = cf.addUtf8('Code');
  // 1. Thread.start() throws UnsupportedOperationException("threads are not available")
  const startM = cf.findMethod('start', '()V');
  if (!startM) throw new Error('Unexpected TThread: missing start()V');
  const uoeCls = cf.addClass('java/lang/UnsupportedOperationException');
  const uoeInit = cf.memberRef(10, 'java/lang/UnsupportedOperationException', '<init>', '(Ljava/lang/String;)V');
  const uoeMsg = cf.addString('threads are not available');
  const startCode = jvmCode()
    .u2(0xbb, uoeCls)
    .op(0x59)
    .u2(0x13, uoeMsg)
    .u2(0xb7, uoeInit)
    .op(0xbf)
    .build();
  startM.attrs = [makeCodeAttr(codeName, 3, 1, startCode)];

  // 2. Thread.sleep(long) validates millis >= 0, checks interrupt flag, advances virtual clock, returns
  const sleepM = cf.findMethod('sleep', '(J)V');
  if (!sleepM) throw new Error('Unexpected TThread: missing sleep(J)V');
  const sleepNative = cf.addUtf8('sleepWasmGC');
  const sleepDesc = cf.addUtf8('(J)V');
  cf.methods.push({
    access: 0x010a, // private static native
    nameIdx: sleepNative,
    descIdx: sleepDesc,
    attrs: [makeImportAnnotation(cf, 'teavmDate', 'advanceClock')],
  });
  const sleepNativeRef = cf.addMethodRef(cf.thisClass, cf.addNameAndType(sleepNative, sleepDesc));
  const iaeCls = cf.addClass('java/lang/IllegalArgumentException');
  const iaeInit = cf.memberRef(10, 'java/lang/IllegalArgumentException', '<init>', '(Ljava/lang/String;)V');
  const iaeMsg = cf.addString('timeout value is negative');
  const ieCls = cf.addClass('org/teavm/classlib/java/lang/TInterruptedException');
  const ieInit = cf.memberRef(10, 'org/teavm/classlib/java/lang/TInterruptedException', '<init>', '(Ljava/lang/String;)V');
  const ieMsg = cf.addString('sleep interrupted');
  const interruptedRef = cf.memberRef(10, 'org/teavm/classlib/java/lang/TThread', 'interrupted', '()Z');
  const sleepCode = jvmCode()
    .op(0x1e, 0x09, 0x94)                 // lload_0; lconst_0; lcmp
    .br(0x9c, 'nonneg')                   // ifge nonneg
    .u2(0xbb, iaeCls).op(0x59).u2(0x13, iaeMsg).u2(0xb7, iaeInit).op(0xbf)
    .label('nonneg')
    .u2(0xb8, interruptedRef)
    .br(0x99, 'ok')                       // ifeq ok
    .u2(0xbb, ieCls).op(0x59).u2(0x13, ieMsg).u2(0xb7, ieInit).op(0xbf)
    .label('ok')
    .op(0x1e).u2(0xb8, sleepNativeRef)
    .op(0xb1)
    .build();
  sleepM.access &= ~0x0100; // clear ACC_NATIVE
  sleepM.attrs = [
    ...sleepM.attrs.filter(a => {
      const n = cf.cp[a.nameIdx]?.val;
      return n !== 'RuntimeVisibleAnnotations' && n !== 'Code';
    }),
    makeCodeAttr(codeName, 4, 2, sleepCode),
  ];
  return cf.serialize();
}

function patchHashMapClass(buf) {
  const cf = parseClassFile(buf);
  const codeName = cf.addUtf8('Code');
  const objHashRef = cf.findMemberRef(10, 'java/lang/Object', 'hashCode', '()I');
  const elemDataFld = cf.findMemberRef(9, 'org/teavm/classlib/java/util/THashMap', 'elementData', '[Lorg/teavm/classlib/java/util/THashMap$HashEntry;');
  const entryCls = cf.addClass('org/teavm/classlib/java/util/THashMap$HashEntry');
  const entryInit = cf.findMemberRef(10, 'org/teavm/classlib/java/util/THashMap$HashEntry', '<init>', '(Ljava/lang/Object;I)V');
  const entryNextFld = cf.findMemberRef(9, 'org/teavm/classlib/java/util/THashMap$HashEntry', 'next', 'Lorg/teavm/classlib/java/util/THashMap$HashEntry;');
  const entryHashFld = cf.findMemberRef(9, 'org/teavm/classlib/java/util/THashMap$HashEntry', 'origKeyHash', 'I');
  const calcCapRef = cf.findMemberRef(10, 'org/teavm/classlib/java/util/THashMap', 'calculateCapacity', '(I)I');
  const newArrRef = cf.findMemberRef(10, 'org/teavm/classlib/java/util/THashMap', 'newElementArray', '(I)[Lorg/teavm/classlib/java/util/THashMap$HashEntry;');
  const compThreshRef = cf.findMemberRef(10, 'org/teavm/classlib/java/util/THashMap', 'computeThreshold', '()V');
  for (const [k, v] of Object.entries({ objHashRef, elemDataFld, entryInit, entryNextFld, entryHashFld, calcCapRef, newArrRef, compThreshRef })) {
    if (v < 0) throw new Error(`Unexpected THashMap constant pool: missing ${k}`);
  }

  // 1. Add package-private static int spreadHash(Object key) = key == null ? 0 : (h = key.hashCode()) ^ (h >>> 16)
  const spreadName = cf.addUtf8('spreadHash');
  const spreadDesc = cf.addUtf8('(Ljava/lang/Object;)I');
  const spreadCode = jvmCode()
    .op(0x2a).br(0xc7, 'nonnull')         // aload_0; ifnonnull nonnull
    .op(0x03, 0xac)                       // iconst_0; ireturn
    .label('nonnull')
    .op(0x2a).u2(0xb6, objHashRef)        // aload_0; invokevirtual Object.hashCode()I
    .op(0x59, 0x10, 16, 0x7c, 0x82, 0xac) // dup; bipush 16; iushr; ixor; ireturn
    .build();
  cf.methods.push({
    access: 0x0008, // package-private static
    nameIdx: spreadName,
    descIdx: spreadDesc,
    attrs: [makeCodeAttr(codeName, 2, 1, spreadCode)],
  });
  const spreadRef = cf.addMethodRef(cf.thisClass, cf.addNameAndType(spreadName, spreadDesc));

  // 2. Replace all 3 Object.hashCode() sites (entryByKey, putImpl, removeByKey) in-place with THashMap.spreadHash(key)
  let replaced = 0;
  for (const [name, desc] of [
    ['entryByKey', '(Ljava/lang/Object;)Lorg/teavm/classlib/java/util/THashMap$HashEntry;'],
    ['putImpl', '(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;'],
    ['removeByKey', '(Ljava/lang/Object;)Lorg/teavm/classlib/java/util/THashMap$HashEntry;'],
  ]) {
    const m = cf.findMethod(name, desc);
    if (!m) throw new Error(`Unexpected THashMap: missing ${name}${desc}`);
    replaced += replaceMethodCallInCode(cf, m, 0xb6, objHashRef, 0xb8, spreadRef);
  }
  if (replaced !== 3) throw new Error(`Expected 3 hashCode sites in THashMap, replaced ${replaced}`);

  // 3. Patch createHashedEntry to append to bucket tail (matches OpenJDK 21 putVal order)
  const createM = cf.findMethod('createHashedEntry', '(Ljava/lang/Object;II)Lorg/teavm/classlib/java/util/THashMap$HashEntry;');
  if (!createM) throw new Error('Unexpected THashMap: missing createHashedEntry');
  const createCode = jvmCode()
    .u2(0xbb, entryCls).op(0x59, 0x2b, 0x1d).u2(0xb7, entryInit).op(0x3a, 4) // entry = new HashEntry(key, hash)
    .op(0x2a).u2(0xb4, elemDataFld).op(0x1c, 0x32, 0x3a, 5)                  // cur = elementData[index]
    .op(0x19, 5).br(0xc7, 'loop')                                            // if (cur != null) goto loop
    .op(0x2a).u2(0xb4, elemDataFld).op(0x1c, 0x19, 4, 0x53)                  // elementData[index] = entry
    .op(0x19, 4, 0xb0)                                                       // return entry
    .label('loop')
    .op(0x19, 5).u2(0xb4, entryNextFld).br(0xc6, 'append')                   // if (cur.next == null) goto append
    .op(0x19, 5).u2(0xb4, entryNextFld).op(0x3a, 5)                          // cur = cur.next
    .br(0xa7, 'loop')
    .label('append')
    .op(0x19, 5, 0x19, 4).u2(0xb5, entryNextFld)                             // cur.next = entry
    .op(0x19, 4, 0xb0)                                                       // return entry
    .build();
  createM.attrs = [makeCodeAttr(codeName, 4, 6, createCode)];

  // 4. Patch rehash(int) to preserve bucket chain order (OpenJDK 21 loHead/loTail + hiHead/hiTail split on doubling)
  const rehashM = cf.findMethod('rehash', '(I)V');
  if (!rehashM) throw new Error('Unexpected THashMap: missing rehash(I)V');
  // locals: 0=this, 1=capacity, 2=length, 3=newData, 4=oldData, 5=oldLen, 6=i, 7=e, 8=next,
  //         9=loHead/idx, 10=loTail/cur, 11=hiHead, 12=hiTail
  const r = jvmCode()
    .op(0x1b).br(0x9a, 'shift')                                              // capacity != 0 ?
    .op(0x04).br(0xa7, 'calc')                                               // 1
    .label('shift')
    .op(0x1b, 0x04, 0x78)                                                    // capacity << 1
    .label('calc')
    .u2(0xb8, calcCapRef).op(0x3d)                                           // length = calculateCapacity(...)
    .op(0x2a, 0x1c).u2(0xb6, newArrRef).op(0x4e)                             // newData = newElementArray(length)
    .op(0x2a).u2(0xb4, elemDataFld).op(0x3a, 4)                              // oldData = elementData
    .op(0x19, 4, 0xbe, 0x36, 5)                                              // oldLen = oldData.length
    .op(0x1c, 0x15, 5, 0x04, 0x78).br(0xa0, 'general')                       // if (length != (oldLen << 1)) goto general
    // Fast O(n) doubling path (OpenJDK HashMap.resize lo/hi split)
    .op(0x03, 0x36, 6)                                                       // i = 0
    .label('d_for')
    .op(0x15, 6, 0x15, 5).br(0xa2, 'done')                                   // if (i >= oldLen) goto done
    .op(0x19, 4, 0x15, 6, 0x32, 0x3a, 7)                                     // e = oldData[i]
    .op(0x19, 7).br(0xc6, 'd_next_i')                                        // if (e == null) continue
    .op(0x19, 4, 0x15, 6, 0x01, 0x53)                                        // oldData[i] = null
    .op(0x19, 7).u2(0xb4, entryNextFld).br(0xc7, 'd_multi')                  // if (e.next != null) goto d_multi
    .op(0x2d, 0x19, 7).u2(0xb4, entryHashFld).op(0x1c, 0x04, 0x64, 0x7e, 0x19, 7, 0x53) // newData[e.origKeyHash & (length - 1)] = e
    .br(0xa7, 'd_next_i')
    .label('d_multi')
    .op(0x01, 0x3a, 9, 0x01, 0x3a, 10, 0x01, 0x3a, 11, 0x01, 0x3a, 12)       // loHead=loTail=hiHead=hiTail=null
    .label('d_while')
    .op(0x19, 7).u2(0xb4, entryNextFld).op(0x3a, 8)                          // next = e.next
    .op(0x19, 7).u2(0xb4, entryHashFld).op(0x15, 5, 0x7e).br(0x9a, 'd_hi')   // if ((e.origKeyHash & oldLen) != 0) goto d_hi
    .op(0x19, 10).br(0xc7, 'd_lo_app')                                       // if (loTail != null) goto d_lo_app
    .op(0x19, 7, 0x3a, 9).br(0xa7, 'd_lo_set')                               // loHead = e
    .label('d_lo_app')
    .op(0x19, 10, 0x19, 7).u2(0xb5, entryNextFld)                            // loTail.next = e
    .label('d_lo_set')
    .op(0x19, 7, 0x3a, 10).br(0xa7, 'd_step')                                // loTail = e
    .label('d_hi')
    .op(0x19, 12).br(0xc7, 'd_hi_app')                                       // if (hiTail != null) goto d_hi_app
    .op(0x19, 7, 0x3a, 11).br(0xa7, 'd_hi_set')                              // hiHead = e
    .label('d_hi_app')
    .op(0x19, 12, 0x19, 7).u2(0xb5, entryNextFld)                            // hiTail.next = e
    .label('d_hi_set')
    .op(0x19, 7, 0x3a, 12)                                                   // hiTail = e
    .label('d_step')
    .op(0x19, 8, 0x3a, 7)                                                    // e = next
    .op(0x19, 7).br(0xc7, 'd_while')                                         // while (e != null)
    .op(0x19, 10).br(0xc6, 'd_check_hi')                                     // if (loTail != null)
    .op(0x19, 10, 0x01).u2(0xb5, entryNextFld)                               // loTail.next = null
    .op(0x2d, 0x15, 6, 0x19, 9, 0x53)                                        // newData[i] = loHead
    .label('d_check_hi')
    .op(0x19, 12).br(0xc6, 'd_next_i')                                       // if (hiTail != null)
    .op(0x19, 12, 0x01).u2(0xb5, entryNextFld)                               // hiTail.next = null
    .op(0x2d, 0x15, 6, 0x15, 5, 0x60, 0x19, 11, 0x53)                        // newData[i + oldLen] = hiHead
    .label('d_next_i')
    .op(0x84, 6, 1).br(0xa7, 'd_for')                                        // i++
    // General order-preserving path (e.g., putAllImpl multi-doubling resize)
    .label('general')
    .op(0x03, 0x36, 6)                                                       // i = 0
    .label('g_for')
    .op(0x15, 6, 0x15, 5).br(0xa2, 'done')                                   // if (i >= oldLen) goto done
    .op(0x19, 4, 0x15, 6, 0x32, 0x3a, 7)                                     // e = oldData[i]
    .op(0x19, 4, 0x15, 6, 0x01, 0x53)                                        // oldData[i] = null
    .label('g_while')
    .op(0x19, 7).br(0xc6, 'g_next_i')                                        // if (e == null) break
    .op(0x19, 7).u2(0xb4, entryNextFld).op(0x3a, 8)                          // next = e.next
    .op(0x19, 7, 0x01).u2(0xb5, entryNextFld)                                // e.next = null
    .op(0x19, 7).u2(0xb4, entryHashFld).op(0x1c, 0x04, 0x64, 0x7e, 0x36, 9)  // idx = e.origKeyHash & (length - 1)
    .op(0x2d, 0x15, 9, 0x32, 0x3a, 10)                                       // cur = newData[idx]
    .op(0x19, 10).br(0xc7, 'g_tail')                                         // if (cur != null) goto g_tail
    .op(0x2d, 0x15, 9, 0x19, 7, 0x53).br(0xa7, 'g_step')                     // newData[idx] = e
    .label('g_tail')
    .op(0x19, 10).u2(0xb4, entryNextFld).br(0xc6, 'g_app')
    .op(0x19, 10).u2(0xb4, entryNextFld).op(0x3a, 10).br(0xa7, 'g_tail')
    .label('g_app')
    .op(0x19, 10, 0x19, 7).u2(0xb5, entryNextFld)
    .label('g_step')
    .op(0x19, 8, 0x3a, 7).br(0xa7, 'g_while')
    .label('g_next_i')
    .op(0x84, 6, 1).br(0xa7, 'g_for')
    .label('done')
    .op(0x2a, 0x2d).u2(0xb5, elemDataFld)                                    // this.elementData = newData
    .op(0x2a).u2(0xb6, compThreshRef)                                        // this.computeThreshold()
    .op(0xb1)                                                                // return
    .build();
  rehashM.attrs = [makeCodeAttr(codeName, 4, 13, r)];
  extendHashMapClass(cf);
  return cf.serialize();
}

function patchLinkedHashMapClass(buf) {
  const cf = parseClassFile(buf);
  const spreadRef = cf.memberRef(10, 'org/teavm/classlib/java/util/THashMap', 'spreadHash', '(Ljava/lang/Object;)I');
  const objHashRef = cf.findMemberRef(10, 'java/lang/Object', 'hashCode', '()I');
  const objsHashRef = cf.findMemberRef(10, 'java/util/Objects', 'hashCode', '(Ljava/lang/Object;)I');
  if (objHashRef < 0 || objsHashRef < 0) throw new Error('Unexpected TLinkedHashMap constant pool');
  const getDef = cf.findMethod('getOrDefault', '(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;');
  const putImpl = cf.findMethod('putImpl', '(Ljava/lang/Object;Ljava/lang/Object;ZZ)Ljava/lang/Object;');
  if (!getDef || !putImpl) throw new Error('Unexpected TLinkedHashMap methods');
  const c1 = replaceMethodCallInCode(cf, getDef, 0xb6, objHashRef, 0xb8, spreadRef);
  const c2 = replaceMethodCallInCode(cf, putImpl, 0xb8, objsHashRef, 0xb8, spreadRef);
  if (c1 !== 1 || c2 !== 1) throw new Error(`Expected 1+1 hashCode sites in TLinkedHashMap, replaced ${c1}+${c2}`);
  return cf.serialize();
}

function patchIanaTimeZoneClass(buf) {
  const cf = parseClassFile(buf);
  const codeName = cf.addUtf8('Code');
  const cloneM = cf.findMethod('clone', '()Lorg/teavm/classlib/java/util/TIANATimeZone;');
  if (!cloneM) throw new Error('Unexpected TIANATimeZone: missing clone()');
  const selfCls = cf.thisClass;
  const initRef = cf.findMemberRef(10, 'org/teavm/classlib/java/util/TIANATimeZone', '<init>', '(Lorg/teavm/classlib/impl/tz/DateTimeZone;)V');
  const zoneFld = cf.findMemberRef(9, 'org/teavm/classlib/java/util/TIANATimeZone', 'underlyingZone', 'Lorg/teavm/classlib/impl/tz/DateTimeZone;');
  const rawFld = cf.findMemberRef(9, 'org/teavm/classlib/java/util/TIANATimeZone', 'rawOffset', 'I');
  const diffFld = cf.findMemberRef(9, 'org/teavm/classlib/java/util/TIANATimeZone', 'diff', 'I');
  const getIdRef = cf.memberRef(10, 'org/teavm/classlib/java/util/TTimeZone', 'getID', '()Ljava/lang/String;');
  const setIdRef = cf.memberRef(10, 'org/teavm/classlib/java/util/TTimeZone', 'setID', '(Ljava/lang/String;)V');
  const initCtor = initRef >= 0 ? initRef : cf.memberRef(10, 'org/teavm/classlib/java/util/TIANATimeZone', '<init>', '(Lorg/teavm/classlib/impl/tz/DateTimeZone;)V');
  for (const [k, v] of Object.entries({ zoneFld, rawFld, diffFld })) {
    if (v < 0) throw new Error(`Unexpected TIANATimeZone constant pool: missing ${k}`);
  }
  // Construct TIANATimeZone directly instead of Object.clone() so TeaVM Wasm-GC keeps its virtual methods live
  const code = jvmCode()
    .u2(0xbb, selfCls).op(0x59, 0x2a).u2(0xb4, zoneFld).u2(0xb7, initCtor).op(0x4c) // copy = new TIANATimeZone(this.underlyingZone)
    .op(0x2b, 0x2a).u2(0xb6, getIdRef).u2(0xb6, setIdRef)                           // copy.setID(this.getID())
    .op(0x2b, 0x2a).u2(0xb4, rawFld).u2(0xb5, rawFld)                               // copy.rawOffset = this.rawOffset
    .op(0x2b, 0x2a).u2(0xb4, diffFld).u2(0xb5, diffFld)                             // copy.diff = this.diff
    .op(0x2b, 0xb0)                                                                 // return copy
    .build();
  cloneM.attrs = [makeCodeAttr(codeName, 3, 2, code)];
  return cf.serialize();
}

function patchCldrHelperClass(buf) {
  const cf = parseClassFile(buf);
  let patched = 0;
  for (let i = 1; i < cf.cp.length; i++) {
    if (cf.cp[i] && cf.cp[i].tag === 1 && cf.cp[i].val === 'root') {
      const replacement = Buffer.from('en', 'utf8');
      const raw = Buffer.allocUnsafe(3 + replacement.length);
      raw[0] = 1; raw.writeUInt16BE(replacement.length, 1); replacement.copy(raw, 3);
      cf.cp[i] = { tag: 1, val: 'en', raw };
      patched++;
    }
  }
  if (patched !== 1) throw new Error(`Expected 1 "root" UTF-8 entry in CLDRHelper, found ${patched}`);
  return cf.serialize();
}

/**
 * Derive the hardened learner SDK (`compile-classlib-e3.bin`):
 * - Removes `org/teavm/jso/**` (no learner JS interop)
 * - Removes `java/net/URL*`, `java/net/HttpURLConnection*`, `java/net/impl/**` (no network transport)
 * - Adds `java.lang.System.exit(int)` signature so `javac` compiles `System.exit(code)`
 */
export function adaptJavaSdk(rawBytes) {
  const entries = unpackClasslib(rawBytes);
  let sawSystem = false, sawDouble = false, sawFloat = false;
  const filtered = [];
  for (const entry of entries) {
    if (entry.name.startsWith('org/teavm/jso/')) continue;
    if (/^java\/net\/(?:URL|URLConnection|HttpURLConnection|URLStreamHandler|URLStreamHandlerFactory|impl\/)/.test(entry.name)) {
      continue;
    }
    if (entry.name === 'java/lang/System.class') {
      sawSystem = true;
      filtered.push({ name: entry.name, data: patchSdkSystemClass(entry.data) });
    } else if (entry.name === 'java/lang/Double.class') {
      sawDouble = true;
      filtered.push({ name: entry.name, data: patchDoubleConstants(entry.data) });
    } else if (entry.name === 'java/lang/Float.class') {
      sawFloat = true;
      filtered.push({ name: entry.name, data: patchFloatConstants(entry.data) });
    } else {
      filtered.push(entry);
    }
  }
  if (!sawSystem || !sawDouble || !sawFloat) {
    throw new Error('Unexpected TeaVM compile classlib: missing System, Double, or Float');
  }
  return packClasslib(filtered);
}

/**
 * Derive the hardened TeaVM runtime classlib (`runtime-classlib-e3.bin`):
 * - Removes `org/teavm/classlib/java/net/impl/XHR*`
 * - Patches `TSystem.exit(int)`/`TRuntime.exit(int)` -> `teavmProcess.exit(int)` and `TSystem.nanoTime()` -> `teavmDate.nanoTime()`
 * - Patches `CLDRHelper` `"root"` fallback key to `"en"` so `String.format(Locale.ROOT, "%.2f", ...)` works
 * - Patches `TLocale.<clinit>` so `Locale.getDefault()` is `en_US`
 * - Patches `TClass.desiredAssertionStatus()` to return `false` (assertions off by default, matching OpenJDK)
 * - Patches `TThread.start()` to throw `UnsupportedOperationException("threads are not available")` and
 *   `TThread.sleep(long)` to advance the virtual clock via `teavmDate.advanceClock(long)` and return
 * - Patches `THashMap` & `TLinkedHashMap` with OpenJDK 21 hash spreading (`h ^ (h >>> 16)`), tail insertion, and
 *   order-preserving resize so `HashMap`/`HashSet` iteration order matches OpenJDK 21
 */
export function adaptJavaRuntime(rawBytes) {
  const entries = unpackClasslib(rawBytes);
  const patchMap = {
    'org/teavm/classlib/java/lang/TSystem.class': patchRuntimeSystemClass,
    'org/teavm/classlib/java/lang/TRuntime.class': b => patchRuntimeExitClass(b, false),
    'org/teavm/classlib/impl/unicode/CLDRHelper.class': patchCldrHelperClass,
    'org/teavm/classlib/java/util/TLocale.class': patchLocaleDefaultUs,
    'org/teavm/classlib/java/lang/TClass.class': patchClassAssertionsOff,
    'org/teavm/classlib/java/lang/TThread.class': patchRuntimeThreadClass,
    'org/teavm/classlib/java/util/THashMap.class': patchHashMapClass,
    'org/teavm/classlib/java/util/TLinkedHashMap.class': patchLinkedHashMapClass,
    'org/teavm/classlib/java/util/THashSet.class': patchHashSetClassJdk21,
    'org/teavm/classlib/java/util/TIANATimeZone.class': patchIanaTimeZoneClass,
    'org/teavm/classlib/java/lang/TObject.class': patchObjectClone,
    'org/teavm/classlib/java/util/TArrays.class': patchArraysCopyOfRange,
    'org/teavm/classlib/java/util/TFormatter$FormatWriter.class': patchFormatterWriterClass,
    'org/teavm/classlib/java/lang/TMath.class': b => patchMathClass(b, false),
    'org/teavm/classlib/java/lang/TStrictMath.class': b => patchMathClass(b, true),
    'org/teavm/classlib/java/util/regex/TPattern.class': patchPatternSplit,
    'org/teavm/classlib/java/util/TRandom.class': patchRandomClass,
    'org/teavm/classlib/java/util/random/TRandomGenerator.class': patchRandomGeneratorClass,
    'org/teavm/classlib/java/util/TAbstractList$1.class': patchAbstractListIterator,
    'org/teavm/classlib/java/util/TAbstractList$TListIteratorImpl.class': patchListIteratorImpl,
    'org/teavm/classlib/java/lang/TString.class': patchStringClass,
    'org/teavm/classlib/java/lang/TThrowable.class': patchThrowableClass,
    'org/teavm/classlib/java/util/regex/TSingleSet.class': patchSingleSetClass,
    'org/teavm/classlib/java/lang/TLong.class': patchLongClass,
    'org/teavm/classlib/java/lang/TInteger.class': patchIntegerClass,
    'org/teavm/classlib/java/lang/TDouble.class': patchDoubleClass,
    'org/teavm/classlib/java/lang/TFloat.class': patchFloatConstants,
    'org/teavm/classlib/java/math/TBigDecimal.class': patchBigDecimalClass,
    'org/teavm/classlib/java/util/TOptional.class': patchOptionalClass,
    'org/teavm/classlib/java/util/TOptionalInt.class': b => patchPrimitiveOptionalClass(b, 'Int'),
    'org/teavm/classlib/java/util/TOptionalLong.class': b => patchPrimitiveOptionalClass(b, 'Long'),
    'org/teavm/classlib/java/util/TOptionalDouble.class': b => patchPrimitiveOptionalClass(b, 'Double'),
    'org/teavm/classlib/java/util/TIntSummaryStatistics.class': b => patchSummaryStatisticsClass(b, 'Int'),
    'org/teavm/classlib/java/util/TLongSummaryStatistics.class': b => patchSummaryStatisticsClass(b, 'Long'),
    'org/teavm/classlib/java/util/TDoubleSummaryStatistics.class': b => patchSummaryStatisticsClass(b, 'Double'),
    'org/teavm/classlib/java/util/TArrayList.class': patchArrayListClass,
    'org/teavm/classlib/java/lang/TEnum.class': patchEnumClass,
    'org/teavm/classlib/java/util/TScanner.class': patchScannerClass,
    'org/teavm/classlib/java/util/TTemplateCollections$AbstractImmutableList.class': patchAbstractImmutableListClass,
    'org/teavm/classlib/java/util/TTemplateCollections$TwoEntriesMap.class': patchTwoEntriesMapClass,
    'org/teavm/classlib/java/util/TTemplateCollections$NEtriesMap.class': patchNEntriesMapClass,
    'org/teavm/classlib/java/util/TTimeZone.class': patchTimeZoneClass,
    'org/teavm/classlib/java/nio/charset/TCharset.class': patchCharsetClass,
    'org/teavm/classlib/java/lang/TAbstractStringBuilder.class': patchAbstractStringBuilderClass,
    'org/teavm/classlib/java/util/stream/TCollectors.class': patchCollectorsClass,
  };
  const seen = new Set();
  const out = [];
  for (const entry of entries) {
    if (entry.name.startsWith('org/teavm/classlib/java/net/impl/XHR')) continue;
    const fn = patchMap[entry.name];
    if (fn) {
      seen.add(entry.name);
      out.push({ name: entry.name, data: fn(entry.data) });
    } else {
      out.push(entry);
    }
  }
  const missing = Object.keys(patchMap).filter(k => !seen.has(k));
  if (missing.length) {
    throw new Error(`Unexpected TeaVM runtime classlib: missing ${missing.join(', ')}`);
  }
  return packClasslib(out);
}

/**
 * Derive `compiler-e3.wasm` from the pinned upstream `compiler.wasm`:
 * Patches `com.sun.tools.javac.comp.ConstFold.fold2` (`wasm-function[4671]`) so:
 * 1. Constant integer `idiv`/`ldiv`/`irem`/`lrem` by zero returns `null` (leaving the expression
 *    unfolded so runtime throws `ArithmeticException`, instead of trapping `compiler.wasm`).
 * 2. Constant `Integer.MIN_VALUE / -1` and `Long.MIN_VALUE / -1L` evaluate to `MIN_VALUE` instead
 *    of trapping Wasm `i32.div_s` / `i64.div_s`.
 * 3. Constant `frem` / `drem` evaluate exact IEEE-754 remainder (`NaN` on `% 0.0`, `a` on `% Infinity`,
 *    exact reduction for large dividends) instead of saturating truncation `a - trunc_sat(a/b) * b`.
 */
export function adaptJavaCompiler(rawBytes) {
  const buf = Buffer.isBuffer(rawBytes) ? rawBytes : Buffer.from(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
  if (buf.length < 8 || buf[0] !== 0x00 || buf[1] !== 0x61 || buf[2] !== 0x73 || buf[3] !== 0x6d) {
    throw new Error('Unexpected compiler.wasm header');
  }
  const readUleb = (b, p) => {
    let v = 0, s = 0;
    while (true) {
      const c = b[p++];
      v |= (c & 0x7f) << s;
      if (!(c & 0x80)) return [v >>> 0, p];
      s += 7;
    }
  };
  const readSleb = (b, p) => {
    let v = 0, s = 0, c;
    do { c = b[p++]; v |= (c & 0x7f) << s; s += 7; } while (c & 0x80);
    if (s < 32 && (c & 0x40)) v |= (~0 << s);
    return [v, p];
  };
  const encUleb = v => {
    const out = [];
    do { let b = v & 0x7f; v >>>= 7; if (v !== 0) b |= 0x80; out.push(b); } while (v !== 0);
    return out;
  };
  const encSleb32 = v => {
    const out = [];
    let more = true;
    while (more) {
      let b = v & 0x7f;
      v >>= 7;
      if ((v === 0 && (b & 0x40) === 0) || (v === -1 && (b & 0x40) !== 0)) more = false;
      else b |= 0x80;
      out.push(b);
    }
    return out;
  };
  const encSleb64 = v => {
    v = BigInt(v);
    const out = [];
    let more = true;
    while (more) {
      let b = Number(v & 0x7fn);
      v >>= 7n;
      if ((v === 0n && (b & 0x40) === 0) || (v === -1n && (b & 0x40) !== 0)) more = false;
      else b |= 0x80;
      out.push(b);
    }
    return out;
  };

  const sections = [];
  let p = 8;
  while (p < buf.length) {
    const id = buf[p++];
    const [len, start] = readUleb(buf, p);
    sections.push({ id, start, end: start + len });
    p = start + len;
  }
  const impSec = sections.find(s => s.id === 2);
  const codeSec = sections.find(s => s.id === 10);
  if (!impSec || !codeSec) throw new Error('Unexpected compiler.wasm: missing import or code section');

  let numImportFuncs = 0;
  {
    let q = impSec.start;
    let n; [n, q] = readUleb(buf, q);
    for (let i = 0; i < n; i++) {
      let ml, nl;
      [ml, q] = readUleb(buf, q); q += ml;
      [nl, q] = readUleb(buf, q); q += nl;
      const kind = buf[q++];
      if (kind === 0) { [ml, q] = readUleb(buf, q); numImportFuncs++; }
      else if (kind === 1) { q++; const fl = buf[q++]; [ml, q] = readUleb(buf, q); if (fl & 1) [ml, q] = readUleb(buf, q); }
      else if (kind === 2) { const fl = buf[q++]; [ml, q] = readUleb(buf, q); if (fl & 1) [ml, q] = readUleb(buf, q); }
      else if (kind === 3) { q += 2; }
      else if (kind === 4) { q++; [ml, q] = readUleb(buf, q); }
      else throw new Error(`Unexpected compiler.wasm import kind ${kind}`);
    }
  }

  let q = codeSec.start;
  let fnCount; [fnCount, q] = readUleb(buf, q);
  const bodies = [];
  for (let i = 0; i < fnCount; i++) {
    let blen; [blen, q] = readUleb(buf, q);
    bodies.push({ start: q, end: q + blen });
    q += blen;
  }

  const targetIdx = 4671 - numImportFuncs;
  if (targetIdx < 0 || targetIdx >= bodies.length) {
    throw new Error('Unexpected compiler.wasm: ConstFold.fold2 function index out of range');
  }
  const tb = bodies[targetIdx];
  let r = tb.start;
  let lcnt; [lcnt, r] = readUleb(buf, r);
  const localsStart = r;
  let declaredLocals = 0;
  for (let i = 0; i < lcnt; i++) {
    let cnt; [cnt, r] = readUleb(buf, r);
    declaredLocals += cnt;
    const t = buf[r++];
    if (t === 0x63 || t === 0x64) { let ht; [ht, r] = readSleb(buf, r); }
  }
  if (lcnt !== 10 || declaredLocals !== 12) {
    throw new Error(`Unexpected ConstFold.fold2 locals (${lcnt} groups, ${declaredLocals} locals)`);
  }
  const origLocalsRaw = buf.subarray(localsStart, r);
  const origBody = buf.subarray(r, tb.end);

  const findUnique = (needle, label) => {
    const pat = Buffer.from(needle);
    const first = origBody.indexOf(pat);
    if (first < 0 || origBody.indexOf(pat, first + 1) >= 0) {
      throw new Error(`Unexpected ConstFold.fold2: ${label} pattern not unique (found=${first})`);
    }
    return first;
  };

  const idivOff = findUnique([0xfb, 0x02, 0x9a, 0x14, 0x31, 0x14, 0xf3, 0x11, 0x6d, 0x10, 0x46, 0x10, 0x9b, 0x01], 'idiv') + 8;
  const ldivOff = findUnique([0xfb, 0x02, 0x9a, 0x14, 0x33, 0x14, 0xd8, 0x13, 0x7f, 0x21, 0x0d], 'ldiv') + 8;
  const iremOff = findUnique([0xfb, 0x02, 0x9a, 0x14, 0x31, 0x14, 0xf3, 0x11, 0x6f, 0x10, 0x46, 0x10, 0x9b, 0x01], 'irem') + 8;
  const lremOff = findUnique([0xfb, 0x02, 0x9a, 0x14, 0x33, 0x14, 0xd8, 0x13, 0x81, 0x21, 0x0d], 'lrem') + 8;
  const fremOff = findUnique([0x95, 0xfc, 0x00, 0xb2, 0x20, 0x0e, 0x94, 0x93], 'frem');
  const dremOff = findUnique([0xa3, 0xfc, 0x06, 0xb9, 0x20, 0x0f, 0xa2, 0xa1], 'drem');

  // Appended locals: 2x i32 (16, 17), 3x i64 (18, 19, 20), 2x f64 (21, 22)
  const lI32a = 16, lI32b = 17, lI64a = 18, lI64b = 19, lI64c = 20, lF64a = 21, lF64b = 22;
  const newLocalsHdr = Buffer.from([
    ...encUleb(lcnt + 3),
    ...origLocalsRaw,
    0x02, 0x7f,
    0x03, 0x7e,
    0x02, 0x7c,
  ]);

  const safeIdiv = [
    0x21, lI32b, 0x21, lI32a,
    0x20, lI32b, 0x45, 0x04, 0x40, 0xd0, 0x71, 0x0f, 0x0b,
    0x20, lI32a, 0x41, ...encSleb32(-2147483648), 0x46,
    0x20, lI32b, 0x41, ...encSleb32(-1), 0x46, 0x71,
    0x04, 0x7f, 0x41, ...encSleb32(-2147483648),
    0x05, 0x20, lI32a, 0x20, lI32b, 0x6d, 0x0b,
  ];
  const safeLdiv = [
    0x21, lI64b, 0x21, lI64a,
    0x20, lI64b, 0x50, 0x04, 0x40, 0xd0, 0x71, 0x0f, 0x0b,
    0x20, lI64a, 0x42, ...encSleb64(-9223372036854775808n), 0x51,
    0x20, lI64b, 0x42, ...encSleb64(-1n), 0x51, 0x71,
    0x04, 0x7e, 0x42, ...encSleb64(-9223372036854775808n),
    0x05, 0x20, lI64a, 0x20, lI64b, 0x7f, 0x0b,
  ];
  const safeIrem = [
    0x21, lI32b, 0x21, lI32a,
    0x20, lI32b, 0x45, 0x04, 0x40, 0xd0, 0x71, 0x0f, 0x0b,
    0x20, lI32a, 0x20, lI32b, 0x6f,
  ];
  const safeLrem = [
    0x21, lI64b, 0x21, lI64a,
    0x20, lI64b, 0x50, 0x04, 0x40, 0xd0, 0x71, 0x0f, 0x0b,
    0x20, lI64a, 0x20, lI64b, 0x81,
  ];

  const nanBytes = [0x44, 0, 0, 0, 0, 0, 0, 0xf8, 0x7f];
  const INF_BITS = 0x7ff0000000000000n;
  const SIGN_MASK = -9223372036854775808n;
  const ABS_MASK = 0x7fffffffffffffffn;
  const MANT_MASK = 0x000fffffffffffffn;
  const IMPLICIT = 0x0010000000000000n;
  const dremCode = [
    0x21, lF64b, 0x21, lF64a,
    0x02, 0x7c,
      0x20, lF64a, 0xbd, 0x22, lI64a, 0x42, ...encSleb64(SIGN_MASK), 0x83, 0x21, lI64c,
      0x20, lI64a, 0x42, ...encSleb64(ABS_MASK), 0x83, 0x21, lI64a,
      0x20, lF64b, 0xbd, 0x42, ...encSleb64(ABS_MASK), 0x83, 0x21, lI64b,
      0x20, lI64b, 0x50,
      0x20, lI64a, 0x42, ...encSleb64(INF_BITS), 0x59, 0x72,
      0x20, lI64b, 0x42, ...encSleb64(INF_BITS), 0x56, 0x72,
      0x04, 0x40, ...nanBytes, 0x0c, 0x01, 0x0b,
      0x20, lI64a, 0x20, lI64b, 0x54, 0x04, 0x40, 0x20, lF64a, 0x0c, 0x01, 0x0b,
      0x20, lI64a, 0x20, lI64b, 0x51, 0x04, 0x40, 0x20, lI64c, 0xbf, 0x0c, 0x01, 0x0b,
      0x20, lI64a, 0x42, 52, 0x88, 0xa7, 0x22, lI32a, 0x45,
      0x04, 0x40,
        0x41, 0x01, 0x21, lI32a,
        0x03, 0x40,
          0x20, lI64a, 0x42, ...encSleb64(IMPLICIT), 0x83, 0x50,
          0x04, 0x40,
            0x20, lI64a, 0x42, 1, 0x86, 0x21, lI64a,
            0x20, lI32a, 0x41, 1, 0x6b, 0x21, lI32a,
            0x0c, 0x01,
          0x0b,
        0x0b,
      0x05,
        0x20, lI64a, 0x42, ...encSleb64(MANT_MASK), 0x83, 0x42, ...encSleb64(IMPLICIT), 0x84, 0x21, lI64a,
      0x0b,
      0x20, lI64b, 0x42, 52, 0x88, 0xa7, 0x22, lI32b, 0x45,
      0x04, 0x40,
        0x41, 0x01, 0x21, lI32b,
        0x03, 0x40,
          0x20, lI64b, 0x42, ...encSleb64(IMPLICIT), 0x83, 0x50,
          0x04, 0x40,
            0x20, lI64b, 0x42, 1, 0x86, 0x21, lI64b,
            0x20, lI32b, 0x41, 1, 0x6b, 0x21, lI32b,
            0x0c, 0x01,
          0x0b,
        0x0b,
      0x05,
        0x20, lI64b, 0x42, ...encSleb64(MANT_MASK), 0x83, 0x42, ...encSleb64(IMPLICIT), 0x84, 0x21, lI64b,
      0x0b,
      0x20, lI32a, 0x20, lI32b, 0x6b, 0x21, lI32a,
      0x03, 0x40,
        0x20, lI32a, 0x41, 0, 0x4a,
        0x04, 0x40,
          0x20, lI64a, 0x20, lI64b, 0x59,
          0x04, 0x40, 0x20, lI64a, 0x20, lI64b, 0x7d, 0x21, lI64a, 0x0b,
          0x20, lI64a, 0x50,
          0x04, 0x40, 0x20, lI64c, 0xbf, 0x0c, 0x03, 0x0b,
          0x20, lI64a, 0x42, 1, 0x86, 0x21, lI64a,
          0x20, lI32a, 0x41, 1, 0x6b, 0x21, lI32a,
          0x0c, 0x01,
        0x0b,
      0x0b,
      0x20, lI64a, 0x20, lI64b, 0x59,
      0x04, 0x40, 0x20, lI64a, 0x20, lI64b, 0x7d, 0x21, lI64a, 0x0b,
      0x20, lI64a, 0x50,
      0x04, 0x40, 0x20, lI64c, 0xbf, 0x0c, 0x01, 0x0b,
      0x03, 0x40,
        0x20, lI64a, 0x42, ...encSleb64(IMPLICIT), 0x83, 0x50,
        0x04, 0x40,
          0x20, lI64a, 0x42, 1, 0x86, 0x21, lI64a,
          0x20, lI32b, 0x41, 1, 0x6b, 0x21, lI32b,
          0x0c, 0x01,
        0x0b,
      0x0b,
      0x20, lI32b, 0x41, 0, 0x4a,
      0x04, 0x7c,
        0x20, lI64c,
        0x20, lI32b, 0xac, 0x42, 52, 0x86, 0x84,
        0x20, lI64a, 0x42, ...encSleb64(MANT_MASK), 0x83, 0x84,
        0xbf,
      0x05,
        0x20, lI64c,
        0x20, lI64a, 0x41, 1, 0x20, lI32b, 0x6b, 0xac, 0x88, 0x84,
        0xbf,
      0x0b,
    0x0b,
  ];
  const safeFrem = [0x1a, 0x1a, 0xbb, 0x20, 0x0e, 0xbb, ...dremCode, 0xb6];
  const safeDrem = [0x1a, 0x1a, 0x20, 0x0f, ...dremCode];

  const repls = [
    [idivOff, 1, safeIdiv],
    [ldivOff, 1, safeLdiv],
    [iremOff, 1, safeIrem],
    [lremOff, 1, safeLrem],
    [fremOff, 8, safeFrem],
    [dremOff, 8, safeDrem],
  ].sort((a, b) => a[0] - b[0]);

  const bodyChunks = [];
  let cur = 0;
  for (const [off, len, bytes] of repls) {
    if (off < cur) throw new Error('Overlapping ConstFold.fold2 patch sites');
    bodyChunks.push(origBody.subarray(cur, off), Buffer.from(bytes));
    cur = off + len;
  }
  bodyChunks.push(origBody.subarray(cur));
  const newFn = Buffer.concat([newLocalsHdr, ...bodyChunks]);

  const newCodeChunks = [Buffer.from(encUleb(fnCount))];
  for (let i = 0; i < fnCount; i++) {
    const body = i === targetIdx ? newFn : buf.subarray(bodies[i].start, bodies[i].end);
    newCodeChunks.push(Buffer.from(encUleb(body.length)), body);
  }
  const newCodeSec = Buffer.concat(newCodeChunks);

  const outChunks = [buf.subarray(0, 8)];
  for (const s of sections) {
    if (s.id === 10) {
      outChunks.push(Buffer.from([10, ...encUleb(newCodeSec.length)]), newCodeSec);
    } else {
      const payload = buf.subarray(s.start, s.end);
      outChunks.push(Buffer.from([s.id, ...encUleb(payload.length)]), payload);
    }
  }
  return Buffer.concat(outChunks);
}

/**
 * Derive the CSP-safe TeaVM Wasm-GC runtime glue (`java-runtime-glue.mjs`) from `compiler.wasm-runtime.js`:
 * - Eliminates every `new Function` (safe under strict CSP without `unsafe-eval`)
 * - Restricts `global()` to a closed deterministic allowlist (`performance.now() -> 0`, `navigator.hardwareConcurrency -> 1`)
 * - Restricts `createFunction*` to a closed allowlist of known TeaVM internal JSBody snippets (with UTC timezone offset = 0)
 * - Disables global mutations (`setProperty(null, ...)`, `globalThis.__teavmActiveProgram`, `globalThis.__teavmInstallFileImports`)
 * - Disables dynamic `import(a)` auto-imports
 * - Allows `load()` to instantiate a pre-compiled `WebAssembly.Module` directly (zero re-compile per case)
 */
export function adaptJavaRuntimeGlue(source) {
  const text = (typeof source === 'string' ? source : Buffer.from(source).toString('utf8')).replace(/\r\n/g, '\n');

  const anchorD = 'function D(e){let t=n.get(e);if(typeof t==="undefined"){t=new Function("return "+e+";");n.set(e,t)}return t()}function O(e,t){new Function("value",e+" = value;")(t)}';
  const anchorS = 'function S(t,e){const n=[];const r=[];for(let e=0;e<t.length;++e){const a="p"+e;n.push(a);r.push(a)}if(e){const s=r.length-1;r[s]="..."+r[s]}const o=r.join(", ");return new Function("rethrowJavaAsJs","fn",`return function(${o}) {\n    try {\n        return fn(${n.join(", ")});\n    } catch (e) {\n        rethrowJavaAsJs(e);\n    }\n};`)(j,t)}function W(e,t){return new Function("constructor",`return function ${e}(marker, javaObject) {\n    return constructor.call(this, marker, javaObject);\n}\n`)(t)}';
  const anchorDefineMethod = 'defineMethod(e,t,n,r){const o=[];const a=[];for(let e=1;e<n.length;++e){const l="p"+e;o.push(l);a.push(l)}if(r){const c=a.length-1;a[c]="..."+a[c]}const s=a.join(", ");e.prototype[t]=new Function("rethrowJavaAsJs","fn",`return function(${s}) {\n    try {\n        return fn(${["this",...o].join(", ")});\n    } catch (e) {\n        rethrowJavaAsJs(e);\n    }\n};`)(j,n)}';
  const anchorLoop = 'const C=[];for(let e=0;e<32;++e){const F=C.length===0?"":C.join(", ");const T=[...C,"body"].join(", ");t.teavmJso["createFunction"+e]=new Function("wrapCallFromJavaToJs",...C,"body",`return new Function(\'wrapCallFromJavaToJs\', ${T}).bind(this, wrapCallFromJavaToJs);`).bind(null,k);t.teavmJso["bindFunction"+e]=(e,...t)=>e.bind(null,...t);t.teavmJso["callFunction"+e]=new Function("rethrowJsAsJava","fn",...C,`try {\n    return fn(${F});\n} catch (e) {\n    rethrowJsAsJava(e);\n}`).bind(null,x);t.teavmJso["callMethod"+e]=new Function("rethrowJsAsJava","getGlobalName","instance","method",...C,`try {\n    return instance !== null\n        ? instance[method](${F})\n        : getGlobalName(method)(${F});\n} catch (e) {\n    rethrowJsAsJava(e);\n}`).bind(null,x,D);t.teavmJso["construct"+e]=new Function("rethrowJsAsJava","constructor",...C,`try {\n    return new constructor(${F});\n} catch (e) {\n    rethrowJsAsJava(e);\n}`).bind(null,x);t.teavmJso["arrayOf"+e]=new Function(...C,"return ["+F+"]");C.push("p"+(e+1))}';
  const anchorAutoImport = 'async function j(e,o){const t=[];const n={};for(const{module:a,name:r}of p(e)){if(a in o){continue}let e=n[a];if(e===void 0){const s=[];e=s;n[a]=e;t.push((async()=>{const e=await import(a);const t={};for(const n of s){const r=n==="__self__"?e:e[n];t[n]=new WebAssembly.Global({value:"externref",mutable:false},r)}o[a]=t})())}e.push(r)}if(t.length===0){return}await Promise.all(t)}';
  const anchorGlobalHooks = 'if(typeof globalThis!=="undefined"&&typeof globalThis.__teavmInstallFileImports==="function"){globalThis.__teavmInstallFileImports(f)}if(!t.noAutoImports){await j(c,f)}';
  const anchorActiveProg = 'if(typeof globalThis!=="undefined"){globalThis.__teavmActiveProgram=w}';
  const anchorCompileJ = 'async function J(e,t){if(typeof e!=="string"){return await WebAssembly.compile(e,{builtins:["js-string"]})}const[n,r]=await m(e,t);const o=await WebAssembly.compileStreaming(n,{builtins:["js-string"]});r();return o}';
  const anchorNodeFs = 'async function b(){if(!y){y=import("node:fs/promises")}return await y}';
  const anchorEmscriptenImport = 'async function I(e,c){const t=Object.entries(e);return Promise.all(t.map(async([e,{pathToJs:t,pathToWasm:n}])=>{const[r,o]=await m(n,c);const[a,s]=await Promise.all([import(t),WebAssembly.compileStreaming(r)]);const l={name:e,jsLoader:a.default,wasmModule:s};o();return l}))}';

  for (const [label, anchor] of [
    ['global D/O', anchorD],
    ['S/W', anchorS],
    ['defineMethod', anchorDefineMethod],
    ['createFunction loop', anchorLoop],
    ['autoImport j', anchorAutoImport],
    ['globalHooks', anchorGlobalHooks],
    ['activeProgram', anchorActiveProg],
    ['compile J', anchorCompileJ],
    ['nodeFs b', anchorNodeFs],
    ['emscripten I', anchorEmscriptenImport],
  ]) {
    if (!text.includes(anchor)) throw new Error('Unexpected TeaVM runtime glue: missing ' + label);
  }

  const safeDO = `const __SAFE_GLOBALS=Object.freeze({Object,Array,Number,String,Boolean,Math,Date,Map,Set,WeakMap,WeakRef,FinalizationRegistry:typeof FinalizationRegistry==="function"?FinalizationRegistry:undefined,Symbol,Error,TypeError,RangeError,RegExp,Int8Array,Uint8Array,Uint8ClampedArray,Int16Array,Uint16Array,Int32Array,Uint32Array,Float32Array,Float64Array,ArrayBuffer,DataView,Promise,console,undefined:void 0,NaN,Infinity,isFinite:Number.isFinite,isNaN:Number.isNaN,performance:Object.freeze({now:()=>0}),navigator:Object.freeze({hardwareConcurrency:1})});function D(e){if(Object.hasOwn(__SAFE_GLOBALS,e))return __SAFE_GLOBALS[e];throw new Error("Disallowed global access: "+e)}function O(e){throw new Error("Disallowed global write: "+e)}function __normJsBody(s){return String(s).replace(/\\s+/g," ").replace(/\\s*([=!<>{}();,:?&|])\\s*/g,"$1").trim()}const __TYPED_CTORS=Object.freeze({Int8Array,Uint8Array,Uint8ClampedArray,Int16Array,Uint16Array,Int32Array,Uint32Array,Float32Array,Float64Array});function __resolveTeaVmSnippet(params,body){const norm=__normJsBody(body);const arity=params.length;if(arity===0){if(norm==="return Object.create(null);")return()=>Object.create(null);if(norm==="return{};")return()=>({});if(norm==="return new Array();")return()=>[];if(norm==="return new Map();")return()=>new Map;if(norm==="return new WeakMap();")return()=>new WeakMap;if(norm==="return void 0;")return()=>{};if(norm==="return new Date();")return()=>new Date(1767225600000);if(norm==="return navigator.hardwareConcurrency"||norm==="return navigator.hardwareConcurrency;")return()=>1;if(norm==="return typeof(performance)!=='undefined';"||norm==="return typeof performance!=='undefined';")return()=>true;if(norm==="return typeof FinalizationRegistry!=='undefined';")return()=>typeof FinalizationRegistry!=="undefined";if(norm==="return typeof WeakMap!=='undefined';")return()=>true;if(norm==="return typeof WeakRef!=='undefined';")return()=>typeof WeakRef!=="undefined";if(norm==="return globalThis.__teavmWindowsPaths===true;")return()=>false;if(norm.includes("loadFileSystem"))return()=>null}if(arity===1){const p0=params[0];if(norm==="return "+p0+";"||norm==="return "+p0)return a=>a;if(norm==="return new Array("+p0+");")return n=>new Array(n);if(norm==="{if(typeof "+p0+"==='function'){"+p0+"();}}"||norm==="if(typeof "+p0+"==='function'){"+p0+"();}")return cb=>{if(typeof cb==="function")cb()};if(norm==="return new Date("+p0+").getTimezoneOffset();"||norm==="return(new Date("+p0+")).getTimezoneOffset();")return()=>0;if(norm==="return new Date("+p0+");")return ms=>new Date(ms);if(norm==="return isFinite("+p0+");")return v=>Number.isFinite(v);if(norm==="return isNaN("+p0+");")return v=>Number.isNaN(v);if(norm==="return "+p0+"!==null&&"+p0+"!==void 0?"+p0+":null;")return r=>r!==null&&r!==void 0?r:null;if(norm==="return typeof "+p0+"==='string';")return o=>typeof o==="string";if(norm==="return typeof "+p0+";")return o=>typeof o;if(norm==="return "+p0+".toString();")return o=>o.toString();if(norm==="return Object.keys("+p0+");")return o=>Object.keys(o);if(norm==="return Object.values("+p0+");")return o=>Object.values(o);if(norm==="return Object.getOwnPropertyNames("+p0+");")return o=>Object.getOwnPropertyNames(o);if(norm==="return Object.getPrototypeOf("+p0+");")return o=>Object.getPrototypeOf(o);if(norm==="return Symbol("+p0+");")return s=>Symbol(s);if(norm==="return new WeakRef("+p0+");")return v=>new WeakRef(v);if(norm==="return new FinalizationRegistry("+p0+");")return c=>new FinalizationRegistry(c);if(norm==="return new RegExp("+p0+");")return p=>new RegExp(p);if(norm==="return new Int32Array(this.buffer,this.byteOffset,this.length);")return t=>new Int32Array(t.buffer,t.byteOffset,t.length);if(norm==="return new Uint32Array(array.buffer,array.byteOffset,array.length);")return a=>new Uint32Array(a.buffer,a.byteOffset,a.length);const m1=/^return new ((?:Int|Uint|Float)(?:8|16|32|64)(?:Clamped)?Array)\\(([^)]+)\\);$/.exec(norm);if(m1&&m1[2]===p0&&Object.hasOwn(__TYPED_CTORS,m1[1])){const T=__TYPED_CTORS[m1[1]];return a=>new T(a)}if(norm.includes("saveFileSystem"))return()=>{}}if(arity===2){const[p0,p1]=params;if(norm==="return "+p1+" in "+p0+";")return(o,k)=>k in o;if(norm==="return "+p0+" in "+p1+";")return(k,o)=>k in o;if(norm==="return new RegExp("+p0+","+p1+");")return(p,fl)=>new RegExp(p,fl);if(norm==="try{return "+p0+"();}catch(e){return "+p1+"(e);}")return(t,c)=>{try{return t()}catch(e){return c(e)}};if(norm==="return new Date("+p0+","+p1+");")return(y,mo)=>new Date(Date.UTC(y,mo));const m2=/^return new ((?:Int|Uint|Float)(?:8|16|32|64)(?:Clamped)?Array)\\(([^,]+),([^)]+)\\);$/.exec(norm);if(m2&&m2[2]===p0&&m2[3]===p1&&Object.hasOwn(__TYPED_CTORS,m2[1])){const T=__TYPED_CTORS[m2[1]];return(a,b)=>new T(a,b)}}if(arity===3){const[p0,p1,p2]=params;const m3=/^return new ((?:Int|Uint|Float)(?:8|16|32|64)(?:Clamped)?Array)\\(([^,]+),([^,]+),([^)]+)\\);$/.exec(norm);if(m3&&m3[2]===p0&&m3[3]===p1&&m3[4]===p2&&Object.hasOwn(__TYPED_CTORS,m3[1])){const T=__TYPED_CTORS[m3[1]];return(a,b,c)=>new T(a,b,c)}}if(arity>=3&&arity<=7&&norm.startsWith("return new Date(")&&norm.endsWith(");"))return(...a)=>new Date(Date.UTC(...a));throw new Error("Disallowed JSBody snippet ("+arity+"): "+norm)}`;

  const safeSW = `function S(t,e){const n=t.length;return function(...r){try{if(e&&n>0){const a=r.slice(0,n-1);a.push(r.slice(n-1));return t(...a)}return t(...r)}catch(err){j(err)}}}function W(e,t){return function JavaObject(marker,javaObject){return t.call(this,marker,javaObject)}}`;

  const safeDefineMethod = `defineMethod(e,t,n,r){const a=n.length-1;e.prototype[t]=function(...o){try{if(r&&a>0){const l=o.slice(0,a-1);l.push(o.slice(a-1));return n(this,...l)}return n(this,...o)}catch(err){j(err)}}}`;

  const safeLoop = `for(let e=0;e<32;++e){t.teavmJso["createFunction"+e]=(...args)=>{const body=args[args.length-1];const params=args.slice(0,-1);return __resolveTeaVmSnippet(params,body)};t.teavmJso["bindFunction"+e]=(fn,...bound)=>fn.bind(null,...bound);t.teavmJso["callFunction"+e]=(fn,...args)=>{try{return fn(...args)}catch(err){x(err)}};t.teavmJso["callMethod"+e]=(inst,method,...args)=>{try{return inst!==null?inst[method](...args):D(method)(...args)}catch(err){x(err)}};t.teavmJso["construct"+e]=(ctor,...args)=>{try{return new ctor(...args)}catch(err){x(err)}};t.teavmJso["arrayOf"+e]=(...args)=>args}`;

  const safeAutoImport = `async function j(){throw new Error("Dynamic auto-imports are disabled in E3")}`;
  const safeGlobalHooks = `if(!t.noAutoImports){await j(c,f)}`;
  const safeActiveProg = ``;
  const safeCompileJ = `async function J(e,t){if(e instanceof WebAssembly.Module)return e;const hasStr=await S();const opts=hasStr?{builtins:["js-string"]}:void 0;if(typeof e!=="string"){return opts?await WebAssembly.compile(e,opts):await WebAssembly.compile(e)}const[n,r]=await m(e,t);const o=opts?await WebAssembly.compileStreaming(n,opts):await WebAssembly.compileStreaming(n);r();return o}`;
  const safeNodeFs = `async function b(){throw new Error("Node fs loader is disabled in E3")}`;
  const safeEmscriptenImport = `async function I(e){if(Object.keys(e).length)throw new Error("Dynamic Emscripten module loading is disabled in E3");return[]}`;

  const adapted = text
    .replace(anchorD, safeDO)
    .replace(anchorS, safeSW)
    .replace(anchorDefineMethod, safeDefineMethod)
    .replace(anchorLoop, safeLoop)
    .replace(anchorAutoImport, safeAutoImport)
    .replace(anchorGlobalHooks, safeGlobalHooks)
    .replace(anchorActiveProg, safeActiveProg)
    .replace(anchorCompileJ, safeCompileJ)
    .replace(anchorNodeFs, safeNodeFs)
    .replace(anchorEmscriptenImport, safeEmscriptenImport);

  if (/\bnew\s+Function\b/.test(adapted) || /\beval\s*\(/.test(adapted) || /\bimport\s*\(/.test(adapted)) {
    throw new Error('CSP violation: derived Java runtime glue still contains new Function, eval, or dynamic import');
  }
  return Buffer.from(adapted + '\n', 'utf8');
}

async function readIfPresent(path) {
  try {
    return await readFile(path);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function writeCacheAtomic(path, bytes) {
  const temp = `${path}.${randomUUID()}`;
  try {
    await writeFile(temp, bytes);
    await rename(temp, path);
  } catch {
    await rm(temp, { force: true }).catch(() => {});
  }
}

async function deriveCached(cacheDir, outName, rawBytes, transform, expectedDigest) {
  const key = `v2-${outName}.${sha256(rawBytes)}`;
  const mem = memoryDerivedCache.get(key);
  if (mem && (!expectedDigest || sha256(mem) === expectedDigest)) return mem;
  const cachePath = cacheDir ? join(cacheDir, key) : null;
  if (cachePath && expectedDigest) {
    const cached = await readIfPresent(cachePath);
    if (cached && sha256(cached) === expectedDigest) {
      memoryDerivedCache.set(key, cached);
      return cached;
    }
  }
  const derived = transform(rawBytes);
  memoryDerivedCache.set(key, derived);
  if (cachePath) {
    await mkdir(cacheDir, { recursive: true }).catch(() => {});
    await writeCacheAtomic(cachePath, derived);
  }
  return derived;
}

/** Build the derived CSP-safe runtime glue module from the pinned npm package. */
export async function buildJavaGlue(root, { modules = root, read = readFile } = {}) {
  const runtimeJs = await read(upstreamAssetPath(modules, 'compiler.wasm-runtime.js'));
  return { [GLUE_FILES.runtime]: adaptJavaRuntimeGlue(runtimeJs) };
}

/** Pin check and manifest entry for E3 Java (tools/lib/runtime.mjs ENGINE_FILES.java). */
export async function describeJava({ root, modules, read, files, pins }) {
  const { package: pkg, version, licence, recipe, sha256: expected, derived_sha256: expectedDerived = {} } = pins.java;
  if (!licence) throw new Error('java: engines.yaml needs licence');
  if (!Array.isArray(recipe?.public) || !recipe.public.length) {
    throw new Error('java: engines.yaml needs recipe.public for GPL-2.0-only WITH Classpath-exception-2.0');
  }
  const pubJoined = recipe.public.join('\n');
  for (const [label, re] of [
    ['live-codes/java', /github\.com\/live-codes\/java/],
    ['teavm-javac', /github\.com\/Vsprocessing\/teavm-javac/],
    ['teavm', /github\.com\/konsoletyper\/teavm/],
    ['openjdk', /github\.com\/openjdk\/jdk25u\/tree\/[0-9a-f]{40}/],
  ]) {
    if (!re.test(pubJoined)) throw new Error(`java: engines.yaml recipe.public must include ${label} source link`);
  }
  if (typeof recipe?.written_offer !== 'string' || !/three years/i.test(recipe.written_offer)) {
    throw new Error('java: engines.yaml needs recipe.written_offer (GPL-2.0 three-year written offer)');
  }
  if (!Array.isArray(recipe?.notices) || !JAVA_NOTICE_FILES.every(f => recipe.notices.includes(f))) {
    throw new Error('java: engines.yaml needs recipe.notices listing all Java licence and notice files');
  }
  for (const rel of recipe.notices) {
    const noticeBytes = await read(join(root, rel));
    if (!noticeBytes.toString('utf8').trim()) throw new Error(`java: notice file ${rel} is empty`);
  }
  const npmPin = await files.npm(pkg, String(version), []);
  const cacheDir = join(modules, 'node_modules/.cache/pb-java');
  const assets = {}, paths = {}, derived = {};
  const seenDerived = new Set();

  for (const name of UPSTREAM_ASSET_NAMES) {
    const path = upstreamAssetPath(modules, name);
    const bytes = await read(path);
    const digest = sha256(bytes);
    if (digest !== expected?.[name]) throw new Error(`${name}: SHA-256 differs from engines.yaml`);

    if (name === 'compiler.wasm') {
      const outName = JAVA_ASSETS.compiler;
      const outBytes = await deriveCached(cacheDir, outName, bytes, adaptJavaCompiler, expectedDerived[outName]);
      const outDigest = sha256(outBytes);
      if (outDigest !== expectedDerived[outName]) throw new Error(`${outName}: SHA-256 differs from engines.yaml`);
      assets[outName] = outDigest;
      derived[outName] = outBytes;
      paths[outName] = path;
      seenDerived.add(outName);
    } else if (name === 'compile-classlib-teavm.bin') {
      const outName = JAVA_ASSETS.sdk;
      const outBytes = await deriveCached(cacheDir, outName, bytes, adaptJavaSdk, expectedDerived[outName]);
      const outDigest = sha256(outBytes);
      if (outDigest !== expectedDerived[outName]) throw new Error(`${outName}: SHA-256 differs from engines.yaml`);
      assets[outName] = outDigest;
      derived[outName] = outBytes;
      paths[outName] = path;
      seenDerived.add(outName);
    } else if (name === 'runtime-classlib-teavm.bin') {
      const outName = JAVA_ASSETS.runtime;
      const outBytes = await deriveCached(cacheDir, outName, bytes, adaptJavaRuntime, expectedDerived[outName]);
      const outDigest = sha256(outBytes);
      if (outDigest !== expectedDerived[outName]) throw new Error(`${outName}: SHA-256 differs from engines.yaml`);
      assets[outName] = outDigest;
      derived[outName] = outBytes;
      paths[outName] = path;
      seenDerived.add(outName);
    } else if (name === 'compiler.wasm-runtime.js') {
      const outName = JAVA_ASSETS.glue;
      const adapted = adaptJavaRuntimeGlue(bytes);
      const adaptedDigest = sha256(adapted);
      if (adaptedDigest !== expectedDerived[outName]) throw new Error(`${outName}: SHA-256 differs from engines.yaml`);
      const onDiskPath = glueAssetPath(root, outName);
      const onDisk = await read(onDiskPath);
      if (sha256(onDisk) !== adaptedDigest) throw new Error(`${outName}: SHA-256 differs from engines.yaml`);
      assets[outName] = adaptedDigest;
      paths[outName] = onDiskPath;
      seenDerived.add(outName);
    }
  }

  if (Object.keys(expected ?? {}).length !== UPSTREAM_ASSET_NAMES.length) {
    throw new Error('Unexpected Java asset pin');
  }
  if (Object.keys(expectedDerived).length !== seenDerived.size) {
    throw new Error('Unexpected Java derived asset pin');
  }

  const inputs = await files.hashes(root, JAVA_INPUTS);
  const exported = {
    ['engines/java/' + JAVA_ASSETS.glue]: assets[JAVA_ASSETS.glue],
  };
  return {
    assets,
    paths,
    derived,
    inputs,
    exported,
    pins: {
      npm: { [pkg]: npmPin.pin },
      licence,
      recipe,
    },
  };
}

/** Node asset loader: applies the exact same SHA-256 verification and derived bytes as HTTP serving. */
export function nodeAssetLoader(root, entry, { modules = root } = {}) {
  const cacheDir = join(modules, 'node_modules/.cache/pb-java');
  const load = async name => {
    if (!SERVED_ASSET_NAMES.includes(name)) throw new Error('Unknown Java asset: ' + name);
    return loadAsset(entry, name, async () => {
      if (name === JAVA_ASSETS.compiler) {
        const raw = await readFile(upstreamAssetPath(modules, 'compiler.wasm'));
        return deriveCached(cacheDir, name, raw, adaptJavaCompiler, entry.assets[name]);
      }
      if (name === JAVA_ASSETS.sdk) {
        const raw = await readFile(upstreamAssetPath(modules, 'compile-classlib-teavm.bin'));
        return deriveCached(cacheDir, name, raw, adaptJavaSdk, entry.assets[name]);
      }
      if (name === JAVA_ASSETS.runtime) {
        const raw = await readFile(upstreamAssetPath(modules, 'runtime-classlib-teavm.bin'));
        return deriveCached(cacheDir, name, raw, adaptJavaRuntime, entry.assets[name]);
      }
      if (name === JAVA_ASSETS.glue) {
        return readFile(glueAssetPath(root, name));
      }
      throw new Error('Unknown Java asset: ' + name);
    });
  };
  load.url = name => {
    if (name !== JAVA_ASSETS.glue) throw new Error('Not a Java glue module: ' + name);
    return pathToFileURL(glueAssetPath(root, name)).href;
  };
  return load;
}

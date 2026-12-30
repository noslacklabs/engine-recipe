// One served file that holds many: the C# engine's assemblies and the R engine's libraries and time zones, each checked
// once as a whole (lib/cpp/assets.mjs loadAsset). "E8PACK01", the manifest's length (u32 little endian), the manifest
// (JSON [[path, size], ...], sorted), then each file's bytes in order.
const MAGIC = 'E8PACK01';
const enc = new TextEncoder();

/** One pack from { path: bytes }; the same files always give the same bytes. */
export function pack(files) {
  const names = Object.keys(files).sort();
  const manifest = enc.encode(JSON.stringify(names.map(name => [name, files[name].length])));
  const out = new Uint8Array(12 + manifest.length + names.reduce((n, name) => n + files[name].length, 0));
  out.set(enc.encode(MAGIC)); new DataView(out.buffer).setUint32(8, manifest.length, true); out.set(manifest, 12);
  let at = 12 + manifest.length;
  for (const name of names) { out.set(files[name], at); at += files[name].length; }
  return out;
}

/** [[path, bytes], ...] of a pack: views into it, not copies. Throws on a malformed pack. */
export function unpack(bytes) {
  const text = (from, to) => new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(from, to));
  if (bytes.length < 12 || text(0, 8) !== MAGIC) throw new Error('Malformed engine pack');
  let at = 12 + new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(8, true);
  const files = JSON.parse(text(12, at)).map(([name, size]) => [name, bytes.subarray(at, at += size)]);
  if (at !== bytes.length) throw new Error('Malformed engine pack');
  return files;
}

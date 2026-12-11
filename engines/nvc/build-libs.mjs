// Compile the VHDL-2008 std, nvc and ieee libraries with the wasm nvc itself (the shipped module, no host
// file system), replaying the commands NVC's own Makefile would run. Each command gets a fresh instance:
// the library sources and the libraries built so far go into its memory file system, and what it writes
// under lib/ comes back to disk. Usage: node build-libs.mjs <nvc.mjs> <build-dir> <cmds.txt>
import fs from 'node:fs'; import path from 'node:path'; import { pathToFileURL } from 'node:url';
const [nvcMjs, buildDir, cmdsFile] = process.argv.slice(2);
const { default: createNvc } = await import(pathToFileURL(path.resolve(nvcMjs)));
const build = path.resolve(buildDir), src = path.resolve(build, '..');
const walk = d => fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap(e =>
  e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]) : [];
for (const line of fs.readFileSync(path.resolve(build, cmdsFile), 'utf8').trim().split('\n')) {
  const args = line.trim().split(/\s+/).slice(1);
  let out = '';
  const mod = await createNvc({ print: s => { out += s + '\n'; }, printErr: s => { out += s + '\n'; } });
  const { FS } = mod;
  const put = (host, vpath) => { FS.mkdirTree(path.posix.dirname(vpath)); FS.writeFile(vpath, fs.readFileSync(host)); };
  for (const f of walk(path.join(src, 'lib'))) put(f, '/src/' + path.relative(src, f));
  for (const f of walk(path.join(build, 'lib'))) put(f, '/src/build/' + path.relative(build, f));
  FS.mkdirTree('/src/build'); FS.chdir('/src/build');
  let rc; try { rc = mod.callMain(args); } catch (e) { out += String(e?.stack ?? e); rc = -1; }
  if (rc !== 0) { console.error(`failed: ${line}\n${out}`); process.exit(1); }
  const back = d => { for (const n of FS.readdir(d)) { if (n === '.' || n === '..') continue; const p = `${d}/${n}`;
    if (FS.isDir(FS.stat(p).mode)) back(p); else { const h = path.join(build, path.posix.relative('/src/build', p));
      fs.mkdirSync(path.dirname(h), { recursive: true }); fs.writeFileSync(h, FS.readFile(p)); } } };
  back('/src/build/lib');
}

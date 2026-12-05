// Invoke explicitly from this directory after reviewing the build and its inputs.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';

const bank = resolve('../../../../pb-e5');
const engine = join(bank, 'engines/shell');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
async function hashFile(path) {
  const hash = createHash('sha256');
  for await (const block of createReadStream(path)) hash.update(block);
  return hash.digest('hex');
}
async function inventory(root, dir = root) {
  const files = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...await inventory(root, path));
    else if (entry.isFile()) files.push(relative(root, path).split(sep).join('/'));
    else throw new Error('Unexpected recipe entry ' + path);
  }
  return files.sort();
}
const files = await inventory('.');
const lines = [];
const sourceLines = [];
const notices = [];
for (const path of files) {
  const row = await hashFile(path) + '  ' + path;
  lines.push(row);
  if (/^(inputs\/|sources\/|legal-info\/(host-)?sources\/)/.test(path)) sourceLines.push(row);
  if (/^(notices\/|legal-info\/(host-)?licenses\/)/.test(path)) {
    notices.push(path + '\n\n' + await readFile(path, 'utf8'));
  }
}
await writeFile(join(engine, 'NOTICES.txt'), notices.join('\n\n') + '\n');
await writeFile(join(engine, 'SOURCES.sha256'), sourceLines.join('\n') + '\n');
await copyFile('upstream.json', join(engine, 'UPSTREAM.json'));
const recipe = lines.join('\n') + '\n';
await writeFile(join(engine, 'RECIPE.sha256'), recipe);
await copyFile('../x86-initrd-onig.gz', join(engine, 'dist/initrd.gz'));
await writeFile(join(engine, 'BUILD-INFO.json'), JSON.stringify({
  v86: '0.5.476', commit: '9457e7a2f6890f3133bb6ac0f749e588f63c4c36',
  buildroot: '2025.02.1', linux: '6.12.20', toolchain: 'Bootlin i686 musl 2024.05-1',
  source_date_epoch: 1743465600, oniguruma: '6.9.9', jq: '1.7.1',
  recipe_sha256: digest(recipe), buildroot_manifest: await readFile('legal-info/manifest.csv', 'utf8'),
  buildroot_warnings: (await readFile('legal-info/README', 'utf8')).split('\n').filter(x => x.startsWith('WARNING:')),
}, null, 2) + '\n');
const pins = ['shell:', '  v86: 0.5.476', '  buildroot: 2025.02.1', '  linux: 6.12.20', '  sha256:'];
for (const path of await inventory(engine)) pins.push('    ' + path + ': ' + await hashFile(join(engine, path)));
const yamlPath = join(bank, 'engines.yaml');
const yaml = (await readFile(yamlPath, 'utf8')).replace(/^shell:\n[\s\S]*?(?=^\S|(?![\s\S]))/m, '');
await writeFile(yamlPath, yaml.trimEnd() + '\n' + pins.join('\n') + '\n');

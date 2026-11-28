#!/usr/bin/env node
import { cp, lstat, mkdir, mkdtemp, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
if (args.length !== 2 || args[0] !== '--out' || !path.isAbsolute(args[1])) {
  console.error('Usage: node scripts/package-plugin.mjs --out /absolute/new/directory'); process.exit(2);
}
const output = path.resolve(args[1]);
if (output === root || root.startsWith(output + path.sep)) throw new Error('Output must not replace the source checkout or its ancestors');
try { await lstat(output); throw new Error('Output already exists; choose a new directory'); }
catch (error) { if (error.code !== 'ENOENT') throw error; }
await mkdir(path.dirname(output), {recursive: true});
const staging = await mkdtemp(path.join(path.dirname(output), '.plugin-package-'));
async function check(file) {
  const info = await lstat(file);
  if (info.isSymbolicLink()) throw new Error('Portable plugin payload must not contain symlinks');
  if (info.isDirectory()) for (const name of await readdir(file)) await check(path.join(file, name));
  else if (!info.isFile()) throw new Error('Portable plugin payload contains unsupported file type');
}
try {
  for (const entry of ['plugin.json', 'package.json', 'README.md', 'SECURITY.md', 'LICENSE', 'bin', 'lib', 'skills', 'docs']) {
    await check(path.join(root, entry));
    await cp(path.join(root, entry), path.join(staging, entry), {recursive: true});
  }
  await mkdir(path.join(staging, '.agents', 'plugins'), {recursive: true});
  await writeFile(path.join(staging, '.agents', 'plugins', 'marketplace.json'), JSON.stringify({name:'skills-subagents',interface:{displayName:'Gemini Subagents'},plugins:[{name:'gemini-subagents',source:{source:'local',path:'./'},policy:{installation:'AVAILABLE',authentication:'ON_INSTALL'},category:'Developer Tools'}]}, null, 2)+'\n');
  await rename(staging, output);
  console.log(JSON.stringify({status:'packaged',path:output,excluded:['.git','.local','artifacts','benchmark']}));
} finally { await rm(staging, {recursive:true,force:true}); }

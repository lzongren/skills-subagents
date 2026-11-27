#!/usr/bin/env node
import { constants } from 'node:fs';
import { access, cp, lstat, mkdir, mkdtemp, readFile, readlink, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const source = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const entries = ['package.json', 'plugin.json', 'LICENSE', 'bin', 'src', 'lib', 'skills', 'docs'];
const args = process.argv.slice(2);
let home = os.homedir();
let dryRun = false;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--home' && args[i + 1]) home = path.resolve(args[++i]);
  else if (args[i] === '--dry-run') dryRun = true;
  else { console.error('Usage: node scripts/install.mjs [--home DIRECTORY] [--dry-run]'); process.exit(2); }
}
const releases = path.join(home, '.local', 'share', 'skills-subagents', 'releases');
const link = path.join(home, '.agents', 'skills', 'gemini-subagent');
let staging;
try {
  if (Number(process.versions.node.split('.')[0]) < 22) throw new Error('Node.js 22 or newer is required');
  await access(path.join(source, 'bin', 'dispatch.mjs'), constants.R_OK);
  let oldTarget;
  try {
    const info = await lstat(link);
    if (!info.isSymbolicLink()) throw new Error('Existing gemini-subagent skill is not managed by this installer; refusing to replace it');
    oldTarget = path.resolve(path.dirname(link), await readlink(link));
    if (!oldTarget.startsWith(releases + path.sep)) throw new Error('Existing skill points outside this installer’s releases; refusing to replace it');
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (dryRun) {
    console.log(JSON.stringify({status: 'planned', source, skill: link, releases}));
    process.exit(0);
  }
  await mkdir(releases, {recursive: true, mode: 0o700});
  staging = await mkdtemp(path.join(releases, '.staging-'));
  for (const entry of entries) {
    try { await cp(path.join(source, entry), path.join(staging, entry), {recursive: true, dereference: false, errorOnExist: true}); }
    catch (error) { if (error.code !== 'ENOENT' || !['src', 'lib'].includes(entry)) throw error; }
  }
  // Hash content, independent of checkout paths and timestamps.
  const { readdir } = await import('node:fs/promises');
  async function digest(dir, hash, prefix = '') {
    for (const name of (await readdir(dir)).sort()) {
      if (!prefix && name === 'installation.json') continue;
      const file = path.join(dir, name); const relative = path.join(prefix, name);
      const info = await lstat(file);
      if (info.isSymbolicLink()) throw new Error('Package must not contain symlinks');
      if (info.isDirectory()) await digest(file, hash, relative);
      else if (info.isFile()) { hash.update(relative); hash.update('\0'); hash.update(await readFile(file)); hash.update('\0'); }
      else throw new Error('Package contains unsupported file type');
    }
  }
  const hash = createHash('sha256');
  await digest(staging, hash);
  const checksum = hash.digest('hex');
  const release = path.join(releases, checksum.slice(0, 24));
  try { await rename(staging, release); staging = undefined; }
  catch (error) {
    if (!['EEXIST', 'ENOTEMPTY'].includes(error.code)) throw error;
    const existingHash = createHash('sha256');
    await digest(release, existingHash);
    if (existingHash.digest('hex') !== checksum) throw new Error('Existing release failed integrity verification; refusing to activate it');
    await rm(staging, {recursive: true}); staging = undefined;
  }
  await mkdir(path.dirname(link), {recursive: true, mode: 0o700});
  const temporaryLink = `${link}.new-${randomUUID()}`;
  await symlink(path.join(release, 'skills', 'gemini-subagent'), temporaryLink, 'dir');
  try { await rename(temporaryLink, link); } finally { await rm(temporaryLink, {force: true}); }
  const installed = await realpath(link);
  const receipt = {status: 'installed', release, skill: link, resolvedSkill: installed, previousTarget: oldTarget ?? null};
  const receiptTemp = path.join(release, `.receipt-${randomUUID()}`);
  try {
    await writeFile(receiptTemp, JSON.stringify(receipt, null, 2) + '\n', {mode: 0o600, flag: 'wx'});
    await rename(receiptTemp, path.join(release, 'installation.json'));
  } finally { await rm(receiptTemp, {force: true}); }
  console.log(JSON.stringify(receipt));
} catch (error) {
  console.error(JSON.stringify({status: 'failed', error: error.message})); process.exitCode = 1;
} finally { if (staging) await rm(staging, {recursive: true, force: true}); }

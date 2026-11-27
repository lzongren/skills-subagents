#!/usr/bin/env node
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, readlink, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const temp = await mkdtemp(path.join(os.tmpdir(), 'subagents-install-test-'));
const home = path.join(temp, 'home with spaces');
const skill = path.join(home, '.agents/skills/gemini-subagent');
const run = (file, args) => spawnSync(process.execPath, [file, ...args], {encoding: 'utf8', timeout: 20000});
const install = (...args) => run(path.join(root, 'scripts/install.mjs'), ['--home', home, ...args]);
const success = result => {
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
};

try {
  assert.equal(success(install('--dry-run')).status, 'planned');
  assert.equal(await stat(home).catch(() => null), null, 'Dry run created installation directories');
  const first = success(install());
  assert.equal(first.status, 'installed');
  const second = success(install());
  assert.equal(first.release, second.release, 'Idempotent install changed release');
  assert.equal(await realpath(skill), await realpath(path.join(first.release, 'skills/gemini-subagent')));
  const models = success(run(path.join(skill, 'scripts/dispatch.mjs'), ['models']));
  assert.equal(models.backend, 'gemini-cli');
  assert.ok(models.models['gemini-2.5-flash']);
  const receipt = await stat(path.join(first.release, 'installation.json'));
  assert.equal(receipt.mode & 0o777, 0o600, 'Installation receipt is not private');

  const unrelatedReceiptTarget = path.join(temp, 'preserved-config');
  await writeFile(unrelatedReceiptTarget, 'do not overwrite');
  await rm(path.join(first.release, 'installation.json'));
  await symlink(unrelatedReceiptTarget, path.join(first.release, 'installation.json'));
  success(install());
  assert.equal(await readFile(unrelatedReceiptTarget, 'utf8'), 'do not overwrite', 'Receipt symlink overwrote an unrelated file');
  assert.equal(await realpath(path.join(first.release, 'installation.json')), path.join(await realpath(first.release), 'installation.json'));

  const runtime = path.join(first.release, 'bin/dispatch.mjs');
  await writeFile(runtime, (await readFile(runtime, 'utf8')) + '\n// deliberate corruption\n');
  const previousTarget = await readlink(skill);
  const corrupt = install();
  assert.notEqual(corrupt.status, 0, 'Corrupted installed release was accepted');
  assert.match(corrupt.stderr, /integrity verification/);
  assert.equal(await readlink(skill), previousTarget, 'Failed install changed activation');
  assert.ok((await readdir(path.dirname(first.release))).every(name => !name.startsWith('.staging-')), 'Failed install leaked staging');

  await rm(skill);
  await mkdir(skill);
  await writeFile(path.join(skill, 'user.txt'), 'preserve existing skill');
  assert.notEqual(install().status, 0, 'Unmanaged skill directory was replaced');
  assert.equal(await readFile(path.join(skill, 'user.txt'), 'utf8'), 'preserve existing skill');

  await rm(skill, {recursive: true});
  const unrelated = path.join(temp, 'unrelated-skill');
  await mkdir(unrelated);
  await symlink(unrelated, skill, 'dir');
  assert.notEqual(install().status, 0, 'Unmanaged skill symlink was replaced');
  assert.equal(await realpath(skill), await realpath(unrelated));
  console.log('Installer dry run, portable invocation, idempotency, integrity rejection, and existing skill preservation passed.');
} finally {
  await rm(temp, {recursive: true, force: true});
}

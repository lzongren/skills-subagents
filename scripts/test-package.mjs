#!/usr/bin/env node
import assert from 'node:assert/strict';
import { mkdtemp, rm, lstat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const temp = await mkdtemp(path.join(os.tmpdir(), 'subagents-package-'));
try {
  const output = path.join(temp, 'plugin with spaces');
  const result = spawnSync(process.execPath, [path.join(root, 'scripts/package-plugin.mjs'), '--out', output], {encoding:'utf8'});
  assert.equal(result.status, 0, result.stderr);
  for (const name of ['.git', '.local', 'artifacts', 'benchmark', 'installation.json']) {
    await assert.rejects(lstat(path.join(output, name)), {code:'ENOENT'});
  }
  const modelRun = spawnSync(process.execPath, [path.join(output, 'skills/gemini-subagent/scripts/dispatch.mjs'), 'models'], {encoding:'utf8'});
  assert.equal(modelRun.status, 0, modelRun.stderr);
  assert.equal(JSON.parse(modelRun.stdout).schemaVersion, 1);
  const repeat = spawnSync(process.execPath, [path.join(root, 'scripts/package-plugin.mjs'), '--out', output], {encoding:'utf8'});
  assert.notEqual(repeat.status, 0, 'must not replace an existing export');
  console.log('Clean portable export, installed invocation, and overwrite protection passed.');
} finally { await rm(temp, {recursive:true,force:true}); }

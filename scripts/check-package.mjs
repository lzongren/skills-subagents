#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFile, access, readdir, realpath } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const canonicalRoot = await realpath(root);
async function packagePath(base, relative) {
  assert.equal(typeof relative, 'string');
  assert.ok(!path.isAbsolute(relative), 'Packaged references must be relative');
  const resolved = await realpath(path.resolve(base, relative));
  assert.ok(resolved === canonicalRoot || resolved.startsWith(canonicalRoot + path.sep), 'Packaged reference escapes the package');
  return resolved;
}
const manifest = JSON.parse(await readFile(path.join(root, 'plugin.json'), 'utf8'));
const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
assert.equal(manifest.version, pkg.version);
assert.equal(manifest.name, 'gemini-subagents');
assert.equal(manifest.$schema, 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json');
const marketplace = JSON.parse(await readFile(path.join(root, '.agents/plugins/marketplace.json'), 'utf8'));
assert.equal(marketplace.name, 'skills-subagents');
assert.ok(Array.isArray(marketplace.plugins) && marketplace.plugins.length === 1);
const entry = marketplace.plugins[0];
assert.equal(entry.name, manifest.name);
assert.equal(entry.source?.source, 'local');
assert.equal(await packagePath(root, entry.source.path), canonicalRoot);
assert.equal(entry.policy?.installation, 'AVAILABLE');
assert.equal(entry.policy?.authentication, 'ON_INSTALL');
for (const file of ['bin/dispatch.mjs', 'skills/gemini-subagent/SKILL.md', 'skills/gemini-subagent/scripts/dispatch.mjs', 'docs/compatibility.md']) await access(path.join(root, file));
async function check(dir) {
  for (const item of await readdir(dir, {withFileTypes: true})) {
    if (['.git', 'node_modules', 'artifacts', '.local'].includes(item.name)) continue;
    const file = path.join(dir, item.name);
    if (item.isDirectory()) await check(file);
    else if (item.name.endsWith('.mjs')) {
      const result = spawnSync(process.execPath, ['--check', file], {encoding: 'utf8'});
      assert.equal(result.status, 0, result.stderr);
    }
  }
}
await check(root);
const skill = await readFile(path.join(root, 'skills/gemini-subagent/SKILL.md'), 'utf8');
assert.match(skill, /^---\nname: gemini-subagent\ndescription: .+\n---\n/);
const skillDir = path.join(root, 'skills/gemini-subagent');
for (const match of skill.matchAll(/\]\(([^)]+)\)/g)) {
  if (!/^[a-z][a-z0-9+.-]*:/i.test(match[1]) && !match[1].startsWith('#')) {
    await packagePath(skillDir, match[1].split('#')[0]);
  }
}
const wrapper = path.join(skillDir, 'scripts/dispatch.mjs');
const source = await readFile(wrapper, 'utf8');
const imports = [...source.matchAll(/import\s+['"]([^'"]+)['"]/g)];
assert.equal(imports.length, 1, 'Skill wrapper must import the packaged dispatcher');
assert.equal(await packagePath(path.dirname(wrapper), imports[0][1]), await realpath(path.join(root, 'bin/dispatch.mjs')));
console.log('Package metadata, local marketplace, portable skill references, and JavaScript syntax passed.');

import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DispatchError, readSettings } from './dispatcher.mjs';

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const uid = () => process.geteuid?.() ?? process.getuid?.();
const fail = (code, message) => { throw new DispatchError(code, message); };
async function statOptional(file) {
  try { return await fs.lstat(file); }
  catch (caught) { if (caught.code === 'ENOENT') return null; throw caught; }
}
function keys(value, allowed) {
  if (Object.keys(value).some(key => !allowed.includes(key))) fail('LOCAL_CONFIG_INVALID', 'Local configuration contains an unknown field.');
}
function absolute(value, label) {
  if (typeof value !== 'string' || !path.isAbsolute(value) || value.includes('\0')) fail('LOCAL_CONFIG_INVALID', `${label} must be an absolute path.`);
}

/** Local paths only; this schema deliberately contains no credential values. */
export async function loadAntigravityDefaults() {
  const explicit = process.env.SKILLS_SUBAGENTS_CONFIG !== undefined;
  const file = explicit ? process.env.SKILLS_SUBAGENTS_CONFIG : path.join(os.homedir(), '.config', 'skills-subagents', 'config.json');
  absolute(file, 'The local config path');
  let handle, content;
  try {
    handle = await fs.open(file, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.uid !== uid() || (stat.mode & 0o7777) !== 0o600 || stat.size > 65536) fail('LOCAL_CONFIG_UNSAFE', 'Local config must be a user-owned regular file with mode 0600, no symlink, and at most 64 KiB.');
    const buffer = Buffer.alloc(65537);
    let size = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, size, buffer.length - size, null);
      size += bytesRead;
      if (size > 65536) fail('LOCAL_CONFIG_UNSAFE', 'Local config exceeds the 64 KiB limit.');
      if (!bytesRead) break;
    }
    content = buffer.subarray(0, size).toString('utf8');
  } catch (caught) {
    if (caught.code === 'ENOENT' && !explicit) return {};
    if (caught instanceof DispatchError) throw caught;
    fail('LOCAL_CONFIG_UNSAFE', 'Local config is missing, unreadable, or a symlink.');
  } finally { await handle?.close(); }
  let config;
  try { config = JSON.parse(content); } catch { fail('LOCAL_CONFIG_INVALID', 'Local config must contain valid JSON.'); }
  if (!object(config) || config.schemaVersion !== 1 || !object(config.antigravity)) fail('LOCAL_CONFIG_INVALID', 'Expected schemaVersion 1 with an antigravity configuration object.');
  keys(config, ['schemaVersion', 'antigravity']);
  keys(config.antigravity, ['profileDir', 'executable']);
  for (const key of ['profileDir', 'executable']) if (own(config.antigravity, key)) absolute(config.antigravity[key], `antigravity.${key}`);
  return config.antigravity;
}

async function safeDirectory(directory, required = false, exactMode = false) {
  const stat = await statOptional(directory);
  if (!stat && !required) return;
  if (!stat?.isDirectory() || stat.isSymbolicLink() || stat.uid !== uid() || (exactMode ? (stat.mode & 0o7777) !== 0o700 : (stat.mode & 0o022) !== 0)) fail('PROFILE_UNSAFE', 'Provider profile directories must be user-owned, real directories without group or public write access; the profile root must have mode 0700.');
}

async function noEntries(directory) {
  await safeDirectory(directory);
  let handle;
  try { handle = await fs.opendir(directory); }
  catch (caught) { if (caught.code === 'ENOENT') return; throw caught; }
  for await (const entry of handle) {
    if (entry.name) fail('PROFILE_CUSTOMIZATION', 'The dedicated provider profile must not contain custom skills, rules, agents, or plugins.');
  }
}

function rejectPolicy(settings) {
  const queue = [settings];
  while (queue.length) {
    const current = queue.pop();
    if (!object(current)) continue;
    if (own(current, 'plugins') && (!object(current.plugins) || Object.keys(current.plugins).some(name => name !== 'swarm') || (own(current.plugins, 'swarm') && (!object(current.plugins.swarm) || Object.keys(current.plugins.swarm).some(key => key !== 'enabled') || typeof current.plugins.swarm.enabled !== 'boolean')))) fail('PROFILE_CUSTOMIZATION', 'Only the provider-generated builtin swarm setting is allowed in a dedicated profile.');
    if (current.permissions?.allow?.length || current.permissions?.deny?.length || current.permissions?.ask?.length || current.toolPermission || current.allowNonWorkspaceAccess === true || current.useG1Credits === true || current.sandboxProxy || current.modelProvider || current.customModelsConfig || current.gcp || current.authMethod || current.personal_customization_dir || current.command) fail('PROFILE_POLICY_CONFLICT', 'The dedicated provider profile has policy, executable customization, or custom provider settings that this adapter cannot preserve safely.');
    for (const value of Object.values(current)) if (object(value)) queue.push(value);
  }
}

/** Inspect configuration and file metadata only. Never open authentication files. */
export async function validatePersistentProfile(directory) {
  if (typeof directory !== 'string' || !path.isAbsolute(directory) || directory.includes('\0')) fail('PROFILE_UNSAFE', 'profileDir must be an absolute path to an existing private directory.');
  await safeDirectory(directory, true, true);
  const profile = await fs.realpath(directory);
  for (let ancestor = path.dirname(profile); ; ancestor = path.dirname(ancestor)) {
    const stat = await fs.stat(ancestor);
    if ((stat.mode & 0o022) && !(stat.mode & 0o1000)) fail('PROFILE_UNSAFE', 'A provider profile ancestor is writable by other users without sticky-directory protection.');
    if (path.dirname(ancestor) === ancestor) break;
  }
  for (const relative of ['config', 'state', 'antigravity-cli', '.agents', '.agent', '_agents', '_agent']) await safeDirectory(path.join(profile, relative));
  const roots = ['config', 'state', 'antigravity-cli', '.agents', '.agent', '_agents', '_agent'];
  for (const relative of roots) {
    const root = path.join(profile, relative);
    const mcpFile = path.join(root, 'mcp_config.json');
    const mcpStat = await statOptional(mcpFile);
    if (mcpStat) {
      if (!mcpStat.isFile() || mcpStat.isSymbolicLink() || mcpStat.uid !== uid() || (mcpStat.mode & 0o022)) fail('PROFILE_UNSAFE', 'Provider MCP settings must be a regular, user-owned file.');
      // ACP creates a zero-byte MCP placeholder in a clean profile.
      if (mcpStat.size !== 0) {
        const mcp = await readSettings(mcpFile);
        if (Object.keys(mcp).some(key => key !== 'mcpServers') || (own(mcp, 'mcpServers') && (!object(mcp.mcpServers) || Object.keys(mcp.mcpServers).length))) fail('PROFILE_CUSTOMIZATION', 'The dedicated provider profile must not configure MCP servers.');
      }
    }
    for (const file of ['hooks.json', 'plugins.json', 'skills.json', 'rules.json', 'agents.json']) {
      if (await statOptional(path.join(root, file))) fail('PROFILE_CUSTOMIZATION', 'The dedicated provider profile contains an executable customization or external discovery manifest.');
    }
    for (const directory of ['plugins', 'skills', 'agents', 'rules']) await noEntries(path.join(root, directory));
  }
  for (const file of ['AGENTS.md', 'GEMINI.md', 'hooks.json', 'plugins.json', 'skills.json', 'rules.json', 'agents.json']) {
    if (await statOptional(path.join(profile, file))) fail('PROFILE_CUSTOMIZATION', 'The dedicated provider profile contains ambient instructions or customization entrypoints.');
  }
  for (const directory of ['plugins', 'skills', 'agents', 'rules']) await noEntries(path.join(profile, directory));
  for (const relative of ['settings.json', 'config.json', 'config/config.json', 'state/settings.json', 'antigravity-cli/settings.json']) {
    const file = path.join(profile, relative);
    const stat = await statOptional(file);
    if (stat && (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== uid() || (stat.mode & 0o022))) fail('PROFILE_UNSAFE', 'Provider configuration files must be regular, user-owned, and not writable by other users.');
    if (stat) rejectPolicy(await readSettings(file));
  }
  // The native Linux fallback token stays provider-owned and opaque. Even its
  // presence is not proof of authentication; only a live session establishes it.
  const token = await statOptional(path.join(profile, 'state', 'antigravity-oauth-token'));
  if (token && (!token.isFile() || token.isSymbolicLink() || token.uid !== uid() || (token.mode & 0o7777) !== 0o600)) fail('PROFILE_UNSAFE', 'The provider token file must be a private, user-owned regular file.');
  return profile;
}

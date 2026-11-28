import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { validatePersistentProfile } from '../lib/local-config.mjs';

export class BridgeError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
export const fail = (code, message) => { throw new BridgeError(code, message); };
const uid = () => process.geteuid?.() ?? process.getuid?.();
const absolute = z.string().min(1).refine(value => path.isAbsolute(value) && !value.includes('\0'));
const limits = (min, max, value) => z.number().int().min(min).max(max).default(value);
export const resultByteLimit = config => config.maxOutputBytes * 6 + 65536;
export const journalByteLimit = config => config.maxJobs * (resultByteLimit(config) + 8192) + 65536;
const schema = z.object({
  schemaVersion: z.literal(1), backend: z.literal('antigravity-cli'),
  executable: absolute, workspaceRoot: absolute, stateDir: absolute, profileDir: absolute.optional(),
  maxConcurrency: limits(1, 8, 1), maxQueued: limits(0, 100, 8), maxJobs: limits(1, 1000, 32),
  retentionMs: limits(100, 30 * 86400000, 86400000), timeoutMs: limits(100, 600000, 120000),
  maxPromptBytes: limits(1, 262144, 65536), maxOutputBytes: limits(1024, 1048576, 262144),
}).strict();

export async function privateRead(file, maxBytes, missing = false) {
  let handle;
  try {
    handle = await fs.open(file, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.uid !== uid() || (stat.mode & 0o7777) !== 0o600 || stat.size > maxBytes) fail('UNSAFE_FILE', 'Private files must be user-owned regular mode 0600 files within the configured size limit.');
    const buffer = Buffer.alloc(Math.min(stat.size + 1, maxBytes + 1));
    let count = 0;
    while (count < buffer.length) {
      const { bytesRead } = await handle.read(buffer, count, buffer.length - count, null);
      if (!bytesRead) break;
      count += bytesRead;
    }
    if (count > stat.size || count > maxBytes) fail('UNSAFE_FILE', 'Private file changed size while being read.');
    return buffer.subarray(0, count).toString('utf8');
  } catch (error) {
    if (missing && error.code === 'ENOENT') return null;
    if (error instanceof BridgeError) throw error;
    fail('UNSAFE_FILE', 'A private file is missing, unreadable, or a symlink.');
  } finally { await handle?.close(); }
}

export async function safeDirectory(directory) {
  const stat = await fs.lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== uid() || (stat.mode & 0o7777) !== 0o700) fail('UNSAFE_DIRECTORY', 'State must be an existing user-owned directory with mode 0700 and no symlink.');
  const canonical = await fs.realpath(directory);
  await safeAncestors(path.dirname(canonical));
  return canonical;
}
async function safeAncestors(directory) {
  for (let ancestor = directory; ; ancestor = path.dirname(ancestor)) {
    const parent = await fs.stat(ancestor);
    if ((parent.mode & 0o022) && !(parent.mode & 0o1000)) fail('UNSAFE_DIRECTORY', 'Private directory ancestors cannot be writable by other users without sticky-directory protection.');
    if (ancestor === path.dirname(ancestor)) break;
  }
}
const contains = (parent, child) => {
  const relative = path.relative(parent, child);
  return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
};

export async function loadConfig(file) {
  if (!absolute.safeParse(file).success) fail('INVALID_CONFIG', 'Provide one absolute operator configuration path.');
  let raw;
  try { raw = JSON.parse(await privateRead(file, 65536)); }
  catch (error) { if (error instanceof BridgeError) throw error; fail('INVALID_CONFIG', 'Operator configuration must contain valid JSON.'); }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) fail('INVALID_CONFIG', 'Operator configuration has invalid, unknown, or unsupported fields.');
  const config = parsed.data;
  if (journalByteLimit(config) > 64 * 1024 * 1024) fail('INVALID_CONFIG', 'Worst-case encoded journal capacity must not exceed 64 MiB. Reduce maxJobs or maxOutputBytes.');
  config.workspaceRoot = await fs.realpath(config.workspaceRoot);
  if (!(await fs.stat(config.workspaceRoot)).isDirectory()) fail('INVALID_CONFIG', 'workspaceRoot must be a directory.');
  config.stateDir = await safeDirectory(config.stateDir);
  config.executable = await fs.realpath(config.executable);
  const executable = await fs.stat(config.executable);
  if (!executable.isFile() || !(executable.mode & 0o111) || (executable.mode & 0o022)) fail('INVALID_CONFIG', 'The operator executable must be a regular executable file not writable by other users.');
  const configPath = await fs.realpath(file);
  await safeAncestors(path.dirname(configPath));
  if (contains(config.workspaceRoot, configPath) || contains(config.workspaceRoot, config.stateDir)) fail('PRIVATE_PATH_OVERLAP', 'Configuration and state must stay outside the task workspace.');
  if (config.profileDir) {
    config.profileDir = await validatePersistentProfile(config.profileDir);
    if (contains(config.workspaceRoot, config.profileDir) || contains(config.profileDir, config.workspaceRoot) || contains(config.profileDir, config.stateDir) || contains(config.stateDir, config.profileDir)) fail('PRIVATE_PATH_OVERLAP', 'Provider profile, state, and task workspace must be separate directories.');
  }
  if (contains(config.stateDir, config.workspaceRoot)) fail('PRIVATE_PATH_OVERLAP', 'The workspace must not be inside the private state directory.');
  return config;
}

/** Deliberate allowlist: no API keys, tunnel tokens, NODE_OPTIONS, or ambient CLI overrides. */
export function workerEnvironment(neutralConfig) {
  const names = ['HOME', 'PATH', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'TMPDIR', 'TMP', 'TEMP', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS'];
  const env = {};
  for (const name of names) if (process.env[name] !== undefined) env[name] = process.env[name];
  return { ...env, AGY_CLI_DISABLE_AUTO_UPDATE: 'true', SKILLS_SUBAGENTS_CONFIG: neutralConfig };
}

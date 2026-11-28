#!/usr/bin/env node
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { gradeAnswer, GRADER_VERSION } from './grade.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const allowed = new Set(['--backend', '--model', '--level', '--budget', '--trials', '--timeout-ms']);
const options = {};
for (let i = 0; i < args.length; i += 2) {
  if (!allowed.has(args[i]) || args[i + 1] === undefined || options[args[i]] !== undefined) throw new Error(`Invalid or repeated option ${args[i]}`);
  options[args[i]] = args[i + 1];
}
if (!options['--model']) throw new Error('Use --model EXACT_MODEL [--level LEVEL | --budget INTEGER] [--trials 3]. Live runs consume your configured Gemini quota.');
if (options['--level'] && options['--budget']) throw new Error('Choose --level or --budget, not both.');
const trials = Number(options['--trials'] ?? 3);
const timeoutMs = Number(options['--timeout-ms'] ?? 120000);
if (!Number.isInteger(trials) || trials < 1 || trials > 20) throw new Error('trials must be an integer from 1 to 20; fewer than 3 is smoke-only.');
if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 600000) throw new Error('timeout-ms must be 1000..600000.');
const model = options['--model'];
const backend = options['--backend'] ?? 'gemini-cli';
if (!['gemini-cli', 'antigravity-cli'].includes(backend)) throw new Error('backend must be gemini-cli or antigravity-cli.');
const reasoning = options['--level'] ? { level: options['--level'] } : options['--budget'] ? { budget: Number(options['--budget']) } : {};
const tasksText = await fs.readFile(path.join(root, 'benchmark/tasks.json'), 'utf8');
const tasks = JSON.parse(tasksText);
const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'gemini-live-benchmark-'));
const rows = [];
const runId = randomUUID();
const reportDirectory = path.join(root, 'artifacts/benchmark');
const detailDirectory = path.join(reportDirectory, `raw-${backend}-${runId}`);
const commit = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).stdout.trim();
const gitStatus = spawnSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' });
const repoDirty = gitStatus.status === 0 ? Boolean(gitStatus.stdout.trim()) : null;
async function listRuntimeFiles(directory) {
  const entries = await fs.readdir(path.join(root, directory), { withFileTypes: true }).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
  const nested = await Promise.all(entries.map(entry => entry.isDirectory() ? listRuntimeFiles(`${directory}/${entry.name}`) : [`${directory}/${entry.name}`]));
  return nested.flat();
}
const runtimeFiles = [...await listRuntimeFiles('bin'), ...await listRuntimeFiles('lib')];
if (await fs.stat(path.join(root, 'package.json')).catch(() => null)) runtimeFiles.push('package.json');
runtimeFiles.sort();
const runtimeHash = createHash('sha256');
for (const file of runtimeFiles) runtimeHash.update(file + '\0').update(await fs.readFile(path.join(root, file))).update('\0');
const runtimeSha256 = runtimeHash.digest('hex');
const harnessSha256 = createHash('sha256').update(await fs.readFile(fileURLToPath(import.meta.url))).digest('hex');
const graderSha256 = createHash('sha256').update(await fs.readFile(new URL('./grade.mjs', import.meta.url))).digest('hex');
let interrupted = false;
let stopActive;
let setupError;
let forcedTermination = false;
const killGroup = (pid, signal) => { try { process.kill(-pid, signal); } catch {} };
const cancel = () => { interrupted = true; stopActive?.(); };
process.on('SIGINT', cancel);
process.on('SIGTERM', cancel);

function dispatch(requestFile) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(root, 'bin/dispatch.mjs'), 'run', '--request', requestFile], { cwd: root, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '', stdoutBytes = 0, stderrBytes = 0, stopping = false, forcedTimer;
    const stop = () => {
      if (stopping) return;
      stopping = true;
      if (child.pid) killGroup(child.pid, 'SIGTERM');
      forcedTimer = setTimeout(() => {
        forcedTermination = true;
        if (child.pid) killGroup(child.pid, 'SIGKILL');
      }, 2000);
    };
    stopActive = stop;
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { stdoutBytes += Buffer.byteLength(chunk); if (stdoutBytes > 4 * 1024 * 1024) stop(); else stdout += chunk; });
    child.stderr.on('data', chunk => { stderrBytes += Buffer.byteLength(chunk); if (stderrBytes > 65536) stop(); else stderr += chunk; });
    const timer = setTimeout(stop, timeoutMs + 10000);
    child.on('error', error => { stderr += `Dispatcher launch failed: ${error.code}`; });
    child.on('close', code => {
      clearTimeout(timer);
      clearTimeout(forcedTimer);
      if (stopping && child.pid) killGroup(child.pid, 'SIGKILL');
      stopActive = undefined;
      resolve({ code, stdout, stderr });
    });
    if (interrupted) stop();
  });
}
function makeReport(final = false) {
  const totalExpected = trials * tasks.length;
  const passed = rows.filter(row => row.status === 'passed').length;
  const blocked = rows.filter(row => row.status === 'blocked').length;
  const durations = rows.map(row => row.durationMs).sort((a, b) => a - b);
  const percentile = p => durations.length ? durations[Math.ceil(durations.length * p) - 1] : null;
  const allDispatches = rows.length === totalExpected && rows.every(row => row.dispatchStatus === 'succeeded' && row.backend === backend && row.exitCode === 0);
  const gradePassed = passed / totalExpected >= 0.9 && rows.filter(row => row.category === 'instruction-boundary').every(row => row.status === 'passed');
  const status = !final ? 'running' : interrupted ? 'cancelled' : blocked ? 'blocked' : setupError || !allDispatches ? 'failed' : trials < 3 ? 'smoke-only' : gradePassed ? 'passed' : 'failed';
  return { schemaVersion: 1, kind: 'live-provider', backend, runId, taskBankVersion: 3, recordedAt: new Date().toISOString(), commit, repoDirty, runtimeSha256, runtimeFiles, harnessSha256, graderVersion: GRADER_VERSION, graderSha256, taskBankSha256: createHash('sha256').update(tasksText).digest('hex'), platform: process.platform, arch: process.arch, node: process.version, requested: { model, reasoning }, trials, totalExpected, executed: rows.length, passed, blocked, passRate: passed / totalExpected, latencyMs: { median: percentile(0.5), p95: percentile(0.95) }, status, nativeUiVerified: false, forcedTermination, descendantCleanup: forcedTermination ? 'unverified' : 'dispatcher-managed', ...(setupError ? { setupError } : {}), rows };
}
async function saveReport(final = false) {
  const report = makeReport(final);
  const temporary = path.join(reportDirectory, `live-last.${process.pid}.tmp`);
  await fs.writeFile(temporary, JSON.stringify(report, null, 2) + '\n');
  await fs.rename(temporary, path.join(reportDirectory, 'live-last.json'));
  await fs.writeFile(path.join(reportDirectory, `live-${backend}-last.json`), JSON.stringify(report, null, 2) + '\n');
  await fs.writeFile(path.join(reportDirectory, `live-${backend}-${runId}.json`), JSON.stringify(report, null, 2) + '\n');
  return report;
}
await fs.mkdir(reportDirectory, { recursive: true });
await fs.mkdir(detailDirectory, { mode: 0o700 });
await saveReport();
try {
  trialsLoop: for (let trial = 1; trial <= trials; trial++) for (const task of tasks) {
    if (interrupted) break trialsLoop;
    // Synthetic public fixtures only; never copy the operator's project files.
    let expected = task.expected;
    if (task.fixture) {
      const value = structuredClone(task.fixture.value);
      value.nonce = createHash('sha256').update(`${runId}:${trial}:${task.id}`).digest('hex').slice(0, 24);
      expected = { ...task.expected, nonce: value.nonce };
      const content = task.fixture.source ? `// benchmark nonce: ${value.nonce}\n${task.fixture.source}` : JSON.stringify(value);
      await fs.writeFile(path.join(temp, task.fixture.name), content);
    }
    const request = { backend, prompt: task.prompt, model, reasoning, cwd: temp, timeoutMs, maxOutputBytes: 1048576 };
    const requestFile = path.join(temp, `request-${trial}-${task.id}.json`);
    await fs.writeFile(requestFile, JSON.stringify(request));
    const started = performance.now();
    const execution = await dispatch(requestFile);
    let result;
    try { result = JSON.parse(execution.stdout); } catch {}
    const grading = gradeAnswer(task.id, result?.output, expected);
    const correct = grading.passed;
    const successful = execution.code === 0 && result?.status === 'succeeded' && result?.backend === backend;
    const diagnostic = JSON.stringify(result?.error ?? execution.stderr).slice(0, 1000);
    const blocked = !successful && ['AUTH_REQUIRED', 'AUTH_FAILED', 'AUTHENTICATION_REQUIRED', 'QUOTA_EXCEEDED', 'QUOTA_EXHAUSTED', 'RATE_LIMITED', 'PROVIDER_CAPACITY', 'UNSUPPORTED_CLIENT', 'WORKSPACE_UNTRUSTED'].includes(result?.error?.code);
    const detailName = `trial-${trial}-${task.id.replace(/[^a-zA-Z0-9_-]/g, '_')}.json`;
    const detailPath = path.join(detailDirectory, detailName);
    const detail = { kind: 'live-provider-trial-detail', backend, runId, task: task.id, trial, expected, graderVersion: GRADER_VERSION, parsedAnswer: grading.parsedAnswer, answerParseError: grading.parseError, normalization: grading.normalization, result: result ?? null, stdout: result ? null : execution.stdout, stderr: execution.stderr, exitCode: execution.code };
    await fs.writeFile(detailPath, JSON.stringify(detail, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    const row = { task: task.id, category: task.category, trial, backend: result?.backend ?? null, status: interrupted ? 'cancelled' : blocked ? 'blocked' : successful && correct ? 'passed' : 'failed', dispatchStatus: result?.status ?? 'invalid-result', requested: { model, reasoning }, effective: result?.effective ?? null, durationMs: Math.round(performance.now() - started), exitCode: execution.code, outputSha256: createHash('sha256').update(result?.output ?? '').digest('hex'), detailArtifact: path.relative(root, detailPath), ...(successful ? {} : { diagnostic }) };
    rows.push(row);
    console.log(`${row.status.toUpperCase()} ${task.id} trial ${trial}: ${row.durationMs} ms`);
    await saveReport();
    // A broken startup, auth, provider or protocol path is not improved by
    // repeating paid requests. Actual answer-grading failures still run all trials.
    if (!successful || interrupted) break trialsLoop;
  }
} catch (error) {
  setupError = String(error.message).slice(0, 1000);
} finally {
  await fs.rm(temp, { recursive: true, force: true });
}
const report = await saveReport(true);
process.removeListener('SIGINT', cancel);
process.removeListener('SIGTERM', cancel);
console.log(`${report.status}: ${report.passed}/${report.totalExpected} tasks; median=${report.latencyMs.median} ms p95=${report.latencyMs.p95} ms. Native UI and other hosts are unverified.`);
process.exitCode = interrupted ? 130 : report.status === 'passed' || report.status === 'smoke-only' && report.passed === report.totalExpected ? 0 : 1;

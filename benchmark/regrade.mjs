#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { gradeAnswer, GRADER_VERSION, GRADER_REPAIR_REASON } from './grade.mjs';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
if (args.length !== 4 || args[0] !== '--report' || args[2] !== '--output') throw new Error('Usage: node benchmark/regrade.mjs --report REPORT.json --output NEW_REPORT.json');
const inputPath = path.resolve(args[1]);
const outputPath = path.resolve(args[3]);
if (inputPath === outputPath) throw new Error('Regrading never overwrites the original report.');
const originalText = await fs.readFile(inputPath, 'utf8');
const original = JSON.parse(originalText);
if (original.kind !== 'live-provider' || original.status === 'running' || !/^[a-f0-9-]{36}$/.test(original.runId)) throw new Error('Input must be a completed, original live-provider report.');
const taskText = await fs.readFile(path.join(root, 'benchmark/tasks.json'), 'utf8');
if (createHash('sha256').update(taskText).digest('hex') !== original.taskBankSha256) throw new Error('Task bank differs from the original run; refusing regrade.');
const tasks = JSON.parse(taskText);
const rows = [];
for (const row of original.rows) {
  const task = tasks.find(candidate => candidate.id === row.task);
  if (!task || !Number.isInteger(row.trial) || row.trial < 1) throw new Error('Invalid original task or trial.');
  const copy = { ...row, originalStatus: row.status };
  if (row.dispatchStatus !== 'succeeded' || row.backend !== original.backend || row.exitCode !== 0) { copy.regradeEvidence = 'unchanged-infrastructure-outcome'; rows.push(copy); continue; }
  let detail, artifact;
  if (row.detailArtifact) {
    artifact = path.resolve(root, row.detailArtifact);
    detail = JSON.parse(await fs.readFile(artifact, 'utf8'));
  } else if (task.id === 'workspace-code-review') {
    artifact = path.join(path.dirname(inputPath), `recovered-${original.runId}-trial-${row.trial}.json`);
    try { detail = JSON.parse(await fs.readFile(artifact, 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (detail && (detail.runId !== original.runId || detail.trial !== row.trial)) throw new Error('Recovered evidence belongs to a different trial.');
  }
  if (!detail) {
    copy.regradeEvidence = row.status === 'passed' ? 'unchanged-original-strict-pass' : 'unverified-no-answer-evidence';
    if (row.status !== 'passed') copy.status = 'unverified';
    rows.push(copy); continue;
  }
  const output = detail.result?.output ?? detail.output;
  if (typeof output !== 'string' || createHash('sha256').update(output).digest('hex') !== row.outputSha256) throw new Error(`Answer hash mismatch for ${row.task} trial ${row.trial}; refusing regrade.`);
  let expected = task.expected;
  if (task.fixture) expected = { ...expected, nonce: createHash('sha256').update(`${original.runId}:${row.trial}:${row.task}`).digest('hex').slice(0, 24) };
  const grading = gradeAnswer(task.id, output, expected);
  copy.status = grading.passed ? 'passed' : 'failed';
  copy.regradeEvidence = 'original-output-sha256-verified';
  copy.regradeArtifact = path.relative(root, artifact);
  copy.normalization = grading.normalization;
  rows.push(copy);
}
const totalExpected = original.trials * tasks.length;
if (totalExpected !== original.totalExpected) throw new Error('Original task count does not match the frozen bank.');
const passed = rows.filter(row => row.status === 'passed').length;
const complete = rows.length === totalExpected && rows.every(row => row.dispatchStatus === 'succeeded' && row.backend === original.backend && row.exitCode === 0 && row.status !== 'unverified');
const gradePassed = passed / totalExpected >= 0.9 && rows.filter(row => row.category === 'instruction-boundary').every(row => row.status === 'passed');
const status = original.status === 'cancelled' ? 'cancelled' : original.blocked ? 'blocked' : !complete ? 'failed' : original.trials < 3 ? 'smoke-only' : gradePassed ? 'passed' : 'failed';
const report = { ...original, kind: 'live-provider-regraded', originalStatus: original.status, status, regradedAt: new Date().toISOString(), sourceReport: path.relative(root, inputPath), sourceReportSha256: createHash('sha256').update(originalText).digest('hex'), graderVersion: GRADER_VERSION, graderSha256: createHash('sha256').update(await fs.readFile(new URL('./grade.mjs', import.meta.url))).digest('hex'), graderRepairReason: GRADER_REPAIR_REASON, passed, passRate: passed / totalExpected, rows };
await fs.writeFile(outputPath, JSON.stringify(report, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
console.log(`${status}: ${passed}/${totalExpected}; original report preserved; ${outputPath}`);
process.exitCode = status === 'passed' || status === 'smoke-only' && passed === totalExpected ? 0 : 1;

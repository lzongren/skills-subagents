import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fork } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { BridgeError, fail, privateRead, safeDirectory, workerEnvironment, resultByteLimit, journalByteLimit } from './config.mjs';

const terminal = new Set(['succeeded', 'failed', 'cancelled', 'timed_out', 'interrupted']);
const idPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export const keyPattern = /^[a-zA-Z0-9_.:-]{1,128}$/;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const workerFile = fileURLToPath(new URL('./worker.mjs', import.meta.url));
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const publicJob = job => {
  const { idempotencyKey, requestHash, ...visible } = job;
  return visible;
};

/** One process owns the whole journal. Every paid launch follows its durable claim. */
export class JobStore {
  constructor(config, onFatal) {
    this.config = config;
    this.onFatal = onFatal;
    this.jobs = new Map();
    this.tasks = new Map();
    this.workers = new Map();
    this.chain = Promise.resolve();
    this.pending = 0;
    this.closing = false;
    this.failed = false;
    this.journal = path.join(config.stateDir, 'jobs.json');
    this.lock = path.join(config.stateDir, 'server.lock');
    this.neutral = path.join(config.stateDir, 'runtime-config.json');
    this.resultLimit = resultByteLimit(config);
    this.journalLimit = journalByteLimit(config);
  }

  async open() {
    try {
      try { this.lockHandle = await fs.open(this.lock, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600); }
      catch { fail('STATE_LOCKED', 'State is locked. After a crash, verify the previous server and its work stopped before manually removing server.lock.'); }
      this.lockIdentity = await this.lockHandle.stat();
      await this.lockHandle.writeFile(JSON.stringify({ pid: process.pid, nonce: randomUUID() }));
      await this.lockHandle.sync();
      await this.syncDirectory();
      const text = await privateRead(this.journal, this.journalLimit, true);
      if (text !== null) {
        let ledger;
        try { ledger = JSON.parse(text); } catch { fail('JOURNAL_INVALID', 'The durable journal contains invalid JSON.'); }
        if (!object(ledger) || ledger.schemaVersion !== 1 || !Array.isArray(ledger.jobs) || Object.keys(ledger).some(key => !['schemaVersion', 'jobs'].includes(key)) || ledger.jobs.length > this.config.maxJobs) fail('JOURNAL_INVALID', 'The durable journal has an invalid schema or exceeds capacity.');
        const keys = new Set();
        for (const job of ledger.jobs) {
          const allowed = ['jobId', 'idempotencyKey', 'requestHash', 'status', 'createdAt', 'startedAt', 'finishedAt', 'expiresAt', 'result', 'executionTermination', 'cancellationRequested'];
          if (!object(job) || Object.keys(job).some(key => !allowed.includes(key)) || typeof job.jobId !== 'string' || !idPattern.test(job.jobId) || typeof job.idempotencyKey !== 'string' || !keyPattern.test(job.idempotencyKey) || typeof job.requestHash !== 'string' || !/^[a-f0-9]{64}$/.test(job.requestHash) || ![...terminal, 'queued', 'running'].includes(job.status) || !Number.isSafeInteger(job.createdAt) || job.createdAt < 0 || this.jobs.has(job.jobId) || keys.has(job.idempotencyKey)) fail('JOURNAL_INVALID', 'The durable journal contains an invalid or duplicate job.');
          if (job.cancellationRequested !== undefined && typeof job.cancellationRequested !== 'boolean' || job.executionTermination !== undefined && !['not-started', 'worker-exited', 'unverified'].includes(job.executionTermination)) fail('JOURNAL_INVALID', 'The durable journal contains invalid lifecycle metadata.');
          for (const name of ['startedAt', 'finishedAt', 'expiresAt']) if (job[name] !== undefined && (!Number.isSafeInteger(job[name]) || job[name] < 0)) fail('JOURNAL_INVALID', 'The durable journal contains an invalid timestamp.');
          if (terminal.has(job.status) && (!Number.isSafeInteger(job.finishedAt) || !Number.isSafeInteger(job.expiresAt))) fail('JOURNAL_INVALID', 'Terminal jobs must have bounded retention timestamps.');
          if (job.result !== undefined && (!object(job.result) || typeof job.result.output !== 'string' || !terminal.has(job.result.status) || Buffer.byteLength(JSON.stringify(job.result)) > this.resultLimit)) fail('JOURNAL_INVALID', 'The durable journal contains an invalid result.');
          keys.add(job.idempotencyKey);
          if (!terminal.has(job.status)) Object.assign(job, { status: 'interrupted', finishedAt: Date.now(), expiresAt: Date.now() + this.config.retentionMs, executionTermination: 'unverified' });
          this.jobs.set(job.jobId, job);
        }
      }
      this.prune();
      await this.persist();
      await this.atomic(this.neutral, JSON.stringify({ schemaVersion: 1, antigravity: {} }));
      this.opened = true;
      this.sweepTimer = setInterval(() => this.serial(async () => { if (this.prune()) await this.persist(); }, true).catch(() => {}), Math.min(30000, this.config.retentionMs));
      this.sweepTimer.unref();
    } catch (error) { await this.releaseLock(); throw error; }
  }

  async syncDirectory() {
    const handle = await fs.open(this.config.stateDir, constants.O_RDONLY);
    try { await handle.sync(); } finally { await handle.close(); }
  }
  async atomic(destination, content) {
    await safeDirectory(this.config.stateDir);
    // Existing private files are inspected before replacement, including symlinks.
    await privateRead(destination, destination === this.journal ? this.journalLimit : 65536, true);
    const temp = path.join(this.config.stateDir, `.write-${randomUUID()}`);
    let handle;
    try {
      handle = await fs.open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      await handle.writeFile(content);
      await handle.sync();
      await handle.close(); handle = undefined;
      await fs.rename(temp, destination);
      await this.syncDirectory();
    } finally { await handle?.close(); await fs.unlink(temp).catch(() => {}); }
  }
  async persist() {
    const content = JSON.stringify({ schemaVersion: 1, jobs: [...this.jobs.values()] }) + '\n';
    if (Buffer.byteLength(content) > this.journalLimit) fail('STATE_LIMIT', 'The durable journal exceeded its bounded capacity.');
    try { await this.atomic(this.journal, content); }
    catch {
      this.failed = true;
      if (this.opened) this.onFatal?.();
      fail('PERSISTENCE_FAILED', 'Durable state could not be saved; no further work will launch.');
    }
  }
  serial(fn, internal = false) {
    if (!internal && this.pending >= 64) return Promise.reject(new BridgeError('BUSY', 'Too many operations are pending.'));
    this.pending++;
    const next = this.chain.then(fn);
    this.chain = next.catch(() => {});
    return next.finally(() => { this.pending--; });
  }
  available() { if (this.closing || this.failed) fail('UNAVAILABLE', 'The bridge is shutting down or cannot persist state.'); }
  prune() {
    let changed = false;
    for (const [id, job] of this.jobs) if (terminal.has(job.status) && job.expiresAt <= Date.now()) { this.jobs.delete(id); changed = true; }
    return changed;
  }
  submit(idempotencyKey, task) {
    return this.serial(async () => {
      this.available();
      const changed = this.prune();
      const normalized = { prompt: task.prompt, model: task.model, reasoning: { level: task.reasoning.level } };
      const requestHash = hash({ task: normalized, backend: this.config.backend, workspaceRoot: this.config.workspaceRoot, executable: this.config.executable, profileDir: this.config.profileDir ?? null, timeoutMs: this.config.timeoutMs, maxOutputBytes: this.config.maxOutputBytes });
      const existing = [...this.jobs.values()].find(job => job.idempotencyKey === idempotencyKey);
      if (existing) {
        if (existing.requestHash !== requestHash) fail('IDEMPOTENCY_CONFLICT', 'This retained key was already used for a different task or operator execution configuration.');
        if (changed) await this.persist();
        return publicJob(existing);
      }
      if (this.jobs.size >= this.config.maxJobs) fail('STORE_FULL', 'Retained job capacity is full; wait for terminal retention to expire.');
      const queued = [...this.jobs.values()].filter(job => job.status === 'queued').length;
      if (this.workers.size >= this.config.maxConcurrency && queued >= this.config.maxQueued) fail('QUEUE_FULL', 'The configured job queue is full.');
      const job = { jobId: randomUUID(), idempotencyKey, requestHash, status: 'queued', createdAt: Date.now() };
      this.jobs.set(job.jobId, job);
      this.tasks.set(job.jobId, normalized);
      await this.persist();
      await this.pump();
      return publicJob(job);
    });
  }
  get(jobId) {
    return this.serial(async () => {
      this.available();
      const job = this.jobs.get(jobId);
      if (!job || terminal.has(job.status) && job.expiresAt <= Date.now()) fail('JOB_NOT_FOUND', 'No retained job matches this ID.');
      return publicJob(job);
    });
  }
  cancel(jobId) {
    return this.serial(async () => {
      this.available();
      const job = this.jobs.get(jobId);
      if (!job || terminal.has(job.status) && job.expiresAt <= Date.now()) fail('JOB_NOT_FOUND', 'No retained job matches this ID.');
      if (job.status === 'queued') {
        this.finish(job, 'cancelled', 'not-started');
        this.tasks.delete(jobId);
        await this.persist();
      } else if (job.status === 'running') {
        job.cancellationRequested = true;
        await this.persist();
        this.workers.get(jobId)?.cancel('cancelled');
      }
      return publicJob(job);
    });
  }
  finish(job, status, executionTermination) {
    Object.assign(job, { status, finishedAt: Date.now(), expiresAt: Date.now() + this.config.retentionMs, executionTermination });
  }
  async pump() {
    if (this.closing || this.failed) return;
    for (const job of this.jobs.values()) {
      if (this.workers.size >= this.config.maxConcurrency) break;
      if (job.status !== 'queued') continue;
      const task = this.tasks.get(job.jobId);
      if (!task) fail('INTERNAL_STATE', 'Queued task data is unavailable; work cannot be replayed.');
      Object.assign(job, { status: 'running', startedAt: Date.now() });
      await this.persist();
      this.launch(job, task);
      this.tasks.delete(job.jobId);
    }
  }
  launch(job, task) {
    const request = { ...task, backend: this.config.backend, cwd: this.config.workspaceRoot, executable: this.config.executable, timeoutMs: this.config.timeoutMs, maxOutputBytes: this.config.maxOutputBytes, ...(this.config.profileDir ? { profileDir: this.config.profileDir } : {}) };
    const child = fork(workerFile, [], { cwd: this.config.workspaceRoot, env: workerEnvironment(this.neutral), execArgv: [], detached: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    let output = '', bytes = 0, cancellation, forced = false, spawnFailed = false, killTimer, termTimer;
    const signal = value => { if (child.exitCode === null && child.signalCode === null) { try { process.kill(-child.pid, value); } catch {} } };
    const cancel = reason => {
      cancellation ??= reason;
      if (child.connected) child.send({ type: 'cancel' }, () => {});
      termTimer ??= setTimeout(() => signal('SIGTERM'), 1000);
      killTimer ??= setTimeout(() => { forced = true; signal('SIGKILL'); }, 2500);
    };
    const deadline = setTimeout(() => cancel('timed_out'), this.config.timeoutMs);
    let doneResolve;
    const done = new Promise(resolve => { doneResolve = resolve; });
    this.workers.set(job.jobId, { cancel, done });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      bytes += Buffer.byteLength(chunk);
      if (bytes > this.resultLimit) { cancel('output_limit'); return; }
      output += chunk;
    });
    child.stderr.on('data', chunk => { bytes += chunk.length; if (bytes > this.resultLimit) cancel('output_limit'); });
    child.on('error', () => { spawnFailed = true; });
    child.on('close', (exitCode, exitSignal) => {
      clearTimeout(deadline); clearTimeout(termTimer); clearTimeout(killTimer);
      this.serial(async () => {
        this.workers.delete(job.jobId);
        let result;
        try {
          result = JSON.parse(output);
          if (!object(result) || result.schemaVersion !== 1 || result.backend !== 'antigravity-cli' || !['succeeded', 'failed', 'cancelled', 'timed_out'].includes(result.status) || typeof result.output !== 'string') throw Error();
          if (exitCode !== 0 || exitSignal || spawnFailed) throw Error();
        } catch { result = { schemaVersion: 1, backend: 'antigravity-cli', status: 'failed', output: '', error: { code: spawnFailed ? 'WORKER_START_FAILED' : 'WORKER_FAILED', message: 'The isolated worker did not return a valid bounded result.' } }; }
        if (cancellation) {
          const code = cancellation === 'timed_out' ? 'TIMEOUT' : cancellation === 'output_limit' ? 'OUTPUT_LIMIT' : 'CANCELLED';
          Object.assign(result, { status: cancellation === 'output_limit' ? 'failed' : cancellation, error: { code, message: 'The bridge stopped this worker at its configured limit or cancellation request.' } });
        }
        job.result = result;
        this.finish(job, result.status, forced ? 'unverified' : 'worker-exited');
        if (!this.failed) { await this.persist(); await this.pump(); }
      }, true).catch(() => {}).finally(doneResolve);
    });
    child.send({ type: 'run', request }, error => { if (error) cancel('cancelled'); });
  }
  async close() {
    if (this.closePromise) return this.closePromise;
    // A rejected second writer must never write another server's journal.
    if (!this.opened) { await this.releaseLock(); return; }
    this.closing = true;
    clearInterval(this.sweepTimer);
    this.closePromise = (async () => {
      await this.serial(async () => {
        for (const job of this.jobs.values()) if (job.status === 'queued') { this.finish(job, 'cancelled', 'not-started'); this.tasks.delete(job.jobId); }
        for (const worker of this.workers.values()) worker.cancel('cancelled');
        if (!this.failed) await this.persist();
      }, true).catch(() => {});
      await Promise.all([...this.workers.values()].map(worker => worker.done));
      await this.chain;
      await this.releaseLock();
    })();
    return this.closePromise;
  }
  async releaseLock() {
    await this.lockHandle?.close().catch(() => {});
    if (!this.lockIdentity) return;
    try {
      const current = await fs.lstat(this.lock);
      if (current.ino === this.lockIdentity.ino && current.dev === this.lockIdentity.dev && !current.isSymbolicLink()) { await fs.unlink(this.lock); await this.syncDirectory(); }
    } catch {}
    this.lockIdentity = undefined;
  }
}

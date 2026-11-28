#!/usr/bin/env node
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import { dispatch, models } from '../lib/dispatcher.mjs';

const controller = new AbortController();
const cancel = () => controller.abort();
process.on('SIGINT', cancel);
process.on('SIGTERM', cancel);
const args = process.argv.slice(2);
if (args[0] === 'models' && (args.length === 1 || args.length === 3 && args[1] === '--backend' && ['gemini-cli', 'antigravity-cli'].includes(args[2]))) {
  const { antigravityModels } = await import('../lib/antigravity.mjs');
  const backend = args[2] ?? 'gemini-cli';
  process.stdout.write(JSON.stringify({ schemaVersion: 1, backend, catalogSource: backend === 'antigravity-cli' ? 'documented-examples; exact availability is checked against the authenticated ACP session' : 'versioned-adapter', models: backend === 'antigravity-cli' ? antigravityModels : models, backends: { 'gemini-cli': models, 'antigravity-cli': antigravityModels } }) + '\n');
} else {
  let input;
  if (args.length === 3 && args[0] === 'run' && args[1] === '--request') {
    let handle;
    try {
      handle = await fs.open(args[2], constants.O_RDONLY | constants.O_NONBLOCK);
      const stat = await handle.stat();
      if (stat.size > 524288 || !stat.isFile()) throw new Error('Invalid file');
      const buffer = Buffer.alloc(524289);
      let count = 0;
      for (;;) {
        const { bytesRead } = await handle.read(buffer, count, buffer.length - count, null);
        count += bytesRead;
        if (count > 524288) throw new Error('Oversized request');
        if (!bytesRead) break;
      }
      input = JSON.parse(buffer.subarray(0, count).toString('utf8'));
    } catch { input = null; }
    finally { await handle?.close(); }
  }
  const result = await dispatch(input, controller.signal);
  process.stdout.write(JSON.stringify(result) + '\n');
  process.exitCode = result.status === 'succeeded' ? 0 : result.status === 'cancelled' ? 130 : result.status === 'timed_out' ? 124 : 1;
}
process.removeListener('SIGINT', cancel);
process.removeListener('SIGTERM', cancel);

import { dispatch } from '../lib/dispatcher.mjs';

// Each worker owns one runtime invocation. Losing the bridge IPC pipe cancels
// that invocation even when the bridge was killed without a shutdown handler.
const controller = new AbortController();
const abort = () => controller.abort();
process.on('disconnect', abort);
process.on('SIGTERM', abort);
process.on('SIGINT', abort);
process.stdout.on('error', () => {});
let received = false;
const startupTimer = setTimeout(() => process.exit(1), 5000);
process.on('message', async message => {
  if (message?.type === 'cancel') { abort(); return; }
  if (received || message?.type !== 'run') return;
  received = true;
  clearTimeout(startupTimer);
  let result;
  try { result = await dispatch(message.request, controller.signal); }
  catch { result = { schemaVersion: 1, backend: 'antigravity-cli', status: 'failed', output: '', error: { code: 'WORKER_FAILED', message: 'The isolated worker failed.' } }; }
  process.stdout.write(JSON.stringify(result) + '\n');
  if (process.connected) process.disconnect();
  process.removeListener('SIGTERM', abort);
  process.removeListener('SIGINT', abort);
});

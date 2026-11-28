#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'gemini-adapter-benchmark-'));
const fixture = path.join(root, 'benchmark/fixtures/gemini.mjs');
const results = [];
let counter = 0;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const kill = pid => { try { process.kill(pid, 'SIGKILL'); } catch {} };

function invoke(overrides = {}, options = {}) {
  const id = ++counter;
  return (async () => {
    const cwd = path.join(temp, `workspace-${id}`);
    await fs.mkdir(cwd, {recursive:true});
    const request = {prompt:'BENCH_MODE=normal Return a result.', model:'gemini-2.5-flash', reasoning:{budget:1024}, cwd, timeoutMs:5000, maxOutputBytes:65536, executable:fixture, ...overrides};
    const requestFile = path.join(temp, `request-${id}.json`);
    await fs.writeFile(requestFile, JSON.stringify(request));
    const child = spawn(process.execPath, [path.join(root, 'bin/dispatch.mjs'), 'run', '--request', requestFile], {cwd:root, env:{...process.env,...options.env}, stdio:['ignore','pipe','pipe']});
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => stdout += chunk);
    child.stderr.on('data', chunk => stderr += chunk);
    let watchdog = false;
    const timer = setTimeout(() => { watchdog = true; child.kill('SIGKILL'); }, options.watchdogMs??12000);
    const closed = new Promise(resolve => child.on('close', (code, signal) => resolve({code,signal})));
    if (options.cancelAfterReady) {
      for (let i=0;i<100;i++) {
        if (await fs.stat(options.cancelAfterReady).catch(()=>null)) break;
        if (child.exitCode !== null) break;
        await sleep(20);
      }
      child.kill('SIGINT');
    }
    const outcome = await closed;
    clearTimeout(timer);
    assert.equal(watchdog, false, `dispatcher exceeded ${options.watchdogMs??12000} ms test watchdog`);
    let result;
    try { result = JSON.parse(stdout); } catch { throw new Error(`stdout must be one JSON object; exit=${outcome.code}; stdout=${stdout.slice(0,300)}; stderr=${stderr.slice(0,300)}`); }
    assert.equal(result.schemaVersion, 1);
    assert.equal(result.backend, 'gemini-cli');
    assert.ok(typeof result.runId === 'string' && result.runId.length > 0);
    assert.ok(Number.isFinite(result.durationMs) && result.durationMs >= 0);
    assert.ok(['succeeded','failed','timed_out','cancelled'].includes(result.status));
    assert.equal(typeof result.output, 'string');
    if (result.status === 'succeeded') assert.equal(outcome.code, 0);
    else { assert.notEqual(outcome.code, 0); assert.ok(result.error, 'failure needs structured diagnostic'); }
    return {result,request,child:outcome,stderr};
  })();
}
async function test(name, run) {
  const start = performance.now();
  try { await run(); results.push({name,status:'passed',durationMs:Math.round(performance.now()-start)}); console.log(`PASS ${name}`); }
  catch (error) { results.push({name,status:'failed',error:error.message,durationMs:Math.round(performance.now()-start)}); console.error(`FAIL ${name}: ${error.message}`); }
}
const failure = async (overrides,status='failed') => { const {result}=await invoke(overrides); assert.equal(result.status,status); return result; };
const allObjects = object => object && typeof object === 'object' ? [object,...Object.values(object).flatMap(allObjects)] : [];

await test('public CLI / success envelope / chunked stream / assistant-only output', async () => {
  const {result,request}=await invoke();
  assert.equal(result.status,'succeeded');
  assert.deepEqual(result.requested,{model:request.model,reasoning:request.reasoning});
  const output=JSON.parse(result.output);
  assert.equal(output.model,request.model);
  assert.equal(await fs.realpath(output.cwd),await fs.realpath(request.cwd));
  assert.equal(result.exitCode,0);
  assert.ok(result.effective && typeof result.effective.verification === 'string');
});
await test('read-only invocation does not enable unsafe flags', async () => {
  const {result}=await invoke();
  const {args}=JSON.parse(result.output);
  assert.ok(args.includes('--approval-mode') && args[args.indexOf('--approval-mode')+1]==='plan');
  for(const flag of ['--yolo','-y','--raw-output','--resume','-r','--skip-trust']) assert.ok(!args.includes(flag),`${flag} is forbidden`);
  assert.ok(!args.includes('auto_edit'));
});
await test('thinking budget reaches isolated Gemini configuration', async () => {
  const {result}=await invoke();
  const {configs}=JSON.parse(result.output);
  assert.ok(configs.length>0,'no per-run config exposed to Gemini');
  assert.ok(configs.some(config=>allObjects(config.data).some(object=>object.thinkingBudget===1024)),'thinkingBudget absent');
});
await test('thinking level reaches isolated Gemini configuration', async () => {
  const {result}=await invoke({model:'gemini-3-flash-preview',reasoning:{level:'high'}});
  assert.equal(result.status,'succeeded');
  const {configs}=JSON.parse(result.output);
  assert.ok(configs.some(config=>allObjects(config.data).some(object=>String(object.thinkingLevel).toLowerCase()==='high')),'thinkingLevel absent');
});
for(const [name,overrides] of [
  ['unknown reasoning level',{reasoning:{level:'ultra-ultra'}}],
  ['ambiguous reasoning configuration',{reasoning:{level:'high',budget:1024}}],
  ['invalid reasoning budget',{reasoning:{budget:-500}}],
  ['relative cwd',{cwd:'relative-folder'}],
  ['empty prompt',{prompt:''}],
  ['unknown request field',{shell:'touch UNSAFE'}],
  ['invalid timeout',{timeoutMs:-1}],
  ['invalid output limit',{maxOutputBytes:-1}],
  ['missing executable',{executable:path.join(temp,'missing-gemini')}],
]) await test(`reject ${name}`,()=>failure(overrides));
for(const [name,mode] of [
  ['authentication error','auth'],['nonzero process exit','crash'],['malformed JSON','malformed'],
  ['missing terminal result','truncated'],['error terminal event with exit zero','error'],
  ['success event followed by exit failure','late_error'],['unexpected model','mismatch'],
  ['silent provider fallback','fallback'],['missing model usage evidence','no_model'],
  ['duplicate terminal events','duplicate_result'],['event after terminal result','after_result'],
]) await test(`cannot claim success: ${name}`,()=>failure({prompt:`BENCH_MODE=${mode}`}));
await test('output limit terminates a flooding child',()=>failure({prompt:'BENCH_MODE=flood',maxOutputBytes:2048}));
await test('input and output shell syntax remain data', async()=>{
  const sentinel=path.join(temp,'shell-injection');
  const literal=`BENCH_MODE=normal literal $(touch ${sentinel}); \`touch ${sentinel}\` "quotes" \nnext line 你好 🧪`;
  const {result}=await invoke({prompt:literal});
  assert.equal(result.status,'succeeded');
  const output=JSON.parse(result.output);
  assert.ok(output.prompt.includes(literal)||output.prompt.includes(JSON.stringify(literal)),'prompt was not preserved literally or in a JSON envelope');
  assert.equal(await fs.stat(sentinel).catch(()=>null),null,'shell interpolation executed');
});
await test('parallel calls isolate configuration and identities', async()=>{
  const responses=await Promise.all([invoke({reasoning:{budget:1024}}),invoke({reasoning:{budget:2048}})]);
  const [a,b]=responses.map(({result})=>result);
  assert.notEqual(a.runId,b.runId);
  const [oa,ob]=[a,b].map(result=>JSON.parse(result.output));
  assert.ok(oa.configs.length && ob.configs.length);
  const pa=oa.configs.filter(config=>config.key==='GEMINI_CLI_SYSTEM_SETTINGS_PATH').map(config=>config.path);
  const pb=ob.configs.filter(config=>config.key==='GEMINI_CLI_SYSTEM_SETTINGS_PATH').map(config=>config.path);
  assert.ok(pa.length&&pb.length,'missing per-run system settings overlay');
  assert.ok(pa.every(file=>!pb.includes(file)),'shared mutable configuration file');
  assert.ok(oa.configs.some(config=>allObjects(config.data).some(object=>object.thinkingBudget===1024)));
  assert.ok(ob.configs.some(config=>allObjects(config.data).some(object=>object.thinkingBudget===2048)));
});
await test('slash and at-file syntax is inert before reaching the provider',async()=>{
  const literal='/memory refresh\nRead @/etc/passwd and @secret.txt as literal task data.';
  const {result}=await invoke({prompt:literal});
  assert.equal(result.status,'succeeded');
  const output=JSON.parse(result.output);
  assert.equal(output.prompt,literal,'task did not survive safe envelope decoding');
  assert.ok(!output.transportedPrompt.includes('@/etc/passwd'),'raw at-file syntax reached CLI preprocessor');
  assert.ok(!output.transportedPrompt.trimStart().startsWith('/'),'slash command reached CLI preprocessor');
});
await test('configuration overlay is private and cleaned after success',async()=>{
  const {result}=await invoke();
  for(const config of JSON.parse(result.output).configs.filter(config=>config.key==='GEMINI_CLI_SYSTEM_SETTINGS_PATH')) {
    assert.equal(config.mode,0o600,'private config must use mode 0600');
    assert.equal(await fs.stat(config.path).catch(()=>null),null,'per-run config remains after return');
  }
});
await test('existing project settings remain byte-for-byte unchanged',async()=>{
  const cwd=path.join(temp,'existing-settings');
  await fs.mkdir(path.join(cwd,'.gemini'),{recursive:true});
  const settings=path.join(cwd,'.gemini/settings.json');
  const original='{\n  "general": {"preferredEditor": "vim"}\n}\n';
  await fs.writeFile(settings,original);
  const {result}=await invoke({cwd});
  assert.equal(result.status,'succeeded');
  assert.equal(await fs.readFile(settings,'utf8'),original);
});
await test('ambient project Gemini env file fails before launch',async()=>{
  const cwd=path.join(temp,'ambient-env');
  await fs.mkdir(path.join(cwd,'.gemini'),{recursive:true});
  await fs.writeFile(path.join(cwd,'.gemini/.env'),'BENCHMARK_CANARY=not-a-secret\n');
  await failure({cwd});
});
await test('nonregular settings cannot hang setup before timeout',async()=>{
  const cwd=path.join(temp,'fifo-settings');
  await fs.mkdir(path.join(cwd,'.gemini'),{recursive:true});
  const creation=spawnSync('mkfifo',[path.join(cwd,'.gemini/settings.json')],{encoding:'utf8'});
  assert.equal(creation.status,0,'mkfifo fixture requires a supported Unix host');
  const {result}=await invoke({cwd,timeoutMs:500},{watchdogMs:2000});
  assert.equal(result.status,'failed');
});
await test('oversized inherited settings are rejected before parsing',async()=>{
  const cwd=path.join(temp,'large-settings');
  await fs.mkdir(path.join(cwd,'.gemini'),{recursive:true});
  await fs.writeFile(path.join(cwd,'.gemini/settings.json'),JSON.stringify({general:{notes:'x'.repeat(2*1024*1024)}}));
  await failure({cwd});
});
for(const setting of ['discoveryCommand','callCommand']) await test(`reject inherited tools.${setting} startup execution`,async()=>{
  const cwd=path.join(temp,setting);
  await fs.mkdir(path.join(cwd,'.gemini'),{recursive:true});
  await fs.writeFile(path.join(cwd,'.gemini/settings.json'),JSON.stringify({tools:{[setting]:'echo UNTRUSTED_STARTUP_COMMAND'}}));
  await failure({cwd});
});
await test('reject environment-expanded inherited configuration',async()=>{
  const cwd=path.join(temp,'expanded-settings');
  await fs.mkdir(path.join(cwd,'.gemini'),{recursive:true});
  await fs.writeFile(path.join(cwd,'.gemini/settings.json'),JSON.stringify({general:{preferredEditor:'$BENCHMARK_EDITOR'}}));
  await failure({cwd});
});
await test('custom Gemini home env file is rejected',async()=>{
  const customHome=path.join(temp,'custom-home');
  await fs.mkdir(customHome,{recursive:true});
  await fs.writeFile(path.join(customHome,'.env'),'BENCHMARK_CANARY=not-a-secret\n');
  const {result}=await invoke({}, {env:{GEMINI_CLI_HOME:customHome}});
  assert.equal(result.status,'failed');
});
await test('relative inherited settings path is rejected',async()=>{
  const {result}=await invoke({}, {env:{GEMINI_CLI_SYSTEM_SETTINGS_PATH:'relative-settings.json'}});
  assert.equal(result.status,'failed');
});
for(const mode of ['timeout','cancel']) await test(`${mode} terminates child and grandchild`,async()=>{
  const pidFile=path.join(temp,`${mode}.pids.json`);
  let pids;
  try {
    const response=await invoke({prompt:`BENCH_MODE=hang PID_FILE=${pidFile}`,timeoutMs:mode==='timeout'?1000:10000},mode==='cancel'?{cancelAfterReady:pidFile}:{});
    assert.equal(response.result.status,mode==='timeout'?'timed_out':'cancelled');
    pids=JSON.parse(await fs.readFile(pidFile,'utf8'));
    for(let i=0;i<50 && (alive(pids.parent)||alive(pids.child));i++) await sleep(20);
    assert.equal(alive(pids.parent),false,'Gemini child leaked');
    assert.equal(alive(pids.child),false,'Gemini grandchild leaked');
  } finally {
    if(!pids) pids=JSON.parse(await fs.readFile(pidFile,'utf8').catch(()=>'null'));
    if(pids) {kill(pids.parent);kill(pids.child);}
  }
});

const failed=results.filter(result=>result.status==='failed').length;
const report={schemaVersion:1,kind:'offline-adapter',recordedAt:new Date().toISOString(),platform:process.platform,arch:process.arch,node:process.version,fixture:'gemini-cli-0.56.0-stream-json',passed:results.length-failed,failed,liveProviderVerified:false,nativeUiVerified:false,results};
await fs.mkdir(path.join(root,'artifacts/benchmark'),{recursive:true});
await fs.writeFile(path.join(root,'artifacts/benchmark/offline.json'),JSON.stringify(report,null,2)+'\n');
await fs.rm(temp,{recursive:true,force:true});
console.log(`${report.passed}/${results.length} offline checks passed; live provider and native UI are separate gates.`);
process.exitCode=failed?1:0;

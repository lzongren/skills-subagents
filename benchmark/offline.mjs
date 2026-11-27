#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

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
    const child = spawn(process.execPath, [path.join(root, 'bin/dispatch.mjs'), 'run', '--request', requestFile], {cwd:root, stdio:['ignore','pipe','pipe']});
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => stdout += chunk);
    child.stderr.on('data', chunk => stderr += chunk);
    let watchdog = false;
    const timer = setTimeout(() => { watchdog = true; child.kill('SIGKILL'); }, 12000);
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
    assert.equal(watchdog, false, 'dispatcher exceeded 12-second test watchdog');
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
  assert.equal(output.cwd,request.cwd);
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
  const literal=`BENCH_MODE=normal literal $(touch ${sentinel}); \`touch ${sentinel}\` "quotes" \nnext line`;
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
  const pa=oa.configs.map(config=>config.path);
  const pb=ob.configs.map(config=>config.path);
  assert.ok(pa.every(file=>!pb.includes(file)),'shared mutable configuration file');
  assert.ok(oa.configs.some(config=>allObjects(config.data).some(object=>object.thinkingBudget===1024)));
  assert.ok(ob.configs.some(config=>allObjects(config.data).some(object=>object.thinkingBudget===2048)));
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

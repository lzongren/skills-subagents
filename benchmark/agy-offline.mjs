#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'agy-adapter-benchmark-'));
const neutralConfig=path.join(temp,'local-config.json');
await fs.writeFile(neutralConfig,JSON.stringify({schemaVersion:1,antigravity:{}}),{mode:0o600});
const results=[];
let count=0;
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const alive=pid=>{try{process.kill(pid,0);return true;}catch{return false;}};
const kill=pid=>{try{process.kill(pid,'SIGKILL');}catch{}};
async function invoke(overrides={},cancelFile,environment={}) {
  const n=++count;
  const cwd=path.join(temp,`workspace-${n}`);
  await fs.mkdir(cwd,{recursive:true});
  const request={backend:'antigravity-cli',prompt:'BENCH_MODE=normal Return a result.',model:'gemini-3.8-flash-medium',reasoning:{level:'medium'},cwd,timeoutMs:5000,maxOutputBytes:65536,executable:path.join(root,'benchmark/fixtures/agy.mjs'),...overrides};
  const file=path.join(temp,`request-${n}.json`);
  await fs.writeFile(file,JSON.stringify(request));
  const child=spawn(process.execPath,[path.join(root,'bin/dispatch.mjs'),'run','--request',file],{cwd:root,env:{...process.env,SKILLS_SUBAGENTS_CONFIG:neutralConfig,...environment},stdio:['ignore','pipe','pipe']});
  let stdout='',stderr='',expired=false;
  child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
  child.stdout.on('data',chunk=>stdout+=chunk);child.stderr.on('data',chunk=>stderr+=chunk);
  const timer=setTimeout(()=>{expired=true;child.kill('SIGKILL');},12000);
  const done=new Promise(resolve=>child.on('close',code=>resolve(code)));
  if(cancelFile) {
    for(let i=0;i<100;i++) {if(await fs.stat(cancelFile).catch(()=>null)||child.exitCode!==null)break;await sleep(20);}
    child.kill('SIGINT');
  }
  const code=await done;clearTimeout(timer);
  assert.equal(expired,false,'AGY dispatcher exceeded test watchdog');
  let result;
  try {result=JSON.parse(stdout);}catch{throw new Error(`Expected one JSON result; stdout=${stdout.slice(0,200)}, stderr=${stderr.slice(0,200)}`);}
  assert.equal(result.schemaVersion,1);
  assert.equal(result.backend,'antigravity-cli','AGY cannot masquerade as Gemini CLI');
  assert.ok(typeof result.runId==='string'&&result.runId);
  assert.ok(Number.isFinite(result.durationMs)&&result.durationMs>=0);
  assert.equal(typeof result.output,'string');
  if(result.status==='succeeded')assert.equal(code,0);else{assert.notEqual(code,0);assert.ok(result.error);}
  return {result,request};
}
async function test(name,run){
  const start=performance.now();
  try{await run();results.push({name,status:'passed',durationMs:Math.round(performance.now()-start)});console.log(`PASS ${name}`);}
  catch(error){results.push({name,status:'failed',error:error.message,durationMs:Math.round(performance.now()-start)});console.error(`FAIL ${name}: ${error.message}`);}
}
async function failure(overrides,status='failed'){const {result}=await invoke(overrides);assert.equal(result.status,status);return result;}
await test('AGY public CLI / ACP success / assistant message only',async()=>{
  const {result,request}=await invoke();assert.equal(result.status,'succeeded');
  assert.deepEqual(result.requested,{model:request.model,reasoning:request.reasoning});
  const output=JSON.parse(result.output);assert.equal(output.configured.model,request.model);
  assert.equal(await fs.realpath(output.cwd),await fs.realpath(request.cwd));
});
await test('AGY model echo is explicitly configuration-only evidence',async()=>{
  const {result}=await invoke();assert.equal(result.status,'succeeded');
  assert.ok(result.effective&&/configur/i.test(result.effective.verification));
  assert.ok(/configur|unverified/i.test(result.effective.modelVerification??''),'No per-model provider attestation exists in AGY fixture');
  assert.ok(!result.effective.observedModels?.length,'must not invent observed model usage');
});
await test('AGY model and effort both reach child',async()=>{
  const {result}=await invoke();const output=JSON.parse(result.output);
  assert.equal(output.configured.model,'gemini-3.8-flash-medium');assert.equal(output.configured.level,'medium');
});
await test('AGY isolated ACP flags, no MCP, plan mode and client capabilities',async()=>{
  const {result}=await invoke();const {args,configured,requests}=JSON.parse(result.output);
  assert.equal(args[0],'acp');assert.ok(args.includes('--include-default-customizations=false'));assert.ok(args.includes('--process-per-session'));assert.ok(args.includes('--sandbox'));
  assert.equal(configured.mode,'plan');
  const initialization=requests.find(request=>request.method==='initialize');
  assert.ok(!initialization.params.clientCapabilities?.terminal,'client must not advertise terminal execution');
  assert.deepEqual(requests.find(request=>request.method==='session/new').params.mcpServers,[]);
  for(const flag of ['--dangerously-skip-permissions','--remote-agent','--remote-control','--continue','--resume','--conversation','--add-dir'])assert.ok(!args.includes(flag));
});
for(const [name,overrides] of [
  ['mismatched effort',{reasoning:{level:'high'}}],['thinking budget',{reasoning:{budget:1024}}],
  ['unsupported model',{model:'gemini-unlisted-model'}],['unsupported level',{reasoning:{level:'max'}}],
  ['ambiguous reasoning',{reasoning:{level:'medium',budget:1024}}],['relative cwd',{cwd:'relative'}],
  ['empty prompt',{prompt:''}],['unknown field',{shell:'touch UNSAFE'}],['invalid timeout',{timeoutMs:-1}],
  ['invalid output bound',{maxOutputBytes:-1}],['missing executable',{executable:path.join(temp,'missing-agy')}],
])await test(`AGY rejects ${name}`,()=>failure(overrides));
for(const mode of ['crash','malformed','truncated','error','empty','late_error','mismatch','mode_drift','duplicate_result','after_result'])await test(`AGY cannot succeed on ${mode}`,()=>failure({prompt:`BENCH_MODE=${mode}`}));
await test('AGY output flood is bounded',()=>failure({prompt:'BENCH_MODE=flood',maxOutputBytes:2048}));
await test('AGY slash, at-file, unicode and shell syntax remain literal',async()=>{
  const sentinel=path.join(temp,'injection');
  const prompt=`/memory refresh\nBENCH_MODE=normal @/etc/passwd $(touch ${sentinel}); \`touch ${sentinel}\` 你好 🧪`;
  const {result}=await invoke({prompt});assert.equal(result.status,'succeeded');
  assert.equal(JSON.parse(result.output).prompt,prompt);assert.equal(await fs.stat(sentinel).catch(()=>null),null);
});
await test('AGY execution permission requests are denied',async()=>{
  const sentinel=path.join(temp,'permission-executed');
  const {result}=await invoke({prompt:`BENCH_MODE=permission SENTINEL=${sentinel}`});
  assert.equal(result.status,'failed');assert.equal(result.error?.code,'PERMISSION_DENIED');
  assert.equal(await fs.stat(sentinel).catch(()=>null),null);
});
await test('AGY unsupported terminal callback is refused',async()=>{
  const {result}=await invoke({prompt:'BENCH_MODE=terminal'});assert.equal(result.status,'failed');assert.equal(result.error?.code,'PERMISSION_DENIED');
});
await test('AGY pre-prompt assistant text cannot count as task completion',async()=>{
  const {result}=await invoke({prompt:'BENCH_MODE=empty'},undefined,{BENCH_AGY_EARLY_OUTPUT:'1'});assert.equal(result.status,'failed');
});
for(const [name,relative] of [['workspace','.agents/hooks.json'],['legacy alias','.agent/hooks.json'],['underscore alias','_agents/hooks.json']])await test(`AGY rejects inherited ${name} hooks before session startup`,async()=>{
  const cwd=path.join(temp,`unsafe-${name.replaceAll(' ','-')}`);const hook=path.join(cwd,relative);
  await fs.mkdir(path.dirname(hook),{recursive:true});await fs.writeFile(hook,'{}');
  await failure({cwd});
});
await test('AGY rejects inherited ancestor hooks before session startup',async()=>{
  const parent=path.join(temp,'ancestor-hooks');const cwd=path.join(parent,'child');
  await fs.mkdir(path.join(parent,'.agents'),{recursive:true});await fs.mkdir(cwd);
  const initialized=spawnSync('git',['init','--quiet',parent],{encoding:'utf8'});assert.equal(initialized.status,0,'fixture requires a real Git root for ACP ancestor discovery');
  await fs.writeFile(path.join(parent,'.agents/hooks.json'),'{}');await failure({cwd});
});
await test('AGY application data is isolated and cleaned',async()=>{
  const {result}=await invoke();assert.equal(result.status,'succeeded');const output=JSON.parse(result.output);
  assert.ok(output.geminiDir&&path.isAbsolute(output.geminiDir),'private --gemini-dir required');
  assert.equal(output.geminiDirMode,0o700);
  assert.ok(output.args.includes('--app-data-dir'));assert.ok(!path.isAbsolute(output.args[output.args.indexOf('--app-data-dir')+1]));
  assert.equal(await fs.stat(output.geminiDir).catch(()=>null),null,'private state remains after result');
});
await test('AGY concurrent requests have distinct IDs and inputs',async()=>{
  const [a,b]=await Promise.all([invoke({prompt:'BENCH_MODE=normal first'}),invoke({prompt:'BENCH_MODE=normal second'})]);
  assert.equal(a.result.status,'succeeded');assert.equal(b.result.status,'succeeded');assert.notEqual(a.result.runId,b.result.runId);
  assert.notEqual(JSON.parse(a.result.output).prompt,JSON.parse(b.result.output).prompt);
});
for(const mode of ['timeout','cancel'])await test(`AGY ${mode} terminates child and descendant`,async()=>{
  const pidFile=path.join(temp,`${mode}.pids.json`);let pids;
  try{
    const {result}=await invoke({prompt:`BENCH_MODE=hang PID_FILE=${pidFile}`,timeoutMs:mode==='timeout'?1000:10000},mode==='cancel'?pidFile:undefined);
    assert.equal(result.status,mode==='timeout'?'timed_out':'cancelled');pids=JSON.parse(await fs.readFile(pidFile,'utf8'));
    for(let i=0;i<50&&(alive(pids.parent)||alive(pids.child));i++)await sleep(20);
    assert.equal(alive(pids.parent),false);assert.equal(alive(pids.child),false);
  }finally{if(!pids)pids=JSON.parse(await fs.readFile(pidFile,'utf8').catch(()=>'null'));if(pids){kill(pids.parent);kill(pids.child);}}
});
const failed=results.filter(row=>row.status==='failed').length;
const report={schemaVersion:1,kind:'offline-adapter',backend:'antigravity-cli',fixture:'antigravity-1.5.18-acp-v1',recordedAt:new Date().toISOString(),platform:process.platform,node:process.version,passed:results.length-failed,failed,liveProviderVerified:false,nativeUiVerified:false,persistentStateIsolationVerified:false,results};
await fs.mkdir(path.join(root,'artifacts/benchmark'),{recursive:true});
await fs.writeFile(path.join(root,'artifacts/benchmark/agy-offline.json'),JSON.stringify(report,null,2)+'\n');
await fs.rm(temp,{recursive:true,force:true});
console.log(`${report.passed}/${results.length} AGY offline checks passed; provider/model attestation, persistent isolation, native UI and host installation are separate gates.`);
process.exitCode=failed?1:0;

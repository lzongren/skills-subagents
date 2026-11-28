#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const server=path.join(root,'bridge/server.mjs');
const fixture=path.join(root,'benchmark/fixtures/agy.mjs');
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const terminal=new Set(['succeeded','failed','cancelled','timed_out','interrupted']);
const results=[];let clients=[];
function alive(pid){try{process.kill(pid,0);return true;}catch{return false;}}
async function until(fn,ms=6000){const end=Date.now()+ms;while(Date.now()<end){const value=await fn();if(value)return value;await sleep(30);}throw Error('Condition did not complete within deadline');}
class Client{
  constructor(config){
    this.next=0;this.pending=new Map();this.stderr='';this.protocolError=null;this.exited=false;
    this.child=spawn(process.execPath,[server,'--config',config],{cwd:root,env:{...process.env,BRIDGE_SECRET_CANARY:'synthetic-do-not-inherit'},stdio:['pipe','pipe','pipe']});
    clients.push(this);let buffer='';this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data',chunk=>{buffer+=chunk;while(buffer.includes('\n')){const cut=buffer.indexOf('\n'),line=buffer.slice(0,cut);buffer=buffer.slice(cut+1);try{const message=JSON.parse(line);assert.equal(message.jsonrpc,'2.0');const p=this.pending.get(message.id);if(p){this.pending.delete(message.id);clearTimeout(p.timer);message.error?p.reject(Error(JSON.stringify(message.error))):p.resolve(message.result);}}catch(error){this.protocolError=error;}}});
    this.child.stderr.on('data',chunk=>{this.stderr=(this.stderr+chunk).slice(-8192);});
    this.child.stdin.on('error',()=>{});
    this.done=new Promise(resolve=>this.child.once('close',(code,signal)=>{this.exited=true;this.code=code;this.signal=signal;for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(Error(`Server exited: ${this.stderr.slice(-700)}`));}this.pending.clear();resolve();}));
  }
  rpc(method,params){return new Promise((resolve,reject)=>{if(this.exited)return reject(Error('Server already exited'));const id=++this.next;const timer=setTimeout(()=>{this.pending.delete(id);reject(Error(`RPC timeout: ${method}`));},6000);this.pending.set(id,{resolve,reject,timer});this.child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');});}
  async init(){await this.rpc('initialize',{protocolVersion:'2026-07-28',capabilities:{},clientInfo:{name:'bridge-benchmark',version:'1'}});this.child.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n');return this;}
  async call(name,args){const response=await this.rpc('tools/call',{name,arguments:args});if(response.isError)throw Error(JSON.stringify(response));const value=response.structuredContent??JSON.parse(response.content.find(item=>item.type==='text').text);if(value.error)throw Error(JSON.stringify(value.error));return value;}
  async stop(signal='SIGTERM'){if(!this.exited)this.child.kill(signal);await Promise.race([this.done,sleep(3000)]);if(!this.exited){this.child.kill('SIGKILL');await this.done;}assert.equal(this.protocolError,null,'stdout must contain JSON-RPC only');}
}
function setup(overrides={}){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bridge-bench-'));fs.chmodSync(dir,0o700);
  const state=path.join(dir,'state'),workspace=path.join(dir,'workspace');fs.mkdirSync(state,{mode:0o700});fs.mkdirSync(workspace,{mode:0o700});
  const config=path.join(dir,'config.json'),events=path.join(dir,'events.jsonl');
  const settings={schemaVersion:1,backend:'antigravity-cli',executable:fixture,workspaceRoot:workspace,stateDir:state,maxConcurrency:1,maxQueued:2,maxJobs:8,retentionMs:60000,timeoutMs:5000,maxPromptBytes:4096,maxOutputBytes:65536,...overrides};
  fs.writeFileSync(config,JSON.stringify(settings),{mode:0o600});
  const task=(key,extra='')=>({prompt:`BRIDGE_KEY=${key} BRIDGE_LEDGER=${state}/jobs.json BRIDGE_EVENTS=${events} ${extra}`,model:'gemini-3.8-flash-medium',reasoning:{level:'medium'}});
  return {dir,state,workspace,config,events,settings,task,launches:()=>fs.existsSync(events)?fs.readFileSync(events,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse):[],write(){fs.writeFileSync(config,JSON.stringify(settings));}};
}
async function submit(c,e,key,extra=''){return c.call('subagent_submit',{idempotencyKey:key,task:e.task(key,extra)});}
async function status(c,id){return c.call('subagent_status',{jobId:id});}
async function complete(c,id){return until(async()=>{const j=await status(c,id);return terminal.has(j.status)?j:false;});}
async function rejects(fn){await assert.rejects(fn);}
async function startupReject(e){assert.ok(fs.existsSync(server),'Production server missing; cannot count negative checks as passed');const lock=path.join(e.state,'server.lock'),hadLock=fs.existsSync(lock);const c=new Client(e.config);await rejects(()=>c.init());await c.stop();assert.notEqual(c.code,0);assert.ok(c.stderr.trim(),'Startup failure needs safe diagnostic');if(!hadLock)assert.ok(!fs.existsSync(lock),'Failed startup must release its own lock so later rejection tests remain independent');}
async function test(name,fn){let e;try{e=setup();assert.ok(fs.existsSync(server),'Missing bridge/server.mjs (expected before implementation)');await fn(e);results.push({name,passed:true});console.log(`PASS ${name}`);}catch(error){results.push({name,passed:false,error:error.message});console.log(`FAIL ${name}: ${error.message.slice(0,220)}`);}finally{for(const c of clients)await c.stop().catch(()=>{});clients=[];if(e)fs.rmSync(e.dir,{recursive:true,force:true});}}
await test('MCP discovery, exact model/effort/workspace, durable generation boundary',async e=>{
 const c=await new Client(e.config).init();const list=await c.rpc('tools/list',{});assert.deepEqual(list.tools.map(t=>t.name).sort(),['subagent_cancel','subagent_status','subagent_submit']);assert.equal(list.tools.find(t=>t.name==='subagent_submit').annotations?.idempotentHint,false,'Finite-retention deduplication is not indefinite MCP retry safety');
 const j=await submit(c,e,'normal');const done=await complete(c,j.jobId);assert.equal(done.status,'succeeded');assert.equal(done.result.backend,'antigravity-cli');assert.deepEqual(done.result.requested,{model:'gemini-3.8-flash-medium',reasoning:{level:'medium'}});
 const out=JSON.parse(done.result.output);assert.equal(fs.realpathSync(out.cwd),fs.realpathSync(e.workspace));assert.equal(out.configured.level,'medium');assert.equal(out.configured.model,'gemini-3.8-flash-medium');
 assert.equal(e.launches().length,1);assert.equal(e.launches()[0].durable,true);assert.equal(e.launches()[0].secretInherited,false);assert.equal(fs.statSync(path.join(e.state,'jobs.json')).mode&0o777,0o600);
 const stored=JSON.parse(fs.readFileSync(path.join(e.state,'jobs.json'),'utf8')).jobs;assert.ok(stored.every(job=>!Object.hasOwn(job,'prompt')&&!Object.hasOwn(job,'task')),'No request prompt/task persisted; bounded provider output may echo task data');
});
await test('Strict remote schema, path override rejection and bounded inputs',async e=>{
 const c=await new Client(e.config).init();const base={idempotencyKey:'invalid',task:e.task('invalid')};
 for(const args of [{...base,backend:'gemini-cli'},...['cwd','executable','profileDir','workspaceRoot'].map(key=>({...base,task:{...base.task,[key]:'/tmp'}})),{...base,task:{...base.task,reasoning:{level:'maximum'}}},{...base,task:{...base.task,prompt:'x'.repeat(4097)}},{...base,idempotencyKey:'../../outside'}])await rejects(()=>c.call('subagent_submit',args));
 await rejects(()=>status(c,'../../outside'));assert.equal(e.launches().length,0);
});
await test('Canonical idempotency and conflicting key reuse never dispatch twice',async e=>{
 const c=await new Client(e.config).init();const submissions=await Promise.all(Array.from({length:5},()=>submit(c,e,'same')));const j=submissions[0];assert.ok(submissions.every(other=>other.jobId===j.jobId),'Concurrent equal keys share one job');const journal=JSON.parse(fs.readFileSync(path.join(e.state,'jobs.json'),'utf8'));assert.equal(journal.jobs.filter(job=>job.idempotencyKey==='same').length,1,'Acknowledged shared job is already durable');await complete(c,j.jobId);
 const task=e.task('same');const repeat=await c.call('subagent_submit',{task:{reasoning:task.reasoning,model:task.model,prompt:task.prompt},idempotencyKey:'same'});assert.equal(repeat.jobId,j.jobId);
 await rejects(()=>c.call('subagent_submit',{idempotencyKey:'same',task:{...task,prompt:'changed'}}));assert.equal(e.launches().length,1);
});
await test('Concurrency, queue capacity, queued cancellation and owned process cleanup',async e=>{
 e.settings.maxQueued=1;e.write();const c=await new Client(e.config).init(),pidfile=path.join(e.dir,'pids.json');const a=await submit(c,e,'running',`BENCH_MODE=hang PID_FILE=${pidfile}`);await until(()=>fs.existsSync(pidfile));
 const b=await submit(c,e,'queued');assert.equal(b.status,'queued');await rejects(()=>submit(c,e,'overflow'));assert.equal(e.launches().length,1);
 await c.call('subagent_cancel',{jobId:b.jobId});assert.equal((await complete(c,b.jobId)).status,'cancelled');await c.call('subagent_cancel',{jobId:a.jobId});assert.equal((await complete(c,a.jobId)).status,'cancelled');
 const p=JSON.parse(fs.readFileSync(pidfile));await until(()=>!alive(p.parent)&&!alive(p.child));assert.equal(e.launches().length,1);
});
await test('Output budget failure is bounded and never retried',async e=>{
 const c=await new Client(e.config).init(),j=await submit(c,e,'flood','BENCH_MODE=flood'),done=await complete(c,j.jobId);assert.equal(done.status,'failed');assert.ok(Buffer.byteLength(done.result.output??'')<=e.settings.maxOutputBytes);assert.equal(e.launches().length,1);
});
await test('Large Unicode provider output survives IPC byte boundaries exactly',async e=>{
 e.settings.maxOutputBytes=262144;e.write();const c=await new Client(e.config).init(),j=await submit(c,e,'unicode','BENCH_MODE=unicode'),done=await complete(c,j.jobId);assert.equal(done.status,'succeeded');assert.equal(done.result.output,'漢🙂é'.repeat(20000));assert.equal(e.launches().length,1);
});
await test('Crash recovery, exclusive lock, interruption metadata and no replay',async e=>{
 const c=await new Client(e.config).init(),pidfile=path.join(e.dir,'crash-pids.json');const j=await submit(c,e,'crash','BENCH_MODE=hang PID_FILE='+pidfile);await until(()=>fs.existsSync(pidfile));const p=JSON.parse(fs.readFileSync(pidfile));
 await startupReject(e);await c.stop('SIGKILL');await until(()=>!alive(p.parent)&&!alive(p.child));await startupReject(e);
 // Test owns this crashed server and verified exit; manual recovery is intentional.
 fs.unlinkSync(path.join(e.state,'server.lock'));const restarted=await new Client(e.config).init();const recovered=await status(restarted,j.jobId);assert.equal(recovered.status,'interrupted');assert.equal(recovered.executionTermination,'unverified');
 assert.equal((await submit(restarted,e,'crash','BENCH_MODE=hang PID_FILE='+pidfile)).jobId,j.jobId);await rejects(()=>submit(restarted,e,'crash','changed'));assert.equal(e.launches().length,1);
});
await test('Durability failure prevents provider generation',async e=>{
 const c=await new Client(e.config).init();fs.renameSync(e.state,e.state+'-saved');fs.writeFileSync(e.state,'unwritable journal location');
 try{await rejects(()=>submit(c,e,'no-durability'));await sleep(200);assert.equal(e.launches().length,0);}finally{fs.unlinkSync(e.state);fs.renameSync(e.state+'-saved',e.state);}
});
await test('Retention preserves running jobs and idempotency at capacity',async e=>{
 e.settings.maxJobs=1;e.settings.retentionMs=600;e.write();const c=await new Client(e.config).init(),pidfile=path.join(e.dir,'retention-pids.json'),j=await submit(c,e,'retained',`BENCH_MODE=hang PID_FILE=${pidfile}`);await until(()=>fs.existsSync(pidfile));await sleep(750);assert.equal((await status(c,j.jobId)).status,'running');
 await c.call('subagent_cancel',{jobId:j.jobId});await complete(c,j.jobId);assert.equal((await submit(c,e,'retained',`BENCH_MODE=hang PID_FILE=${pidfile}`)).jobId,j.jobId);await rejects(()=>submit(c,e,'fresh'));await sleep(750);
 const fresh=await submit(c,e,'fresh');assert.notEqual(fresh.jobId,j.jobId);assert.equal((await complete(c,fresh.jobId)).status,'succeeded');
});
await test('Corrupt and symlink durable journals fail closed',async e=>{
 const journal=path.join(e.state,'jobs.json');fs.writeFileSync(journal,'{broken',{mode:0o600});await startupReject(e);fs.unlinkSync(journal);const target=path.join(e.dir,'target.json');fs.writeFileSync(target,'{"schemaVersion":1,"jobs":[]}',{mode:0o600});fs.symlinkSync(target,journal);await startupReject(e);assert.equal(fs.readFileSync(target,'utf8'),'{"schemaVersion":1,"jobs":[]}');assert.equal(e.launches().length,0);
});
for(const [label,mutation] of [
 ['numeric idempotency key',{idempotencyKey:123}],
 ['nonboolean cancellation flag',{cancellationRequested:'false'}],
 ['unknown termination evidence',{executionTermination:'definitely-clean'}],
])await test(`Persisted metadata rejects ${label}`,async e=>{
 const now=Date.now(),job={jobId:'12345678-1234-4234-8234-123456789abc',idempotencyKey:'stored-key',requestHash:'a'.repeat(64),status:'cancelled',createdAt:now-1000,finishedAt:now-500,expiresAt:now+60000,executionTermination:'not-started',...mutation};
 fs.writeFileSync(path.join(e.state,'jobs.json'),JSON.stringify({schemaVersion:1,jobs:[job]}),{mode:0o600});await startupReject(e);assert.equal(e.launches().length,0);
});
await test('Encoded retained-state capacity cannot exceed the private journal budget',async e=>{
 e.settings.maxJobs=100;e.settings.maxOutputBytes=262144;e.write();await startupReject(e);assert.equal(e.launches().length,0);
});
await test('Filesystem root workspace cannot bypass private-path separation',async e=>{
 e.settings.workspaceRoot=path.parse(e.workspace).root;e.write();await startupReject(e);assert.equal(e.launches().length,0);
});
await test('Private configuration/state and fixed backend/path separation',async e=>{
 fs.chmodSync(e.config,0o644);await startupReject(e);fs.chmodSync(e.config,0o600);
 const realConfig=e.config+'-real';fs.renameSync(e.config,realConfig);fs.symlinkSync(realConfig,e.config);await startupReject(e);fs.unlinkSync(e.config);fs.renameSync(realConfig,e.config);
 const originalConfig=e.config;e.config=path.join(e.workspace,'config.json');fs.copyFileSync(originalConfig,e.config);fs.chmodSync(e.config,0o600);await startupReject(e);fs.unlinkSync(e.config);e.config=originalConfig;
 fs.chmodSync(e.state,0o777);await startupReject(e);fs.chmodSync(e.state,0o700);
 e.settings.backend='gemini-cli';e.write();await startupReject(e);e.settings.backend='antigravity-cli';
 e.settings.stateDir=e.workspace;e.write();await startupReject(e);e.settings.stateDir=e.state;
 e.settings.profileDir=e.workspace;e.write();await startupReject(e);delete e.settings.profileDir;e.write();
 fs.renameSync(e.state,e.state+'-real');fs.symlinkSync(e.state+'-real',e.state);await startupReject(e);assert.equal(e.launches().length,0);
});
const report={schemaVersion:1,kind:'offline-mcp-bridge',liveProviderVerified:false,passed:results.filter(r=>r.passed).length,total:results.length,results};
fs.mkdirSync(path.join(root,'artifacts/benchmark'),{recursive:true});fs.writeFileSync(path.join(root,'artifacts/benchmark/bridge-offline.json'),JSON.stringify(report,null,2)+'\n',{mode:0o600});console.log(`${report.passed}/${report.total} passed (synthetic fixtures; no live provider claims)`);process.exitCode=report.passed===report.total?0:1;

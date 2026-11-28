#!/usr/bin/env node
// Offline tests of live-runner control flow. Never count these as live evidence.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'live-harness-control-'));
const results=[];
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const alive=pid=>{try{process.kill(pid,0);return true;}catch{return false;}};
const kill=pid=>{try{process.kill(pid,'SIGKILL');}catch{}};
try{
  await fs.mkdir(path.join(temp,'benchmark'),{recursive:true});await fs.mkdir(path.join(temp,'bin'));
  for(const name of ['live.mjs','grade.mjs','tasks.json'])await fs.copyFile(path.join(root,'benchmark',name),path.join(temp,'benchmark',name));
  await fs.copyFile(path.join(root,'benchmark/fixtures/dispatch-control.mjs'),path.join(temp,'bin/dispatch.mjs'));
  async function run(scenario,trials=3){
    const pidFile=path.join(temp,'pids.json');await fs.rm(pidFile,{force:true});
    const child=spawn(process.execPath,[path.join(temp,'benchmark/live.mjs'),'--model','gemini-2.5-flash','--budget','1024','--trials',String(trials)],{cwd:temp,env:{...process.env,BENCH_CONTROL_SCENARIO:scenario,BENCH_CONTROL_PIDFILE:pidFile},stdio:['ignore','pipe','pipe']});
    let stdout='',stderr='';child.stdout.on('data',chunk=>stdout+=chunk);child.stderr.on('data',chunk=>stderr+=chunk);
    let timeout=false;const timer=setTimeout(()=>{timeout=true;child.kill('SIGKILL');},10000);
    const done=new Promise(resolve=>child.on('close',code=>resolve(code)));
    let pids;
    if(scenario==='hang'){
      for(let i=0;i<100;i++){if(await fs.stat(pidFile).catch(()=>null))break;await sleep(20);}
      pids=JSON.parse(await fs.readFile(pidFile,'utf8'));child.kill('SIGINT');
    }
    const code=await done;clearTimeout(timer);
    try{
      assert.equal(timeout,false,`Control runner hung: ${stderr}`);
      const report=JSON.parse(await fs.readFile(path.join(temp,'artifacts/benchmark/live-last.json'),'utf8'));
      if(pids){
        for(let i=0;i<50&&(alive(pids.parent)||alive(pids.child));i++)await sleep(20);
        assert.equal(alive(pids.parent),false,'dispatcher leaked after cancellation');assert.equal(alive(pids.child),false,'owned process-group descendant leaked after cancellation');
      }
      return {code,report,stdout};
    }finally{if(pids){kill(pids.parent);kill(pids.child);}}
  }
  for(const [name,check] of [
    ['first dispatch infrastructure failure stops matrix and is not false auth blockage',async()=>{const {report,code}=await run('infrastructure');assert.equal(report.status,'failed');assert.equal(report.executed,1);assert.equal(report.blocked,0);assert.equal(code,1);} ],
    ['answer-grade failures continue all trials',async()=>{const {report}=await run('wrong-answer');assert.equal(report.status,'failed');assert.equal(report.executed,report.totalExpected);assert.equal(report.passed,0);} ],
    ['one complete trial remains smoke-only',async()=>{const {report,code}=await run('success',1);assert.equal(report.status,'smoke-only');assert.equal(report.passed,report.totalExpected);assert.equal(code,0);} ],
    ['SIGINT saves partial evidence and terminates the owned process group',async()=>{const {report,code}=await run('hang');assert.equal(report.status,'cancelled');assert.equal(report.executed,1);assert.equal(report.forcedTermination,true);assert.equal(report.descendantCleanup,'unverified');assert.equal(code,130);} ],
  ]){
    try{await check();results.push({name,status:'passed'});console.log(`PASS ${name}`);}catch(error){results.push({name,status:'failed',error:error.message});console.error(`FAIL ${name}: ${error.message}`);}
  }
}finally{await fs.rm(temp,{recursive:true,force:true});}
await fs.mkdir(path.join(root,'artifacts/benchmark'),{recursive:true});
await fs.writeFile(path.join(root,'artifacts/benchmark/live-harness-control.json'),JSON.stringify({kind:'offline-harness-control',liveProviderVerified:false,results},null,2)+'\n');
process.exitCode=results.some(row=>row.status==='failed')?1:0;

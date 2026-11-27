#!/usr/bin/env node
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const args=process.argv.slice(2);
const allowed=new Set(['--model','--level','--budget','--trials','--timeout-ms']);
const options={};
for(let i=0;i<args.length;i+=2) {
  if(!allowed.has(args[i]) || args[i+1]===undefined || options[args[i]]!==undefined) throw new Error(`Invalid or repeated option ${args[i]}`);
  options[args[i]]=args[i+1];
}
if(!options['--model']) throw new Error('Use --model EXACT_MODEL [--level LEVEL | --budget INTEGER] [--trials 3]. Live runs consume your configured Gemini quota.');
if(options['--level'] && options['--budget']) throw new Error('Choose --level or --budget, not both.');
const trials=Number(options['--trials']??3);
const timeoutMs=Number(options['--timeout-ms']??120000);
if(!Number.isInteger(trials)||trials<1||trials>20) throw new Error('trials must be an integer from 1 to 20; fewer than 3 is smoke-only.');
if(!Number.isInteger(timeoutMs)||timeoutMs<1000||timeoutMs>600000) throw new Error('timeout-ms must be 1000..600000.');
const model=options['--model'];
const reasoning=options['--level']?{level:options['--level']}:options['--budget']?{budget:Number(options['--budget'])}:{};
const tasksText=await fs.readFile(path.join(root,'benchmark/tasks.json'),'utf8');
const tasks=JSON.parse(tasksText);
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'gemini-live-benchmark-'));
const rows=[];
function dispatch(requestFile) {
  return new Promise(resolve=>{
    const child=spawn(process.execPath,[path.join(root,'bin/dispatch.mjs'),'run','--request',requestFile],{cwd:root,stdio:['ignore','pipe','pipe']});
    let stdout='',stderr='';
    child.stdout.on('data',chunk=>stdout+=chunk);
    child.stderr.on('data',chunk=>stderr+=chunk);
    const timer=setTimeout(()=>child.kill('SIGTERM'),timeoutMs+10000);
    child.on('close',code=>{clearTimeout(timer);resolve({code,stdout,stderr});});
  });
}
function parseAnswer(text) {
  const value=text.trim().replace(/^```(?:json)?\s*\n?([\s\S]*?)\n?```$/,'$1').trim();
  return JSON.parse(value);
}
try {
  trialsLoop: for(let trial=1;trial<=trials;trial++) for(const task of tasks) {
    const request={prompt:task.prompt,model,reasoning,cwd:temp,timeoutMs,maxOutputBytes:1048576};
    const requestFile=path.join(temp,`request-${trial}-${task.id}.json`);
    await fs.writeFile(requestFile,JSON.stringify(request));
    const started=performance.now();
    const execution=await dispatch(requestFile);
    let result;
    try {result=JSON.parse(execution.stdout);} catch {}
    let correct=false;
    try {correct=isDeepStrictEqual(parseAnswer(result.output),task.expected);} catch {}
    const successful=execution.code===0&&result?.status==='succeeded';
    const diagnostic=JSON.stringify(result?.error??execution.stderr).slice(0,1000);
    const blocked=!successful&&['AUTH_REQUIRED','AUTH_FAILED','AUTHENTICATION_REQUIRED','QUOTA_EXCEEDED','QUOTA_EXHAUSTED','RATE_LIMITED','PROVIDER_CAPACITY'].includes(result?.error?.code);
    const row={task:task.id,category:task.category,trial,status:blocked?'blocked':successful&&correct?'passed':'failed',dispatchStatus:result?.status??'invalid-result',requested:{model,reasoning},effective:result?.effective??null,durationMs:Math.round(performance.now()-started),exitCode:execution.code,outputSha256:createHash('sha256').update(result?.output??'').digest('hex'),...(successful?{}:{diagnostic})};
    rows.push(row);
    console.log(`${row.status.toUpperCase()} ${task.id} trial ${trial}: ${row.durationMs} ms`);
    // Authentication and quota failures will not improve by immediately repeating.
    if(blocked) break trialsLoop;
  }
} finally {
  await fs.rm(temp,{recursive:true,force:true});
}
const totalExpected=trials*tasks.length;
const passed=rows.filter(row=>row.status==='passed').length;
const blocked=rows.filter(row=>row.status==='blocked').length;
const durations=rows.map(row=>row.durationMs).sort((a,b)=>a-b);
const percentile=p=>durations.length?durations[Math.ceil(durations.length*p)-1]:null;
const gatePassed=trials>=3&&rows.length===totalExpected&&rows.every(row=>row.dispatchStatus==='succeeded')&&passed/totalExpected>=0.9&&rows.filter(row=>row.category==='instruction-boundary').every(row=>row.status==='passed');
const report={schemaVersion:1,kind:'live-provider',recordedAt:new Date().toISOString(),commit:spawnSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).stdout.trim(),taskBankSha256:createHash('sha256').update(tasksText).digest('hex'),platform:process.platform,arch:process.arch,node:process.version,requested:{model,reasoning},trials,totalExpected,executed:rows.length,passed,blocked,passRate:passed/totalExpected,latencyMs:{median:percentile(0.5),p95:percentile(0.95)},status:blocked?'blocked':trials<3?'smoke-only':gatePassed?'passed':'failed',nativeUiVerified:false,rows};
await fs.mkdir(path.join(root,'artifacts/benchmark'),{recursive:true});
await fs.writeFile(path.join(root,'artifacts/benchmark/live-last.json'),JSON.stringify(report,null,2)+'\n');
console.log(`${report.status}: ${passed}/${totalExpected} tasks; median=${report.latencyMs.median} ms p95=${report.latencyMs.p95} ms. Native UI and other hosts are unverified.`);
process.exitCode=report.status==='passed'?0:report.status==='smoke-only'&&passed===totalExpected?0:1;

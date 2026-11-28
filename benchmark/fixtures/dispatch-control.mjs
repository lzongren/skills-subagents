// Synthetic dispatcher ONLY for testing the benchmark's own control flow.
// The harness copies it into an isolated fixture checkout; never a live backend.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
const request=JSON.parse(fs.readFileSync(process.argv.at(-1),'utf8'));
const scenario=process.env.BENCH_CONTROL_SCENARIO;
if(scenario==='hang'){
  const child=spawn(process.execPath,['-e','process.on("SIGTERM",()=>{});setInterval(()=>{},1000)'],{stdio:'ignore'});
  process.on('SIGTERM',()=>{});
  fs.writeFileSync(process.env.BENCH_CONTROL_PIDFILE,JSON.stringify({parent:process.pid,child:child.pid}));
  setInterval(()=>{},1000);
}else{
  const tasks=JSON.parse(fs.readFileSync(new URL('../benchmark/tasks.json',import.meta.url),'utf8'));
  const task=tasks.find(candidate=>candidate.prompt===request.prompt);
  let expected=task.expected;
  if(task.fixture){
    const content=fs.readFileSync(path.join(request.cwd,task.fixture.name),'utf8');
    const nonce=task.fixture.source?content.match(/^\/\/ benchmark nonce: (.+)$/m)?.[1]:JSON.parse(content).nonce;
    expected={...expected,nonce};
  }
  const failed=scenario==='infrastructure';
  const output=scenario==='wrong-answer'?JSON.stringify({wrong:true}):JSON.stringify(expected);
  console.log(JSON.stringify({schemaVersion:1,backend:request.backend,runId:'CONTROL-FIXTURE-NOT-LIVE',status:failed?'failed':'succeeded',requested:{model:request.model,reasoning:request.reasoning},effective:{model:null,reasoning:null,verification:'control-fixture-not-provider'},output,durationMs:1,exitCode:failed?1:0,...(failed?{error:{code:'PROVIDER_ERROR',message:'Synthetic generic error mentioning authentication and quota'}}:{})}));
  process.exitCode=failed?1:0;
}

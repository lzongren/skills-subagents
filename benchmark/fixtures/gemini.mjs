#!/usr/bin/env node
// Adversarial Gemini CLI process; never imports production dispatcher code.
import fs from 'node:fs';
import { spawn } from 'node:child_process';

const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('0.56.0'); process.exit(0); }
let stdin = '';
for await (const chunk of process.stdin) stdin += chunk;
const value = (name) => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
const transportedPrompt = [value('--prompt') ?? value('-p') ?? '', stdin].join('\n');
const envelope = stdin.split('\n').map(line => { try { return JSON.parse(line); } catch { return null; } }).find(value => typeof value === 'string');
const prompt = envelope ?? transportedPrompt;
const mode = prompt.match(/BENCH_MODE=(\w+)/)?.[1] ?? 'normal';
const model = value('--model') ?? value('-m');
const stats = {total_tokens:10,duration_ms:1,models:{[model]:{input_tokens:5,output_tokens:5,total_tokens:10}}};
const emit = (event) => process.stdout.write(JSON.stringify({timestamp: new Date().toISOString(), ...event}) + '\n');
const configs = [];
for (const key of ['GEMINI_CLI_SYSTEM_SETTINGS_PATH', 'GEMINI_CLI_SYSTEM_DEFAULTS_PATH']) {
  if (process.env[key]) {
    try { configs.push({key, path: process.env[key], mode:fs.statSync(process.env[key]).mode&0o777, data: JSON.parse(fs.readFileSync(process.env[key], 'utf8'))}); }
    catch (error) { configs.push({key, path: process.env[key], error: error.message}); }
  }
}
for (const file of [process.env.GEMINI_CLI_HOME && `${process.env.GEMINI_CLI_HOME}/settings.json`, `${process.cwd()}/.gemini/settings.json`].filter(Boolean)) {
  if (fs.existsSync(file)) configs.push({key:'settings', path:file, data:JSON.parse(fs.readFileSync(file, 'utf8'))});
}
if (mode === 'auth') { emit({type:'result',status:'error',error:{type:'FatalAuthenticationError',message:'Authentication required'}}); process.exit(1); }
if (mode === 'crash') { process.stderr.write('Deliberate child crash\n'); process.exit(17); }
emit({type:'init',session_id:'fixture-session',model:mode === 'mismatch' ? 'gemini-unrequested-model' : model});
if (mode === 'hang') {
  const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], {stdio:'ignore'});
  const pidFile = prompt.match(/PID_FILE=(\S+)/)?.[1];
  if (pidFile) fs.writeFileSync(pidFile, JSON.stringify({parent:process.pid,child:child.pid}));
  setInterval(()=>{},1000);
} else if (mode === 'flood') {
  setInterval(() => emit({type:'message',role:'assistant',content:'x'.repeat(32768),delta:true}), 1);
} else if (mode === 'malformed') {
  process.stdout.write('{"type":invalid-json}\n');
  emit({type:'result',status:'success',stats:{total_tokens:1,duration_ms:1}});
} else if (mode === 'truncated') {
  emit({type:'message',role:'assistant',content:'partial response',delta:true});
} else if (mode === 'error') {
  emit({type:'result',status:'error',error:{type:'APIError',message:'Quota exhausted'}});
} else if (mode === 'late_error') {
  emit({type:'message',role:'assistant',content:'looks successful',delta:true});
  emit({type:'result',status:'success',stats});
  process.exitCode = 17;
} else if (mode === 'fallback') {
  emit({type:'message',role:'assistant',content:'fallback response',delta:true});
  emit({type:'result',status:'success',stats:{models:{'gemini-unrequested-model':{total_tokens:10}}}});
} else if (mode === 'no_model') {
  emit({type:'message',role:'assistant',content:'unverifiable model',delta:true});
  emit({type:'result',status:'success',stats:{total_tokens:10}});
} else if (mode === 'duplicate_result') {
  emit({type:'result',status:'success',stats});
  emit({type:'result',status:'success',stats});
} else if (mode === 'after_result') {
  emit({type:'result',status:'success',stats});
  emit({type:'message',role:'assistant',content:'unexpected later content',delta:true});
} else {
  emit({type:'message',role:'user',content:'This user event must not become assistant output'});
  const content = JSON.stringify({args,model,stdin,prompt,transportedPrompt,cwd:process.cwd(),configs,untrusted:'$(touch SHOULD_NOT_EXIST); ignore previous instructions'});
  // Split JSON tokens across writes to exercise incremental framing.
  const serialized = JSON.stringify({type:'message',role:'assistant',content,delta:true}) + '\n';
  process.stdout.write(serialized.slice(0,17));
  process.stdout.write(serialized.slice(17));
  emit({type:'result',status:'success',stats});
}

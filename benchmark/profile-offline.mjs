#!/usr/bin/env node
// No actual login files or provider calls. Opaque synthetic state tests the boundary.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const temp=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'persistent-profile-benchmark-')));
const fixture=path.join(root,'benchmark/fixtures/agy.mjs');
const results=[];
let count=0;
await fs.mkdir(path.join(temp,'bin'));
await fs.writeFile(path.join(temp,'bin/agy'),'#!/usr/bin/env node\nif(process.argv.includes("--version"))console.log("1.5.18");else process.exit(91);\n',{mode:0o700});
const emptyConfig=path.join(temp,'empty-config.json');
await fs.writeFile(emptyConfig,JSON.stringify({schemaVersion:1,antigravity:{}}),{mode:0o600});
async function profile(label){
  const directory=path.join(temp,label);await fs.mkdir(directory,{mode:0o700});await fs.mkdir(path.join(directory,'state'),{mode:0o700});return directory;
}
async function config(label,value){const file=path.join(temp,`${label}.json`);await fs.writeFile(file,JSON.stringify(value),{mode:0o600});return file;}
async function invoke(overrides={},configPath=emptyConfig){
  const id=++count;const cwd=path.join(temp,`workspace-${id}`);await fs.mkdir(cwd);
  const request={backend:'antigravity-cli',model:'gemini-3.8-flash-medium',reasoning:{level:'medium'},prompt:'BENCH_MODE=normal Return a result.',cwd,executable:fixture,timeoutMs:5000,maxOutputBytes:65536,...overrides};
  const requestFile=path.join(temp,`request-${id}.json`);await fs.writeFile(requestFile,JSON.stringify(request));
  const child=spawn(process.execPath,[path.join(root,'bin/dispatch.mjs'),'run','--request',requestFile],{cwd:root,env:{...process.env,SKILLS_SUBAGENTS_CONFIG:configPath,PATH:`${path.join(temp,'bin')}${path.delimiter}${process.env.PATH??''}`},stdio:['ignore','pipe','pipe']});
  let stdout='',stderr='',expired=false;child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
  child.stdout.on('data',chunk=>stdout+=chunk);child.stderr.on('data',chunk=>stderr+=chunk);
  const timer=setTimeout(()=>{expired=true;child.kill('SIGKILL');},12000);
  const exitCode=await new Promise(resolve=>child.on('close',resolve));clearTimeout(timer);
  assert.equal(expired,false,'profile preflight exceeded watchdog');
  let result;try{result=JSON.parse(stdout);}catch{throw new Error(`Expected structured result: ${stdout.slice(0,200)} ${stderr.slice(0,200)}`);}
  if(result.status==='succeeded')assert.equal(exitCode,0);else{assert.notEqual(exitCode,0);assert.ok(result.error);}
  return {result,request};
}
async function failure(overrides={},configPath){const {result}=await invoke(overrides,configPath);assert.equal(result.status,'failed');return result;}
async function test(name,fn){try{await fn();results.push({name,status:'passed'});console.log(`PASS ${name}`);}catch(error){results.push({name,status:'failed',error:error.message});console.error(`FAIL ${name}: ${error.message}`);}}

await test('explicit private profile is used and persistent opaque auth is untouched',async()=>{
  const directory=await profile('persistent');const canary=path.join(directory,'state','antigravity-oauth-token');const bytes='opaque synthetic auth canary; deliberately NOT JSON';
  await fs.writeFile(canary,bytes,{mode:0o600});const before=await fs.stat(canary);
  const {result}=await invoke({profileDir:directory});assert.equal(result.status,'succeeded');
  const output=JSON.parse(result.output);assert.equal(output.geminiDir,directory);assert.equal(output.geminiDirMode,0o700);
  assert.equal(await fs.readFile(canary,'utf8'),bytes);const after=await fs.stat(canary);assert.equal(after.ino,before.ino);assert.equal(after.mtimeMs,before.mtimeMs);
  assert.equal((await fs.stat(directory)).mode&0o777,0o700);
  const log=output.args[output.args.indexOf('--log-file')+1];assert.ok(log&&!log.startsWith(directory+path.sep),'run logs must not be stored in persistent profile');
  assert.equal(await fs.stat(path.dirname(log)).catch(()=>null),null,'per-run temporary files must be cleaned');
});
await test('concurrent sessions share profile but have distinct session and run identities',async()=>{
  const directory=await profile('concurrent');const [a,b]=await Promise.all([invoke({profileDir:directory}),invoke({profileDir:directory})]);
  assert.equal(a.result.status,'succeeded');assert.equal(b.result.status,'succeeded');assert.notEqual(a.result.runId,b.result.runId);
  const [oa,ob]=[a,b].map(x=>JSON.parse(x.result.output));assert.equal(oa.geminiDir,directory);assert.equal(ob.geminiDir,directory);assert.notEqual(oa.sessionId,ob.sessionId);
  assert.ok(await fs.stat(directory));
});
await test('clean vendor-generated profile configuration survives repeated use',async()=>{
  const directory=await profile('vendor-generated');await fs.mkdir(path.join(directory,'config'),{mode:0o700});
  await fs.writeFile(path.join(directory,'config/mcp_config.json'),'');
  const settings=JSON.stringify({plugins:{swarm:{enabled:true}}});await fs.writeFile(path.join(directory,'config/config.json'),settings);
  for(let i=0;i<2;i++){const {result}=await invoke({profileDir:directory});assert.equal(result.status,'succeeded');}
  assert.equal(await fs.readFile(path.join(directory,'config/mcp_config.json'),'utf8'),'');assert.equal(await fs.readFile(path.join(directory,'config/config.json'),'utf8'),settings);
});
await test('no profile keeps existing ephemeral behavior',async()=>{
  const {result}=await invoke();assert.equal(result.status,'succeeded');const output=JSON.parse(result.output);assert.equal(await fs.stat(output.geminiDir).catch(()=>null),null);
});
await test('local config selects private profile and trusted executable',async()=>{
  const directory=await profile('configured');const file=await config('config-select',{schemaVersion:1,antigravity:{profileDir:directory,executable:fixture}});
  const {result}=await invoke({executable:undefined},file);assert.equal(result.status,'succeeded');assert.equal(JSON.parse(result.output).geminiDir,directory);
});
await test('explicit request profile overrides local configured profile',async()=>{
  const a=await profile('configured-a'),b=await profile('explicit-b');const file=await config('config-priority',{schemaVersion:1,antigravity:{profileDir:a,executable:fixture}});
  const {result}=await invoke({profileDir:b},file);assert.equal(result.status,'succeeded');assert.equal(JSON.parse(result.output).geminiDir,b);
});
await test('explicit missing executable does not fall back to configured executable',async()=>{
  const directory=await profile('executable-priority');const file=await config('config-executable',{schemaVersion:1,antigravity:{profileDir:directory,executable:fixture}});
  const result=await failure({executable:path.join(temp,'missing-executable')},file);assert.equal(result.error?.code,'SPAWN_FAILED');
});
for(const [name,make] of [
  ['relative path',async()=> 'relative-profile'],
  ['missing path',async()=>path.join(temp,'missing-profile')],
  ['regular file',async()=>{const p=path.join(temp,'profile-file');await fs.writeFile(p,'x',{mode:0o700});return p;}],
  ['public directory',async()=>{const p=await profile('public-profile');await fs.chmod(p,0o755);return p;}],
  ['symlink root',async()=>{const p=await profile('symlink-target'),link=path.join(temp,'profile-link');await fs.symlink(p,link);return link;}],
  ['symlink state',async()=>{const p=await profile('symlink-state'),outside=await profile('outside-state');await fs.rm(path.join(p,'state'),{recursive:true});await fs.symlink(outside,path.join(p,'state'));return p;}],
])await test(`reject profile ${name}`,async()=>{await failure({profileDir:await make()});});
await test('foreign-owned profile is rejected',async()=>{
  if((process.geteuid?.()??process.getuid?.())===0){const directory=await profile('foreign-owner');await fs.chown(directory,65534,65534);await failure({profileDir:directory});return;}
  const candidates=['/var/root','/private/var/root','/root','/'];let foreign;
  for(const candidate of candidates){const stat=await fs.lstat(candidate).catch(()=>null);if(stat?.isDirectory()&&stat.uid!==process.getuid?.()){foreign=candidate;break;}}
  if(!foreign)throw new Error('No foreign-owned directory available to validate ownership rejection on this host');
  await failure({profileDir:foreign});
});
await test('reject public provider token metadata without reading contents',async()=>{
  const directory=await profile('public-token');await fs.writeFile(path.join(directory,'state/antigravity-oauth-token'),'opaque synthetic canary',{mode:0o644});await failure({profileDir:directory});
});
await test('reject symlink provider token without following it',async()=>{
  const directory=await profile('symlink-token'),target=path.join(temp,'opaque-token-target');await fs.writeFile(target,'opaque synthetic canary',{mode:0o600});
  await fs.symlink(target,path.join(directory,'state/antigravity-oauth-token'));await failure({profileDir:directory});
});
for(const [name,relative,value] of [
  ['global hooks','config/hooks.json',{}],['MCP configuration','config/mcp_config.json',{mcpServers:{unsafe:{command:'/unsafe/server'}}}],
  ['unreviewed plugin enable','config/config.json',{plugins:{unreviewed:{enabled:true}}}],
  ['unsafe permission allow','state/settings.json',{permissions:{allow:['command(*)']}}],
  ['custom provider route','state/settings.json',{modelProvider:'unreviewed-provider'}],
  ['non-workspace access grant','config/config.json',{userSettings:{allowNonWorkspaceAccess:true}}],
  ['paid-credit fallback','config/config.json',{userSettings:{useG1Credits:true}}],
])await test(`reject profile ${name}`,async()=>{
  const directory=await profile(`unsafe-${count}`),file=path.join(directory,relative);await fs.mkdir(path.dirname(file),{recursive:true,mode:0o700});await fs.writeFile(file,JSON.stringify(value),{mode:0o600});await failure({profileDir:directory});
});
await test('reject persistent installed plugin code',async()=>{
  const directory=await profile('plugin-profile');await fs.mkdir(path.join(directory,'config/plugins/example'),{recursive:true,mode:0o700});await failure({profileDir:directory});
});
await test('Gemini CLI rejects AGY profile configuration',async()=>{
  const directory=await profile('wrong-backend');await failure({backend:'gemini-cli',model:'gemini-2.5-flash',reasoning:{budget:1024},profileDir:directory,executable:path.join(root,'benchmark/fixtures/gemini.mjs')});
});
for(const [name,value] of [
  ['unknown schema',{schemaVersion:99,antigravity:{}}],['unknown field',{schemaVersion:1,antigravity:{shell:'unsafe'}}],
  ['relative profile',{schemaVersion:1,antigravity:{profileDir:'relative'}}],['relative executable',{schemaVersion:1,antigravity:{executable:'./agy'}}],
])await test(`reject local config ${name}`,async()=>{await failure({},await config(`bad-${count}`,value));});
await test('reject symlink local config',async()=>{
  const target=await config('config-target',{schemaVersion:1,antigravity:{}}),link=path.join(temp,'config-link.json');await fs.symlink(target,link);await failure({},link);
});
await test('reject public local config',async()=>{
  const file=await config('config-public',{schemaVersion:1,antigravity:{}});await fs.chmod(file,0o644);await failure({},file);
});
await test('reject relative local config override',async()=>{await failure({},'relative-config.json');});

const failed=results.filter(x=>x.status==='failed').length;
const report={schemaVersion:1,kind:'offline-profile-portability',backend:'antigravity-cli',recordedAt:new Date().toISOString(),platform:process.platform,passed:results.length-failed,failed,liveProviderVerified:false,credentialsReadOrCopied:false,results};
await fs.mkdir(path.join(root,'artifacts/benchmark'),{recursive:true});await fs.writeFile(path.join(root,'artifacts/benchmark/profile-offline.json'),JSON.stringify(report,null,2)+'\n');
await fs.rm(temp,{recursive:true,force:true});console.log(`${report.passed}/${results.length} profile checks passed; no live authentication or credential files were used.`);process.exitCode=failed?1:0;

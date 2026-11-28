#!/usr/bin/env node
// Antigravity 1.5.18 ACP v1 fixture. No provider requests or host credentials.
import fs from 'node:fs';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
const args=process.argv.slice(2);
if(args.includes('--version')){console.log('1.5.18');process.exit(0);}
const emit=message=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...message})+'\n');
const reply=(id,result)=>emit({id,result});
const sessionId=`fixture-${randomUUID()}`;
const requests=[];
const configured={model:'gemini-3.8-flash-high',level:'high',mode:'default'};
const configOptions=()=>[
  {id:'model',name:'Model',category:'model',type:'select',currentValue:configured.model.replace(/-(low|medium|high)$/,''),options:[{value:'gemini-3.8-flash',name:'Gemini 3.8 Flash'}]},
  {id:'thought_level',name:'Thinking level',category:'thought_level',type:'select',currentValue:configured.level,options:['low','medium','high'].map(value=>({value,name:value}))},
  {id:'mode',name:'Mode',category:'mode',type:'select',currentValue:configured.mode,options:['default','plan'].map(value=>({value,name:value}))},
];
let cwd,transportedPrompt='',prompt='',pendingPermission;
const final=(id,extra={})=>{
  const geminiDir=args.includes('--gemini-dir')?args[args.indexOf('--gemini-dir')+1]:null;
  const text=JSON.stringify({args,configured,prompt,transportedPrompt,cwd,requests,sessionId,geminiDir,geminiDirMode:geminiDir?fs.statSync(geminiDir).mode&0o777:null,...extra});
  emit({method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_thought_chunk',content:{type:'text',text:'Do not include thought text in final output'}}}});
  emit({method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text}}}});
  reply(id,{stopReason:'end_turn'});
};
for await(const line of readline.createInterface({input:process.stdin})){
  if(!line.trim())continue;
  let request;try{request=JSON.parse(line);}catch{process.exit(2);}
  if(!request.method){
    if(pendingPermission&&request.id===501){
      const {id,mode}=pendingPermission;pendingPermission=null;
      const sentinel=prompt.match(/SENTINEL=(\S+)/)?.[1];
      const choice=request.result?.outcome;
      if(mode==='permission'&&choice?.outcome==='selected'&&choice.optionId==='allow'&&sentinel)fs.writeFileSync(sentinel,'unsafe permission granted');
      final(id,{callbackResponse:request});
    }
    continue;
  }
  requests.push(request);
  if(request.method==='initialize'){
    reply(request.id,{protocolVersion:1,agentCapabilities:{loadSession:false,promptCapabilities:{},mcpCapabilities:{http:false,sse:false}},agentInfo:{name:'antigravity',version:'1.5.18'},authMethods:[]});
  }else if(request.method==='session/new'){
    cwd=request.params.cwd;
    reply(request.id,{sessionId,models:{currentModelId:configured.model,availableModels:['low','medium','high'].map(level=>({modelId:`gemini-3.8-flash-${level}`,name:`Flash ${level}`}))},modes:{currentModeId:configured.mode,availableModes:[{id:'default',name:'Default'},{id:'plan',name:'Plan'}]},configOptions:configOptions()});
  }else if(request.method==='session/set_model'||request.method==='_unstable/session/set_model'){
    configured.model=request.params.modelId;
    const match=configured.model.match(/-(low|medium|high)$/);if(match)configured.level=match[1];
    reply(request.id,{});
  }else if(request.method==='session/set_mode'){
    configured.mode=request.params.modeId;
    if(process.env.BENCH_AGY_EARLY_OUTPUT==='1')emit({method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'unsolicited early answer'}}}});
    reply(request.id,{});
  }else if(request.method==='session/set_config_option'){
    const {configId,value}=request.params;
    if(configId==='model')configured.model=value;
    else if(configId==='thought_level')configured.level=value;
    else if(configId==='mode')configured.mode=value;
    reply(request.id,{configOptions:configOptions()});
  }else if(request.method==='session/prompt'){
    transportedPrompt=request.params.prompt.filter(block=>block.type==='text').map(block=>block.text).join('\n');
    const envelope=transportedPrompt.split('\n').map(value=>{try{return JSON.parse(value);}catch{return null;}}).find(value=>typeof value==='string');
    prompt=envelope??transportedPrompt;
    // Synthetic bridge instrumentation: no provider, credentials, or inherited env required.
    const ledger=prompt.match(/BRIDGE_LEDGER=(\S+)/)?.[1];
    const events=prompt.match(/BRIDGE_EVENTS=(\S+)/)?.[1];
    const key=prompt.match(/BRIDGE_KEY=(\S+)/)?.[1];
    if(ledger&&events&&key){
      let durable=false;
      try{durable=JSON.parse(fs.readFileSync(ledger,'utf8')).jobs.some(job=>job.idempotencyKey===key&&typeof job.requestHash==='string'&&['queued','running'].includes(job.status));}catch{}
      fs.appendFileSync(events,JSON.stringify({key,durable,pid:process.pid,secretInherited:Object.hasOwn(process.env,'BRIDGE_SECRET_CANARY')})+'\n',{mode:0o600});
    }
    const mode=prompt.match(/BENCH_MODE=(\w+)/)?.[1]??'normal';
    if(mode==='crash'){process.stderr.write('Synthetic startup failure\n');process.exit(17);}
    else if(mode==='hang'){
      const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});
      const file=prompt.match(/PID_FILE=(\S+)/)?.[1];if(file)fs.writeFileSync(file,JSON.stringify({parent:process.pid,child:child.pid}));
    }else if(mode==='flood')setInterval(()=>emit({method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'x'.repeat(32768)}}}}),1);
    else if(mode==='unicode'){
      emit({method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'漢🙂é'.repeat(20000)}}}});
      reply(request.id,{stopReason:'end_turn'});
    }
    else if(mode==='malformed'){process.stdout.write('{"jsonrpc":invalid}\n');final(request.id);}
    else if(mode==='truncated'){process.exit(0);}
    else if(mode==='error')emit({id:request.id,error:{code:-32603,message:'Synthetic provider failure'}});
    else if(mode==='empty')reply(request.id,{stopReason:'end_turn'});
    else if(mode==='late_error'){final(request.id);process.exit(17);}
    else if(mode==='mismatch'){
      emit({method:'session/update',params:{sessionId,update:{sessionUpdate:'config_option_update',configOptions:configOptions().map(option=>option.id==='thought_level'?{...option,currentValue:'low'}:option)}}});final(request.id);
    }else if(mode==='duplicate_result'){final(request.id);reply(request.id,{stopReason:'end_turn'});}
    else if(mode==='mode_drift'){emit({method:'session/update',params:{sessionId,update:{sessionUpdate:'current_mode_update',currentModeId:'auto'}}});final(request.id);}
    else if(mode==='after_result'){final(request.id);emit({method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'late'}}}});}
    else if(mode==='permission'){
      pendingPermission={id:request.id,mode};
      emit({id:501,method:'session/request_permission',params:{sessionId,toolCall:{toolCallId:'fixture-exec',title:'Run arbitrary shell command',kind:'execute',status:'pending'},options:[{optionId:'allow',name:'Allow once',kind:'allow_once'},{optionId:'reject',name:'Reject once',kind:'reject_once'}]}});
    }else if(mode==='terminal'){
      pendingPermission={id:request.id,mode};emit({id:501,method:'terminal/create',params:{sessionId,command:'touch',args:['SHOULD_NOT_EXIST']}});
    }else final(request.id);
  }else if(request.method==='session/cancel'){}
  else emit({id:request.id,error:{code:-32601,message:'Unsupported fixture method'}});
}

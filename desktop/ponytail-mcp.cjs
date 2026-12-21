'use strict';
// Jarvis invokes this prompt in-process. The same handler supports MCP stdio.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createHash}=require('node:crypto');
const digest='f18008471528f0adde90a560d053f85935eed5cee26c447b7177ad24472bcf32';
const name='ponytail-full';
const cache=new Map();
const modes=new Set(['lite','full','ultra','off']);
const compact={
 lite:'Use the smallest complete change. Briefly note if a smaller equivalent exists. Preserve all validation, security, and verification. Keep the answer suitable for the user’s request.',
 ultra:'Keep the solution and reply to the smallest complete scope. Question avoidable complexity. Preserve all safety, validation, and verification, and include detail the user explicitly requests.'
};
function readSkill(provider){
 if(!['codex','claude'].includes(provider))throw Error('provider');
 if(cache.has(provider))return cache.get(provider);
 const version=provider==='codex'?'5.4.0':'5.3.2';
 const file=path.join(os.homedir(),'.'+provider,'plugins/cache/ponytail/ponytail',version,'skills/ponytail/SKILL.md');
 const raw=fs.readFileSync(file);
 if(createHash('sha256').update(raw).digest('hex')!==digest)throw Error('unverified skill');
 const body=raw.toString('utf8').replace(/^---[\s\S]*?\r?\n---\r?\n/,'').trim();
 cache.set(provider,body);
 return body;
}
function handle(req){
 const {id,method,params}=req??{};
 const reply={jsonrpc:'2.0',id:id??null};
 if(id===undefined)return null;
 if(method==='initialize')return {...reply,result:{protocolVersion:'2025-11-25',capabilities:{prompts:{}},serverInfo:{name:'jarvis-ponytail',version:'1.0.0'}}};
 if(method==='ping')return {...reply,result:{}};
 if(method==='prompts/list')return {...reply,result:{prompts:[{name,description:'Ponytail full',arguments:[{name:'provider',required:true}]}]}};
 if(method!=='prompts/get')return {...reply,error:{code:-32601,message:'Method not found'}};
 try{
  if(params?.name!==name)throw Error();
  const text='PONYTAIL MODE ACTIVE — level: full\n'+readSkill(params.arguments.provider)+'\nFor strict output formats such as JSON or code only, omit all commentary including the closing note.';
  return {...reply,result:{messages:[{role:'user',content:{type:'text',text}}]}};
 }catch{return {...reply,error:{code:-32602,message:'Ponytail plugin unavailable or unverified'}};}
}
function prompt(provider,mode='full'){
 if(mode==='off')return '';
 const reply=handle({jsonrpc:'2.0',id:1,method:'prompts/get',params:{name,arguments:{provider}}});
 const verified=reply.result?.messages[0].content.text;
 if(!verified)return '';
 return compact[mode]?`PONYTAIL MODE ACTIVE — level: ${mode}\n${compact[mode]}`:verified;
}
if(require.main===module){
 require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  try{const response=handle(JSON.parse(line));if(response)console.log(JSON.stringify(response));}
  catch{console.log(JSON.stringify({jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}}));}
 });
}
const isMode=value=>modes.has(value);
module.exports={prompt,handle,isMode};

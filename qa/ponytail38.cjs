'use strict';
const assert=require('node:assert/strict'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const root=path.resolve(process.argv[2]);
const messages=[['initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'test',version:'1'}}],['prompts/list',{}],...['codex','claude'].map(provider=>['prompts/get',{name:'ponytail-full',arguments:{provider}}])];
const input=messages.map(([method,params],id)=>JSON.stringify({jsonrpc:'2.0',id,method,params})).join('\n')+'\n';
const child=spawnSync(process.execPath,[path.join(root,'ponytail-mcp.cjs')],{input,encoding:'utf8',timeout:5000,windowsHide:true});
assert.equal(child.status,0);
const replies=child.stdout.trim().split('\n').map(line=>JSON.parse(line).result);
assert.ok(replies[0].capabilities.prompts);assert.equal(replies[1].prompts[0].name,'ponytail-full');
const skills=replies.slice(2).map(r=>r.messages[0].content.text);
assert(skills.every(s=>s.startsWith('PONYTAIL MODE ACTIVE — level: full')));
const {createOffice}=require(path.join(root,'online.cjs'));
(async()=>{
 const calls=[];
 const office=createOffice({check:async()=>true,ask:async(role,prompt)=>{
  assert(prompt.startsWith(skills[role==='main'?0:1]));calls.push(role);return {text:'ok'};
 }});
 const signal=new AbortController().signal;
 await office.setMode(true,signal);
 const result=await office.execute('합성 질문',{onlineMode:'team',signal,route(){},async checkpoint(){}});
 assert.equal(result.text,'ok');assert.equal(calls.length,8);
 console.log('MCP stdio list/get 2/2, mock Codex and Claude roles 8/8, exited',child.pid);
})().catch(()=>{process.exitCode=1});

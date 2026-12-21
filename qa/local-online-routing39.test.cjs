'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const api=require('../desktop/api.cjs');
const {createOffice}=require('../desktop/online.cjs');
const ponytail=require('../desktop/ponytail-mcp.cjs');

test('local fast output budget and actual/unknown SSE token usage stay distinct',async t=>{
 const sent=[],samples=[];
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  assert.equal(url,'http://127.0.0.1:18744/v1/chat/completions');
  sent.push(JSON.parse(options.body));
  return new Response(`data: {"choices":[{"delta":{"content":"15"}}]}\n\n${sent.length===1?'data: {"usage":{"prompt_tokens":9,"completion_tokens":2,"total_tokens":11}}\n\n':''}data: [DONE]\n\n`,{headers:{'content-type':'text/event-stream'}});
 });
 const args={model:'qwen3:4b-instruct',onMetrics:value=>samples.push(value)};
 assert.equal(await api.chat({...args,messages:[{role:'user',content:'7+8?'}]}),'15');
 assert.equal(await api.chat({...args,messages:[{role:'user',content:'앞에 정한 방식을 설명해줘'}]}),'15');
 assert.equal(sent[0].max_tokens,1024);
 assert.ok(sent[1].max_tokens>1024);
 assert.equal(samples[0].profile,'fast');
 assert.equal(samples[1].profile,'standard');
 assert.ok(samples[0].ttftMs>=0&&samples[0].ttftMs<=samples[0].totalMs);
 assert.deepEqual(samples[0].passes[0].usage,{prompt_tokens:9,completion_tokens:2,total_tokens:11});
 assert.deepEqual(samples[1].passes[0].usage,{});
});

test('a short request recovers once when its first limit produces only hidden reasoning',async t=>{
 const limits=[];
 t.mock.method(globalThis,'fetch',async(_url,options)=>{
  limits.push(JSON.parse(options.body).max_tokens);
  const choice=limits.length===1?{delta:{content:'<think>internal</think>'},finish_reason:'length'}:{delta:{content:'15'},finish_reason:'stop'};
  return new Response(`data: ${JSON.stringify({choices:[choice]})}\n\ndata: [DONE]\n\n`,{headers:{'content-type':'text/event-stream'}});
 });
 const result=await api.chat({model:'qwen3:4b-instruct',messages:[{role:'user',content:'7+8?'}]});
 assert.equal(result,'15');
 assert.equal(limits.length,2);
 assert.ok(limits[1]>limits[0]);
});

test('online gates each dispatch, coalesces one owner, and resets one-shot Ponytail',async t=>{
 const checks=[],sent=[],metrics=[];
 t.mock.method(ponytail,'prompt',(provider,mode='full')=>mode==='off'?'':`fixture:${provider}:${mode}`);
 let release;
 const pending=new Promise(resolve=>{release=resolve;});
 const office=createOffice({check:async provider=>{checks.push(provider);return true;},ask:async(role,prompt,signal,opts)=>{
  sent.push({role,prompt});opts.onMetrics?.({totalMs:15,ttftMs:2,usage:{input_tokens:42}});
  await pending;return {text:'합성 답변'};
 }});
 const signal=new AbortController().signal;
 const pc={signal,route:()=>{},approve:async()=>assert.fail('ordinary chat has no new approvals'),checkpoint:async()=>{},onMetrics:value=>metrics.push(value)};
 await office.setMode(true,signal);
 assert.match((await office.execute('/ponytail lite',pc)).text,/lite/);
 assert.equal(sent.length,0);
 const first=office.execute('질문',pc),duplicate=office.execute('질문',pc);
 assert.equal(first,duplicate);
 release();await first;
 assert.equal(sent.length,1);
 assert.match(sent[0].prompt,/fixture:codex:lite/);
 assert.deepEqual(checks,['codex','claude','google','codex']);
 assert.equal(metrics[0].passes[0].usage.input_tokens,42);
 await office.execute('다음 질문',pc);
 assert.match(sent[1].prompt,/fixture:codex:full/);
 const count=checks.length;
 assert.match((await office.execute('Live 판단',{...pc,onlineMode:'live'})).text,/전용 경로/);
 assert.equal(checks.length,count);
 assert.equal(sent.length,2);
});

test('MCP remains read-only prompt discovery and explicit off performs no lookup',()=>{
 assert.equal(ponytail.prompt('not-a-provider','off'),'');
 assert.equal(ponytail.isMode('ultra'),true);
 assert.equal(ponytail.isMode('custom'),false);
 assert.equal(ponytail.handle({id:5,method:'prompts/list'}).result.prompts[0].name,'ponytail-full');
 assert.equal(ponytail.handle({id:6,method:'tools/call'}).error.code,-32601);
});

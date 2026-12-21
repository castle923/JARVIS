'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const api=require('../desktop/api.cjs');
const {selectLocalModel,directOptions}=require('../desktop/local-router.cjs');

const small='qwen3:4b-instruct',general='gemma4:12b',reasoning='qwen3:14b',available=[small,general,reasoning];
test('Auto prefers fitted available models and explicit choice takes priority',()=>{
 assert.equal(selectLocalModel({text:'7+8?',available}).model,small);
 assert.equal(selectLocalModel({text:'운동 관련해서 대화해줘',available}).model,general);
 assert.equal(selectLocalModel({text:'이 코드 오류 원인을 찾아줘',available}).model,reasoning);
 assert.equal(selectLocalModel({text:'7+8?',available,model:reasoning}).model,reasoning);
 assert.equal(selectLocalModel({text:'일반 문의',available:[small],model:reasoning}).model,null);
 assert.equal(selectLocalModel({text:'이미지를 분석',available:[small],purpose:'vision'}).model,null);
 assert.equal(selectLocalModel({text:'질문',available,warmModel:small,usage:{vram:94}}).model,small);
 assert.equal(selectLocalModel({text:'코드 수정',available,warmModel:small,usage:{vram:94}}).model,reasoning);
 assert.equal(selectLocalModel({text:'7+8?',available,ownedLocal:true}).route,'server');
 assert.equal(selectLocalModel({text:'사진의 구도를 확인',available,purpose:'vision',ownedLocal:true}).route,'server');
});
test('direct style enables JSON only by explicit request and preserves deep thinking',()=>{
 const message=content=>[{role:'user',content}];
 assert.deepEqual(directOptions(general,message('JSON 객체만 반환해'),1000),{think:false,format:'json',options:{num_ctx:16384,num_predict:1000,temperature:.2,repeat_penalty:1.08}});
 assert.equal(directOptions(reasoning,message('정리를 증명해줘'),4096).think,undefined);
 assert.equal(directOptions(reasoning,message('JSON 형식에 대해 설명해줘'),4096).format,undefined);
 assert.equal(directOptions(general,message('합성'.repeat(4000)),32768).options.num_ctx,32768);
});
test('owned direct route keeps terminal chunks and usage, while 4B and tools remain on OpenJarvis',async t=>{
 const calls=[],samples=[];
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  calls.push(url);
  if(url.endsWith('/api/chat')){
   const model=JSON.parse(options.body).model;
   return new Response(JSON.stringify({model,done:false,message:{content:'15'}})+'\n'+JSON.stringify({model,done:true,done_reason:'stop',message:{content:''},prompt_eval_count:10,eval_count:2,prompt_eval_duration:4000000}),{headers:{'content-type':'application/x-ndjson'}});
  }
  return new Response('data: {"choices":[{"delta":{"content":"15"}}]}\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
 });
 const options={ownedLocal:true,onMetrics:value=>samples.push(value)};
 assert.equal(await api.chat({...options,model:general,messages:[{role:'user',content:'숫자만 답하세요. 7+8?'}]}),'15');
 await api.chat({...options,model:small,messages:[{role:'user',content:'7+8?'}]});
 await api.chat({...options,model:general,messages:[{role:'user',content:'test.txt를 읽어줘'}]});
 assert.deepEqual(calls,['http://127.0.0.1:18743/api/chat','http://127.0.0.1:18744/v1/chat/completions','http://127.0.0.1:18744/v1/chat/completions']);
 assert.deepEqual(samples[0].passes[0].usage,{prompt_tokens:10,completion_tokens:2,promptMs:4});
});

test('cancellation inside a buffered direct chunk prevents later visible output',async t=>{
 const controller=new AbortController(),deltas=[];
 t.mock.method(globalThis,'fetch',async()=>new Response([
  {model:general,done:false,message:{content:'first'}},
  {model:general,done:false,message:{content:'later'}},
  {model:general,done:true,message:{content:''}},
 ].map(x=>JSON.stringify(x)).join('\n')));
 await assert.rejects(api.chat({ownedLocal:true,model:general,messages:[{role:'user',content:'질문'}]},text=>{
  deltas.push(text);controller.abort();
 },controller.signal),/cancelled/);
 assert.deepEqual(deltas,['first']);
});

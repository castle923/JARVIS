'use strict';const test=require('node:test'),assert=require('node:assert/strict');const {checkLive}=require('../desktop/live-check.cjs');
test('fixed request and validated response',async()=>{let captured;const result=await checkLive(async(url,options)=>{captured={url,options};return new Response(JSON.stringify({id:'claude-haiku-5-5'}),{status:200});},'fake-key','ws-1');assert.equal(result.ok,true);assert.equal(captured.url,'https://api.anthropic.com/v1/models/claude-haiku-5-5');assert.equal(captured.options.headers['anthropic-workspace-id'],'ws-1');assert.equal(captured.options.redirect,'error');});
test('errors do not expose response or key',async()=>{for(const status of [401,402,403,404,429,500]){const r=await checkLive(async()=>new Response('fake-key',{status}),'fake-key');assert.equal(r.ok,false);assert.doesNotMatch(r.message,/fake-key/);}const r=await checkLive(async()=>new Response(JSON.stringify({id:'different'})),'fake-key');assert.equal(r.ok,false);});
test('oversize and abort are rejected',async()=>{const r=await checkLive(async()=>new Response('x'.repeat(65537)),'key');assert.match(r.message,/너무 큽니다/);const c=new AbortController();c.abort();assert.match((await checkLive(async()=>{throw Error('unexpected')},'key',null,c.signal)).message,/취소/);});
test('billing and workspace errors are distinct without echoing provider data',async()=>{
 for(const [status,message,match] of [[400,'credit balance is too low',/크레딧/],[402,'billing_error',/결제/],[400,'missing anthropic-workspace-id',/Workspace/]]){
  const result=await checkLive(async()=>Response.json({error:{message:message+' PRIVATE'}},{status}),'synthetic');
  assert.match(result.message,match);assert.doesNotMatch(result.message,/PRIVATE/);
 }
});
test('abort wins over simultaneous authentication failure',async()=>{
 const ctl=new AbortController();
 const result=await checkLive(async()=>{ctl.abort();return new Response('',{status:401});},'synthetic',null,ctl.signal);
 assert.equal(result.ok,false);assert.match(result.message,/취소/);
});
test('model list pagination, deduplication and safe display fields',async()=>{const {listModels}=require('../desktop/live-check.cjs');const calls=[];const fetcher=async(url,opts)=>{calls.push({url,opts});return new Response(JSON.stringify(calls.length===1?{data:[{id:'claude-one',display_name:'One'},{id:'other',display_name:'No'}],has_more:true,last_id:'claude-one'}:{data:[{id:'claude-one',display_name:'One'},{id:'claude-two',display_name:'Two'},{id:'claude-bad',display_name:'bad\nname'}],has_more:false}));};const r=await listModels(fetcher,'fake','workspace');assert.deepEqual(r.models,[{id:'claude-one',name:'One'},{id:'claude-two',name:'Two'}]);assert.match(calls[1].url,/after_id=claude-one/);assert.equal(calls[0].opts.headers['anthropic-version'],'2023-06-01');});
test('model listing refuses repeated cursors and cancelled requests',async()=>{const {listModels}=require('../desktop/live-check.cjs');const f=async()=>new Response(JSON.stringify({data:[],has_more:true,last_id:'claude-one'}));assert.equal((await listModels(f,'fake')).ok,false);const c=new AbortController();c.abort();assert.match((await listModels(f,'fake',null,c.signal)).message,/취소/);});

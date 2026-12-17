'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const test=require('node:test');
const {createLive}=require('../desktop/live.cjs');

const fixtureKey='sk-ant-api03-'+'test-fixture-only_'.repeat(3);
const vault={isEncryptionAvailable:()=>true,encryptString:text=>Buffer.from([...text].reverse().join('')),
 decryptString:bytes=>[...bytes.toString()].reverse().join('')};
const pack=(type,body={})=>`event: ${type}\r\ndata: ${JSON.stringify({type,...body})}\r\n\r\n`;
const begin=(model='claude-haiku-5-5',usage)=>pack('message_start',{message:{role:'assistant',model,usage}})+pack('content_block_start',{index:0,content_block:{type:'text',text:''}});
const start=begin();
const delta=text=>pack('content_block_delta',{index:0,delta:{type:'text_delta',text}});
const finish=(stop_reason='end_turn',usage)=>pack('content_block_stop',{index:0})+pack('message_delta',{delta:{stop_reason},usage})+pack('message_stop');
const end=finish();
function stream(text){
 const bytes=Buffer.from(text);
 return new Response(new ReadableStream({start(controller){
  for(let i=0;i<bytes.length;i+=7)controller.enqueue(bytes.subarray(i,i+7));
  controller.close();
 }}),{headers:{'content-type':'text/event-stream; charset=utf-8'}});
}
async function fixture(work){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-live-api-'));
 try{await work(root);}finally{
  assert.equal(path.dirname(await fs.realpath(root)),await fs.realpath(os.tmpdir()));
  await fs.rm(root,{recursive:true});
  await assert.rejects(fs.stat(root),{code:'ENOENT'});
 }
}

test('store only encrypted bytes atomically and retain key validation across restarts',()=>fixture(async root=>{
 const live=createLive(root,vault,async()=>assert.fail('storage must never use API'));
 assert.equal(live.status(),false);
 assert.throws(()=>live.save('invalid-key'),/형식/);
 assert.equal(live.save(fixtureKey),true);
 assert.equal(createLive(root,vault).status(),true);
 const files=await fs.readdir(root);
 assert.equal(files.length,1);
 assert.equal((await fs.readFile(path.join(root,files[0]),'utf8')).includes(fixtureKey),false);
 assert.equal(live.save(fixtureKey+'replacement'),true);
 assert.deepEqual(await fs.readdir(root),files);
 assert.equal(live.remove(),true);
 assert.equal(live.status(),false);
 assert.equal(live.remove(),false);
 assert.throws(()=>createLive(root,{...vault,getSelectedStorageBackend:()=> 'basic_text'}).save(fixtureKey),/암호화/);
}));

test('stream fixed Haiku text with validated dialogue and no tool fields',()=>fixture(async root=>{
 const frames=[];
 const history=[{role:'user',content:'앞 질문'},{role:'assistant',content:'앞 답변'}];
 const live=createLive(root,vault,async(url,options)=>{
  assert.equal(url,'https://api.anthropic.com/v1/messages');
  assert.equal(options.redirect,'error');assert.equal(options.method,'POST');
  assert.equal(options.headers['x-api-key'],fixtureKey);
  assert.equal(options.headers['anthropic-version'],'2023-06-01');
  const body=JSON.parse(options.body);
  assert.equal(body.max_tokens,128000);assert.match(body.system,/간결/);
  assert.deepEqual(body.messages,[...history,{role:'user',content:'새 질문'}]);
  assert.equal(body.model,'claude-haiku-5-5');assert.equal(body.stream,true);assert.equal(body.tools,undefined);
  assert.equal(options.body.includes(fixtureKey),false);
  return stream(start+delta('안녕 ')+pack('ping')+delta('세계 🌊')+end);
 });
 live.save(fixtureKey);
 assert.equal(await live.chat('새 질문',{history,onDelta:text=>frames.push(text)}),'안녕 세계 🌊');
 assert.deepEqual(frames,['안녕 ','세계 🌊']);
}));

test('fail closed on HTTP, premature EOF, cancellation and credential fragments',()=>fixture(async root=>{
 let calls=0,result;
 const live=createLive(root,vault,async()=>{calls++;return result();});
 live.save(fixtureKey);
 await assert.rejects(live.chat('api-key=fixturesecret'),/민감/);
 assert.equal(calls,0);
 result=()=>new Response('remote-private-detail',{status:429});
 await assert.rejects(live.chat('합성 질문'),error=>/한도/.test(error.message)&&!error.message.includes('remote-private-detail'));
 result=()=>stream(start+delta('짧은 응답'));
 const incomplete=[];
 assert.equal(await live.chat('합성 질문',{onIncomplete:reason=>incomplete.push(reason)}),'짧은 응답');
 assert.match(incomplete.at(-1),/끝까지/);
 const frames=[];
 result=()=>stream(start+delta('여기 ')+delta('sk-an')+delta('t-api03-FAKE')+end);
 assert.equal(await live.chat('합성 질문',{onDelta:text=>frames.push(text),onIncomplete:reason=>incomplete.push(reason)}),'여기 ');
 assert.match(incomplete.at(-1),/민감/);
 assert.deepEqual(frames,['여기 ']);
 const ctrl=new AbortController();
 result=()=>stream(start+delta('중단 중')+end);
 await assert.rejects(live.chat('합성 질문',{signal:ctrl.signal,onDelta:()=>ctrl.abort()}),{name:'AbortError'});
 result=()=>new Response(new ReadableStream({start(controller){controller.error(Error('remote-private-detail'));}}),{headers:{'content-type':'text/event-stream'}});
 await assert.rejects(live.chat('합성 질문'),error=>/끝까지/.test(error.message)&&!error.message.includes('remote-private-detail'));
 assert.equal(calls,5);
}));
test('legacy migration, alternative developer key, workspace and explicit test only',()=>fixture(async root=>{
 const file=path.join(root,'anthropic-live.enc'),key='sk-ant-dev-'+('a1_z-'.repeat(7))+'=AB9';
 await fs.writeFile(file,vault.encryptString(fixtureKey));
 let requests=0;
 const live=createLive(root,vault,async(url,opts)=>{
  requests++;
  assert.equal(opts.method,'GET');assert.equal(opts.body,undefined);
  assert.equal(opts.headers['x-api-key'],key);assert.equal(opts.headers['anthropic-workspace-id'],'wrkspc_12ABC');
  return Response.json({id:'claude-haiku-5-5'});
 });
 assert.equal(live.info().last4,fixtureKey.slice(-4));
 for(const invalid of ['sk-ant-oat01-'+key,'sk-ant-admin01-'+key,'sk-ant-api03-...','sk-ant-'+key+' foo'])assert.throws(()=>live.save(invalid),/형식/);
 assert.throws(()=>live.save(key,'invalid'),/워크스페이스/);
 assert.equal(live.info().last4,fixtureKey.slice(-4));
 live.save('  “'+key+'”  ','wrkspc_12ABC');
 assert.deepEqual(live.info(),{saved:true,last4:'=AB9',workspace:'wrkspc_12ABC',model:'claude-haiku-5-5',modelName:'Claude Haiku 5.5'});
 assert.equal(requests,0);assert.equal((await live.test()).ok,true);assert.equal(requests,1);
 assert.throws(()=>createLive(root,{...vault,decryptString(){throw Error(key)}}).info(),e=>!e.message.includes(key)&&/복호화/.test(e.publicMessage));
}));

test('listed model is scoped to the credential, persists and handles the fixed probe',()=>fixture(async root=>{
 const id='claude-haiku-4-5-20251001',name='Claude Haiku 4.5';
 const requests=[];
 let responseModel=id;
 const workspace='wrkspc_Synthetic02';
 const fake=async(url,options)=>{
  assert.equal(options.redirect,'error');
  assert.equal(options.headers['anthropic-version'],'2023-06-01');
  assert.equal(options.headers['anthropic-workspace-id'],workspace);
  requests.push({url,method:options.method,body:options.body?JSON.parse(options.body):null});
  if(options.method==='GET')return Response.json({data:[{id,display_name:name,max_tokens:7777}],has_more:false});
  return stream(begin(responseModel)+delta('15')+end);
 };
 const live=createLive(root,vault,fake);
 live.save(fixtureKey,workspace);
 assert.equal(live.info().model,'claude-haiku-5-5');
 assert.throws(()=>live.select(id),/목록/);
 const list=await live.list();
 assert.equal(list.ok,true);
 assert.deepEqual(list.models,[{id,name,maxTokens:7777}]);
 list.models[0].id='claude-injected';
 assert.throws(()=>live.select('claude-injected'),/목록/);
 assert.equal(live.select(id),true);
 const restarted=createLive(root,vault,fake);
 assert.equal(restarted.info().model,id);
 assert.equal(restarted.info().modelName,name);
 assert.equal(await restarted.probe(),'15');
 assert.deepEqual(requests.at(-1).body,{model:id,max_tokens:128,stream:true,messages:[{role:'user',content:'7 더하기 8은? 숫자만 답하세요.'}]});
 assert.equal(await restarted.chat('별도 테스트'),'15');
 assert.equal(requests.at(-1).body.model,id);
 assert.equal(requests.at(-1).body.max_tokens,7777);
 restarted.save(fixtureKey,workspace);
 assert.equal(await restarted.chat('동일 키 재저장'),'15');
 assert.equal(requests.at(-1).body.max_tokens,7777);
 responseModel='claude-haiku-5-5';
 await assert.rejects(restarted.probe(),/끝까지/);
 restarted.save(fixtureKey+'next',workspace);
 assert.equal(restarted.info().model,'claude-haiku-5-5');
 assert.throws(()=>live.select(id),/목록/);
}));

test('continues once, merges usage per request and drops a repeated boundary',()=>fixture(async root=>{
 const model='claude-haiku-5-5',requests=[],partial=[],continuing=[],incomplete=[],usage=[];
 const {usageSummary}=require('../desktop/live-models.cjs');
 const live=createLive(root,vault,async(_url,options)=>{
  const body=JSON.parse(options.body);requests.push(body);
  if(requests.length===1)return stream(begin(model,{input_tokens:20,output_tokens:1})+delta('첫 문단. 이어지는 경계입니다.')+finish('max_tokens',{output_tokens:15}));
  return stream(begin(model,{input_tokens:50,output_tokens:1})+delta('이어지는 ')+delta('경계입니다. 두 번째 문단.')+finish('max_tokens',{output_tokens:18}));
 });
 live.save(fixtureKey);
 const result=await live.chat('정리해줘',{onDelta:part=>partial.push(part),onContinue:state=>continuing.push(state),onUsage:record=>usage.push(record),onIncomplete:reason=>incomplete.push(reason)});
 assert.equal(result,'첫 문단. 이어지는 경계입니다. 두 번째 문단.');
 assert.equal(partial.join(''),result);
 assert.equal(requests.length,2);
 assert.equal(requests[1].messages.at(-2).content,'첫 문단. 이어지는 경계입니다.');
 assert.deepEqual(continuing,[true,false]);
 assert.match(incomplete[0],/출력 한도/);
 assert.deepEqual(usage,[usageSummary(model,[{input_tokens:20,output_tokens:15},{input_tokens:50,output_tokens:18}])]);
}));

test('failed or cancelled continuations preserve only the delivered answer',()=>fixture(async root=>{
 let calls=0;
 const live=createLive(root,vault,async()=>++calls===1?stream(start+delta('첫 답변')+finish('max_tokens')):new Response('remote-detail',{status:403}));
 live.save(fixtureKey);
 const reasons=[];
 assert.equal(await live.chat('질문',{onIncomplete:reason=>reasons.push(reason)}),'첫 답변');
 assert.equal(calls,2);
 assert.doesNotMatch(reasons[0],/remote-detail/);
 const ctrl=new AbortController();calls=0;
 await assert.rejects(live.chat('질문',{signal:ctrl.signal,onContinue:state=>{if(state)ctrl.abort();}}),{name:'AbortError'});
 assert.equal(calls,1);
}));
test('key scope changes only after the user selects a listed model',()=>fixture(async root=>{
 const id='claude-haiku-4-5-20251001';
 const live=createLive(root,vault,async(url,options)=>{
  if(options.headers['anthropic-workspace-id'])return Response.json({error:{message:'Workspace not found.'}},{status:404});
  return Response.json({data:[{id,display_name:'Haiku 4.5'}],has_more:false});
 });
 live.save(fixtureKey,'wrkspc_Test');
 assert.match((await live.list()).message,/Workspace ID/);
 assert.equal((await live.list(undefined,true)).ok,true);
 assert.equal(live.info().workspace,'wrkspc_Test');
 live.select(id);assert.equal(live.info().workspace,'');assert.equal(live.info().model,id);
}));
test('cancel during response error wins over HTTP status',()=>fixture(async root=>{
 const ctl=new AbortController();
 const live=createLive(root,vault,async()=>new Response(new ReadableStream({pull(c){ctl.abort();c.close();}}),{status:401}));
 live.save(fixtureKey);await assert.rejects(live.probe(ctl.signal),e=>e.name==='AbortError');
}));

test('the stream deadline refreshes as bytes arrive and cancels an idle reader',async t=>fixture(async root=>{
 const schedule=globalThis.setTimeout;
 let refreshed=0,expire,readerCancelled=false;
 t.mock.method(globalThis,'setTimeout',(callback,delay,...args)=>{
  const timer=schedule(callback,delay,...args);
  if(delay===90000){
   expire=callback;
   const refresh=timer.refresh.bind(timer);
   timer.refresh=()=>{refreshed++;return refresh();};
  }
  return timer;
 });
 const live=createLive(root,vault,async()=>new Response(new ReadableStream({start(controller){
  controller.enqueue(Buffer.from(start+delta('첫 줄')));
 },cancel(){readerCancelled=true;}}),{headers:{'content-type':'text/event-stream'}}));
 live.save(fixtureKey);
 const unavailable=[];
 assert.equal(await live.chat('합성 질문',{onDelta:()=>setImmediate(expire),onIncomplete:reason=>unavailable.push(reason)}),'첫 줄');
 assert.ok(refreshed>=2);
 assert.match(unavailable[0],/대기 시간이 초과/);
 assert.equal(readerCancelled,true);
}));

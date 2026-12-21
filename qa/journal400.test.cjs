const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const storage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};
test('interruption never replays a job and metadata excludes content',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'journal400-'));
 t.after(()=>fs.rmSync(dir,{recursive:true}));
 const load=()=>require('../desktop/agent-journal.cjs').journal(dir,storage);
 const j=load();assert.equal(j.snapshot(),null);
 j.start();j.event({stage:'plan',text:'private',tool:'C:/private',index:1,total:2});
 assert.match(load().snapshot().state,/중단/);
 assert(!JSON.stringify(j.snapshot()).includes('private'));
 j.finish('취소',false);assert.equal(load().snapshot().state,'취소');
 assert.equal(load().snapshot().events.at(-1).stage,'cleanup');
});
test('permission refusal never retries a read',async()=>{
 const {schedule}=require('../desktop/scheduler.cjs');let calls=0;
 await schedule([{id:'volume'}],{signal:new AbortController().signal},async()=>{calls++;return {ok:false,text:'승인 거절'};});
 assert.equal(calls,1);
});
test('dedicated stream ignores reasoning, forwards only verified model text',async t=>{
 const original=global.fetch;t.after(()=>global.fetch=original);
 const model='gemma4:12b';
 global.fetch=async(url,opt)=>{
  assert.equal(url,'http://127.0.0.1:18743/api/chat');
  assert.equal(JSON.parse(opt.body).think,false);
  return new Response([{model,message:{content:'Hi',thinking:'private'}},{model,done:true,message:{content:''},eval_count:1}].map(JSON.stringify).join('\n')+'\n');
 };
 let text='';
 const answer=await require('../desktop/api.cjs').chat({model,ownedLocal:true,messages:[{role:'user',content:'Hello'}]},s=>text+=s,AbortSignal.timeout(1000));
 assert.equal(answer,'Hi');assert.equal(text,answer);
});

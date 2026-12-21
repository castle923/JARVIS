'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const storage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};
function folder(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jarvis-qa45-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;}
test('scope isolates reset and conversation',t=>{
 const chat=require('../desktop/conversation.cjs').createConversation(folder(t),storage);
 for(const scope of ['','A','B'])chat.append({scope,question:'one',text:'answer'+scope,kind:'model',eligible:true});
 chat.reset('A');assert.equal(chat.history('model','A').length,0);assert.equal(chat.history('model','B')[1].content,'answerB');assert.equal(chat.history('model')[1].content,'answer');
});
test('abort search and context without blocking later changes',async t=>{
 const dir=folder(t),ctl=new AbortController();
 const m=require('../desktop/project-memory.cjs').createMemory({dir,storage,embed:async()=>{ctl.abort();return null;}});
 await m.select(dir);
 await assert.rejects(m.search('item',ctl.signal),{name:'AbortError'});
 await assert.rejects(m.context('item',ctl.signal),{name:'AbortError'});
 await m.deselect();assert.equal((await m.status()).project,null);
});
test('persist verified values and allow manual approval after auto expiry',async t=>{
 const dir=folder(t),g=require('../desktop/goals.cjs').createGoals({dir,encrypt:storage.encryptString,decrypt:storage.decryptString});
 const pc={goals:g,signal:new AbortController().signal,route(){},approve:async()=>false};
 await require('../desktop/tasks.cjs').execute('동시에: 시스템 음량 + 현재 CPU 사용량 알려줘',pc,[{handle:async s=>s==='시스템 음량'?'시스템 음량 0%':'CPU 사용률 47%'}]);
 assert.deepEqual((await g.list())[0].tasks.map(t=>t.summary),['0%','47%']);
 const v=await g.create('test',[{id:'cpu'}]);const f=path.join(dir,v.id+'.goal');
 fs.writeFileSync(f,JSON.stringify({...await g.get(v.id),expires:1}));
 const row=(await g.list()).find(r=>r.id===v.id);
 assert.equal(row.manual,true);assert.equal(row.resumable,false);
 let n=0;pc.goalRead=async()=>{n++;return {ok:true,verified:true,text:'CPU 사용률 29%'};};
 await g.recover(pc);await g.resume(v.id,pc);assert.equal(n,0);
 pc.approve=async()=>true;await g.resume(v.id,pc);assert.equal(n,1);assert.equal((await g.get(v.id)).tasks[0].summary,'29%');
});
test('Gemma retains reasoning for multi-step numeric requests only',()=>{
 const opt=text=>require('../desktop/local-router.cjs').directOptions('gemma4:12b',[{content:text}],1024);
 const math=opt('5개씩 6세트에서 4개를 빼면 남은 수는? JSON 객체로 답해줘');
 assert.equal(math.think,true);assert.equal(math.format,'json');
 assert.equal(opt('숫자 2를 JSON 객체로 답해줘').think,false);
});

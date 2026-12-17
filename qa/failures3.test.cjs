'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const docs=require('../desktop/documents.cjs');
const planner=require('../desktop/planner.cjs');
const apps=require('../desktop/pc-apps.cjs');
const api=require('../desktop/api.cjs');
const tasks=require('../desktop/tasks.cjs');
function context(){return {signal:AbortSignal.timeout(10000),approve:async()=>true,route(){}}}
test('program launch unavailable is not reported as a new window or retried',async()=>{
  let calls=0;
  const adapter=apps.createAdapter({read:async()=>({windows:[]}),start:async()=>{calls++;return false}});
  assert.equal((await adapter.run('open',{app:'메모장'},context())).ok,false);
  assert.equal(calls,1);
});
test('offline: deterministic commands stay local, cloud fallback never used on Ollama failure',async t=>{
  let attempts=0;
  t.mock.method(globalThis,'fetch',async url=>{
    assert.equal(String(url),'http://127.0.0.1:18743/api/chat');
    attempts++;
    throw new TypeError('ECONNREFUSED');
  });
  const stateDir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-offline-'));
  t.after(()=>fs.rm(stateDir,{recursive:true,force:true}));
  assert.match(await tasks.execute('설정 목록',{...context(),stateDir}),/브라우저/);
  assert.equal(attempts,0);
  await assert.rejects(planner.propose('계산기 실행해줘',context().signal),/ECONNREFUSED/);
  assert.equal(attempts,1);
});
test('slow local model: abort fetch, no approval, no late execution',async t=>{
  const ctl=new AbortController();
  let calls=0;
  t.mock.method(globalThis,'fetch',(_,opts)=>new Promise((resolve,reject)=>{
    opts.signal.addEventListener('abort',()=>reject(opts.signal.reason),{once:true});
    setImmediate(()=>ctl.abort());
  }));
  await assert.rejects(planner.run('메모장을 열고 날짜를 작성해줘',
    {...context(),signal:ctl.signal,approve:async()=>{calls++;return true}}),{name:'AbortError'});
  assert.equal(calls,0);
});
test('invalid speech response is rejected before dispatch',async t=>{
  t.mock.method(globalThis,'fetch',async()=>Response.json({text:null}));
  await assert.rejects(api.transcribe(new Uint8Array([1,2]),context().signal),/no transcription text/);
});
test('file access refusal and replacement during approval stop reads or reopening',async t=>{
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-swap-'));
  t.after(()=>fs.rm(folder,{recursive:true,force:true}));
  const file=path.join(folder,'sample.txt');
  await fs.writeFile(file,'initial');
  let reads=0,opened=0;
  const pc={...context(),dialog:{showOpenDialog:async()=>({filePaths:[file]})},
    summarize:async()=>{reads++;return 'summary'},shell:{openPath:async()=>{opened++;return ''}}};
  const blocked=t.mock.method(fs,'readFile',async()=>{throw Object.assign(Error('access denied'),{code:'EACCES'})});
  assert.equal((await docs.run('summarize',{},pc)).ok,false);
  blocked.mock.restore();
  assert.equal(reads,0);
  assert.equal((await docs.run('summarize',{},pc)).ok,true);
  pc.approve=async()=>{await fs.writeFile(file,'another file');return true};
  assert.match((await docs.run('summarize',{},pc)).text,/변경/);
  assert.equal(reads,1);
  await docs.run('reopen',{},pc);
  assert.equal(opened,0);
});
test('verified progress survives approval and never counts a failed step',()=>{
  const events=[];
  const work=require('../desktop/work.cjs').createWork(context().signal,event=>events.push(event));
  work.update('plan','1/2 · 문서 읽기');
  work.update('result','1/2 · 결과 확인');
  work.update('plan','2/2 · 새 문서 저장');
  work.update('approval','승인 대기');
  work.update('denied','거절');
  work.finish();
  assert.deepEqual(events.at(-1).progress,{current:2,total:2,completed:1,tool:'새 문서 저장'});
  assert.equal(tasks.normalize('현재 열려 있는 프로그램을 정리해서 알려줘.'),'창 목록');
});
test('missed daily alerts coalesce after restart, with one record per schedule',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-repeat-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const pc={...context(),stateDir:dir};
  const organizer=require('../desktop/organizer.cjs');
  const file=path.join(dir,'organizer.json');
  const event={id:'a',text:'회의',period:'daily',time:Date.now()-172801000};
  await fs.writeFile(file,JSON.stringify({events:[event],memories:[],notifications:true,memoryEnabled:false,version:1}));
  const messages=[];
  for(let i=0;i<2;i++)await organizer.createOrganizer(dir).tick(m=>messages.push(m));
  assert.equal(messages.length,1);
  assert.match(await organizer.handle('일정 이력',pc),/회의.*3회/);
  assert.match(await organizer.handle('놓친 일정 목록',pc),/회의/);
});

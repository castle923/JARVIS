'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {validate,run}=require('../desktop/planner.cjs');
const {normalize}=require('../desktop/tasks.cjs');
const {createWork}=require('../desktop/work.cjs');
const files=require('../desktop/win-files.cjs');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
test('a plan cannot omit an explicitly requested step, invent a tool or act on quoted text',()=>{
 const command='메모장을 열고 오늘 날짜를 작성하고 저장해줘';
 for(const ids of [['open'],['type','open','save'],['open','status','status','type','save'],['open','status','type','shell','save']])assert.equal(validate(command,ids),null);
 assert.equal(validate(command,['open','status','type','save']).length,4);
 assert.equal(validate('메모장에 "종료"라고 입력해줘',['close']),null);
 assert.equal(validate('관리자 권한으로 계산기 실행해줘',['open']),null);
 assert.equal(normalize('컴퓨터 소리를 30퍼센트로 줄여줘'),'시스템 음량 30%');
});
test('approval denial prevents all adapter calls',async()=>{
 let calls=0;
 const controller=new AbortController();
 const result=await run('메모장을 열고 "test" 입력해줘',{signal:controller.signal,approve:async()=>{calls++;return false;},route(){}},async()=>['open','type']);
 assert.match(result,/취소/);assert.equal(calls,1);
});
test('a paused job resumes only when released or cancelled',async()=>{
 const c=new AbortController(),events=[];
 const job=createWork(c.signal,e=>events.push(e));
 job.pause();
 let ran=false;
 const p=job.checkpoint().then(()=>ran=true);
 await new Promise(resolve=>setTimeout(resolve,40));assert(!ran);
 job.resume();await p;assert(ran);
 job.pause();const q=job.checkpoint();c.abort();await assert.rejects(q);job.finish();
 assert.equal(new Set(events.map(x=>x.id)).size,1);assert.equal(events.at(-1).stage,'cancel');
});
test('undo only restores verified unchanged files, preserving collisions',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-undo3-'));
 try{
 const old=path.join(dir,'alpha.txt'),next=path.join(dir,'bravo.txt');
 const ctx={paths:{downloads:dir},signal:AbortSignal.timeout(30000),approve:async()=>true};
 await fs.writeFile(old,'test');
 const rename=()=>files.handle('다운로드 alpha.txt 이름을 bravo.txt로 변경해줘',ctx);
 assert.match(await rename(),/이름을 변경했습니다/);
 assert.match(await files.handle('파일 이동 되돌려줘',ctx),/원래 위치/);
 assert.equal(await fs.readFile(old,'utf8'),'test');
 assert.match(await rename(),/이름을 변경했습니다/);
 await fs.writeFile(old,'collision');
 assert.match(await files.handle('파일 이동 되돌려줘',ctx),/복구 실패/);
 assert.equal(await fs.readFile(old,'utf8'),'collision');assert.equal(await fs.readFile(next,'utf8'),'test');
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});

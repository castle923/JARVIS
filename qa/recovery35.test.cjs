'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),os=require('node:os'),fs=require('node:fs/promises'),path=require('node:path');
const flow=require('../desktop/dev-flow.cjs'),ws=require('../desktop/dev-workspace.cjs');
const {createDeveloper}=require('../desktop/developer.cjs');
test('a written change without runtime verification cannot be marked successful',async t=>{
 const stateDir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis35-guard-'));
 t.after(async()=>{if(path.dirname(stateDir)===os.tmpdir()&&await fs.realpath(stateDir)===stateDir)await fs.rm(stateDir,{recursive:true});});
 const pc={root:path.resolve(__dirname,'..'),stateDir,signal:AbortSignal.timeout(40000),model:'gemma4:12b',route(){},checkpoint:async()=>{},approve:async title=>title!=='격리 개발 작업'};
 const dev=createDeveloper({generate:async()=>({files:[{path:'main.py',content:'print(43)\n'}]})});
 await dev.execute('개발 모드 시작',pc);
 const {projectDir}=await dev.execute('새 Python 프로젝트 생성',pc);
 const result=await dev.execute('자율 개발 기능 추가',pc);
 assert.equal(result.ok,false);assert.match(result.text,/저장 완료 · 기능 미확인/);
 const state=await ws.readJSON(path.join(stateDir,'developer','memory',path.basename(projectDir),'state.json'));
 assert.notEqual(state.job.status,'COMPLETED');assert.ok(state.job.steps.some(t=>t.tool==='run'));
 assert.equal(await fs.readFile(path.join(projectDir,'main.py'),'utf8'),'print(43)\n');
});
for(const change of ['HEAD','branch','unrelated','partial'])test('resume blocks altered '+change+' before any tool runs',async()=>{
 const memory={branch:'main',commit:'123'},job=flow.plan('기능 추가','gemma4:12b',['main.py']);
 const initial={files:['main.py','a.txt'],hashes:{'main.py':'written','a.txt':'original'}};
 job.applied={id:job.steps[2].id,files:[['main.py','written']]};
 job.expected=flow.fingerprint(initial,memory);
 if(change==='HEAD')memory.commit='456';
 if(change==='branch')memory.branch='other';
 if(change==='unrelated')initial.hashes['a.txt']='different';
 if(change==='partial')initial.partial=true;
 await assert.rejects(flow.run({job,memory,initial,ctx:{},save:()=>assert.fail('must not update job')}),/변경 감지/);
 assert.equal(job.steps[2].status,'PENDING');
});

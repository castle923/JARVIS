'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {createDeveloper}=require('../desktop/developer.cjs'),records=require('../desktop/dev-record.cjs');
const {diagnose}=require('../desktop/dev-flow.cjs');
test('autonomous verification repairs syntax and resumes denied execution without repeated write',async t=>{
 const stateDir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis35-flow-'));
 t.after(async()=>{if(await fs.realpath(stateDir)===stateDir&&path.basename(stateDir).startsWith('jarvis35-flow-'))await fs.rm(stateDir,{recursive:true});});
 let generated=0,block=true;const states=[];
 const pc={stateDir,model:'gemma4:12b',root:path.resolve(__dirname,'..'),signal:AbortSignal.timeout(90000),checkpoint:async()=>{},route(){},progress:p=>states.push(p.status),
 approve:async(title,detail)=>!(block&&title==='격리 개발 작업'&&generated===1)};
 const generate=async prompt=>{generated++;assert.match(prompt,/SyntaxError/);return {files:[{path:'main.py',content:'print(71)\n'}]};};
 const dev=createDeveloper({generate});
 await dev.execute('개발 모드 실행',pc);
 const {projectDir}=await dev.execute('새 Python 프로젝트 생성',pc);
 await fs.writeFile(path.join(projectDir,'main.py'),'print(71\n');
 const failed=await dev.execute('현재 프로젝트 빌드 오류 수정 후 실행',pc);
 assert.equal(failed.ok,false);assert.equal(generated,1,failed.text);
 block=false;
 const resumed=await createDeveloper({generate}).execute('이전에 진행하던 개발 작업을 이어서 완료해줘',pc);
 assert.ok(resumed.ok,resumed.text);assert.equal(generated,1);assert.match(resumed.artifact.body,/71/);
 assert.ok(states.includes('WAITING_APPROVAL')&&states.includes('REPAIRING'));
 const file=path.join(stateDir,'test.json'),data={payload:'가나다'.repeat(100000)};
 await records.write(file,data);assert.deepEqual(await records.read(file),data);
 assert.equal(diagnose('File "main.py", line 12\nSyntaxError: invalid syntax','build').location,'main.py:12');
});

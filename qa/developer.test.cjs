'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {createDeveloper}=require('../desktop/developer.cjs');
test('developer route → reviewed edits → build / restore / reload',async t=>{
 const stateDir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis32-public-'));
 t.after(async()=>{if(await fs.realpath(stateDir)===stateDir&&path.basename(stateDir).startsWith('jarvis32-public-'))await fs.rm(stateDir,{recursive:true});});
 const pc={stateDir,root:path.resolve(__dirname,'..'),signal:new AbortController().signal,checkpoint:async()=>{},route(){},approve:async()=>true};
 let requested=0;
 const dev=createDeveloper({generate:async prompt=>{requested++;assert.match(prompt,/def greet/);return {files:[{path:'main.py',content:'print(42)\n'}]};}});
 const send=async text=>{const r=await dev.execute(text,pc);assert.ok(r?.ok,r?.text);return r;};
 assert.equal(await dev.execute('hello',pc),null);
 await send('자비스, 개발 모드로 전환해줘.');
 const {projectDir}=await send('새 Python 프로젝트 생성');
 const file=path.join(projectDir,'main.py'),initial=await fs.readFile(file,'utf8');
 await send('프로젝트 분석');
 pc.approve=async()=>false;
 assert.equal((await dev.execute('코드 수정',pc)).ok,false);
 assert.equal(await fs.readFile(file,'utf8'),initial);
 pc.approve=async()=>true;
 await send('코드 수정');assert.equal(requested,2);
 assert.match((await send('실행')).artifact.body,/42/);
 await send('이전 작업 상태로 복구해줘.');
 assert.equal(await fs.readFile(file,'utf8'),initial);
 assert.ok((await createDeveloper().execute('이전에 개발하던 프로젝트를 이어서 진행해줘.',pc)).ok);
 assert.match((await send('새 웹 프로젝트 생성')).artifact.html,/h1/);
 await send('새 C# 프로젝트 생성');
 await send('Program.cs 빌드');
 await send('일반 모드로 돌아가줘.');
 assert.equal(await dev.execute('hello',pc),null);
});
test('external projects require explicit authorization, stale deletion conflicts with proposed edits',async t=>{
 const stateDir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis32-policy-'));
 t.after(async()=>{if(await fs.realpath(stateDir)===stateDir&&path.basename(stateDir).startsWith('jarvis32-policy-'))await fs.rm(stateDir,{recursive:true});});
 const source=path.join(stateDir,'source');await fs.mkdir(source);await fs.writeFile(path.join(source,'main.py'),'print(1)');
 const titles=[];
 const pc={stateDir,root:path.resolve(__dirname,'..'),signal:new AbortController().signal,checkpoint:async()=>{},route(){},
 dialog:{showOpenDialog:async()=>({filePaths:[source]})},approve:async title=>{titles.push(title);return !title.includes('외부 코드');}};
 let target;
 const dev=createDeveloper({generate:async()=>{await fs.unlink(target);return {files:[{path:'main.py',content:'print(2)'}]};}});
 const send=text=>dev.execute(text,pc);
 await send('개발 모드 실행');
 const imported=await send('로컬 프로젝트 등록');assert.ok(imported.ok,imported.text);
 target=path.join(imported.projectDir,'main.py');
 for(const action of ['실행 main.py','빌드','테스트 실행','외부 코드 격리 실행'])assert.equal((await send(action)).ok,false);
 assert.equal(titles.includes('격리 개발 작업'),false);
 assert.match((await send('코드 수정')).text,/분석 후 변경/);
 await assert.rejects(fs.stat(target),{code:'ENOENT'});
 assert.equal(await fs.readFile(path.join(source,'main.py'),'utf8'),'print(1)');
});
test('GitHub quota and denied clone do not fall back to inspect',async t=>{
 const git=require('../desktop/dev-git.cjs'),original=git.run,calls=[];
 const stateDir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-github-mock-'));
 t.after(async()=>{git.run=original;await fs.rm(stateDir,{recursive:true,force:true});});
 git.run=async(action,args,ctx)=>{calls.push({action,args,account:ctx.githubAccount});if(action==='quota')return {ok:true,quotaText:'합성 한도'};if(action==='clone')return {ok:false,text:'복제 승인 거절'};throw Error('unexpected '+action);};
 const pc={stateDir,root:path.resolve(__dirname,'..'),signal:new AbortController().signal,checkpoint:async()=>{},route(){},approve:async()=>false};
 const dev=createDeveloper();await dev.execute('개발 모드로 전환해줘',pc);
 assert.equal((await dev.execute('GitHub 한도',pc)).text,'합성 한도');
 assert.equal((await dev.execute('https://github.com/example/repo 분석해줘',pc)).ok,false);
 assert.deepEqual(calls.map(x=>x.action),['quota','clone']);assert.equal(calls[0].account,'castle923');
});
test('private shortcut, current, resume and saved artifact stop before any project reads',async t=>{
 const stateDir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis321-guard-'));
 t.after(async()=>{if(await fs.realpath(stateDir)===stateDir&&path.basename(stateDir).startsWith('jarvis321-guard-'))await fs.rm(stateDir,{recursive:true});});
 const base=path.join(stateDir,'developer'),id=require('node:crypto').randomUUID(),url='https://github.com/example/locked';
 await fs.mkdir(path.join(base,'projects',id),{recursive:true});
 await fs.writeFile(path.join(base,'projects',id,'README.md'),'fixture-local-only');
 await fs.writeFile(path.join(base,'projects.json'),JSON.stringify({items:[{id,name:'locked',private:true,external:true,url}],current:id}));
 const reads=[];
 for(const name of ['lstat','readFile','readdir','open','realpath']){
  const orig=fs[name];t.mock.method(fs,name,(file,...args)=>{if(String(file).includes(id))reads.push(name);return orig(file,...args);});
 }
 let prompts=0,allow=false;
 const pc={stateDir,root:path.resolve(__dirname,'..'),signal:new AbortController().signal,checkpoint:async()=>{},route(){},
 approve:async(title,detail)=>{assert.match(title,/비공개/);assert(detail.includes(url));prompts++;return allow;}};
 const dev=createDeveloper();
 await dev.execute('개발 모드 실행',pc);
 const commands=['프로젝트 분석','프로젝트 1 선택','이전 프로젝트 이어서 진행','이전 결과물',url+' 비공개 분석','README.md 코드 보여줘'];
 for(const cmd of commands){
  const r=await dev.execute(cmd,pc);
  assert(!r.ok&&!r.artifact);assert.match(r.text,/거절/);
 }
 assert.equal(prompts,commands.length);assert.deepEqual(reads,[]);
 allow=true;const approved=await dev.execute('프로젝트 분석',pc);
 assert(approved.ok,approved.text);assert.match(approved.artifact.body,/fixture-local-only/);
 reads.length=0;allow=false;assert.equal((await dev.execute('프로젝트 분석',pc)).ok,false);assert.deepEqual(reads,[]);
 const opened=[];pc.shell={openPath:async p=>{opened.push(p);return '';},showItemInFolder:p=>opened.push(p)};
 const count=prompts;
 for(const action of ['folder','file']){
  const req={id:approved.artifact.id,action,file:'README.md'};
  const ctx={...pc,approve:async(title,detail)=>{assert.match(title,/비공개/);assert(detail.includes(id));prompts++;return allow;}};
  assert.equal((await dev.artifact(req,ctx)).ok,false);
  assert.deepEqual(reads,[]);assert.deepEqual(opened,[]);
 }
 assert.equal(prompts,count+2);
 allow=true;
 assert((await dev.artifact({id:approved.artifact.id,action:'file',file:'README.md'},{...pc,approve:async()=>allow})).ok);
 assert.deepEqual(opened,[path.join(base,'projects',id,'README.md')]);
});

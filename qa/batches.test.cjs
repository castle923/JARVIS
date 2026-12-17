const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const test=require('node:test');
const ws=require('../desktop/dev-workspace.cjs');
const {createDeveloper}=require('../desktop/developer.cjs');

test('restart after the last write finalizes the draft without regeneration or duplicate writes',async t=>{
 const stateDir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis322-finalize-'));
 t.after(async()=>{
  assert.equal(await fs.realpath(stateDir),stateDir);
  await fs.rm(stateDir,{recursive:true});
  assert.equal(await ws.stat(stateDir),null);
 });
 const pc={...context(),root:path.resolve(__dirname,'..'),stateDir,route(){},model:'gemma4:12b'};
 const files=[{path:'final.txt',content:'저장 확인'}];
 let calls=0;
 const dev=createDeveloper({generate:async(_,ctx)=>{
  calls++;
  await ctx.draft({plan:{files:[{path:'final.txt',content:''}]},files});
  return {files};
 }});
 await dev.execute('개발 모드 실행',pc);
 const {projectDir}=await dev.execute('새 웹 프로젝트 생성',pc);
 const cache=path.join(stateDir,'developer','memory',path.basename(projectDir));
 const target=path.join(projectDir,'final.txt');
 const draft=path.join(cache,'draft.json'),pending=path.join(cache,'pending.json');
 const unlink=fs.unlink;
 const fault=t.mock.method(fs,'unlink',async file=>{
  if(file===draft)throw Error('fixture: interrupted draft cleanup');
  return unlink(file);
 });
 const stopped=await dev.execute('파일 추가',pc);
 fault.mock.restore();
 assert.equal(stopped.ok,false);
 assert.match(stopped.text,/중단된 작업 이어서 진행/);
 assert.ok(await ws.stat(pending));assert.ok(await ws.stat(draft));
 const before=await fs.stat(target,{bigint:true});
 const resumed=await createDeveloper({generate:async()=>assert.fail('already generated')}).execute('중단된 작업 이어서 진행',pc);
 assert.ok(resumed.ok,resumed.text);assert.equal(calls,1);
 const after=await fs.stat(target,{bigint:true});
 assert.deepEqual([after.ino,after.mtimeNs],[before.ino,before.mtimeNs]);
 assert.deepEqual((await ws.readJSON(path.join(cache,'state.json'))).changed,['final.txt']);
 assert.equal(await ws.stat(pending),null);assert.equal(await ws.stat(draft),null);
});

const context=(overrides={})=>({signal:new AbortController().signal, checkpoint:async()=>{},approve:async()=>true,...overrides});
async function fixture(work){
 const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-edits-'));
 try{
  const dir=path.join(tmp,'source'),cache=path.join(tmp,'cache');
  await Promise.all([fs.mkdir(dir),fs.mkdir(cache)]);
  await work(dir,cache);
 }finally{
  assert.equal(path.dirname(await fs.realpath(tmp)),await fs.realpath(os.tmpdir()));
  await fs.rm(tmp,{recursive:true});
  await assert.rejects(fs.stat(tmp),{code:'ENOENT'});
 }
}

test('line diff omits unchanged interior lines and encodes empty spans and EOF',()=>{
 const before='left\nkeep A\nkeep B\nright\n';
 const after='LEFT\nkeep A\nkeep B\nRIGHT';
 assert.equal(ws.diff({file:'check.txt',before,after}),
  '--- check.txt\n+++ check.txt\n@@ -1,1 +1,1 @@\n-left\n+LEFT\n@@ -4,1 +4,1 @@\n-right\n+RIGHT\n\\ No newline at end of file');
 assert.match(ws.diff({file:'check.txt',before:null,after:'new\n'}),/@@ -0,0 \+1,1 @@/);
 // Independently reapply many short, churned diffs to check hunk coordinates.
 let seed=24;
 const sample=()=>{
  seed=(seed*1664525+1013904223)>>>0;
  return Array.from({length:seed%14},()=>{
   seed=(seed*1664525+1013904223)>>>0;return String((seed>>>11)%5);
  });
 };
 for(let trial=0;trial<300;trial++){
  const a=sample(),b=sample();
  const text=items=>items.map(line=>line+'\n').join('');
  const patch=ws.diff({file:'check.txt',before:text(a),after:text(b)}).split('\n').slice(2);
  let offset=0;
  const result=a.slice();
  for(let i=0;i<patch.length;){
   const [,start,count]=/^@@ -(\d+),(\d+) \+\d+,\d+ @@$/.exec(patch[i++]);
   const at=Number(start)-(Number(count)>0?1:0)+offset;
   const remove=patch.slice(i,i+Number(count)).map(line=>line.slice(1));
   i+=Number(count);
   const insert=[];
   while(patch[i]?.startsWith('+'))insert.push(patch[i++].slice(1));
   assert.deepEqual(result.splice(at,Number(count),...insert),remove);
   offset+=insert.length-Number(count);
  }
  assert.deepEqual(result,b);
 }
});

test('one full approval, automatic batch bounds, atomic large file and whole undo',()=>fixture(async(dir,cache)=>{
 const files=Array.from({length:25},(_,i)=>({path:`fixture-${i}.txt`,content:`new ${i}\n`}));
 files[12].content='x'.repeat(180000);
 const edits=await ws.prepare(dir,files);
 const shown=[],updates=[];
 const detail=await ws.apply(dir,cache,edits,context({approve:async(title,text)=>{shown.push([title,text]);return true;},batch:event=>updates.push(event)}));
 assert.equal(shown.length,1);
 assert.equal(shown[0][1],dir+'\n'+detail);
 assert.ok(detail.length>65000);
 assert.deepEqual([updates[11].current,updates[12].current,updates[13].current,updates.at(-1).current],[1,2,3,3]);
 assert.deepEqual(updates.at(-1),{current:3,total:3,completed:25,count:25,file:'fixture-24.txt'});
 assert.equal(await fs.readFile(path.join(dir,files[12].path),'utf8'),files[12].content);
 await ws.undo(dir,cache,context());
 assert.deepEqual(await fs.readdir(dir),[]);
 assert.deepEqual(JSON.parse(await fs.readFile(path.join(cache,'restore.json'),'utf8')),[]);
}));

test('cancel rolls back a fresh edit; resume validates and retains complete undo',()=>fixture(async(dir,cache)=>{
 const names=['one.txt','two.txt','three.txt'];
 for(const name of names)await fs.writeFile(path.join(dir,name),'original');
 const edits=await ws.prepare(dir,names.map(path=>({path,content:'edited'})));
 const abort=new AbortController();
 await assert.rejects(ws.apply(dir,cache,edits,context({signal:abort.signal,batch:()=>abort.abort()})),{name:'AbortError'});
 for(const name of names)assert.equal(await fs.readFile(path.join(dir,name),'utf8'),'original');
 const journal=path.join(cache,'pending.json');
 await assert.rejects(fs.stat(journal),{code:'ENOENT'});
 await fs.writeFile(journal,JSON.stringify(edits));
 await fs.writeFile(path.join(dir,names[0]),'edited');
 await fs.writeFile(path.join(dir,names[2]),'external');
 await assert.rejects(ws.resume(dir,cache,context()),/외부 변경/);
 assert.equal(await fs.readFile(path.join(dir,names[1]),'utf8'),'original');
 await fs.writeFile(path.join(dir,names[2]),'original');
 const changed=[];
 const result=await ws.resume(dir,cache,context({file:file=>changed.push(file),approve:async(title,text)=>{
  assert.equal(title,'중단된 작업 이어서 적용');
  assert.ok(names.every(name=>text.includes(name)));return true;
 }}));
 assert.deepEqual(changed,names.slice(1));
 assert.deepEqual(result.edits,edits);
 assert.ok(names.every(name=>result.detail.includes(name)));
 await ws.undo(dir,cache,context());
 for(const name of names)assert.equal(await fs.readFile(path.join(dir,name),'utf8'),'original');
}));

test('a 96-file journal above 6 MiB remains readable and reversible',()=>fixture(async(dir,cache)=>{
 const changes=Array.from({length:96},(_,i)=>({path:`record-${i}.txt`,content:'x'.repeat(70000)}));
 assert.equal((await ws.prepare(dir,[...changes,{path:'extra.txt',content:'extra'}])).length,97);
 const edits=await ws.prepare(dir,changes);
 await fs.writeFile(path.join(cache,'pending.json'),JSON.stringify({version:1,mode:'apply',edits}));
 const result=await ws.resume(dir,cache,context());
 assert.equal(result.edits.length,96);
 const marker=await ws.readJSON(path.join(cache,'restore.json'),null,10*1024*1024);
 const size=(await fs.stat(path.join(cache,marker.version===2?marker.data:'restore.json'))).size;
 assert.ok(size>6*1024*1024);
 await ws.undo(dir,cache,context());
 assert.deepEqual(await fs.readdir(dir),[]);
}));

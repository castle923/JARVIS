const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const test=require('node:test');
const ws=require('../desktop/dev-workspace.cjs');
const git=require('../desktop/dev-git.cjs');
const {generate}=require('../desktop/dev-model.cjs');

const context=(extra={})=>({signal:new AbortController().signal,checkpoint:async()=>{},approve:async()=>true,...extra});
async function fixture(work){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-scale35-'));
 try{await work(dir);}finally{
  assert.equal(path.dirname(await fs.realpath(dir)),await fs.realpath(os.tmpdir()));
  await fs.rm(dir,{recursive:true});
  await assert.rejects(fs.stat(dir),{code:'ENOENT'});
 }
}

test('97 files share one approval and checksum-backed recovery',()=>fixture(async root=>{
 const dir=path.join(root,'working'),cache=path.join(root,'cache');
 await Promise.all([fs.mkdir(dir),fs.mkdir(cache)]);
 const files=Array.from({length:97},(_,i)=>({path:`fixture-${i}.txt`,content:`synthetic ${i}\n`}));
 const edits=await ws.prepare(dir,files);
 let approvals=0;
 const pending=path.join(cache,'pending.json');
 await assert.rejects(ws.apply(dir,cache,edits,context({approve:async(_,text)=>{
  approvals++;assert.match(text,/fixture-96.txt/);return true;
 },committed:async()=>{throw Error('interrupted after writes');}})),/interrupted after writes/);
 assert.equal(approvals,1);
 const marker=JSON.parse(await fs.readFile(pending,'utf8'));
 assert.equal(marker.version,2);
 const journal=path.join(cache,marker.data);
 const saved=await fs.readFile(journal,'utf8');
 await fs.writeFile(journal,saved.replace('synthetic 0','tampered 0'));
 await assert.rejects(ws.resume(dir,cache,context()),/무결성/);
 await fs.writeFile(journal,saved);
 const result=await ws.resume(dir,cache,context({file:()=>assert.fail('already applied files must not be written again')}));
 assert.equal(result.edits.length,97);
 await ws.undo(dir,cache,context());
 assert.deepEqual(await fs.readdir(dir),[]);
 assert.deepEqual(await fs.readdir(cache),['restore.json']);
}));

test('scope and approval cover more than 40 Git files without changing unrelated files',()=>fixture(async baseDir=>{
 const dir=path.join(baseDir,'managed');
 const ctx=context({baseDir});
 assert.equal((await git.run('init',{dir},ctx)).ok,true);
 const files=Array.from({length:48},(_,i)=>`fixture-${i}-${'x'.repeat(88)}.txt`);
 await Promise.all([...files,'unrelated.txt'].map(file=>fs.writeFile(path.join(dir,file),'synthetic\n')));
 let approvals=0;
 const message='Synthetic large commit';
 const blocked=await git.run('commit',{dir,message,files},context({baseDir,approve:async()=>{
  await fs.writeFile(path.join(dir,files.at(-1)),'concurrent approved-path edit\n');return true;
 }}));
 assert.equal(blocked.ok,false,blocked.text);
 assert.match(blocked.text,/바뀌었습니다/);
 const applied=await git.run('commit',{dir,message,files},context({baseDir,approve:async(_,detail)=>{
  approvals++;assert.ok(detail.includes(files.at(-1)));return true;
 }}));
 assert.equal(applied.ok,true,applied.text);
 assert.equal(approvals,1);
 const current=await git.run('status',{dir},ctx);
 assert.match(current.text,/\?\? unrelated\.txt/);
 assert.doesNotMatch(current.text,/\?\? fixture-/);
}));

test('project registration copies more than 1200 eligible files without mutating source',()=>fixture(async root=>{
 const src=path.join(root,'original'),dest=path.join(root,'copy');
 await fs.mkdir(src);
 for(let group=0;group<13;group++){
  const sub=path.join(src,`group-${group}`);await fs.mkdir(sub);
  await Promise.all(Array.from({length:94},(_,i)=>fs.writeFile(path.join(sub,`item-${i}.txt`),'synthetic\n')));
 }
 const result=await ws.copySources(src,dest,context());
 assert.equal(result.count,1222);
 assert.equal(await fs.readFile(path.join(dest,'group-12','item-93.txt'),'utf8'),'synthetic\n');
 assert.equal(await fs.readFile(path.join(src,'group-12','item-93.txt'),'utf8'),'synthetic\n');
}));

test('explicit large plans generate per file and replan a truncated file',async t=>{
 const paths=Array.from({length:97},(_,i)=>`target-${i}.txt`);
 const calls=[],drafts=[];
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  assert.equal(url,'http://127.0.0.1:18743/api/chat');
  const body=JSON.parse(options.body),question=body.messages.at(-1).content;
  const file=question.match(/Implement ONLY(?: this file:)? (target-\d+\.txt)/)?.[1];
  assert.ok(file,question);
  calls.push({file,predict:body.options.num_predict,context:body.options.num_ctx});
  if(calls.length===1)return Response.json({model:body.model,done:true,done_reason:'length',message:{content:'{'}});
  return Response.json({model:body.model,done:true,total_duration:1000000,message:{content:JSON.stringify({files:[{path:file,content:'fixture'}]})}});
 });
 const prompt=JSON.stringify({request:`다음 파일을 생성해줘 ${paths.join(', ')}`});
 const result=await generate(prompt,context({model:'qwen3:4b-instruct',phase:()=>{},draft:async state=>drafts.push(state.files.length)}));
 assert.equal(result.files.length,97);
 assert.deepEqual(result.files.map(f=>f.path),paths);
 assert.deepEqual(calls.slice(0,2).map(c=>c.predict),[-1,-1]);
 assert.deepEqual(calls.slice(0,2).map(c=>c.context),[8192,12288]);
 assert.equal(calls.length,98);
 assert.equal(drafts.at(-1),97);
});

const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const test=require('node:test');
const ws=require('../desktop/dev-workspace.cjs');

test('block reads handle partial I/O and cancel between blocks',async()=>{
 const input=Buffer.alloc(ws.chunkSize*2+23,17);
 const requests=[];
 const handle={read:async(data,offset,length,position)=>{
  requests.push(length);
  return {bytesRead:input.copy(data,offset,position,position+Math.min(length,55000))};
 }};
 assert.deepEqual(await ws.readChunks(handle,input.length),input);
 assert.ok(requests.length>3&&requests.every(length=>length<=192*1024));
 const abort=new AbortController();
 let calls=0;
 await assert.rejects(ws.readChunks({read:async(...args)=>{
  calls++;
  const result=await handle.read(...args);
  abort.abort();return result;
 }},input.length,abort.signal),{name:'AbortError'});
 assert.equal(calls,1);
 await assert.rejects(ws.readChunks({read:async()=>({bytesRead:0})},1),/크기/);
 await assert.rejects(ws.readChunks(handle,-1),/크기/);
});

test('large UTF-8 writes remain atomic, allow multiple groups and undo',async()=>{
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-blocks-'));
 try{
  const dir=path.join(temp,'project'),cache=path.join(temp,'cache');
  await Promise.all([fs.mkdir(dir),fs.mkdir(cache)]);
  const file='fixture.txt';
  const original='x'.repeat(ws.chunkSize-1)+'가\n'+'z'.repeat(ws.chunkSize);
  const updated='y'.repeat(ws.chunkSize-2)+'🌊\n'+'q'.repeat(ws.chunkSize);
  await fs.writeFile(path.join(dir,file),original);
  assert.equal(await ws.read(dir,file),original);
  const changes=await ws.prepare(dir,[{path:file,content:updated}]);
  const ctrl=new AbortController();
  const ctx={signal:ctrl.signal,checkpoint:async()=>{},approve:async()=>true};
  await assert.rejects(ws.apply(dir,cache,changes,{...ctx,block:({file:actual,current,total})=>{
   assert.equal(actual,file);
   assert.equal(current,1);
   assert.equal(total,3);
   ctrl.abort();
  }}),{name:'AbortError'});
  assert.equal(await ws.read(dir,file),original);
  assert.deepEqual(await fs.readdir(dir),[file]);
  assert.deepEqual(await fs.readdir(cache),[]);
  ctx.signal=new AbortController().signal;
  const progress=[];
  await ws.apply(dir,cache,changes,{...ctx,block:event=>progress.push(event.current)});
  assert.deepEqual(progress,[1,2,3]);
  assert.equal(await ws.read(dir,file),updated);
  await ws.undo(dir,cache,ctx);
  assert.equal(await ws.read(dir,file),original);
  const huge='a'.repeat(8*1024*1024);
  assert.equal((await ws.prepare(dir,['a','b','c','d'].map(name=>({path:`${name}.txt`,content:huge})))).length,4);
  await fs.writeFile(path.join(dir,'invalid.txt'),Buffer.from([0xc3,0x28]));
  await assert.rejects(ws.read(dir,'invalid.txt'),/인코딩/);
 }finally{
  assert.equal(path.dirname(await fs.realpath(temp)),await fs.realpath(os.tmpdir()));
  await fs.rm(temp,{recursive:true});
  await assert.rejects(fs.stat(temp),{code:'ENOENT'});
 }
});

const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {appendFileSync}=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createHash}=require('node:crypto');
const test=require('node:test');
const {scan,transform}=require('../desktop/dev-stream.cjs');

const blockSize=192*1024;
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
async function fixture(work){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-stream-'));
 try{await work(dir);}finally{
  assert.equal(path.dirname(await fs.realpath(dir)),await fs.realpath(os.tmpdir()));
  await fs.rm(dir,{recursive:true});
  await assert.rejects(fs.stat(dir),{code:'ENOENT'});
 }
}

test('scan and exact streaming replacement above 8 MiB, crossing UTF-8 and block edges',()=>fixture(async dir=>{
 const file=path.join(dir,'sample.txt'),temp=path.join(dir,'result.tmp');
 const left='x'.repeat(blockSize-3);
 const original=`${left}🌊 alpha\n${'y'.repeat(9*1024*1024)}\nomega finish\n`;
 await fs.writeFile(file,original);
 const patches=[{before:'omega finish',after:'closing'},{before:'🌊 alpha',after:'🟢 new'}];
 const result=await scan(file,{query:'alpha omega alpha',patches});
 assert.equal(result.size,Buffer.byteLength(original));
 assert.equal(result.hash,digest(original));
 assert.equal(result.ops[0].at,blockSize-3);
 assert.ok(result.ops[1].at>8*1024*1024);
 assert.ok(result.excerpt.length<=6000);
 assert.match(result.excerpt,/alpha/);
 assert.match(result.excerpt,/omega/);
 const events=[];
 const expected=original.replace('🌊 alpha','🟢 new').replace('omega finish','closing');
 assert.deepEqual(await transform(file,result.ops,{temp,block:(current,total)=>events.push({current,total})}),
  {hash:digest(expected),size:Buffer.byteLength(expected)});
 assert.equal(events.length,Math.ceil(result.size/blockSize));
 assert.deepEqual(events.at(-1),{current:events.length,total:events.length});
 assert.equal(await fs.readFile(temp,'utf8'),expected);
 assert.equal(digest(await fs.readFile(file)),result.hash);
}));

test('rejects ambiguous, overlapping, unsafe and invalid input or output',()=>fixture(async dir=>{
 const file=path.join(dir,'source.txt'),temp=path.join(dir,'result.tmp');
 await fs.writeFile(file,'one two one');
 await assert.rejects(scan(file,{patches:[{before:'one',after:'x'}]}),/여러 번/);
 await assert.rejects(scan(file,{patches:[{before:'one two',after:'x'},{before:'two one',after:'y'}]}),/겹칩니다/);
 const bad=[
  'x'.repeat(blockSize-2)+'\0',
  'x'.repeat(blockSize-2)+'github_pat_'+'a'.repeat(16),
  'x'.repeat(blockSize-3)+'password'+(' '.repeat(blockSize*2))+'='+(' '.repeat(blockSize))+'123456',
  'x'.repeat(blockSize-3)+'-----BEGIN '+('A'.repeat(blockSize*2))+'PRIVATE KEY',
 ];
 for(const text of bad){
  await fs.writeFile(file,text);
  await assert.rejects(scan(file),/NUL|민감한 정보/);
 }
 await fs.writeFile(file,Buffer.concat([Buffer.alloc(blockSize-1,120),Buffer.from([0xf0,0x41])]));
 await assert.rejects(scan(file),/UTF-8/);
 await fs.writeFile(file,'prefix public text suffix');
 await assert.rejects(transform(file,[{at:7,before:'public text',after:'ghp_'+'x'.repeat(20)}],{temp}),/민감한 정보/);
 await assert.rejects(fs.stat(temp),{code:'ENOENT'});
 await assert.rejects(transform(file,[{at:7,before:'wrong',after:'right'}],{temp}),/내용이 변경/);
 await assert.rejects(fs.stat(temp),{code:'ENOENT'});
 await fs.link(file,temp);
 await assert.rejects(scan(file),/연결/);
 await assert.rejects(transform(file,[],{temp}),{code:'EEXIST'});
}));

test('cancellation and concurrent source writes remove only owned scratch output',()=>fixture(async dir=>{
 const file=path.join(dir,'source.txt'),temp=path.join(dir,'output.tmp');
 await fs.writeFile(file,'x'.repeat(blockSize*3));
 const control=new AbortController();
 await assert.rejects(transform(file,[],{temp,signal:control.signal,block:()=>control.abort()}),{name:'AbortError'});
 await assert.rejects(fs.stat(temp),{code:'ENOENT'});
 await assert.rejects(transform(file,[],{temp,block:current=>{if(current===1)appendFileSync(file,'external');}}),/원본 파일이 변경/);
 await assert.rejects(fs.stat(temp),{code:'ENOENT'});
 await fs.writeFile(temp,'existing');
 await assert.rejects(transform(file,[],{temp}),{code:'EEXIST'});
 assert.equal(await fs.readFile(temp,'utf8'),'existing');
}));

test('reverse transform restores deleted bytes at exact offsets and EOF',()=>fixture(async dir=>{
 const file=path.join(dir,'source.txt'),temp=path.join(dir,'result.tmp');
 await fs.writeFile(file,'가 middle');
 await assert.rejects(scan(file,{patches:[{before:'',after:'x'}]}),/교체문/);
 const ops=[{at:0,before:'',after:'start '},{at:3,before:'',after:' A'},{at:3,before:'',after:' B'},
  {at:Buffer.byteLength('가 middle'),before:'',after:' end'}];
 const expected='start 가 A B middle end';
 assert.deepEqual(await transform(file,ops,{temp}),{hash:digest(expected),size:Buffer.byteLength(expected)});
 assert.equal(await fs.readFile(temp,'utf8'),expected);
 await fs.writeFile(file,'');
 assert.deepEqual(await transform(file,[{at:0,before:'',after:'restored'}]),{hash:digest('restored'),size:8});
}));

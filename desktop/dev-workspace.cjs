'use strict';
const fs=require('node:fs/promises'),path=require('node:path');
const {createReadStream}=require('node:fs');
const {createInterface}=require('node:readline');
const os=require('node:os');
const {createHash,randomUUID}=require('node:crypto');
const {diff}=require('./dev-diff.cjs');
const stream=require('./dev-stream.cjs');
const chunkSize=192*1024,editsLimit=24*1024*1024;
// JSON may escape every input byte as a six-character sequence.
const journalLimit=6*editsLimit+1024*1024;
const locks=new Set();
const hash=s=>createHash('sha256').update(s).digest('hex');
const secret=/(?:-----BEGIN [^-\r\n]*PRIVATE KEY|(?:sk-|gh[pousr]_|github_pat_|AIza)[\w-]{15,}|AKIA[A-Z0-9]{16}|(?:password|secret|api[_-]?key|access[_-]?token|비밀번호)\s*[:=]\s*["']?[^\s"']{6,})/i;
const safeName=s=>typeof s==='string'&&s.length>0&&s.length<=112&&!/^[. ]|[. ]$|[\\/:*?"<>|\x00-\x1f\u202a-\u202e\u2066-\u2069]|^(?:con|nul|aux|prn|com\d|lpt\d)(?:\.|$)|^(?:node_modules|venv|dist|build|__pycache__|coverage)$|(?:^|[._ -])(?:private|password|credentials?|secrets?|tokens?|env|keys?)(?:[._ -]|$)/i.test(s);
const allowed=/\.(?:[cm]?[jt]sx?|html?|css|py|json|md|txt|toml|ya?ml|ps1|csv|xml|sql|svg|rs|go|java|c|cpp|h|cs|csproj|sln|sh)$|^(?:LICENSE|Dockerfile|Makefile)$/i;
const valid=rel=>typeof rel==='string'&&rel.length<250&&rel.split('/').every(safeName)&&allowed.test(rel.split('/').at(-1));
async function stat(p){try{return await fs.lstat(p);}catch(e){if(e.code!=='ENOENT')throw e;return null;}}
async function directory(p,create=false){
 if(!path.isAbsolute(p)||p.startsWith('\\\\'))throw Error('로컬 절대 경로만 허용됩니다.');
 const root=path.parse(p).root;let current=root;
 for(const name of path.relative(root,p).split(path.sep).filter(Boolean)){
  current=path.join(current,name);
  if(create&&!await stat(current))await fs.mkdir(current);
  const s=await fs.lstat(current);
  if(!s.isDirectory()||s.isSymbolicLink())throw Error('연결 폴더는 사용할 수 없습니다.');
 }
 return current;
}
async function regular(file){
 const s=await stat(file);if(!s)return null;
 if(s.isSymbolicLink()||!s.isFile()||s.nlink!==1)throw Error('연결 파일은 사용할 수 없습니다.');
 return s;
}
async function readJSON(file,missing,limit=6*1024*1024){
 const st=await regular(file);if(!st)return missing;
 if(st.size>limit)throw Error('개발 기록 크기 초과');
 return JSON.parse(await fs.readFile(file,'utf8'));
}
async function readChunks(handle,size,signal){
 if(!Number.isSafeInteger(size)||size<0)throw Error('파일 크기를 확인할 수 없습니다.');
 signal?.throwIfAborted();
 const bytes=Buffer.allocUnsafe(size);
 for(let offset=0;offset<size;){
  signal?.throwIfAborted();
  const {bytesRead}=await handle.read(bytes,offset,Math.min(chunkSize,size-offset),offset);
  if(bytesRead===0)throw Error('읽는 중에 파일 크기가 변경됐습니다.');
  offset+=bytesRead;
 }
 signal?.throwIfAborted();
 return bytes;
}
async function writeChunks(file,content,signal,progress){
 signal?.throwIfAborted();
 const bytes=Buffer.from(content);
 const handle=await fs.open(file,'wx',0o600);
 try{
  for(let offset=0;offset<bytes.length;){
   const end=Math.min(offset+chunkSize,bytes.length);
   while(offset<end){
    signal?.throwIfAborted();
    const {bytesWritten}=await handle.write(bytes,offset,end-offset,offset);
    if(bytesWritten===0)throw Error('임시 파일 쓰기가 중단되었습니다.');
    offset+=bytesWritten;
   }
   progress?.(Math.ceil(offset/chunkSize),Math.ceil(bytes.length/chunkSize));
  }
  signal?.throwIfAborted();
 }finally{await handle.close();}
}
async function atomic(file,content,signal){
 await regular(file);
 const temp=file+'.'+randomUUID()+'.tmp';
 try{await writeChunks(temp,content,signal);signal?.throwIfAborted();await fs.rename(temp,file);}
 finally{await fs.unlink(temp).catch(()=>{});}
}
const sameFile=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs;
async function inspect(dir,rel,signal){
 signal?.throwIfAborted();
 if(!valid(rel))throw Error('개발 대상 경로 또는 형식이 허용되지 않습니다.');
 const file=path.join(dir,rel);
 let p=await directory(dir);
 for(const part of rel.split('/').slice(0,-1)){
  p=path.join(p,part);const s=await stat(p);
  if(!s)return null;
  if(!s.isDirectory()||s.isSymbolicLink())throw Error('연결 경로는 거부했습니다.');
 }
 const st=await regular(file);if(!st)return null;
 return st;
}
async function sourceFor(dir,rel,signal,query){
 const st=await inspect(dir,rel,signal);
 if(!st)return null;
 if(st.size>chunkSize)return stream.scan(path.join(dir,rel),{signal,query});
 return read(dir,rel,signal);
}
async function read(dir,rel,signal){
 const st=await inspect(dir,rel,signal);if(!st)return null;
 const file=path.join(dir,rel);
 const handle=await fs.open(file,'r');
 let s;
 try{
  const opened=await handle.stat();
  if(!sameFile(st,opened)||opened.nlink!==1||!opened.isFile())throw Error('읽기 전 상태가 변경됐습니다.');
  const bytes=await readChunks(handle,opened.size,signal);
  if(!sameFile(opened,await handle.stat()))throw Error('읽는 중에 파일이 변경됐습니다.');
  s=bytes.toString('utf8');
 }finally{await handle.close();}
 const latest=await regular(file);
 if(!latest||!sameFile(st,latest))throw Error('읽는 중에 파일이 교체됐습니다.');
 if(s.includes('\0')||s.includes('\uFFFD')||secret.test(s))throw Error('민감한 정보 또는 지원하지 않는 인코딩입니다.');
 return s;
}
async function copySources(src,dest,ctx){
 src=await directory(src);
 if(!path.isAbsolute(dest))throw Error('사본 대상은 절대 경로여야 합니다.');
 const relative=path.relative(src,dest);
 if(!path.isAbsolute(relative)&&relative!=='..'&&!relative.startsWith('..'+path.sep))throw Error('원본 안에 사본을 만들 수 없습니다.');
 dest=await directory(dest,true);
 let skipped=0,count=0,bytes=0;
 const initial=await fs.statfs(dest);
 let available=initial.bavail*initial.bsize;
 async function walk(base){
  for await(const ent of await fs.opendir(path.join(src,base))){
   ctx.signal.throwIfAborted();await ctx.checkpoint();
   if(!safeName(ent.name)||ent.isSymbolicLink()){skipped++;continue;}
   const rel=base?base+'/'+ent.name:ent.name;
   if(ent.isDirectory()){await walk(rel);continue;}
   if(!valid(rel)||!ent.isFile()){skipped++;continue;}
   let text;try{text=await sourceFor(src,rel,ctx.signal,'');}catch{ctx.signal.throwIfAborted();skipped++;continue;}
   if(text===null)continue;
   const size=typeof text==='object'?text.size:Buffer.byteLength(text);
   if(size>available-32*1024*1024){
    const disk=await fs.statfs(dest);available=disk.bavail*disk.bsize;
    if(size>available-32*1024*1024)throw Error('프로젝트 사본을 만들 디스크 여유가 부족합니다.');
   }
   available-=size;
   if(typeof text==='object'){
    const to=path.join(dest,rel);
    await directory(path.dirname(to),true);
    const temp=to+'.'+randomUUID()+'.tmp';
    try{
     const copied=await stream.transform(path.join(src,rel),[],{signal:ctx.signal,temp});
     if(copied.hash!==text.hash)throw Error('사본 생성 중 원본 변경 감지');
     ctx.signal.throwIfAborted();await fs.link(temp,to);
    }finally{await fs.unlink(temp).catch(()=>{});}
    count++;bytes+=size;continue;
   }
   await write(dest,{file:rel,before:null,after:text},ctx.signal,ctx.block);count++;bytes+=size;
  }
 }
 await walk('');return {count,skipped,bytes};
}
const safeText=text=>typeof text==='string'&&!/[\0\uFFFD]/.test(text)&&Buffer.from(text).toString()===text&&!secret.test(text);
const changeSize=e=>e.ops?e.oldSize+e.newSize:Buffer.byteLength(e.before??'')+Buffer.byteLength(e.after??'');
async function preparePatch(dir,item,signal){
 const file=item.path,target=path.join(dir,file);
 if(!await inspect(dir,file,signal))throw Error('변경할 파일이 없습니다.');
 const current=await stream.scan(target,{signal,patches:item.patches});
 if(current.hash!==item.sourceHash)throw Error('분석 후 변경된 파일 · '+file);
 const result=await stream.transform(target,current.ops,{signal});
 return {file,before:current.hash,after:result.hash,oldSize:current.size,newSize:result.size,ops:current.ops};
}
async function prepare(dir,files,signal){
 if(!Array.isArray(files)||!files.length)throw Error('변경할 파일을 지정하세요.');
 const edits=[],seen=new Set();
 for(const item of files){
  if(!valid(item?.path)||!(Array.isArray(item.patches)||safeText(item.content)))throw Error('변경안에 허용되지 않는 파일이나 민감한 내용이 있습니다.');
  const key=item.path.toLowerCase();if(seen.has(key))throw Error('파일 중복 변경 차단');seen.add(key);
  if(item.patches){
   const edit=await preparePatch(dir,item,signal);
   if(edit.before!==edit.after)edits.push(edit);
   continue;
  }
  const before=await read(dir,item.path,signal);
  if(before!==item.content){
   const edit={file:item.path,before,after:item.content};
   edits.push(edit);
  }
 }
 if(!edits.length)throw Error('변경할 내용이 없습니다.');
 return edits;
}
function reverse(e){
 const inverse={file:e.file,before:e.after,after:e.before};
 if(!e.ops)return inverse;
 let delta=0;
 const ops=e.ops.map(({at,before,after})=>{
  const result={at:at+delta,before:after,after:before};
  delta+=Buffer.byteLength(after)-Buffer.byteLength(before);
  return result;
 });
 return {...inverse,ops,oldSize:e.newSize,newSize:e.oldSize};
}
function validateEdits(edits){
 if(!Array.isArray(edits))throw Error('개발 변경 기록의 파일 목록이 유효하지 않습니다.');
 const seen=new Set();
 for(const e of edits){
  const key=typeof e?.file==='string'?e.file.toLowerCase():'';
  if(!valid(e?.file)||seen.has(key)||e.before===e.after||[e.before,e.after].some(text=>text!==null&&!safeText(text)))throw Error('개발 변경 기록이 유효하지 않습니다.');
  seen.add(key);
  if(e.ops!==undefined){
   if(!Array.isArray(e.ops)||!e.ops.length||e.ops.length>24||![e.before,e.after].every(h=>/^[a-f0-9]{64}$/.test(h))||
      ![e.oldSize,e.newSize].every(n=>Number.isSafeInteger(n)&&n>=0))throw Error('부분 변경 기록 오류');
   let end=0,size=e.oldSize;
   for(const op of e.ops){
    if(!Number.isSafeInteger(op?.at)||op.at<end||!safeText(op.before)||!safeText(op.after))throw Error('부분 변경 기록 오류');
    end=op.at+Buffer.byteLength(op.before);
    size+=Buffer.byteLength(op.after)-Buffer.byteLength(op.before);
   }
   if(end>e.oldSize||size!==e.newSize)throw Error('변경 크기 기록 오류');
  }
 }
 for(const file of seen){
  const parts=file.split('/');
  while(parts.length>1){parts.pop();if(seen.has(parts.join('/')))throw Error('같은 경로를 파일과 폴더로 동시에 변경할 수 없습니다.');}
 }
}
function journalText(value){
 const json=JSON.stringify(value);
 if(Buffer.byteLength(json)>journalLimit)throw Error('개발 변경 기록 크기가 한도를 초과합니다.');
 return json;
}
const journalName=/^journal-[a-f0-9-]{36}\.jsonl$/;
async function readRecord(file){
 const data=await readJSON(file,null,journalLimit);
 if(!data)return null;
 if(Array.isArray(data))return {mode:'apply',edits:data};
 if(![1,2].includes(data.version)||!['apply','undo','rollback'].includes(data.mode))throw Error('중단 기록 버전을 확인할 수 없습니다.');
 if(data.version===1)return data;
 if(!journalName.test(data.data)||!Number.isSafeInteger(data.count)||!/^[a-f0-9]{64}$/.test(data.digest))throw Error('분할 기록 참조가 유효하지 않습니다.');
 const full=path.join(path.dirname(file),data.data);
 const info=await regular(full);
 if(!info)throw Error('분할 변경 기록이 없습니다.');
 if(info.size>os.freemem()/3)throw Error('분할 변경 기록을 다시 읽을 메모리 여유가 부족합니다.');
 const input=createReadStream(full,{encoding:'utf8',highWaterMark:chunkSize});
 const lines=createInterface({input,crlfDelay:Infinity});
 const digest=createHash('sha256'),edits=[];
 try{
  for await(const line of lines){
   if(Buffer.byteLength(line)>journalLimit)throw Error('개별 변경 기록 크기가 한도를 초과했습니다.');
   digest.update(line+'\n');edits.push(JSON.parse(line));
  }
 }finally{lines.close();input.destroy();}
 if(edits.length!==data.count||digest.digest('hex')!==data.digest)throw Error('분할 변경 기록의 무결성을 확인할 수 없습니다.');
 return {...data,edits};
}
const pending=readRecord;
async function publishJournal(file,mode,edits,signal){
 const weight=edits.reduce((sum,e)=>sum+(e.ops?e.ops.reduce((n,op)=>n+changeSize(op),0):changeSize(e)),0);
 if(edits.length<=96&&weight<=editsLimit){
  await atomic(file,journalText({version:1,mode,edits}),signal);
  return null;
 }
 const name='journal-'+randomUUID()+'.jsonl',target=path.join(path.dirname(file),name);
 const disk=await fs.statfs(path.dirname(file));
 if(disk.bavail*disk.bsize<weight+edits.length*1024+32*1024*1024)throw Error('변경 기록을 저장할 디스크 여유가 부족합니다.');
 const handle=await fs.open(target,'wx',0o600),digest=createHash('sha256');
 let written=false;
 try{
  for(const edit of edits){
   signal?.throwIfAborted();
   const bytes=Buffer.from(journalText(edit)+'\n');digest.update(bytes);
   for(let offset=0;offset<bytes.length;){
    signal?.throwIfAborted();
    const {bytesWritten}=await handle.write(bytes,offset,Math.min(chunkSize,bytes.length-offset));
    if(!bytesWritten)throw Error('분할 변경 기록 쓰기에 실패했습니다.');offset+=bytesWritten;
   }
  }
  await handle.sync();
  const marker={version:2,mode,data:name,count:edits.length,digest:digest.digest('hex')};
  await atomic(file,JSON.stringify(marker),signal);
  written=true;
  return marker;
 }finally{
  await handle.close();
  if(!written)await fs.unlink(target);
 }
}
async function releaseJournal(cache,record){
 if(record?.version!==2||!journalName.test(record.data))return;
 for(const pointer of ['pending.json','restore.json']){
  const data=await readJSON(path.join(cache,pointer),null,journalLimit);
  if(data?.version===2&&data.data===record.data)return;
 }
 const file=path.join(cache,record.data);
 if(await regular(file))await fs.unlink(file);
}
function batches(edits){
 const groups=[];
 const budget=Math.max(chunkSize,Math.min(editsLimit,Math.floor(os.freemem()/32)));
 for(const edit of edits){
  const patch=edit.ops?edit.ops.map(op=>'바이트 위치 '+op.at+' · '+diff({file:edit.file,before:op.before,after:op.after})).join('\n'):diff(edit);
  let group=groups.at(-1);
  if(!group||group.items.length===12||group.size+patch.length+2>65000||group.bytes+changeSize(edit)>budget){group={items:[],size:0,bytes:0};groups.push(group);}
  group.bytes+=changeSize(edit);
  group.size+=patch.length+(group.items.length?2:0);
  group.items.push({edit,patch});
 }
 return groups.map(group=>group.items);
}
async function actualValue(dir,e,signal){
 if(!e.ops)return read(dir,e.file,signal);
 if(!await inspect(dir,e.file,signal))return null;
 return (await stream.scan(path.join(dir,e.file),{signal})).hash;
}
async function verify(dir,edits,allowApplied,signal){
 for(const e of edits){
  const actual=await actualValue(dir,e,signal);
  if(actual!==e.before&&!(allowApplied&&actual===e.after))throw Error('외부 변경을 보호하기 위해 중단했습니다. '+e.file);
 }
}
async function write(dir,edit,signal,block){
 const {file,before,after}=edit;
 const target=path.join(dir,file);
 if(await actualValue(dir,edit,signal)!==before)throw Error('외부 변경 감지 · '+file);
 signal?.throwIfAborted();
 if(after===null){await fs.unlink(target);return;}
 await directory(path.dirname(target),true);
 const temp=target+'.'+randomUUID()+'.tmp';
 try {
  const progress=block?(current,total)=>block({file,current,total}):undefined;
  if(edit.ops){
   const output=await stream.transform(target,edit.ops,{signal,temp,block:progress});
   if(output.hash!==after||output.size!==edit.newSize)throw Error('부분 저장 검증 실패');
  }else await writeChunks(temp,after,signal,progress);
  if(await actualValue(dir,edit,signal)!==before)throw Error('외부 변경 감지 · '+file);
  signal?.throwIfAborted();
  if(before===null)await fs.link(temp,target);
  else await fs.rename(temp,target);
 }finally{await fs.unlink(temp).catch(()=>{});}
}
async function transaction(dir,cache,record,ctx,{existing=false,replace=false,title}={}){
 const {edits,mode}=record;
 validateEdits(edits);
 const journal=path.join(cache,'pending.json'),last=path.join(cache,'restore.json');
 const previous=await readJSON(last,null,journalLimit);
 const replaced=replace?await readJSON(journal,null,journalLimit):null;
 let marker=record.version===2?{version:2,mode,data:record.data,count:record.count,digest:record.digest}:null;
 const groups=batches(edits);
 const detail=groups.flat().map(item=>item.patch).join('\n\n');
 await verify(dir,edits,existing,ctx.signal);
 ctx.signal.throwIfAborted();
 if(!await ctx.approve(title,dir+'\n'+(detail||'변경되지 않은 작업 기록만 정리합니다.')))throw Error('변경 승인을 거절했습니다.');
 await ctx.checkpoint();
 ctx.signal.throwIfAborted();
 await verify(dir,edits,existing,ctx.signal);
 await ctx.validateSnapshot?.(edits,mode);
 ctx.signal.throwIfAborted();
 if(!existing||replace)marker=await publishJournal(journal,mode,edits,ctx.signal);
 const done=[];
 let completed=0;
 try{
  for(const [index,group] of groups.entries()){
   for(const {edit:e} of group){
    ctx.signal.throwIfAborted();await ctx.checkpoint();ctx.signal.throwIfAborted();
    if(!existing||await actualValue(dir,e,ctx.signal)!==e.after){
     ctx.file?.(e.file);
     ctx.signal.throwIfAborted();
     await write(dir,e,ctx.signal,ctx.block);done.push(e);
    }
    if(await actualValue(dir,e,ctx.signal)!==e.after)throw Error('저장 결과 불일치 · '+e.file);
    ctx.batch?.({current:index+1,total:groups.length,completed:++completed,count:edits.length,file:e.file});
   }
  }
  await verify(dir,edits.map(reverse),false,ctx.signal);
  ctx.signal.throwIfAborted();
  if(mode!=='rollback')await atomic(last,journalText(mode==='apply'?(marker||edits):[]),ctx.signal);
 }catch(error){
  let failed=false;
  for(const item of done.reverse()){
   try{await write(dir,reverse(item));}catch{failed=true;}
  }
  ctx.rollback?.(failed?'일부 복구 미확인 · 중단 복구 필요':`이번 적용 ${done.length}개 복구 · 전체 ${edits.length}개`);
  if(failed)throw Error('외부 변경을 보존했습니다. 남은 파일은 중단 복구에서 다시 확인하세요.');
  if(!existing){await fs.unlink(journal);await releaseJournal(cache,marker);}
  throw error;
 }
 // Keep the replayable record until the project history and draft agree with disk.
 await releaseJournal(cache,previous);
 await ctx.committed?.(edits,detail,mode);
 await fs.unlink(journal);
 await releaseJournal(cache,marker);
 await releaseJournal(cache,replaced);
 return detail;
}
async function locked(dir,cache,work){
 await directory(dir);await directory(cache);
 const keys=[dir,cache].map(item=>path.resolve(item).toLowerCase());
 if(keys.some(key=>locks.has(key)))throw Error('같은 프로젝트의 개발 변경이 진행 중입니다.');
 for(const key of keys)locks.add(key);
 try{return await work(path.join(cache,'pending.json'));}finally{for(const key of keys)locks.delete(key);}
}
async function apply(dir,cache,edits,ctx,restore=false){
 return locked(dir,cache,async journal=>{
  if(await stat(journal))throw Error('확인 중인 이전 변경이 있습니다. 먼저 중단 복구를 요청하세요.');
  if(!edits?.length)throw Error('변경할 내용이 없습니다.');
  return transaction(dir,cache,{edits,mode:restore?'undo':'apply'},ctx,{title:restore?'체크포인트 복구':'개발 사본 변경'});
 });
}
async function resume(dir,cache,ctx){
 return locked(dir,cache,async journal=>{
  const record=await pending(journal);
  if(!record?.edits?.length)throw Error('이어서 적용할 중단 기록이 없습니다.');
  const detail=await transaction(dir,cache,record,ctx,{existing:true,title:'중단된 작업 이어서 적용'});
  return {detail,edits:record.edits};
 });
}
async function undo(dir,cache,ctx){
 return locked(dir,cache,async journal=>{
  const record=await pending(journal);
  if(record&&record.mode!=='apply')return transaction(dir,cache,record,ctx,{existing:true,title:'중단된 작업 복구'});
  const edits=record?.edits||(await readRecord(path.join(cache,'restore.json')))?.edits||[];
  validateEdits(edits);
  if(!edits.length)throw Error('복구할 변경이 없습니다.');
  const revert=edits.map(reverse);
  return transaction(dir,cache,{edits:revert,mode:record?'rollback':'undo'},ctx,
   {existing:true,replace:true,title:record?'중단된 작업 복구':'체크포인트 복구'});
 });
}
module.exports={sourceFor,chunkSize,readChunks,hash,valid,secret,safeName,stat,read,directory,regular,atomic,readJSON,copySources,diff,prepare,apply,undo,resume};


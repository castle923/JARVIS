'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {TextDecoder}=require('node:util');

const chunkSize=192*1024;
const check=signal=>signal?.throwIfAborted();
const identity=(a,b)=>a.dev===b.dev&&a.ino===b.ino;
const unchanged=(a,b)=>identity(a,b)&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs;

function absolute(file){
 if(typeof file!=='string'||!path.isAbsolute(file)||file.startsWith('\\\\')||file.includes('\0'))throw Error('로컬 절대 파일 경로가 필요합니다.');
 return path.resolve(file);
}
async function regular(file){
 const stat=await fs.lstat(file);
 if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||path.relative(file,await fs.realpath(file)))throw Error('연결된 파일은 사용할 수 없습니다.');
 return stat;
}
async function source(file,signal,consume){
 file=absolute(file);check(signal);
 const before=await regular(file),handle=await fs.open(file,'r');
 try{
  const initial=await handle.stat();
  if(!unchanged(before,initial)||!initial.isFile()||initial.nlink!==1||!Number.isSafeInteger(initial.size))throw Error('파일 상태를 확인하지 못했습니다.');
  const buffer=Buffer.allocUnsafe(chunkSize);
  for(let position=0;position<initial.size;){
   const length=Math.min(chunkSize,initial.size-position);
   let filled=0;
   while(filled<length){
    check(signal);
    const {bytesRead}=await handle.read(buffer,filled,length-filled,position+filled);
    if(!bytesRead)throw Error('읽는 중에 파일 크기가 변경됐습니다.');
    filled+=bytesRead;
   }
   await consume(buffer.subarray(0,length),position,initial.size);
   position+=length;
  }
  check(signal);
  if(!unchanged(initial,await handle.stat())||!unchanged(initial,await regular(file)))throw Error('작업 중 원본 파일이 변경됐습니다.');
  return initial.size;
 }finally{await handle.close();}
}

function guard(onText){
 const {secret}=require('./dev-workspace.cjs');
 const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
 let tail='',pemTail='',pemOpen=false;
 return (bytes,last=false)=>{
  let text;
  try{text=decoder.decode(bytes,{stream:!last});}catch{throw Error('지원하지 않는 UTF-8 인코딩입니다.');}
  if(/[\0\uFFFD]/.test(text))throw Error('NUL 또는 지원하지 않는 UTF-8 인코딩입니다.');
  if(!text)return;
  const normalized=(tail+text.replace(/\s+/g,' ')).replace(/ {2,}/g,' ');
  const joined=pemTail+text;
  const firstBreak=text.search(/[-\r\n]/);
  const beforeBreak=firstBreak<0?text:text.slice(0,firstBreak);
  if(secret.test(normalized)||secret.test(joined)||(pemOpen&&/PRIVATE KEY/i.test(pemTail+beforeBreak)))throw Error('민감한 정보가 포함된 파일입니다.');
  const opening=joined.match(/-----BEGIN [^-\r\n]*$/i);
  pemOpen=!!opening||(pemOpen&&firstBreak<0);
  pemTail=joined.slice(-32);
  tail=normalized.slice(-192);
  onText?.(text);
 };
}

function excerpts(query){
 const wanted=[...new Set((String(query).toLowerCase().match(/[\p{L}\p{N}_-]{2,80}/gu)||[]))].slice(0,40);
 const matches=[];
 let prefix='',tail='';
 function add(text){
  if(prefix.length<6000)prefix=(prefix+text).slice(0,6000);
  if(!wanted.length)return;
  const joined=tail+text,folded=joined.toLowerCase();
  for(let i=wanted.length-1;i>=0;i--){
   const index=folded.indexOf(wanted[i]);
   if(index<0)continue;
   const snippet=joined.slice(Math.max(0,index-150),index+wanted[i].length+150).trim();
   if(snippet&&!matches.some(prev=>prev.toLowerCase().includes(wanted[i])))matches.push(snippet);
   wanted.splice(i,1);
  }
  tail=joined.slice(-120);
 }
 return {add,text:()=>matches.length?matches.join('\n…\n').slice(0,6000):prefix};
}

function encode(text,empty){
 if(typeof text!=='string'||(!empty&&!text.length)||/[\0\uFFFD]/.test(text))throw Error('교체문은 유효한 UTF-8 텍스트여야 합니다.');
 const bytes=Buffer.from(text);
 if(bytes.toString()!==text)throw Error('교체문의 UTF-8 인코딩이 유효하지 않습니다.');
 return bytes;
}
function patchesFor(items,allowInsertion=false){
 if(!Array.isArray(items))throw Error('교체 대상 목록이 필요합니다.');
 return items.map(item=>({before:item?.before,after:item?.after,needle:encode(item?.before,allowInsertion),replacement:encode(item?.after,true)}));
}

async function scan(file,{signal,query='',patches}={}){
 const choices=patches===undefined?[]:patchesFor(patches);
 if(new Set(choices.map(item=>item.before)).size!==choices.length)throw Error('중복 교체 대상을 지정했습니다.');
 const padding=choices.reduce((max,item)=>Math.max(max,item.needle.length-1),0);
 let tail=Buffer.alloc(0);
 const excerpt=excerpts(query),read=guard(excerpt.add),hash=createHash('sha256');
 const size=await source(file,signal,(bytes,position)=>{
  read(bytes);hash.update(bytes);
  if(!choices.length)return;
  const data=tail.length?Buffer.concat([tail,bytes]):bytes;
  for(const item of choices){
   check(signal);
   const start=Math.max(0,tail.length-item.needle.length+1);
   const found=data.indexOf(item.needle,start);
   if(found===-1)continue;
   if(item.at!==undefined||data.indexOf(item.needle,found+1)!==-1)throw Error('같은 교체 대상이 여러 번 나와 위치를 특정할 수 없습니다.');
   item.at=position-tail.length+found;
  }
  tail=padding?Buffer.from(data.subarray(-padding)):Buffer.alloc(0);
 });
 read(undefined,true);check(signal);
 const result={hash:hash.digest('hex'),size,excerpt:excerpt.text()};
 if(patches!==undefined){
  if(choices.some(item=>item.at===undefined))throw Error('교체 대상을 원본에서 찾지 못했습니다.');
  choices.sort((a,b)=>a.at-b.at);
  for(let i=1;i<choices.length;i++)if(choices[i-1].at+choices[i-1].needle.length>choices[i].at)throw Error('교체 영역이 서로 겹칩니다.');
  result.ops=choices.map(({at,before,after})=>({at,before,after}));
 }
 return result;
}

async function transform(file,ops,{signal,temp,block}={}){
 file=absolute(file);
 if(temp!==undefined)temp=absolute(temp);
 const changes=patchesFor(ops,true);
 let end=0;
 for(let i=0;i<changes.length;i++){
  const at=ops[i].at;
  if(!Number.isSafeInteger(at)||at<end||!Number.isSafeInteger(at+changes[i].needle.length))throw Error('교체 위치가 겹치거나 올바르지 않습니다.');
  changes[i].at=at;
  end=at+changes[i].needle.length;
 }
 const input=guard(),output=guard(),hash=createHash('sha256');
 let handle,owned,completed=false,index=0,matched=0,size=0;
 async function emit(bytes){
  for(let offset=0;offset<bytes.length;){
   check(signal);
   const section=bytes.subarray(offset,offset+chunkSize);
   output(section);hash.update(section);
   if(handle){
    let written=0;
    while(written<section.length){
     check(signal);
     const {bytesWritten}=await handle.write(section,written,section.length-written,size+written);
     if(!bytesWritten)throw Error('임시 파일 쓰기가 중단되었습니다.');
     written+=bytesWritten;
    }
   }
   size+=section.length;offset+=section.length;
  }
 }
 try{
  check(signal);
  if(temp!==undefined){handle=await fs.open(temp,'wx',0o600);owned=await handle.stat();await regular(temp);}
  const inputSize=await source(file,signal,async(bytes,position,total)=>{
   input(bytes);
   for(let offset=0;offset<bytes.length;){
    const op=changes[index],at=position+offset;
    if(!op||at<op.at){
     const end=op?Math.min(bytes.length,op.at-position):bytes.length;
     await emit(bytes.subarray(offset,end));offset=end;continue;
    }
    if(at!==op.at+matched)throw Error('원본 교체 위치가 달라졌습니다.');
    const length=Math.min(bytes.length-offset,op.needle.length-matched);
    if(!bytes.subarray(offset,offset+length).equals(op.needle.subarray(matched,matched+length)))throw Error('교체할 원본 내용이 변경됐습니다.');
    matched+=length;offset+=length;
    if(matched===op.needle.length){await emit(op.replacement);matched=0;index++;}
   }
   block?.(Math.floor(position/chunkSize)+1,Math.ceil(total/chunkSize));
  });
  while(index<changes.length&&changes[index].at===inputSize&&!changes[index].needle.length){
   await emit(changes[index].replacement);index++;
  }
  if(index!==changes.length)throw Error('교체 영역이 원본 파일 범위를 벗어납니다.');
  input(undefined,true);output(undefined,true);check(signal);
  if(handle){
   const actual=await handle.stat();
   if(actual.size!==size||!unchanged(actual,await regular(temp)))throw Error('임시 파일이 변경됐습니다.');
   await handle.close();handle=null;
  }
  check(signal);completed=true;
  return {hash:hash.digest('hex'),size};
 }finally{
  if(handle)await handle.close();
  if(owned&&!completed){
   const actual=await fs.lstat(temp).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
   if(actual&&identity(actual,owned)&&actual.nlink===1)await fs.unlink(temp);
  }
 }
}

module.exports={scan,transform};

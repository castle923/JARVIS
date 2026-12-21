'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),{randomUUID,createHash}=require('node:crypto');
const digest=data=>createHash('sha256').update(data).digest('hex');
function artifacts(dir,storage){
 const file=path.join(dir,'artifacts.enc');
 async function read(){
  let info;
  try{info=await fs.lstat(file);}catch(e){if(e.code==='ENOENT')return [];throw e;}
  if(!info.isFile()||info.nlink!==1||info.isSymbolicLink()||info.size>2097152)throw Error('invalid catalog');
  return JSON.parse(storage.decryptString(await fs.readFile(file)));
 }
 async function matches(row){
  try{
   if(!path.isAbsolute(row.file)||row.file.startsWith('\\\\')||path.extname(row.file).toLowerCase()!=='.txt')return false;
   const real=await fs.realpath(row.file),info=await fs.lstat(row.file);
   if(!info.isFile()||info.nlink!==1||info.isSymbolicLink()||real!==row.real||info.size!==row.bytes)return false;
   return digest(await fs.readFile(row.file))===row.hash;
  }catch{return false;}
 }
 async function add(file,text,scope,taskId){
  if(!storage.isEncryptionAvailable()||!text||typeof text!=='string'||text.length>100000)throw Error('invalid document');
  const rows=await read();
  const item={id:randomUUID(),scope,taskId,file,real:await fs.realpath(file),name:path.basename(file),at:new Date().toISOString(),hash:digest(text),bytes:Buffer.byteLength(text)};
  if(!await matches(item))throw Error('changed');
  item.version=1+(rows.find(r=>r.real===item.real&&r.scope===scope)?.version||0);
  const tmp=fileForTemp();
  try{await fs.writeFile(tmp,storage.encryptString(JSON.stringify([item,...rows].slice(0,500))),{flag:'wx',mode:0o600});await fs.rename(tmp,path.join(dir,'artifacts.enc'));}
  finally{await fs.rm(tmp,{force:true});}
  return item.id;
 }
 const fileForTemp=()=>file+'.'+randomUUID();
 async function list(scope){
  const rows=(await read()).filter(r=>r.scope===scope).slice(0,20);
  return Promise.all(rows.map(async r=>({id:r.id,name:r.name,taskId:r.taskId,at:r.at,version:r.version,verified:await matches(r)})));
 }
 async function open(id,scope,pc){
  const item=(await read()).find(r=>r.id===id&&r.scope===scope);
  if(!item||!await matches(item))return {message:'파일이 변경되었거나 사라져 열지 않았습니다.'};
  if(!await pc.approve('저장 문서 다시 열기',item.file))return {message:'취소했습니다.'};
  if(!await matches(item))return {message:'승인 중 변경되어 열지 않았습니다.'};
  pc.signal.throwIfAborted();
  return {message:await pc.shell.openPath(item.file)?'문서를 열지 못했습니다.':'문서 열기를 요청했습니다.'};
 }
 return {add,list,open};
}
module.exports={artifacts};
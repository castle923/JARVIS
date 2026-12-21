'use strict';
const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto');
function createConversation(state,safeStorage){
 const file=path.join(state,'conversation.enc');
 function available(){
  if(!safeStorage?.isEncryptionAvailable())throw Error('계정 암호화를 사용할 수 없습니다.');
 }
 function valid(r){
  return r&&typeof r.question==='string'&&typeof r.text==='string'&&typeof r.kind==='string'&&typeof r.eligible==='boolean';
 }
 function list(){
  let st;
  try{st=fs.lstatSync(file);}catch(e){if(e.code==='ENOENT')return [];throw e;}
  if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1)throw Error('기록 파일을 확인할 수 없습니다.');
  available();
  const data=JSON.parse(safeStorage.decryptString(fs.readFileSync(file)));
  if(!Array.isArray(data)||!data.every(valid))throw Error('대화 기록이 올바르지 않습니다.');
  return data;
 }
 function save(records){
  available();
  const encrypted=safeStorage.encryptString(JSON.stringify(records));
  if(!Buffer.isBuffer(encrypted)||!encrypted.length)throw Error('암호화에 실패했습니다.');
  fs.mkdirSync(state,{recursive:true,mode:0o700});
  const tmp=path.join(state,'conversation-'+randomUUID()+'.tmp');
  let fd;
  try{
   fd=fs.openSync(tmp,'wx',0o600);fs.writeFileSync(fd,encrypted);fs.fsyncSync(fd);
   fs.closeSync(fd);fd=undefined;
   fs.renameSync(tmp,file);
  }finally{
   if(fd!==undefined)fs.closeSync(fd);
   try{fs.unlinkSync(tmp);}catch(e){if(e.code!=='ENOENT')throw e;}
  }
 }
 function append(record){
  if(!valid(record))throw Error('대화 기록 형식이 올바르지 않습니다.');
  const records=list();
  records.push({question:record.question,text:record.text,kind:record.kind,eligible:record.eligible,
    ...(record.scope?{scope:record.scope}:{}),
    ...(record.kind==='live'&&record.usage?{usage:record.usage}:{}),
    ...(record.incomplete?{incomplete:record.incomplete}:{})});
  save(records);
 }
 function reset(scope=''){save(list().filter(r=>(r.scope||'')!==scope));}
 function history(kind,scope=''){
  return list().filter(r=>(r.scope||'')===scope&&r.eligible&&r.kind===kind&&r.question.trim()&&r.text.trim()).slice(-12)
   .flatMap(r=>[{role:'user',content:r.question},{role:'assistant',content:kind==='model'?r.text.slice(-100000):r.text}]);
 }
 return {list,append,reset,history};
}
module.exports={createConversation};

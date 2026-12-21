'use strict';
const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto');
function journal(root,storage){
 const file=path.join(root,'latest-run.enc');
 let run,active=false,failed=false;
 function snapshot(){
  if(!run){
   try{
    const st=fs.lstatSync(file);
    if(!st.isFile()||st.nlink!==1||st.size>131072)throw Error('journal');
    run=JSON.parse(storage.decryptString(fs.readFileSync(file)));
    if(run.state==='running')run.state='중단됨 · 결과 재확인 필요';
   }catch(e){if(e.code==='ENOENT')return null;throw Error('작업 기록 읽기 실패');}
  }
  return structuredClone(run);
 }
 function event({stage,tool='',index,total,state='running',attempt}){
  if(!active)return;
  const valid=s=>typeof s==='string'&&/^[가-힣A-Za-z0-9 _·.-]{1,48}$/.test(s)?s:'';
  const number=n=>Number.isSafeInteger(n)&&n>0?n:undefined;
  const at=new Date().toISOString();
  run.updated=at;
  run.events.push({at,stage:valid(stage),tool:valid(tool),index:number(index),total:number(total),state:valid(state),attempt:number(attempt)});
  run.events=run.events.slice(-100);
  const tmp=file+'.'+randomUUID();
  try{
   if(!storage.isEncryptionAvailable())throw Error();
   const data=storage.encryptString(JSON.stringify(run));
   fs.writeFileSync(tmp,data,{flag:'wx',mode:0o600});
   fs.renameSync(tmp,file);
  }catch{failed=true;run.persistenceError=true;}
  finally{try{fs.rmSync(tmp,{force:true});}catch{failed=true;}}
 }
 function start(){
  run={id:randomUUID(),state:'running',events:[]};active=true;failed=false;
  event({stage:'input'});
 }
 function finish(state,pending){
  if(!active)return;
  run.state=state;
  event({stage:'cleanup',tool:'온라인 CLI',state:pending?'종료 대기':'진행 중 없음'});
  active=false;
  return !failed;
 }
 return {start,event,snapshot,finish};
}
module.exports={journal};

'use strict';
const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto');
const {usageSummary}=require('./live-models.cjs');
const day=d=>[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
const limit=100;
function budget(state,storage,clock=()=>new Date()){
 const file=path.join(state,'live-budget.enc');
 function read(){
  try{
   const s=fs.lstatSync(file);
   if(!s.isFile()||s.nlink!==1||s.isSymbolicLink())throw Error('budget');
  }catch(e){if(e.code==='ENOENT')return [];throw e;}
  const rows=JSON.parse(storage.decryptString(fs.readFileSync(file)));
  if(!Array.isArray(rows)||rows.some(r=>!r.day||!Number.isFinite(r.hold)||r.hold<0||!(r.costUsd===null||Number.isFinite(r.costUsd)&&r.costUsd>=0)))throw Error('budget');
  return rows;
 }
 function save(rows){
  const tmp=file+'.'+randomUUID();
  const data=storage.encryptString(JSON.stringify(rows));
  if(!Buffer.isBuffer(data)||!data.length)throw Error('budget');
  try{fs.writeFileSync(tmp,data,{flag:'wx',mode:0o600,flush:true});fs.renameSync(tmp,file);}
  finally{fs.rmSync(tmp,{force:true});}
 }
 function summary(model,rows=read(),now=clock()){
  const date=day(now),month=date.slice(0,7);
  const current=rows.filter(r=>r.day.startsWith(month));
  const cost=r=>r.costUsd??r.hold;
  const sum=rs=>rs.reduce((s,r)=>s+cost(r),0);
  const spent=sum(current),percent=spent*100/limit;
  return {model,month,limit,spent,today:sum(current.filter(r=>r.day===date)),remaining:Math.max(0,limit-spent),percent,
    threshold:[100,95,90,75,50].find(t=>percent>=t)||0,unknown:current.some(r=>r.costUsd===null),
    recent:rows.slice(-20).reverse().map(({id,hold,day,...r})=>r)};
 }
 function reserve(model,messages,system,maxTokens,group){
  const now=clock(),rows=read();
  // Conservative allowance for text bytes and protocol framing. No automatic prompt caching.
  const input_tokens=Buffer.byteLength(JSON.stringify([messages,system]))+1024+messages.length*64;
  const hold=usageSummary(model,[{input_tokens,output_tokens:maxTokens}]).costUsd;
  if(hold===null)throw Error('단가 미확인 모델입니다. Live 요청을 중단했습니다.');
  if(hold>summary(model,rows,now).remaining)throw Error('월 예산 잔여액으로 최대 요청 비용을 충당할 수 없습니다. Live 요청을 중단했습니다.');
  const id=randomUUID();
  rows.push({id,group,day:day(now),at:now.toISOString(),model,hold,costUsd:null,requests:1,input:null,output:null,cacheRead:0,cacheWrite:0,extraUsd:0});
  save(rows);
  return (usage,rejected=false)=>{
   const all=read(),row=all.find(r=>r.id===id);
   if(!row)throw Error('budget');
   if(rejected){save(all.filter(r=>r!==row));return;}
   const count=n=>Number.isSafeInteger(n)&&n>=0?n:0;
   Object.assign(row,usageSummary(model,[usage]),{cacheRead:count(usage.cache_read_input_tokens),cacheWrite:count(usage.cache_creation_input_tokens)});
   const first=all.find(r=>r.group===group&&r.day===row.day);
   if(first!==row&&first.costUsd!==null&&row.costUsd!==null){
    for(const k of ['input','output','requests','cacheRead','cacheWrite','costUsd'])first[k]+=row[k];
    first.extraUsd=row.costUsd;
    all.splice(all.indexOf(row),1);
   }
   save(all);
  };
 }
 return {summary,reserve};
}
module.exports={budget};

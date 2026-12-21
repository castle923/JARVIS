'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const reads=new Set(['monitors','volume','tool_status','cpu']);
const known=new Set([...reads,'windows','open','focus','minimize','maximize','restore','move','resize','close','type','vision','play','pause','recent','summarize','save','reopen','status','search','digest']);
function createGoals({dir,encrypt,decrypt}){
 if(typeof encrypt!=='function'||typeof decrypt!=='function')throw Error('암호화 저장소가 필요합니다.');
 let queue=Promise.resolve();
 const locked=fn=>{const next=queue.then(fn,fn);queue=next.catch(()=>{});return next;};
 function target(id){if(!/^[a-f0-9]{32}$/.test(id))throw Error('목표 ID 오류');return path.join(dir,id+'.goal');}
 async function read(id){const bytes=await fs.readFile(target(id));if(bytes.length>1048576)throw Error('목표 크기 초과');const value=JSON.parse(await decrypt(bytes));if(value.id!==id)throw Error('목표 데이터 오류');return value;}
 async function save(value){const bytes=await encrypt(JSON.stringify(value));if(!Buffer.isBuffer(bytes)||bytes.length>1048576)throw Error('암호화 저장 실패');await fs.mkdir(dir,{recursive:true});const temp=path.join(dir,'.goal-'+crypto.randomBytes(16).toString('hex'));try{await fs.writeFile(temp,bytes,{flag:'wx'});await fs.rename(temp,target(value.id));}finally{await fs.unlink(temp).catch(()=>{});}}
 function resumable(value){return value.state!=='CANCELLED'&&value.state!=='COMPLETED'&&!(value.tasks||[]).some(t=>t.state==='FAILED')&&value.approved===true&&value.expires>Date.now()&&!value.recovered&&(value.tasks||[]).some(t=>t.safe&&['PENDING','RUNNING'].includes(t.state));}
 const api={
  async create(title,tasks=[]){
   if(typeof title!=='string'||!title.trim()||!Array.isArray(tasks)||tasks.length>50||tasks.some(t=>!t||!known.has(t.id))||new Set(tasks.map(t=>t.id)).size!==tasks.length)throw Error('목표를 확인하세요.');
   const pure=tasks.length>0&&tasks.every(t=>reads.has(t.id));
   const value={id:crypto.randomBytes(16).toString('hex'),title:'로컬 작업',state:'CREATED',tasks:tasks.map(t=>({id:t.id,state:'PENDING',safe:pure})),approved:pure,expires:pure?Date.now()+86400000:0,recovered:false,updated:Date.now(),error:'',checkpoints:[]};await locked(()=>save(value));return value;
  },
  get:read,
  async list(){let names;try{names=await fs.readdir(dir);}catch(e){if(e.code==='ENOENT')return [];throw e;}const result=[];for(const name of names){if(!/^[a-f0-9]{32}\.goal$/.test(name))continue;const v=await read(name.slice(0,32));result.push({id:v.id,title:v.title,state:v.state,tasks:v.tasks||[],updated:v.updated||0,error:v.error||'',resumable:resumable(v),manual:resumable({...v,expires:Infinity,recovered:false})});}return result.sort((a,b)=>b.updated-a.updated);},
  async cancel(id){return locked(async()=>{const v=await read(id);v.state='CANCELLED';v.updated=Date.now();await save(v);return {id,state:v.state};});},
  async checkpoint(id,checkpoint){return locked(async()=>{const v=await read(id);if(v.state==='CANCELLED')throw Error('취소된 목표는 변경할 수 없습니다.');if(!checkpoint||typeof checkpoint!=='object')throw Error('체크포인트 오류');const idValue=checkpoint.id;if(idValue){const task=v.tasks?.find(t=>t.id===idValue);if(!task||!['PENDING','RUNNING','COMPLETED','FAILED','BLOCKED'].includes(checkpoint.state))throw Error('작업 상태 오류');task.state=checkpoint.state;if(checkpoint.state==='COMPLETED'&&reads.has(idValue)&&typeof checkpoint.summary==='string'&&/^(100|[1-9]?\d)%$/.test(checkpoint.summary))task.summary=checkpoint.summary;}
   v.updated=Date.now();v.error=checkpoint.state==='FAILED'?'작업 결과 미확인':'';v.state=checkpoint.state==='COMPLETED'&&v.tasks?.every(t=>t.state==='COMPLETED')?'COMPLETED':'PAUSED';v.checkpoints.push({id:idValue||'',state:checkpoint.state||'PAUSED',time:v.updated});v.checkpoints=v.checkpoints.slice(-50);await save(v);return v;});},
  async resume(id,pc,automatic=false){
   let v=await read(id);if(v.state==='CANCELLED')throw Error('취소된 목표는 재개할 수 없습니다.');if((v.tasks||[]).some(t=>t.state==='FAILED'))return {id,state:'BLOCKED'};pc?.signal?.throwIfAborted();if(!pc?.goalRead)return {id:v.id,title:v.title,state:'WAITING_APPROVAL',checkpoint:v.checkpoints.at(-1)||null};
   if(automatic){const claimed=await locked(async()=>{const fresh=await read(id);if(!resumable(fresh))return false;fresh.recovered=true;await save(fresh);return true;});if(!claimed)return {id,state:'WAITING_APPROVAL'};}
   else if(!await pc.approve('안전 조회 재개','미완료 조회만 다시 실행합니다. 변경 및 외부 작업은 보류합니다.'))return {id,state:'WAITING_APPROVAL'};
   try{for(const task of v.tasks||[]){if(!task.safe||!['PENDING','RUNNING'].includes(task.state))continue;pc.signal.throwIfAborted();v=await read(id);if(v.state==='CANCELLED')throw Error('취소된 목표입니다.');await api.checkpoint(id,{id:task.id,state:'RUNNING'});const result=await pc.goalRead(task.id);pc.signal.throwIfAborted();const ok=result?.ok===true&&result.verified===true;const summary=typeof result?.text==='string'?result.text.match(/(?:^|\s)(100|[1-9]?\d)%$/)?.[0]?.trim():undefined;await api.checkpoint(id,{id:task.id,state:ok?'COMPLETED':'FAILED',summary});if(!ok)break;}}
   catch(e){if(pc.signal.aborted)await api.cancel(id);throw e;}
   v=await read(id);return {id,state:v.state,tasks:v.tasks};
  },
  async recover(pc){const results=[];for(const v of await api.list()){if(v.state==='CANCELLED'||v.state==='COMPLETED')continue;if(v.resumable&&pc?.goalRead)results.push(await api.resume(v.id,pc,true));else results.push({...v,state:'WAITING_APPROVAL'});}return results;}
 };
 return api;
}
module.exports={createGoals};

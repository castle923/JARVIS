'use strict';
const fs=require('node:fs'),path=require('node:path');
let destination=null,sequence=0;
const tasks=new Set(),resources=new Map();
const started=new Date(Date.now()-process.uptime()*1000).toISOString();
const self={id:'self',pid:process.pid,parent:process.ppid,path:process.execPath,started,purpose:'jarvis',state:'running',owner:'jarvis'};
function write(row){
 if(!destination)return;
 try{fs.appendFileSync(destination,JSON.stringify({at:new Date().toISOString(),...row})+'\n',{mode:0o600});}catch{/* Accounting must not interrupt work. */}
}
function setup(dir){
 if(!path.isAbsolute(dir))throw Error('절대경로가 필요합니다.');
 fs.mkdirSync(dir,{recursive:true,mode:0o700});
 destination=path.join(dir,'resource-ledger.jsonl');
 write(self);
}
function begin(taskId){
 if(typeof taskId!=='string'||!/^[a-zA-Z0-9_-]{1,80}$/.test(taskId))throw Error('잘못된 작업 ID');
 tasks.add(taskId);write({task:taskId,state:'started',owner:'jarvis'});
}
function end(taskId){
 if(tasks.delete(taskId))write({task:taskId,state:'ended',owner:'jarvis'});
}
function track(child,purpose){
 if(!child||typeof child.once!=='function')return child;
 const id='process-'+(++sequence);
 const safePurpose=typeof purpose==='string'&&/^[a-zA-Z0-9_-]{1,60}$/.test(purpose)?purpose:'child';
 const row={id,pid:child.pid||null,parent:process.pid,path:typeof child.spawnfile==='string'?child.spawnfile:null,
  started:new Date().toISOString(),purpose:safePurpose,task:tasks.size===1?[...tasks][0]:null,owner:'jarvis',state:'running'};
 resources.set(id,row);write(row);
 const finish=state=>{
  if(row.state==='closed')return;
  row.state=state;row.ended=new Date().toISOString();write(row);
  if(resources.size>200)for(const [key,item] of resources){
   if(resources.size<=200)break;
   if(item.state==='closed')resources.delete(key);
  }
 };
 child.once('spawn',()=>{row.pid=child.pid||row.pid;write({...row,event:'spawn'});});
 child.once('error',()=>{row.state='error-unconfirmed';write(row);});
 child.once('close',()=>finish('closed'));
 return child;
}
function trackHandle(handle,purpose){
 if(!handle||typeof handle.once!=='function')return handle;
 const id='handle-'+(++sequence),row={id,parent:process.pid,path:null,started:new Date().toISOString(),
  purpose:typeof purpose==='string'&&/^[a-zA-Z0-9_-]{1,60}$/.test(purpose)?purpose:'handle',
  task:tasks.size===1?[...tasks][0]:null,owner:'jarvis',state:'running'};
 resources.set(id,row);write(row);
 handle.once('closed',()=>{row.state='closed';row.ended=new Date().toISOString();write(row);});
 handle.once('close',()=>{if(row.state==='running'){row.state='closed';row.ended=new Date().toISOString();write(row);}});
 return handle;
}
function snapshot(){return {self:{...self},tasks:[...tasks],resources:[...resources.values()].map(r=>({...r}))};}
module.exports={setup,begin,end,track,trackHandle,snapshot};

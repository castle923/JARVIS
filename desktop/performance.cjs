'use strict';
const {performance}=require('node:perf_hooks');
const {team}=require('./online.cjs');
const num=n=>Number.isFinite(n)&&n>=0?n:null;
const sum=(items,key)=>items.length&&items.every(item=>num(item[key])!==null)?items.reduce((t,item)=>t+item[key],0):null;

function measurement(){
 let start=performance.now(),first=null,model=null,report=null,live=null,elapsed=null;
 const runners=[];
 function delta(chunk){if(chunk&&first===null)first=performance.now()-start;}
 function observe(value){
  report=value;
  for(const pass of value.passes||[]){
   const u=pass.usage||{},role=pass.role;
   runners.push({role:role||'대화',model:role?team[role==='final'?'main':role]:value.model,
    input:num(u.prompt_tokens??u.input_tokens),output:num(u.completion_tokens??u.output_tokens),
    ttftMs:num(pass.ttftMs??value.ttftMs),totalMs:num(pass.totalMs),evalMs:num(u.evalMs),loadMs:num(u.loadMs)});
  }
 }
 function snapshot(){
  const evalMs=sum(runners,'evalMs'),output=num(live?.output)??sum(runners,'output');
  return {at:new Date().toISOString(),model:report?.model||model,mode:report?.mode,
   ttftMs:first,totalMs:elapsed??performance.now()-start,loadMs:sum(runners,'loadMs'),
   input:num(live?.input)??sum(runners,'input'),output,tps:evalMs&&output!==null?output*1000/evalMs:null,
   authMs:num(report?.authMs),runners:runners.slice(-24),finished:elapsed!==null};
 }
 return {delta,observe,snapshot,select:m=>{model=m;},usage:u=>{live=u;},finish:()=>{elapsed=performance.now()-start;}};
}

// Inspect only the private runtime launched by this instance. Never contact Windows' shared Ollama.
async function residentModels(){
 const r=await fetch('http://127.0.0.1:18743/api/ps',{redirect:'error',signal:AbortSignal.timeout(1700)});
 if(!r.ok)throw Error('runtime');
 const {models}=await r.json();
 return models.map(m=>({model:m.name,bytes:num(m.size),vramBytes:num(m.size_vram),context:num(m.context_length)}));
}

// Use the preinstalled local BGE model only when the Windows service and model match.
// The shared service belongs to the user. Never stop it, pull a model, or evict another runner.
async function localService(){
 if(process.platform!=='win32')return false;
 const {stdout}=await require('node:util').promisify(require('node:child_process').execFile)(
  require('node:path').join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
  ['-NoProfile','-NonInteractive','-Command',
  "$ErrorActionPreference='Stop'; $l=@(Get-NetTCPConnection -State Listen -LocalPort 11434); if($l.Count -eq 1 -and $l[0].LocalAddress -eq '127.0.0.1' -and (Get-Process -Id $l[0].OwningProcess).Path -eq (Join-Path $env:LOCALAPPDATA 'Programs/Ollama/ollama.exe')){Write-Output 'local'}"],
  {windowsHide:true,timeout:8000,maxBuffer:4096});
 return stdout.trim()==='local';
}
function embeddings(isAllowed,verify=localService){
 let valid=false,expires=0;
 return async(text,signal)=>{
  if(!isAllowed()||typeof text!=='string'||!text.trim())return null;
  const timeout=AbortSignal.timeout(25000);
  const guard=signal?AbortSignal.any([signal,timeout]):timeout;
  const base='http://127.0.0.1:11434/api/';
  const opts={redirect:'error',signal:guard};
  if(Date.now()>expires){
   valid=false;expires=Date.now()+30000;
   if(!await verify())return null;
   const r=await fetch(base+'tags',opts);
   if(!r.ok)return null;
   valid=(await r.json()).models.some(m=>m.name==='bge-m3:latest'&&m.digest==='7907646426070047a77226ac3e684fbbe8410524f7b4a74d02837e43f2146bab');
  }
  if(!valid||!isAllowed())return null;
  const active=await fetch(base+'ps',opts);
  if(!active.ok)return null;
  const models=(await active.json()).models;
  if(models.some(m=>m.name!=='bge-m3:latest'))return null;
  const response=await fetch(base+'embed',{...opts,method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({model:'bge-m3:latest',input:text.slice(0,4096),keep_alive:'30s'})});
  if(!response.ok)return null;
  return (await response.json()).embeddings?.[0]||null;
 };
}
module.exports={measurement,residentModels,embeddings};

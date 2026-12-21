'use strict';
const os=require('node:os');
const allowed=new Set(['gemma4:12b','qwen3:4b-instruct','qwen3:14b']);
let active=null,until=0,pending=null,controller=null,sequence=0,inflight=null,ttl=600000;
function isWarm(model){return active===model&&Date.now()<until;}
function touch(model){if(isWarm(model))until=Date.now()+ttl;}
function keepAlive(model){return isWarm(model)&&ttl===120000?'2m':'10m';}
function resident(){return active&&isWarm(active)?active:null;}
function canWarm(usage={},free=os.freemem()){
 return free>=2*1024**3&&!(Number.isFinite(usage?.vram)&&usage.vram>=92)&&!(Number.isFinite(usage?.ram)&&usage.ram>=95);
}
async function warm(model,{signal,busy=()=>false,usage}={}){
 if(!allowed.has(model)||signal?.aborted||busy()||!canWarm(usage))return false;
 if(pending===model)return inflight||false;
 if(pending)stop();
 if(isWarm(model))return true;
 const keep=usage&&(usage.vram>=80||usage.ram>=85)?120000:600000;
 active=null;until=0;
 const ticket=++sequence;controller=new AbortController();const current=controller;
 const abort=()=>current.abort();signal?.addEventListener('abort',abort,{once:true});
 pending=model;
 const run=async()=>{try{
  if(signal?.aborted||busy())return false;
  const response=await fetch('http://127.0.0.1:18743/api/generate',{method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},signal:AbortSignal.any([current.signal,AbortSignal.timeout(45000)]),// Match the private OpenJarvis engine so Ollama can reuse this runner.
  body:JSON.stringify({model,options:{num_ctx:16384},stream:false,keep_alive:keep===120000?'2m':'10m'})});
  if(!response.ok||current.signal.aborted||ticket!==sequence)return false;
  const result=await response.json();if(result.model!==model||!result.done||current.signal.aborted||ticket!==sequence)return false;
  active=model;ttl=keep;until=Date.now()+ttl;return !busy();
 }catch{return false;}finally{signal?.removeEventListener('abort',abort);if(controller===current){controller=null;pending=null;inflight=null;}}};
 inflight=run();return inflight;
}
function stop(){sequence++;controller?.abort();controller=null;pending=null;inflight=null;}
function invalidate(){stop();active=null;until=0;}
module.exports={warm,touch,stop,isWarm,invalidate,canWarm,keepAlive,resident};

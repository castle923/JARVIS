'use strict';
const os=require('node:os');
const allowed=new Set(['gemma4:12b','qwen3:4b-instruct','qwen3:14b']);
let active=null,until=0,pending=null,controller=null,sequence=0;
function isWarm(model){return active===model&&Date.now()<until;}
function touch(model){if(isWarm(model))until=Date.now()+600000;}
async function warm(model,{signal,busy=()=>false}={}){
 if(!allowed.has(model)||signal?.aborted||busy()||os.freemem()<2*1024**3)return false;
 if(pending===model)return false;
 if(pending)stop();
 if(isWarm(model))return true;
 active=null;until=0;
 const ticket=++sequence;controller=new AbortController();const current=controller;
 const abort=()=>current.abort();signal?.addEventListener('abort',abort,{once:true});
 pending=model;
 try{
  if(signal?.aborted||busy())return false;
  const response=await fetch('http://127.0.0.1:18743/api/generate',{method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},signal:AbortSignal.any([current.signal,AbortSignal.timeout(45000)]),// Match the private OpenJarvis engine so Ollama can reuse this runner.
  body:JSON.stringify({model,options:{num_ctx:16384},stream:false,keep_alive:'10m'})});
  if(!response.ok||current.signal.aborted||ticket!==sequence)return false;
  const result=await response.json();if(result.model!==model||!result.done||current.signal.aborted||ticket!==sequence)return false;
  active=model;until=Date.now()+600000;return !busy();
 }catch{return false;}finally{signal?.removeEventListener('abort',abort);if(controller===current){controller=null;pending=null;}}
}
function stop(){sequence++;controller?.abort();controller=null;pending=null;}
function invalidate(){stop();active=null;until=0;}
module.exports={warm,touch,stop,isWarm,invalidate};

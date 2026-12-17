'use strict';
const os=require('node:os');
const {randomUUID}=require('node:crypto');
const {gpu}=require('./win-system.cjs');
const {performance}=require('node:perf_hooks');
function createWork(signal,send){
 const id=randomUUID(),start=performance.now();
 let waiting=null,stage='input',detail='',closed=false,progress=null,dev=null;
 function emit(state){send({id,state,stage,detail,progress,dev,elapsedMs:Math.round(performance.now()-start)});}
 function resume(){
  if(!waiting)return;
  waiting.resolve();waiting=null;
  if(!signal.aborted&&!closed)emit('running');
 }
 signal.addEventListener('abort',resume,{once:true});
 emit('running');
 return {
  setDeveloper(value){dev=value;},
  update(s,d){
   if(closed||signal.aborted)return;
   stage=s;detail=d;
   const step=/^([1-7])\/([1-7]) · (.+)$/.exec(d);
   if(step&&+step[1]<=+step[2]){
    const current=+step[1],total=+step[2];
    if(s==='plan')progress={current,total,tool:step[3],
      completed:progress?.total===total&&progress.completed===current-1?progress.completed:0};
    if(s==='result'&&progress?.current===current&&progress.total===total&&progress.completed===current-1)
     progress={...progress,completed:current};
   }
   emit(waiting?'paused':'running');
  },
  pause(){
   if(closed||signal.aborted||waiting)return;
   waiting=Promise.withResolvers();emit('paused');
  },
  resume,
  async checkpoint(){
   while(waiting)await waiting.promise;
   signal.throwIfAborted();
  },
  finish(){
   closed=true;resume();signal.removeEventListener('abort',resume);
   if(signal.aborted){stage='cancel';detail=dev?.rollback||'작업 중지';}
   emit('finished');
  }
 };
}
function times(){
 let idle=0,total=0;
 for(const core of os.cpus()){
  idle+=core.times.idle;total+=Object.values(core.times).reduce((a,b)=>a+b,0);
 }
 return {idle,total};
}
let last=times(),expires=0,sample;
const percent=x=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=1?Math.round(100*x):null;
const ratio=(value,total)=>typeof value==='number'&&typeof total==='number'&&Number.isFinite(value)&&Number.isFinite(total)&&total>0?value/total:null;
function metrics(){
 if(sample&&performance.now()<expires)return sample;
 expires=performance.now()+6000;
 const now=times(),cpu=percent(1-(now.idle-last.idle)/(now.total-last.total));last=now;
 const ram=percent(1-os.freemem()/os.totalmem());
 sample=gpu(AbortSignal.timeout(3500)).catch(()=>[]).then(([device])=>({
  cpu,ram,gpu:percent(ratio(device?.utilization,100)),vram:percent(ratio(device?.vramUsed,device?.vramTotal))
 }));
 return sample;
}
module.exports={createWork,metrics};

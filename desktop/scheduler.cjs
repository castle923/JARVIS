'use strict';
const independent=new Set(['monitors','volume','windows','tool_status','cpu']);
async function schedule(actions,ctx,execute,{sequential=false}={}){
 const results=[];
 async function one(action,index){
  let result;
  for(let attempt=1;attempt<=2;attempt++){
   await ctx.checkpoint?.();ctx.signal.throwIfAborted();
   if(attempt>1)ctx.agentEvent?.({stage:'recovery',tool:action.id,index:index+1,total:actions.length,state:'running',attempt});
   ctx.agentEvent?.({stage:'execution',tool:action.id,index:index+1,total:actions.length,state:'running',attempt});
   try{result=await execute(action,index);}catch(e){ctx.signal.throwIfAborted();result={ok:false,denied:true,text:'결과를 확인할 수 없습니다.'};}
   ctx.signal.throwIfAborted();const ok=result?.ok===true&&typeof result.text==='string'&&result.text.trim().length>0;
   ctx.agentEvent?.({stage:'verification',tool:action.id,index:index+1,total:actions.length,state:ok?'success':'failed',attempt});
   if(ok)return result;
   if(attempt===2||!independent.has(action.id)||result?.denied||/승인|취소|거부|거절|권한/.test(result?.text||''))return {...result,ok:false};
  }
 }
 for(let i=0;i<actions.length;){
  await ctx.checkpoint?.();ctx.signal.throwIfAborted();
  const pair=!sequential&&independent.has(actions[i].id)&&i+1<actions.length&&independent.has(actions[i+1].id)&&!actions.slice(i+2).some(a=>a.args?.fromResult);
  const batch=pair?await Promise.all([one(actions[i],i),one(actions[i+1],i+1)]):[await one(actions[i],i)];
  for(let j=0;j<batch.length;j++){results.push({action:actions[i+j],index:i+j,result:batch[j]});if(batch[j]?.ok!==true||!batch[j].text)return results;}
  i+=batch.length;
 }
 return results;
}
module.exports={schedule};

// Only declared read-only nodes may run concurrently or be retried.
async function scheduleDAG(nodes,ctx,execute){
 if(!Array.isArray(nodes)||!nodes.length||nodes.length>50)throw Error('작업 계획을 확인하세요.');
 const byId=new Map();
 for(const n of nodes){if(!n||typeof n.id!=='string'||!/^[a-zA-Z0-9_-]{1,40}$/.test(n.id)||byId.has(n.id)||!Array.isArray(n.depends)||!Array.isArray(n.resources)||n.depends.some(x=>typeof x!=='string')||n.resources.some(x=>typeof x!=='string'||x.length>100)||!['read','write'].includes(n.kind))throw Error('잘못된 작업 계획입니다.');byId.set(n.id,n);}
 for(const n of nodes)if(n.depends.some(id=>!byId.has(id)||id===n.id))throw Error('작업 의존성이 올바르지 않습니다.');
 const checked=new Set();while(checked.size<nodes.length){const next=nodes.filter(n=>!checked.has(n.id)&&n.depends.every(id=>checked.has(id)));if(!next.length)throw Error('작업 의존성에 순환이 있습니다.');for(const n of next)checked.add(n.id);}
 const completed=new Set(),results=[];let remaining=nodes.map((node,index)=>({node,index}));
 while(remaining.length){
  await ctx.checkpoint?.();ctx.signal.throwIfAborted();
  const ready=remaining.filter(x=>x.node.depends.every(id=>completed.has(id))).sort((a,b)=>(b.node.priority||0)-(a.node.priority||0)||a.index-b.index);
  if(!ready.length)throw Error('작업 의존성에 순환이 있습니다.');
  const first=ready[0];let batch=[first];
  if(first.node.kind==='read'&&independent.has(first.node.id)){
   const max=Math.min(4,Math.max(2,Number.isInteger(ctx.maxReadConcurrency)?ctx.maxReadConcurrency:2));
   for(const candidate of ready.slice(1)){
    if(batch.length>=max)break;
    if(candidate.node.kind==='read'&&independent.has(candidate.node.id)&&!batch.some(item=>candidate.node.resources.some(r=>item.node.resources.includes(r))))batch.push(candidate);
   }
  }
  const batchResults=await Promise.all(batch.map(async({node,index})=>{
   for(let attempt=1;attempt<=2;attempt++){
    await ctx.checkpoint?.();ctx.signal.throwIfAborted();ctx.agentEvent?.({stage:'execution',tool:node.id,index:index+1,total:nodes.length,state:'running',attempt});
    let result;try{result=await execute(node);}catch(e){ctx.signal.throwIfAborted();result={ok:false,denied:true};}
    ctx.signal.throwIfAborted();const ok=result?.ok===true&&result.verified===true;
    ctx.agentEvent?.({stage:'verification',tool:node.id,index:index+1,total:nodes.length,state:ok?'success':'failed',attempt});
    if(ok||attempt===2||node.kind!=='read'||!independent.has(node.id)||result?.denied)return {id:node.id,ok,result};
   }
  }));
  results.push(...batchResults);if(batchResults.some(x=>!x.ok))return {ok:false,results};
  for(const item of batchResults)completed.add(item.id);
  const used=new Set(batch.map(x=>x.node.id));remaining=remaining.filter(x=>!used.has(x.node.id));
 }
 return {ok:true,results};
}
module.exports.scheduleDAG=scheduleDAG;

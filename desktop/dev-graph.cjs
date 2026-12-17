'use strict';
const path=require('node:path').posix;
function graph(entries,query=''){
 const names=new Set(entries.map(e=>e.rel)),edges=[],definitions=new Map(),calls=[];
 for(const e of entries)for(const r of e.rows||[]){
  if(r.kind==='definition'){const list=definitions.get(r.name)||[];list.push({file:e.rel,line:r.line});definitions.set(r.name,list);}
 }
 function resolve(file,spec){
  if(!spec.startsWith('.')){
   const py=spec.replace(/\./g,'/')+'.py';
   return names.has(py)?py:null;
  }
  if(file.endsWith('.py')){
   const dots=/^\.+/.exec(spec)?.[0].length||0;
   const parent=path.join(path.dirname(file),...Array(Math.max(0,dots-1)).fill('..'));
   const p=path.normalize(path.join(parent,spec.slice(dots).replace(/\./g,'/')));
   return [p+'.py',p+'/__init__.py'].find(x=>names.has(x))||null;
  }
  const p=path.normalize(path.join(path.dirname(file),spec));
  return [p,...['.js','.ts','.tsx','.cjs','.mjs','.py','/index.js','/index.ts'].map(x=>p+x)].find(x=>names.has(x))||null;
 }
 for(const e of entries)for(const r of e.rows||[]){
  if(r.kind==='import'){const target=resolve(e.rel,r.name);if(target)edges.push({from:e.rel,to:target,kind:'dependency',line:r.line});}
  if(r.kind==='call'&&r.owner){
   const symbol=r.name.split('.').at(-1),targets=definitions.get(symbol)||[];
   if(targets.length===1)edges.push({from:e.rel,to:targets[0].file,kind:'call',line:r.line,source:r.owner,target:symbol});
  }
  if(r.kind==='flow')edges.push({from:e.rel,to:e.rel,kind:'flow',line:r.line,source:r.name,target:r.target});
 }
 const terms=(String(query).slice(0,2000).toLowerCase().match(/[\p{L}\p{N}_]{2,}/gu)||[]).slice(0,40);
 const search=entries.map(e=>({file:e.rel,score:terms.reduce((n,t)=>n+Number(e.rel.toLowerCase().includes(t))*3+Number((e.rows||[]).some(r=>r.name?.toLowerCase().includes(t)))*2+Number(e.source.toLowerCase().includes(t)),0)})).filter(x=>x.score>0).sort((a,b)=>b.score-a.score).slice(0,30);
 function impact(files){
  const seen=new Set(files.filter(f=>names.has(f))),queue=[...seen];
  const reverse=new Map();
  for(const edge of edges){const list=reverse.get(edge.to)||[];list.push(edge.from);reverse.set(edge.to,list);}
  for(let i=0;i<queue.length;i++)for(const from of reverse.get(queue[i])||[])if(!seen.has(from)){seen.add(from);queue.push(from);}
  return [...seen];
 }
 const incomplete=[],called=new Set(),duplicates=[],blocks=new Map();
 for(const e of entries)for(const r of e.rows||[])if(r.kind==='call')called.add(r.name.split('.').at(-1));
 const unused=[];
 for(const [name,locations] of definitions)if(!called.has(name))for(const loc of locations)if(unused.length<100)unused.push({...loc,name});
 for(const e of entries){
  if(e.large)continue;
  const lines=e.source.split('\n');
  for(let i=0;i<lines.length;i++)if(/\b(?:TODO|FIXME|NotImplementedError|NotImplementedException)\b/.test(lines[i])&&incomplete.length<100)incomplete.push({file:e.rel,line:(e.line||0)+i+1});
  for(let i=0;i+4<lines.length;i+=5){
   const block=lines.slice(i,i+5).map(s=>s.trim()).join('\n');
   if(block.length<100)continue;
   const previous=blocks.get(block);
   if(previous&&previous.file!==e.rel&&duplicates.length<50)duplicates.push({first:previous,second:{file:e.rel,line:(e.line||0)+i+1}});
   else if(!previous)blocks.set(block,{file:e.rel,line:(e.line||0)+i+1});
  }
 }
 return {edges,search,incomplete,unused,duplicates,impact};
}
module.exports={graph};

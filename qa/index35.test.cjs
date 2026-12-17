'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {analyze}=require('../desktop/dev-index.cjs');
test('knowledge graph, impact, flow and incremental search',async t=>{
 const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-graph-'));t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
 const dir=path.join(tmp,'project');await fs.mkdir(dir);
 await fs.writeFile(path.join(dir,'service.js'),'function calculate(input){ const value=input; return value; }\n// TODO finish\nmodule.exports=calculate;');
 await fs.writeFile(path.join(dir,'app.js'),"const calc=require('./service');\nfunction run(){return calculate(1);}");
 const opts={root:path.resolve(__dirname,'..'),cacheDir:path.join(tmp,'cache'),query:'calculate',impactFiles:['service.js']};
 for(let i=0;i<3;i++){
  const result=await analyze(dir,opts);
  assert(result.graph.edges.some(e=>e.kind==='dependency'&&e.from==='app.js'&&e.to==='service.js'));
  assert(result.graph.edges.some(e=>e.kind==='call'&&e.target==='calculate'));
  assert(result.graph.edges.some(e=>e.kind==='flow'));
  assert(result.graph.impact.includes('app.js'));assert(result.graph.search.length);
  assert(result.graph.incomplete.some(e=>e.file==='service.js'));
  if(i)assert.equal(result.reused,2);
 }
});

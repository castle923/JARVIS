const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {budget}=require('../desktop/budget.cjs');
const storage={encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};
test('budget reserves before generation, groups continuation once, survives restart and resets monthly',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'budget39-'));
 t.after(()=>fs.rmSync(dir,{recursive:true}));
 let now=new Date(2026,0,31);
 const load=()=>budget(dir,storage,()=>now),b=load();
 const reserve=()=>b.reserve('claude-sonnet-4-6',[],null,128,'turn');
 const a=reserve();assert.ok(load().summary().unknown);
 a({input_tokens:100,output_tokens:100,cache_read_input_tokens:100});
 reserve()({input_tokens:1,output_tokens:10});
 const result=load().summary();
 assert.equal(result.recent.length,1);assert.equal(result.recent[0].requests,2);
 assert.equal(result.recent[0].extraUsd,.000153);
 assert.equal(result.recent[0].cacheRead,100);
 assert.throws(()=>b.reserve('unknown',[],null,10,'u'),/단가/);
 reserve()({},true);assert.equal(load().summary().spent,result.spent);
 reserve()({input_tokens:10000000,output_tokens:5000000});
 assert.equal(load().summary().threshold,100);assert.throws(reserve,/예산/);
 now=new Date(2026,1,1);assert.equal(load().summary().spent,0);
 fs.writeFileSync(path.join(dir,'live-budget.enc'),'oops');assert.throws(reserve);
})

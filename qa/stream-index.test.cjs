'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {analyze}=require('../desktop/dev-index.cjs');
test('stream files above 8 MiB and 24 MiB aggregate',async t=>{
 const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-stream-'));t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
 const dir=path.join(tmp,'project');await fs.mkdir(dir);
 const block=Buffer.from('const x = 1;\n'.repeat(80000));
 const hash=crypto.createHash('sha256');
 for(let n=0;n<3;n++){
  const fd=await fs.open(path.join(dir,'large'+n+'.js'),'w');
  try{
   for(let i=0;i<10;i++){await fd.write(block);if(n===0)hash.update(block);}
   const tail=Buffer.from('function uniqueTarget() {}\n');await fd.write(tail);if(n===0)hash.update(tail);
  }finally{await fd.close();}
 }
 const result=await analyze(dir,{root:path.resolve(__dirname,'..'),cacheDir:path.join(tmp,'cache'),query:'uniqueTarget'});
 assert.equal(result.largeFiles.length,3);
 assert.equal(result.hashes['large0.js'],hash.digest('hex'));
 assert.match(result.context,/uniqueTarget/);
});

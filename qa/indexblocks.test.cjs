'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {analyze}=require('../desktop/dev-index.cjs');
test('large files indexed by blocks with full byte hash',async t=>{
 const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-blocks-'));t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
 const dir=path.join(tmp,'project');await fs.mkdir(dir);
 const bytes=Buffer.from(('const value = 123;\n').repeat(14000)+'function uniqueTarget() {}\n');
 await fs.writeFile(path.join(dir,'large.js'),bytes);
 await fs.writeFile(path.join(dir,'unsafe.js'),Buffer.concat([bytes,Buffer.from('sk-abcdefghijklmnopqrstuv')]));
 const opts={root:path.resolve(__dirname,'..'),cacheDir:path.join(tmp,'cache'),query:'uniqueTarget'};
 const result=await analyze(dir,opts);
 assert.deepEqual(result.largeFiles,['large.js']);
 assert.equal(result.hashes['large.js'],crypto.createHash('sha256').update(bytes).digest('hex'));
 assert(!result.files.includes('unsafe.js'));
 assert.match(result.context,/uniqueTarget/);
 assert.equal((await analyze(dir,opts)).reused,1);
});

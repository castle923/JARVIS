'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{EventEmitter}=require('node:events');
const ledger=require('../desktop/resource-ledger.cjs');
test('tracks owned synthetic child and handle without command arguments',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jarvis-ledger45-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 ledger.setup(dir);ledger.begin('task45');
 const child=new EventEmitter();Object.assign(child,{pid:12345,spawnfile:'C:\\Tools\\worker.exe',spawnargs:['worker','secret-value']});
 assert.equal(ledger.track(child,'worker'),child);
 child.emit('spawn');assert.equal(ledger.snapshot().resources.at(-1).task,'task45');
 child.emit('close',0);
 const handle=new EventEmitter();ledger.trackHandle(handle,'browser');handle.emit('closed');
 ledger.end('task45');
 assert(ledger.snapshot().resources.every(r=>r.state==='closed'));
 const log=fs.readFileSync(path.join(dir,'resource-ledger.jsonl'),'utf8');
 assert(!log.includes('secret-value'));assert.match(log,/worker/);
 assert.deepEqual(ledger.snapshot().tasks,[]);
});

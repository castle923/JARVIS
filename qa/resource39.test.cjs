'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),speed=require('../desktop/local-speed.cjs');
test('pressure, duplicate warming, cancellation and idle cache',async t=>{
 assert.equal(speed.canWarm({vram:92},8*2**30),false);
 assert.equal(speed.canWarm({ram:95},8*2**30),false);
 assert.equal(speed.canWarm({},1*2**30),false);
 assert.equal(speed.canWarm({vram:0,ram:0},8*2**30),true);
 const original=global.fetch;let count=0,resolve;
 global.fetch=async(_url,opts)=>{count++;return new Promise(r=>{resolve=()=>r({ok:true,json:async()=>({model:'qwen3:4b-instruct',done:true})});});};
 t.after(()=>{speed.invalidate();global.fetch=original;});
 const a=speed.warm('qwen3:4b-instruct'),b=speed.warm('qwen3:4b-instruct');
 assert.equal(count,1);resolve();assert.equal(await a,true);assert.equal(await b,true);
 assert(speed.isWarm('qwen3:4b-instruct'));speed.touch('qwen3:4b-instruct');
 speed.invalidate();assert.equal(speed.isWarm('qwen3:4b-instruct'),false);
 const c=speed.warm('qwen3:4b-instruct');speed.stop();resolve();assert.equal(await c,false);
});

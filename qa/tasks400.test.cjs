'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{execute}=require('../desktop/tasks.cjs');
function context(){const events=[];return {signal:new AbortController().signal,route(){},approve:async()=>{throw Error('approval must not be requested');},agentEvent:e=>events.push(e),events};}
test('only explicit independent reads run together',async()=>{
 const pc=context();let started=0,release;const gate=new Promise(r=>release=r);
 const tools=[{async handle(text){if(++started===2)release();await gate;return text==='모니터 목록'?'모니터 1 · 1920×1080':'시스템 음량 50%';}}];
 const result=await execute('동시에: 모니터 목록 + 시스템 음량',pc,tools);
 assert.match(result,/모니터 목록/);assert.match(result,/시스템 음량/);
 assert.equal(pc.events.filter(e=>e.state==='done').length,2);
 assert(pc.events.every(e=>['monitors','system_volume'].includes(e.tool)));
});
test('duplicates, writes and failed reads never report completion',async()=>{
 const pc=context();let calls=0;
 const tools=[{async handle(){calls++;return '조회 실패';}}];
 assert.match(await execute('동시에: 모니터 목록 + 모니터 목록',pc,tools),/실행하지/);
 assert.match(await execute('동시에: 모니터 목록 + 시스템 음량 50%',pc,tools),/실행하지/);
 assert.equal(calls,0);
 assert.match(await execute('동시에: 모니터 목록 + 시스템 음량',pc,tools),/확인하지 못/);
 assert(!pc.events.some(e=>e.state==='done'));
});

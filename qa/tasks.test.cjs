'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {execute,plan}=require('../desktop/tasks.cjs');
const {summarize}=require('../desktop/sheet.cjs');
const pc=()=>({signal:new AbortController().signal,approve:async()=>false,route(){}});
test('explicit plans reject normalized duplicates and never execute quoted content',async()=>{
  assert.equal(plan('순서대로: 기억해 줘 파랑 → 기억해줘: 파랑'),null);
  assert.deepEqual(plan('자비스, 순서대로: 모니터 목록 그리고 현재 볼륨 알려줘'),['모니터 목록','시스템 음량']);
  assert.deepEqual(plan('기억해줘: 가 → 나'),['기억해줘: 가 → 나']);
  assert.equal(await execute('보통 질문입니다',pc(),[]),null);
});
test('approval refusal and ambiguous results stop subsequent work',async()=>{
  for(const response of ['요청을 보냈습니다.','작업 실패','승인']){
    const seen=[];
    const result=await execute('순서대로: 첫 단계 → 마지막 단계',pc(),[{async handle(text,ctx){
      seen.push(text);if(response==='승인')await ctx.approve('시험','시험');return response;
    }}]);
    assert.deepEqual(seen,['첫 단계']);assert.match(result,/이후 1개/);
  }
});
test('spreadsheet stats ignore formulas and parse quoted line breaks',()=>{
  const result=summarize('이름,값\r\n"샘플,\n가",2\r\n=1+2,3\n',',');
  assert.match(result,/2행 · 2열/);assert.match(result,/합계 5/);assert.doesNotMatch(result,/샘플|=1/);
  assert.throws(()=>summarize('a,b\n"oops',','));
});
test('wake word never matches trailing commands',async()=>{
  const {isCall}=await import('../desktop/wake.js');
  assert(isCall('자비스!'));assert(isCall('차비스'));assert(!isCall('자비스 결제해줘'));
});

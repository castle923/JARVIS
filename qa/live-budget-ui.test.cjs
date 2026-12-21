const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
test('budget preserves zero and missing amounts, month, thresholds and per-request entries',async()=>{
  const {budgetView}=await import('../desktop/monitor.js');
  const base={model:'sample',month:'2026-12',limit:100,spent:0,today:0,remaining:100,percent:0,threshold:0,recent:[]};
  assert.match(budgetView(base).totals,/이번 달 추정 USD 0/);
  assert.equal(budgetView(base).warning,'');
  for(const threshold of [50,75,90,95,100])assert(budgetView({...base,threshold}).warning.length);
  const mixed=budgetView({...base,spent:null,unknown:1,recent:[{model:'sample',input:0,output:12,costUsd:null,extraUsd:.001}]});
  assert.match(mixed.totals,/이번 달 추정 미확인/);assert.match(mixed.warning,/일부 요청/);
  assert.match(mixed.recent[0],/입력 0/);assert.match(mixed.recent[0],/추정 미확인/);
  assert.match(mixed.recent[0],/추가 비용 USD 0.001/);
  assert.match(budgetView(null).totals,/확인할 수 없/);
});
test('manual continuation sends once, preserves original response and drafts, and allows retry after failure',async()=>{
  const src=fs.readFileSync(path.join(__dirname,'../desktop/app.js'),'utf8');
  const part=src.slice(src.indexOf('let resumeButton='),src.indexOf('function liveUsage('));
  const input={value:''},mode={value:'live'};let pending,count=0,button;
  const doc={createElement:()=>({remove(){}})};
  const ctx=vm.createContext({online:true,state:'idle',document:doc,$:id=>id==='text'?input:mode,notify(){},
    submit:(text,direct)=>{assert.equal(text,'이어서 작성');assert.equal(direct,true);count++;return new Promise(r=>pending=r);}});
  const offer=vm.runInContext(part+';offerResume',ctx),node={textContent:'기존 답변',parentElement:{append(b){button=b;}}};
  offer(node);const first=button.onclick();await button.onclick();assert.equal(count,1);pending();await first;
  input.value='초안';await button.onclick();assert.equal(count,1);assert.equal(input.value,'초안');assert.equal(node.textContent,'기존 답변');
  input.value='';const retry=button.onclick();assert.equal(count,2);pending();await retry;
});

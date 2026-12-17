'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createOffice,team,wantsImage,imageResult}=require('../desktop/online.cjs');
function fixture({check=async()=>true,ask,allowed=true,mode,history}={}){
  const calls=[],approval=[],events=[],delta=[],ctl=new AbortController();
  const pc={signal:ctl.signal,checkpoint:async()=>ctl.signal.throwIfAborted(),
    onlineMode:mode,onlineHistory:history,onDelta:text=>delta.push(text),route:(...args)=>events.push(args),approve:async(...args)=>{approval.push(args);return allowed;}};
  const office=createOffice({check,ask:async(role,prompt,signal,options)=>{
    calls.push({role,prompt,options});return ask?ask(role,prompt,signal,options):{text:'result-'+role};
  }});
  return {office,ctl,approval,calls,events,delta,enable:()=>office.setMode(true,ctl.signal),send:(s,options)=>office.execute(s,pc,options)};
}
test('local by default, no provider before selection or after reset',async()=>{
 const f=fixture();await assert.rejects(f.send('a'),/offline/);
 await f.enable();await f.office.setMode(false,f.ctl.signal);
 await assert.rejects(f.send('b'),/offline/);assert.equal(f.calls.length,0);
});
test('mods 6 uses three builders and two independent testers before review, separate tasks',async()=>{
 const f=fixture({mode:'team'});assert.deepEqual(await f.enable(),{online:true,textReady:true,claudeReady:true,imageReady:true});
 assert.equal((await f.send('합성질의 123')).text,'result-main');
 assert.deepEqual(f.calls.map(c=>c.role),['main','builder1','builder2','builder3','tester1','tester2','reviewer','main']);
 assert.deepEqual([...new Set(Object.values(team))],['gpt-6.3-astra','claude-sonnet-5-5','claude-opus-5-5','claude-fable-5-2','Gemini · Nano Banana']);
 assert.doesNotMatch(f.calls[5].prompt,/result-tester1/);
 assert.match(f.calls[6].prompt,/result-tester2/);
 assert.match(f.calls[7].prompt,/result-reviewer/);
 assert.equal(f.events.filter(([s])=>s==='result').length,5);
 assert.match((await f.send('팀 상태')).text,/reviewer · 응답/);
 assert.equal(f.calls.length,8);assert.equal(f.approval.length,0);
 await f.send('두 번째');assert(!f.calls.slice(8).some(c=>c.prompt.includes('합성질의')));
});
test('refusal, sensitive input and changed subscription never dispatch',async()=>{
 const f=fixture({allowed:false});await f.enable();
 await f.send('코드 변경',{development:true});assert.equal(f.calls.length,0);
 await f.send('파란 원 하나 그려줘');assert.equal(f.calls.length,0);
 await f.send('api_key=example');assert.equal(f.approval.length,2);assert.equal(f.events.at(-1)[0],'blocked');
 assert.equal((await f.send('질문')).text,'result-main');
 let ok=true;const g=fixture({check:async()=>ok});await g.enable();ok=false;await g.send('구독 변경');
 assert.equal(g.calls.length,0);assert.equal(g.events.at(-1)[0],'error');
});
test('designer alone handles image requests, no silent fallback',async()=>{
 const f=fixture({check:async p=>p==='google',ask:async()=>({text:'image',image:'data:image/png;base64,AA=='})});
 assert.deepEqual(await f.enable(),{online:true,textReady:false,claudeReady:false,imageReady:true});
 await f.send('파란 원 하나 그려줘');await f.send('텍스트 질문');
 assert.deepEqual(f.calls.map(c=>c.role),['designer']);
 assert.equal(f.approval.length,1);
 assert.equal(wantsImage('이미지를 생성하지 마세요'),false);
 assert.equal(wantsImage('그림 만드는 방법을 설명해줘'),false);
 assert.equal(wantsImage('이미지 생성해줘'),true);
 await assert.rejects(imageResult({conversation_id:'../other'},Date.now()),/image ID/);
});
test('model failure stops dependent stages, cancellation prevents subsequent requests',async()=>{
 const f=fixture({mode:'team',ask:async role=>{if(role==='builder2')throw Error('provider');return {text:'ok'};}});
 await f.enable();assert.match((await f.send('질의')).text,/builder2/);assert.equal(f.calls.length,4);
 const g=fixture({ask:async()=>{g.ctl.abort();return {text:'cancelled'};}});
 await g.enable();await assert.rejects(g.send('취소'),{name:'AbortError'});assert.equal(g.calls.length,1);
});
test('automatic fast and standard run one Codex call, cache connection and recheck before send',async()=>{
 const checks=[];
 const f=fixture({check:async provider=>{checks.push(provider);return provider==='codex';}});
 assert.deepEqual(await f.enable(),{online:true,textReady:true,claudeReady:false,imageReady:false});
 await f.office.setMode(false,f.ctl.signal);
 await f.enable();assert.deepEqual(checks,['codex','claude','google']);
 assert.deepEqual(await f.send('오늘 할 일 정리해줘'),{mode:'fast',text:'result-main',historyEligible:true});
 assert.deepEqual(await f.send('두 방법을 비교해줘'),{mode:'standard',text:'result-main',historyEligible:true});
 assert.deepEqual(f.calls.map(call=>[call.role,call.options.effort]),[['main','low'],['main','medium']]);
 assert.deepEqual(checks,['codex','claude','google','codex','codex']);
 assert.deepEqual(f.delta,['result-main','result-main']);
 assert.equal(f.approval.length,0);
});
test('automatic deep and development select different review sequences, and explicit selection wins',async()=>{
 const f=fixture();await f.enable();
 assert.equal((await f.send('이 주제를 여러 관점에서 심층 분석해줘')).mode,'deep');
 assert.deepEqual(f.calls.map(item=>item.role),['main','reviewer','main']);
 assert.match(f.calls[2].prompt,/result-reviewer/);
 assert.deepEqual(f.delta,['result-main']);
 assert.equal(f.approval.length,0);
 assert.equal((await f.send('코드 변경',{development:true})).mode,'team');
 assert.equal(f.calls.length,11);
 assert.equal(f.delta.length,1);
 assert.equal(f.approval.length,1);
 const g=fixture({mode:'standard'});await g.enable();
 assert.equal((await g.send('교차 검토해줘')).mode,'standard');
 assert.deepEqual(g.calls.map(call=>call.role),['main']);
});
test('going local during subscription verification prevents stale dispatch',async()=>{
 let waiting=false,started;
 const inCheck=new Promise(resolve=>{started=resolve;});
 let complete;
 const ready=new Promise(resolve=>{complete=resolve;});
 const f=fixture({check:async provider=>{
  if(waiting&&provider==='codex'){started();return ready;}
  return true;
 }});
 await f.enable();waiting=true;
 const send=f.send('검증 중 모드 전환');
 await inCheck;await f.office.setMode(false,f.ctl.signal);complete(true);
 assert.match((await send).text,/로컬 모드로 전환/);
 assert.equal(f.calls.length,0);
});
test('review outputs and unsafe final responses never stream',async()=>{
 const f=fixture({mode:'deep',ask:async(role,prompt)=>({text:/result-review/.test(prompt)?'api_key=synthetic':role==='reviewer'?'result-review':'draft'})});
 await f.enable();
 assert.equal((await f.send('심층 분석')).mode,'deep');
 assert.equal(f.calls.length,3);
 assert.deepEqual(f.delta,[]);
 const g=fixture({mode:'deep',check:async p=>p==='codex'});await g.enable();
 assert.match((await g.send('심층 분석')).text,/전송하지 않았습니다/);
 assert.equal(g.calls.length,0);
});
test('only ordinary successful chat carries bounded, complete and safe prior pairs',async()=>{
 const pair=(question,answer)=>[{role:'user',content:question},{role:'assistant',content:answer}];
 const history=[...Array.from({length:8},(_,i)=>pair(`past-${i}`,`reply-${i}`)).flat(),
  ...pair('blocked-question','api_key=synthetic'),...pair('oversized','a'.repeat(6000)),{role:'user',content:'unfinished'}];
 const f=fixture({history,ask:async role=>role==='designer'?{text:'image',image:'data:image/png;base64,AA=='}:{text:'safe-answer'}});
 await f.enable();
 assert.equal((await f.send('후속 질문')).historyEligible,true);
 const context=JSON.parse(f.calls[0].prompt.split('\n').at(-1));
 assert.equal(context.request,'후속 질문');
 assert.deepEqual(context.history,history.slice(4,16));
 const skill=require('../desktop/ponytail-mcp.cjs').prompt('codex');
 assert.doesNotMatch(f.calls[0].prompt.replace(skill,''),/blocked-question|unfinished|oversized/);
 assert.equal((await f.send('개발 요청',{development:true})).historyEligible,undefined);
 assert.equal((await f.send('파란 원 하나 그려줘')).historyEligible,undefined);
 assert.ok(f.calls.slice(1).every(call=>!call.prompt.includes('past-7')));
 const g=fixture({history:[...pair('earlier','b'.repeat(3000)),...pair('later','a'.repeat(3500))]});
 await g.enable();await g.send('질문');
 assert.deepEqual(JSON.parse(g.calls[0].prompt.split('\n').at(-1)).history,pair('later','a'.repeat(3500)));
});

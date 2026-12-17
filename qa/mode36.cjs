'use strict';
const {chromium}=require('playwright-core'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(process.argv[2]||'.');
if(!process.argv.includes('--stage-only')||!root.includes('staged'))throw Error('StageOnly 경로가 필요합니다.');
(async()=>{
 const browser=await chromium.launch({channel:'msedge',headless:true});
 try{
  const ctx=await browser.newContext({serviceWorkers:'block'});
  await ctx.route('**/*',r=>{
   const u=new URL(r.request().url());
   if(u.hostname!=='jarvis.invalid'||!/^\/[\w.-]+\.(html|js|css)$/.test(u.pathname))return r.abort();
   return r.fulfill({path:path.join(root,u.pathname.slice(1))});
  });
  await ctx.addInitScript(()=>{
   const handlers={};window.calls=[];
   window.jarvis={
    liveKey:async (action,id)=>{
     if(action==='status')return !!window.liveReady;
     window.calls.push(['liveKey',action]);
     if(action==='test'||action==='select'||action==='probe')return {ok:true,saved:true,last4:'1234',workspace:'',model:id||'claude-haiku-4-5',modelName:'Haiku',models:[{id:'claude-haiku-4-5',name:'Haiku'},{id:'claude-other',name:'Other'}],message:action==='probe'?'모의 대화 응답 확인됨':'모의 모델 확인 성공'};
     return {ok:true,saved:action==='save',last4:action==='save'?'1234':'',workspace:''};
    },
    listen:(k,fn)=>handlers[k]=fn,
    action:(name,value)=>{
     window.calls.push([name,value]);
     if(name==='chat')handlers.mode('chat');
     if(name==='connect')setTimeout(()=>handlers.status('ready',{models:['gemma4:12b','qwen3:14b'],owned:false}),50);
    },
    metrics:async()=>({cpu:10,ram:20,gpu:0}),
    request:async(name,data)=>{
     window.calls.push([name,data]);
     if(name==='network')return {online:data,textReady:true,imageReady:true};
     if(name==='history')return JSON.parse(localStorage.testRows||'[]');
     if(name==='newChat'){localStorage.testRows='[]';return true;}
     if(name==='chat'){
      if(data.onlineMode==='live'){
       handlers.delta('이어지는 ');handlers.continuing(true);
       await new Promise(r=>window.resumeLive=r);
       handlers.continuing(false);handlers.delta('답변');
       return {kind:'live',text:'이어지는 답변',modelName:'Mock',usage:{input:321,output:123,costUsd:0.0000936,requests:2}};
      }
      const text=['## 제목','**중요** 내용','- 항목','- 두 번째','> 인용','```js','x'.repeat(500),'```','a|b|c|d|e','---|---|---|---|---','1|2|3|4|5','<img src=x onerror=alert(1)>'].join('\n');
      const answer={kind:'online',text,eligible:true,question:data.messages.at(-1).content};
      localStorage.testRows=JSON.stringify([...JSON.parse(localStorage.testRows||'[]'),answer]);
      return answer;
     }
     return {};
    }
   };
  });
  const p=await ctx.newPage();p.setDefaultTimeout(7000);await p.goto('https://jarvis.invalid/index.html');
  await p.waitForSelector('body[data-state=idle]',{timeout:15000});
  await p.click('#sphere');await p.selectOption('#model','qwen3:14b');
  await p.click('#networkMode');await p.waitForSelector('#onlineModels:visible');
  assert.equal(await p.inputValue('#onlineMode'),'auto');
  const options=await p.locator('#onlineMode option').evaluateAll(items=>items.map(item=>{
   const s=getComputedStyle(item);return [item.value,s.backgroundColor,s.color];
  }));
  assert.deepEqual(options.map(o=>o[0]),['auto','fast','standard','deep','team','live']);
  for(const [mode,bg,fg] of options)assert.deepEqual([bg,fg],['rgb(16, 29, 42)','rgb(239, 249, 255)'],mode);
  await p.locator('#onlineMode').focus();await p.keyboard.press('End');
  await p.waitForSelector('#liveDialog[open]');
  assert.equal(await p.inputValue('#onlineMode'),'live');
  assert.equal(await p.locator('#liveKey').getAttribute('type'),'password');
  await p.fill('#liveKey','temporary fixture');
  await p.click('#liveTest');
  assert.equal(await p.evaluate(()=>window.calls.some(([op,a])=>op==='liveKey'&&a==='test')),false);
  await p.click('#liveSave');
  assert.match(await p.innerText('#liveStatus'),/1234/);
  assert.equal(await p.evaluate(()=>window.calls.some(([op,a])=>op==='liveKey'&&a==='test')),false);
  await p.click('#liveTest');
  assert.match(await p.innerText('#liveResult'),/모의 모델 확인 성공/);
  assert.match(await p.innerText('#liveStatus'),/1234/);
  assert.equal(await p.evaluate(()=>window.calls.filter(([op,a])=>op==='liveKey'&&a==='test').length),1);
  await p.selectOption('#liveModel','claude-other');
  await p.waitForFunction(()=>window.calls.some(([op,a])=>op==='liveKey'&&a==='select'));
  assert.equal(await p.inputValue('#liveModel'),'claude-other');
  await p.click('#liveProbe');
  assert.match(await p.innerText('#liveResult'),/모의 대화 응답 확인됨/);
  await p.fill('#liveKey','temporary fixture');
  await p.press('#liveKey','Escape');await p.waitForSelector('#liveDialog',{state:'hidden'});
  assert.equal(await p.inputValue('#liveKey'),'');
  await p.locator('#onlineMode').focus();await p.keyboard.press('ArrowUp');
  assert.equal(await p.inputValue('#onlineMode'),'team');
  await p.fill('#text','모의 질문');await p.press('#text','Enter');
  await p.waitForSelector('body[data-state=idle]');
  assert.equal(await p.evaluate(()=>window.calls.find(c=>c[0]==='chat'&&c[1]?.messages)[1].onlineMode),'team');
  await p.fill('#text','이어서 설명');await p.press('#text','Enter');
  await p.waitForSelector('body[data-state=idle]');
  assert.equal(await p.locator('.assistant:visible').count(),2);
  for(const selector of ['h2','strong','li','blockquote','pre code','table th'])assert(await p.locator('.markdown '+selector).count()>=2);
  assert.equal(await p.locator('.markdown img,.markdown script').count(),0);
  await p.click('#logToggle');await p.locator('#entries button').last().click();
  assert.equal(await p.locator('.user:visible').count(),2);
  await p.click('#logToggle');
  for(const width of [304,305,306]){
   await p.setViewportSize({width,height:720});
   await p.evaluate(()=>document.documentElement.style.zoom='125%');
   assert(await p.locator('#onlineMode').isVisible());
   assert(await p.locator('#history').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
   assert(await p.locator('#row').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  }
  await p.evaluate(()=>document.documentElement.style.zoom='');
  await p.click('#networkMode');await p.waitForSelector('#models:visible');
  assert.equal(await p.inputValue('#model'),'qwen3:14b');
  assert(await p.evaluate(()=>window.calls.filter(c=>c[0]==='warmModel'&&c[1]==='qwen3:14b').length>=2));
  await p.setViewportSize({width:1280,height:720});
  await p.reload();await p.waitForSelector('body[data-state=idle]',{timeout:15000});
  await p.click('#sphere');
  assert.equal(await p.locator('.assistant:visible .markdown').count(),2);
  await p.click('#new');await p.waitForSelector('#history .line',{state:'detached'});
  await p.reload();await p.waitForSelector('body[data-state=idle]',{timeout:15000});
  assert.equal(await p.locator('#history .line').count(),0);
  await p.emulateMedia({reducedMotion:'reduce'});
  await p.evaluate(()=>window.liveReady=true);
  if(!await p.locator('#onlineMode').isVisible())await p.click('#networkMode');
  await p.selectOption('#onlineMode','live');
  await p.fill('#text','간단한 대화');await p.press('#text','Enter');
  await p.waitForSelector('.continuationDots');
  assert.equal(await p.locator('.continuationDots i').first().evaluate(el=>getComputedStyle(el).animationName),'continuationPulse');
  assert.equal(await p.locator('.assistant:visible').count(),1);
  await p.evaluate(()=>window.resumeLive());
  await p.click('.liveUsage summary');
  assert.match(await p.innerText('.liveUsage'),/321.*123.*0\.0000936.*2/);
  assert.equal(await p.locator('.continuationDots').count(),0);
  assert.match(await p.innerText('.assistant:visible'),/이어지는 답변/);
  await ctx.close();console.log('StageOnly 모드 전환 및 좁은 화면 모의 검사 통과');
 }finally{await browser.close();}
})().catch(e=>{console.error(e.message);process.exitCode=1;});

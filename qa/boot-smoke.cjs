const {chromium}=require('playwright-core'),path=require('path'),assert=require('assert/strict');
const dir=path.resolve(__dirname,'../evidence/mods6');
(async()=>{
 const browser=await chromium.launch({channel:'msedge',headless:true});
 try{
 const p=await browser.newPage({viewport:{width:1920,height:1080}});
 p.setDefaultTimeout(4500);
 const errors=[];
 p.on('console',msg=>{if(msg.type()==='error')console.error(msg.text())});
 p.on('pageerror',e=>{errors.push(e.message);console.error(e.message)});
 await p.addInitScript(()=>{
 const handlers={};
 localStorage.setItem('jarvis.motion','on');
 window.jarvis={quick:true,metrics:async()=>({cpu:0,gpu:17,vram:46,ram:45}),folders:async action=>({items:action==='pick'?[{id:'test',name:'테스트',path:'C:/sample'}]:[]}),request:async (task,data)=>{handlers.route('model','대화 모델 호출',data.traceId,1);await new Promise(r=>window.simFail=r);handlers.route('error','대화 모델 응답에 실패했습니다.',data.traceId,2);throw Error('test')},bootMemory:async()=>({total:64*2**30,used:29*2**30,isolated:true}),listen:(k,v)=>handlers[k]=v,action:()=>{}};
 window.stage=(s,d)=>handlers.status(s,d);
 });
 await p.route('**/*',route=>{
   const url=new URL(route.request().url());
   if(url.hostname!=='jarvis.invalid'||!/^\/[\w.-]+\.(js|css|html)$/.test(url.pathname))return route.abort();
   return route.fulfill({path:path.join(process.env.JARVIS_PREVIEW==='source'?path.resolve(__dirname,'../desktop'):path.join(dir,'staged-app'),url.pathname.slice(1))});
 });
 await p.goto('https://jarvis.invalid/index.html');
 await p.waitForSelector('#bootHud');
 await p.evaluate(()=>['starting','ollama','jarvis','relay'].forEach(s=>window.stage(s)));
 await p.waitForFunction(()=>document.querySelector('#bootPercent').textContent==='76%');
 assert.equal(await p.innerText('#bootPercent'),'76%');
 await p.waitForTimeout(2900);
 assert.deepEqual(await p.locator('#btGauges strong').allTextContents(),['0%','17%','46%','조회 대기']);
 assert.match(await p.innerText('#bootCaption'),/Windows.*[2-9]s/);
 assert.equal(await p.getAttribute('#bootHud','data-waiting'),'true');
 await p.click('#btDetails');await p.waitForSelector('#recoveryBox[open]');await p.keyboard.press('Escape');
 await p.waitForSelector('#recoveryBox[open]',{state:'detached'});
 await p.click('#simulate');
 await p.waitForSelector('#simulate[aria-pressed=true]');
 assert.match(await p.innerText('#bootSummary'),/SIMULATION/);
 await p.click('#simulate');
 assert.equal(await p.innerText('#bootPercent'),'76%');
 for(const [width,height] of [[1920,1080],[1280,720],[1160,760],[960,540],[660,500]]){
   await p.setViewportSize({width,height});await p.waitForTimeout(120);
   await p.screenshot({path:path.join(dir,'mock-'+width+'.png')});
   const drift=await p.evaluate(()=>{const canvas=document.querySelector('#bootCanvas').getBoundingClientRect();
     return [...document.querySelectorAll('.rotor circle')].map(el=>{const t=el.getScreenCTM();return Math.hypot(t.e-canvas.x-canvas.width/2,t.f-canvas.y-canvas.height*.53);});});
   console.log('ring offsets',drift);assert(drift.length===3 && drift.every(d=>d<.2));
   const overflow=await p.evaluate(()=>[...document.querySelectorAll('#bootHud,.btHead,.btBox,#subsystems,.btMetrics,#btGauges,.btFoot')].filter(x=>x.scrollWidth>x.clientWidth+2||x.scrollHeight>x.clientHeight+2).map(x=>x.className||x.id));
   assert.deepEqual(overflow,[]);console.log(width,overflow);
 }
 await p.evaluate(()=>window.stage('relay',{attempt:4,total:8}));
 await p.waitForFunction(()=>document.querySelector('#bootPercent').textContent==='77%');
 assert.match(await p.innerText('#bootCaption'),/4\/8/);
 await p.evaluate(()=>window.stage('error','시험용 오류'));
 await p.waitForSelector('#recoveryBox[open]');await p.click('#btReconnect');
 await p.evaluate(()=>['starting','models'].forEach(s=>window.stage(s)));
 await p.evaluate(()=>window.stage('ready',{models:['gemma4:12b'],latency:10,owned:true}));
 await p.waitForSelector('#bootHud.live');
 assert.equal(await p.textContent('#btGauge3'),'10 ms');
 assert.equal(await p.textContent('#btCount'),'1개');
 assert.equal(await p.textContent('#btChecks'),'6 / 6');
 for(const width of [660,960,1280,1920]){
   await p.setViewportSize({width,height:width===660?500:720});
   await p.click(width<=900?'#compactWork':'#workOpen');
   await p.waitForSelector('#workPanel[open]');
   assert(await p.locator('#workPanel').evaluate(d=>d.scrollWidth<=d.clientWidth+1));
   await p.screenshot({path:path.join(dir,'work-'+width+'.png')});
   await p.click('#workClose');
 }
 await p.setViewportSize({width:660,height:500});
 assert.equal(await p.getAttribute('body','data-state'),'idle');
 assert.equal(await p.innerText('#bootPercent'),'100%');
 await p.setViewportSize({width:1920,height:1080});
 assert(await p.isHidden('#fault'));await p.click('#addFolder');await p.waitForSelector('#folders button');await p.click('#folders button:last-child');await p.waitForSelector('#dropHint');
 await p.fill('#text','내일의 회의 일정을 정리해 줘');await p.press('#text','Enter');await p.waitForSelector('.transmission');await p.waitForTimeout(190);await p.screenshot({path:path.join(dir,'sending.png')});
 await p.waitForSelector('.transmission',{state:'detached'});await p.screenshot({path:path.join(dir,'glow.png')});
 await p.waitForTimeout(1500);assert(await p.isVisible('#bootCanvas'));await p.screenshot({path:path.join(dir,'thinking-core.png')});
 await p.evaluate(()=>window.simFail());await p.waitForSelector('body[data-state=idle]');assert.match(await p.innerText('#fault'),/대화 모델/);assert.doesNotMatch(await p.innerText('#bootLines'),/회의 일정/);await p.waitForTimeout(770);await p.screenshot({path:path.join(dir,'error.png')});
 assert.deepEqual(errors,[]);
 console.log('mock retry + auto close PASS');
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});

import {paintCore} from './boot-core.js';
import {networkSVG,gaugeSVG} from './boot-network.js';
const $=id=>document.getElementById(id),bridge=window.jarvis;
const hud=$('bootHud'),box=$('recoveryBox');
const titles=['LOCAL HARDWARE & MEMORY','NEURAL INFERENCE ENGINE','OPENJARVIS CORE','WINDOWS LOOPBACK RELAY','LOCAL MODEL DIRECTORY','RENDERER SECURITY CHECK'];
const stages={
  starting:[1,'INITIALIZING CORE','Checking local runtime and memory'],
  ollama:[2,'LOADING INFERENCE ENGINE','Starting Ollama inference service'],
  jarvis:[3,'LINKING OPENJARVIS','Connecting OpenJarvis core'],
  attached:[4,'ATTACHING SESSION','Reusing existing local session'],
  relay:[4,'SYNCING LOCAL RELAY','Waiting for Windows loopback ports'],
  models:[5,'LOADING MODELS','Reading local model directory'],
  ready:[6,'SYSTEM ONLINE','Local session ready'],
  error:[0,'CONNECTION FAILED','Local session unavailable']
};
const pad=n=>String(n).padStart(2,'0');
const start=performance.now();
const clock=()=>{const s=Math.floor((performance.now()-start)/1000);return [Math.floor(s/3600),Math.floor(s/60)%60,s%60].map(pad).join(':');};
let phaseStart=start,relayAttempt='',modelCount=null;
let phase='starting',pct=0,target=0,last=-1,timeout,manual=false,isolated=false;
const subs=titles.map((title,i)=>{
  const li=document.createElement('li');
  li.innerHTML='<b>'+pad(i+1)+'. '+title+'</b><progress max="100" value="0"></progress><span></span>';
  $('subsystems').append(li);return li;
});
$('btNetwork').innerHTML=networkSVG();
$('btGauges').innerHTML=['CPU Usage','GPU Usage','VRAM Usage','Model Lookup'].map((name,i)=>'<div>'+gaugeSVG(i)+'<div>'+name+'<strong id="btGauge'+i+'">—</strong></div></div>').join('');
const cells=Array.from({length:44},()=>{const el=document.createElement('i');$('btCells').append(el);return el;});
const streams=$('bootLines'),events=$('events');
function log(source,text,tag='',stage='system'){
  const pinned=streams.scrollHeight-streams.clientHeight-streams.scrollTop<24;
  const line=document.createElement('div'),time=document.createElement('time'),message=document.createElement('span');
  const now=clock();
  line.dataset.stage=stage;
  line.dataset.tag=tag;
  time.textContent=now;
  line.append(time,source);
  message.textContent=text;
  if(tag){
    const highlight=document.createElement('b');
    highlight.textContent=tag;highlight.dataset.tag=tag;
    line.append(highlight);
  }
  line.append(message);
  if(streams.childElementCount>=100)streams.firstChild.remove();
  streams.append(line);
  if(pinned)streams.scrollTop=streams.scrollHeight;
  const bar=document.createElement('i');
  bar.dataset.tag=tag;
  bar.title=[now,source,text].join(' · ');
  if(events.childElementCount>=36)events.firstChild.remove();
  events.append(bar);
  $('latest').textContent=source+' · '+text;
  $('activityTime').textContent=now;
  if(tag==='LINKED'||stage==='input'||stage==='done')$('fault').hidden=true;
  if(tag==='FAILED'||tag==='BLOCKED'){
    const fault=$('fault');
    fault.hidden=false;
    fault.textContent=(tag==='FAILED'?'오류':'차단')+' · '+source+'  ↗';
    fault.title=fault.textContent+' '+text;
    fault.onclick=()=>{
      if(!line.isConnected)return;
      line.scrollIntoView({block:'center'});
      line.animate([{background:'#9c3c36'},{background:'transparent'}],800);
    };
  }
}
const tags={error:'FAILED',blocked:'BLOCKED',done:'OK',allowed:'OK',denied:'DENIED',cancel:'STOP',approval:'WAIT'};
export function logStep(stage,source,detail){
  log(source,detail,tags[stage]||'',stage);
}
export function setTheme(name){
  document.body.dataset.theme=name;
  $('themeSwitch').textContent=name==='attacker'?'일반 모드':'어태커 모드';
  update();
}
let demoStart=null;
const displayed=()=>demoStart===null?pct:Math.min(100,(performance.now()-demoStart)/180);
function update(){
  const live=hud.classList.contains('live');
  $('btTitle').textContent=live?(document.body.dataset.theme==='attacker'?'ATTACKER MODE':'LOCAL SESSION'):'INITIAL STARTUP SEQUENCE';
  $('phaseLabel').textContent=live?'CORE SYNC':'SYSTEM INITIALIZATION';
  const preview=demoStart!==null;
  const value=displayed();
  const [rank,title]=preview?[Math.min(6,1+Math.floor(value/20)),value<100?'SIMULATION':'SIMULATION COMPLETE']:stages[phase];
  $('systemLabel').textContent=live?'시스템 로그':'SYSTEM LOG';
  $('streamLabel').textContent=live?'LIVE':'(BOOT_LOG_01)';
  $('corePhase').textContent=preview?'SIMULATION':phase==='ready'?'ONLINE':phase==='error'?'OFFLINE':'INITIALIZING';
  const failed=phase==='error',ready=!preview&&phase==='ready';
  const number=Math.floor(value);
  $('btClock').textContent=clock();
  $('btPower').textContent=failed?'DEGRADED':'NOMINAL';
  $('btSecurity').textContent=isolated?'VERIFIED':'PENDING';
  $('bootSummary').textContent=live?'[ '+title+' ]':(preview?'[ 시연 · SIMULATION: ':'[ BOOT SEQUENCE: ')+number+'% COMPLETE — '+title+' ]';
  $('btSync').textContent=(preview?'DEMO':ready?'LINKED':failed?'OFFLINE':'CALIBRATING')+' ('+value.toFixed(1)+'%)';
  $('bootPercent').textContent=number+'%';$('btPhase').textContent=title;
  $('bootCaption').textContent=(ready?'CORE // ONLINE':'J.A.R.V.I.S. // '+title)+(failed||ready?'':'...');
  const waiting=!preview&&!ready&&!failed;
  const seconds=Math.floor((performance.now()-phaseStart)/1000);
  hud.dataset.waiting=String(waiting);
  if(waiting){
    const detail=(phase==='relay'?'Windows 연결 확인 '+relayAttempt:title)+' · '+seconds+'s';
    $('bootCaption').textContent=detail;
    $('btPhase').textContent=phase==='relay'?'RELAY '+relayAttempt:seconds+'s';
  }
  $('btMeter').value=number;
  $('btReport').textContent=title+' · '+number+'%\n'+(failed?'연결에 실패했습니다. 아래에서 다시 연결하세요.':ready?'로컬 모델 연결이 완료됐습니다.':'연결을 기다리고 있습니다. 진단을 건너뛰어도 연결은 계속됩니다.');
  $('btReconnect').hidden=!failed;
  hud.dataset.failed=String(failed);
  let checked=0;
  subs.forEach((li,i)=>{
    const n=i===5?(isolated?100:0):Math.min(100,Math.max(0,number*5-i*100));
    const label=i===5?(isolated?'VERIFIED':'PENDING'):n===100?'COMPLETE':failed?'STOPPED':i>=rank?'PENDING':['INITIALIZING','LOADING','LINKING','SYNCING','LOADING'][i];
    if(n===100)checked++;
    li.children[1].value=n;
    li.lastChild.textContent='→ [ '+label+' // '+n+'% ]';
  });
  $('btChecks').textContent=checked+' / '+subs.length;
  $('btChecked').value=checked;
  $('btCount').textContent=modelCount===null?(failed?'연결 실패':phase==='models'?'조회 중':'조회 대기'):modelCount+'개';
  cells.forEach((c,i)=>c.classList.toggle('lit',(i%22)*2+Math.floor(i/22)<44*number/100));
}
async function memory(){
  try{
    const m=await bridge.bootMemory();
    if(!m)return;
    const ratio=Math.round(100*m.used/m.total);
    $('btRam').textContent=(m.used/2**30).toFixed(1)+' / '+(m.total/2**30).toFixed(1)+' GiB';
    $('btMemory').value=$('btMemBar').value=ratio;$('btMemPct').textContent=ratio+'%';
    if(!isolated&&m.isolated){isolated=true;log('SYSTEM','Renderer sandbox and context isolation','SUCCESS');update();}
  }catch{}
}
let stamp=0,ignitionStart;
function frame(now){
  requestAnimationFrame(frame);
  if(document.hidden)return;
  if(now-stamp<33)return;
  stamp=now;
  pct=Math.min(target,pct+Math.max(.4,(target-pct)*.105));
  const changed=last!==Math.floor(displayed());
  if(changed){last=Math.floor(displayed());update();}
  ignitionStart??=now;
  paintCore($('bootCanvas'),now/1000,last,phase==='error'?'OFFLINE':hud.classList.contains('live')?'ACTIVE':phase==='ready'?'ONLINE':'INITIALIZING',demoStart!==null?Math.max(0,now-demoStart)/1000:manual?3:(now-ignitionStart)/1000);
}
function show(user=false){
  manual=user;hud.classList.remove('live');$('sphere').disabled=true;hud.focus();last=-1;
  $('bootLines').hidden=false;$('logSwitch').setAttribute('aria-expanded','true');$('logSwitch').textContent='×';
  hud.classList.remove('folded');
  $('bootLines').scrollTop=$('bootLines').scrollHeight;
  update();memory();
}
function demo(on){
  demoStart=on?performance.now():null;
  $('simulate').setAttribute('aria-pressed',String(on));
  $('simulate').textContent=on?'시연 종료':'시동 시연';
  last=-1;update();
}
$('simulate').onclick=()=>{
  if(demoStart===null){clearTimeout(timeout);demo(true);}
  else{demo(false);if(!manual&&phase==='ready')hide();}
};
function hide(){
  if(demoStart!==null)demo(false);
  clearTimeout(timeout);
  if(box.open)box.close();
  hud.classList.remove('folded');streams.hidden=false;hud.classList.add('live');streams.scrollTop=streams.scrollHeight;$('sphere').disabled=false;last=-1;update();$('text').focus({preventScroll:true});
}
function recovery(){
  if(demoStart!==null)demo(false);
  clearTimeout(timeout);
  if(!box.open)box.showModal();
  $('btReturn').focus();
}
export function status(stage,info){
  if(!Object.hasOwn(stages,stage))return;
  const previous=phase;
  if(stage!==previous||stage==='starting')phaseStart=performance.now();
  phase=stage;
  relayAttempt=stage==='relay'&&Number.isInteger(info?.attempt)?info.attempt+'/'+info.total:'';
  if(stage==='starting'||stage==='error'){modelCount=null;$('btGauge3').textContent=stage==='error'?'미확인':'조회 대기';}
  if(stage==='models')$('btGauge3').textContent='조회 중';
  if(stage==='starting'){target=pct=0;last=-1;}
  const [rank,,message]=stages[stage];
  target=stage==='error'?Math.min(99,Math.floor(pct)):Math.max(target,[0,18,36,56,76,94,100][rank]);
  if(relayAttempt)target=Math.max(target,76+3*info.attempt/info.total);
  if(stage==='ready'){
    modelCount=info.models.length;
    pct=100;
    $('btGauge3').textContent=Number.isFinite(info?.latency)?info.latency+' ms':'—';
  }
  if(stage!=='relay'||previous!=='relay')log(stage==='error'?(previous==='ready'?'로컬 연결':stages[previous][1]):rank<2?'SYSTEM':rank===2?'ENGINE':'CORE',message+(stage==='ready'?' · '+info.models.length+' models':''),stage==='ready'?'LINKED':stage==='error'?'FAILED':'');
  last=-1;update();
  if(!hud.classList.contains('live')&&!manual&&!box.open&&demoStart===null&&stage==='ready'){
    clearTimeout(timeout);
    timeout=setTimeout(hide,Math.max(560,2700-(performance.now()-(ignitionStart??start))));
  }
  if(stage==='error'){clearTimeout(timeout);if(!hud.classList.contains('live'))recovery();}
}
$('logSwitch').onclick=()=>{
  const folded=hud.classList.toggle('folded');$('bootLines').hidden=folded;
  $('logSwitch').setAttribute('aria-expanded',String(!folded));$('logSwitch').textContent=folded?'+':'×';last=-1;hud.focus();
};
$('btDetails').onclick=recovery;
$('btRecovery').onclick=recovery;
$('btReturn').onclick=()=>box.close();
box.onclose=()=>{if(!manual&&phase==='ready'&&!hud.classList.contains('live'))hide();else hud.focus();};
$('btReconnect').onclick=()=>{box.close();manual=false;$('retry').click();};
$('btExit').onclick=()=>bridge.action('quit');
$('btSkip').onclick=hide;
$('diagnostics').onclick=()=>show(true);
window.addEventListener('resize',()=>{last=-1;});
window.addEventListener('keydown',e=>{
  if(e.key==='F11'){
    e.preventDefault();e.stopImmediatePropagation();
    if(!e.repeat)bridge.action('fullscreen');
    return;
  }
  if(hud.classList.contains('live'))return;
  e.stopImmediatePropagation();
  if(e.key==='F12'){e.preventDefault();recovery();return;}
  if(box.open||e.ctrlKey||e.metaKey||e.altKey||['Tab','Shift','Control','Alt','Meta'].includes(e.key))return;
  if(e.target instanceof HTMLButtonElement&&['Enter',' '].includes(e.key))return;
  e.preventDefault();hide();
},true);
new MutationObserver(()=>{last=-1;}).observe(document.body,{attributes:true,attributeFilter:['data-state']});
new MutationObserver(()=>{last=-1;}).observe($('bootCanvas'),{attributes:true,attributeFilter:['data-mini','data-motion']});
setInterval(()=>{if(!document.hidden&&document.body.dataset.mode!=='mini'){if(hud.classList.contains('live'))$('btClock').textContent=clock();else{update();memory();}}},1000);
requestAnimationFrame(frame);
show();log('SYSTEM','Desktop interface mounted','SUCCESS');

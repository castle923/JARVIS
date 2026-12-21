import './folder-dock.js';
import './markdown.js';
import {setupLiveSettings,openLiveSettings} from './live-settings.js';
import * as boot from './boot.js';
import * as desk from './dashboard.js';
import {createWake} from './wake.js';

const $=id=>document.getElementById(id);
const bridge=window.jarvis;
setupLiveSettings();
const started=performance.now();
let mode='orb',state='boot',connected=false,readAloud=false,reply=null,job=0,autoStop,source,context,recorder,stream,meterFrame;
let messages=[],voiceDraft=false;
let continuation=null;
function continuing(active){
  continuation?.remove();continuation=null;
  if(!active||!reply?.parentElement)return;
  continuation=document.createElement('span');continuation.className='continuationDots';
  continuation.setAttribute('aria-label','답변 이어쓰기 중');
  for(let i=0;i<3;i++)continuation.append(document.createElement('i'));
  reply.parentElement.append(continuation);
}
let resumeButton=null,resuming=false;
function clearResume(){resumeButton?.remove();resumeButton=null;}
function offerResume(node){
  clearResume();
  const b=document.createElement('button');
  b.type='button';b.className='resumeLive';b.textContent='이어서 작성';
  b.title='현재 Live 대화에 새 요청을 보냅니다.';
  b.onclick=async()=>{
    if(resuming||b!==resumeButton||state!=='idle')return;
    if(!online||$('onlineMode').value!=='live'){notify('Live 모드를 선택한 뒤 이어서 작성해 주세요.',true);return;}
    if($('text').value.trim()){notify('입력 중인 문장을 먼저 보내거나 지워 주세요.',true);return;}
    resuming=true;b.disabled=true;
    try{await submit('이어서 작성',true);}finally{resuming=false;b.disabled=false;}
  };
  node.parentElement.append(b);resumeButton=b;
}
function liveUsage(node,usage){
  if(!usage||!node?.parentElement)return;
  const details=document.createElement('details');details.className='liveUsage';
  const summary=document.createElement('summary');summary.textContent='사용량';
  const body=document.createElement('div');
  const number=v=>Number.isFinite(v)&&v>=0?v.toLocaleString('ko-KR',{maximumFractionDigits:10}):'미확인';
  body.textContent=['입력 '+number(usage.input),'출력 '+number(usage.output),
    '추정 비용 USD '+number(usage.costUsd),'호출 '+number(usage.requests),
    '캐시 읽기 '+number(usage.cacheRead),'캐시 쓰기 '+number(usage.cacheWrite),
    '추가 비용 USD '+number(usage.extraUsd)].join(' · ');
  details.append(summary,body);node.parentElement.append(details);
}
let savedModel='gemma4:12b',online=false;
try{
  const pref=localStorage.getItem('jarvis.onlineMode');
  if(['auto','fast','standard','deep','team'].includes(pref))$('onlineMode').value=pref;
}catch{}
$('onlineMode').onchange=async()=>{
  const value=$('onlineMode').value;
  if(value==='live'){
    notify('Live는 API 크레딧을 사용합니다. 출력 한도에 도달하면 같은 대화를 한 번 더 전송해 이어 씁니다.',true);
    try{if(!await bridge.liveKey('status')&&$('onlineMode').value==='live')openLiveSettings();}
    catch{notify('키 등록 상태를 확인하지 못했습니다.');}
    return;
  }
  notify();
  try{localStorage.setItem('jarvis.onlineMode',value);}catch{}
};
function warmModel(){if($('model').value)bridge.action('warmModel',$('model').value);}
const voices={ko:'win:Microsoft Heami Desktop',en:'af_heart',speed:1};
let voiceLoading=false,previewLang='';
try{
  const pref=JSON.parse(localStorage.getItem('jarvis.voices'));
  for(const lang of ['ko','en']){
    const id=pref?.[lang];
    if(typeof id==='string'&&(/^(?:win:[^\x00-\x1f]{1,256}|s3:[MF][1-5])$/.test(id)||
        (lang==='en'&&['af_heart','bm_george'].includes(id))))voices[lang]=id;
  }
  if([.8,.9,1,1.1,1.2].includes(pref?.speed))voices.speed=pref.speed;
}catch{}
document.body.dataset.mode=mode;
try{
  savedModel=localStorage.getItem('jarvis.model')||savedModel;
}catch{}
document.body.dataset.playback='false';
function preferences(){
  try{
    localStorage.setItem('jarvis.model',$('model').value);
  }catch{notify('이번 실행에서만 설정이 적용됩니다.');}
}
$('model').onchange=()=>{savedModel=$('model').value;preferences();warmModel();};
const states={boot:'준비 중',idle:'대기 중',listening:'듣고 있어요',thinking:'생각하는 중',speaking:'답변을 읽고 있어요',error:'연결 끊김',closing:'종료 중'};
const stages={starting:'로컬 환경 확인 중',attached:'기존 세션 연결 중',ollama:'추론 엔진 시작 중',jarvis:'OpenJarvis 시작 중',relay:'Windows 연결 대기 중',models:'모델 확인 중',waiting:'서버 종료 중'};
function iconButton(button,id,title){
  button.querySelector('use').setAttribute('href','#i-'+id);
  button.title=title;
  button.setAttribute('aria-label',title);
}
function notify(text='',hint=false){
  $('notice').classList.toggle('hint',hint);
  $('notice').textContent=text;
  $('notice').hidden=!text;
  if(text&&!hint&&mode==='mini'&&state!=='closing')bridge.action('chat');
}
function refresh(){
  const busy=['thinking','speaking','listening','linking'].includes(state);
  $('liveSettings').disabled=busy;
  $('networkMode').disabled=state!=='idle'||!connected;
  $('networkMode').setAttribute('aria-pressed',String(online));
  $('networkMode').setAttribute('aria-busy',String(state==='linking'));
  $('modeLabel').textContent=state==='linking'?'전환 중':online?'온라인':'로컬';
  $('models').hidden=online;
  $('onlineModels').hidden=!online;
  $('onlineMode').disabled=busy||!connected;
  const recording=state==='listening';
  const waiting=state==='thinking'||state==='speaking';
  $('text').disabled=!connected||recording;
  $('new').disabled=busy||!connected;
  $('pc').disabled=busy||!connected;
  $('diagnostics').disabled=busy;
  $('voiceSettings').disabled=busy||!connected;
  $('model').disabled=busy||!connected;
  $('send').disabled=state==='linking'||!connected||(!busy&&!$('text').value.trim());
  $('retry').hidden=state!=='error';
  iconButton($('send'),waiting||recording?'stop':'arrow',waiting||recording?'중지':'보내기 (Enter)');
  for(const b of [$('mic'),$('talk')]){
    b.disabled=state==='linking'||!connected||(waiting&&b===$('mic'));
    b.classList.toggle('live',recording);
    const stop=recording||(waiting&&b===$('talk'));
    iconButton(b,stop?'stop':'mic',recording?'녹음 끝내고 내용 확인':stop?'중지':'마이크 켜기');
  }
  $('auto').setAttribute('aria-pressed',String(readAloud));
  $('auto').title=readAloud?'답변 자동 읽기 끄기':'답변 자동 읽기 켜기';
  $('themeSwitch').disabled=busy||!connected||!!$('text').value.trim();
  $('sphere').title='대화 열기';
  $('sphere').setAttribute('aria-label',$('sphere').title);
}
function setState(next,label){
  if(state==='closing')return;
  if(next!=='idle')wake.stop();
  state=next;
  document.body.dataset.state=next;
  $('status').textContent=label||states[next];
  refresh();
}
function scroll(){const log=$('history');log.scrollTop=log.scrollHeight;}
let restored=false;
function formatReply(node,text,restoring=false){
  const log=$('history'),pinned=!restoring&&log.scrollHeight-log.scrollTop-log.clientHeight<55;
  const body=document.createElement('div');
  window.renderMarkdown(body,text);
  for(const block of body.querySelectorAll('pre,table'))block.tabIndex=0;
  node.replaceWith(body);
  if(pinned)scroll();
  return body;
}
function playback(node,text){
  const play=document.createElement('button');
  play.innerHTML='<svg><use href="#i-sound"/></svg>';
  iconButton(play,'sound','답변 읽기 또는 멈추기');
  play.onclick=()=>speak(text);
  node.previousElementSibling.append(play);
}
async function restoreConversation(){
  if(restored)return;
  restored=true;
  try{
    const records=await bridge.request('history');
    if(!Array.isArray(records))return;
    for(const {question,text,kind,eligible,usage,incomplete} of records){
      row('user',question,true);
      const node=row('assistant',text,true);
      const label={live:'Live',online:'온라인',windows:'Windows · 내 PC',developer:'Jarvis · 개발'}[kind];
      if(label)node.previousElementSibling.textContent=label;
      desk.begin(question,false,null,true);
      const content=eligible||incomplete?formatReply(node,text,true):node;
      if(eligible)playback(content,text);
      if(incomplete){const note=document.createElement('p');note.className='incompleteReply';note.textContent=incomplete;content.parentElement.append(note);}
      if(kind==='live')liveUsage(content,usage);
      if(kind==='live'&&incomplete)offerResume(content);
    }
    scroll();
  }catch{notify('이전 대화를 불러오지 못했습니다. 저장된 기록은 유지됩니다.');}
}
function row(role,text,restoring=false){
  if(role==='user'&&!(resuming&&text==='이어서 작성'))clearResume();
  const line=document.createElement('div');
  line.className='line '+role;
  if(role==='assistant'){
    const label=document.createElement('em');
    label.textContent='Jarvis';
    line.append(label);
  }
  const p=document.createElement('p');
  p.textContent=text;
  line.append(p);
  $('history').append(line);
  document.body.classList.add('has-chat');
  if(!restoring)scroll();
  return p;
}
import {setupMonitor} from './monitor.js';
import {createDictation} from './dictation.js';
let detector,continuousUntil=0,followTimer,continuousEnabled=false;
function endConversation(){
  clearTimeout(followTimer);continuousUntil=0;continuousEnabled=false;$('continuous').checked=false;
}
function followUp(){
  if(!continuousUntil||!continuousEnabled)return;
  if(Date.now()>=continuousUntil){endConversation();return;}
  clearTimeout(followTimer);
  followTimer=setTimeout(()=>{
    if(connected&&state==='idle'&&!$('text').value.trim()&&!document.querySelector('dialog[open]')&&Date.now()<continuousUntil){
      void microphone();
    }
  },650);
}
function releaseAudio(){
  document.body.dataset.playback='false';
  detector?.cancel();detector=null;
  clearTimeout(autoStop);
  cancelAnimationFrame(meterFrame);
  $('bootCanvas').dataset.level=String(0);
  if(recorder){
    recorder.onstop=null;
    if(recorder.state!=='inactive')recorder.stop();
    recorder=null;
  }
  stream?.getTracks().forEach(track=>track.stop());
  stream=null;
  if(source){
    source.onended=null;
    if(source.stop){try{source.stop();}catch{}}
    source.disconnect();
    source=null;
  }
  if(context&&context.state!=='closed')void context.close();
  context=null;
}
function cancel(){
  continuing(false);
  window.dispatchEvent(new CustomEvent('jarvis-work-stage',{detail:{stage:'cancel',source:'중지',detail:'작업 취소'}}));
  endConversation();
  ++job;
  bridge.action('cancel');
  releaseAudio();
  if(reply){
    desk.finish('cancel');
    reply.textContent=reply.textContent.trim() ? reply.textContent.trim()+'\n\n[답변 생성 중지]' : '답변 생성을 중지했습니다.';
    reply=null;
  }
  if(connected)setState('idle');
}
function meter(){
  const analyser=context.createAnalyser();
  analyser.fftSize=512;
  source.connect(analyser);
  const samples=new Uint8Array(analyser.fftSize);
  const tick=()=>{
    analyser.getByteTimeDomainData(samples);
    let power=0;
    for(const v of samples)power+=(v-128)**2;
    if(recorder?.state==='recording')detector?.sample(Math.sqrt(power/samples.length)/128,performance.now());
    $('bootCanvas').dataset.level=String(Math.min(1,Math.sqrt(power/samples.length)/17));
    meterFrame=requestAnimationFrame(tick);
  };
  tick();
}
const voiceDialog=$('voiceDialog');
const wake=createWake({bridge,notify,ready:()=>connected&&state==='idle'&&!voiceLoading,
  activate:()=>{void microphone();}});
$('wakeStart').onclick=()=>{if(voiceLoading||previewLang)return;continuousEnabled=$('continuous').checked;closeVoices();void wake.start(false);};
$('enroll').onclick=()=>{
  if(voiceLoading||previewLang)return;
  if(wake.enrolled){wake.forget();showPreview('','등록 정보를 지웠습니다.');return;}
  closeVoices();void wake.start(true);
};
$('wakeStop').onclick=()=>{wake.stop();notify('호출 대기를 껐습니다.',true);};
const samples={ko:'안녕하세요. 자비스입니다. 오늘은 무엇을 도와드릴까요?',en:'Hello, I am Jarvis. How can I help you today?'};
const voiceFields={ko:$('voiceKo'),en:$('voiceEn')};
const previewButtons={ko:$('previewKo'),en:$('previewEn')};
function showPreview(lang='',message=''){
  previewLang=lang;
  $('voiceStatus').textContent=message;
  for(const [key,button] of Object.entries(previewButtons)){
    button.textContent=key===lang?'정지':'미리 듣기';
    button.setAttribute('aria-label',(key==='ko'?'한국어':'영어')+' 음성 '+button.textContent);
  }
}
function stopPreview(){
  if(previewLang)cancel();
  showPreview();
}
function closeVoices(){
  if(voiceLoading){++job;bridge.action('cancel');voiceLoading=false;}
  stopPreview();
  $('continuous').checked=continuousEnabled;
  voiceDialog.close();
  $('voiceSettings').focus();
}
$('voiceSettings').onclick=async()=>{
  if(!connected||state!=='idle'||voiceDialog.open)return;
  wake.stop();
  const token=++job;
  voiceLoading=true;
  $('voiceSpeed').value=String(voices.speed);
  for(const lang of ['ko','en']){
    voiceFields[lang].replaceChildren(new Option('불러오는 중',''));
    voiceFields[lang].disabled=previewButtons[lang].disabled=true;
  }
  $('voiceSave').disabled=$('voiceSpeed').disabled=true;
  showPreview('','이 PC에서 사용할 수 있는 음성을 확인하고 있습니다.');
  voiceDialog.showModal();
  try{
    const items=await bridge.request('voices');
    if(token!==job)return;
    let changed=false;
    for(const lang of ['ko','en']){
      const field=voiceFields[lang];
      const list=items.filter(v=>v.lang===lang);
      field.replaceChildren(...list.map(v=>new Option(v.label,v.id)));
      if(!list.length)field.add(new Option('사용 가능한 음성 없음',''));
      else if(list.some(v=>v.id===voices[lang]))field.value=voices[lang];
      else changed=true;
      field.disabled=previewButtons[lang].disabled=!list.length;
    }
    $('voiceSave').disabled=$('voiceSpeed').disabled=!items.length;
    showPreview('',!items.length?'음성을 찾지 못했습니다. 다시 열어 주세요.':
      changed?'이전 목소리를 찾지 못했습니다. 새 음성을 선택해 저장해 주세요.':'');
    if($('voiceCancel')===document.activeElement)(voiceFields.ko.disabled?voiceFields.en:voiceFields.ko).focus();
  }catch{
    if(token!==job)return;
    for(const field of Object.values(voiceFields))field.replaceChildren(new Option('목록 없음',''));
    showPreview('','음성 목록을 불러오지 못했습니다. 잠시 후 다시 열어 주세요.');
  }finally{if(token===job)voiceLoading=false;}
};
for(const [lang,button] of Object.entries(previewButtons)){
  voiceFields[lang].onchange=stopPreview;
  button.onclick=()=>{
    const stop=lang===previewLang;
    stopPreview();
    if(!stop)void speak(samples[lang],lang);
  };
}
$('voiceSpeed').onchange=stopPreview;
$('voiceCancel').onclick=closeVoices;
voiceDialog.oncancel=e=>{e.preventDefault();closeVoices();};
$('voiceSave').onclick=()=>{
  stopPreview();
  const next={ko:voiceFields.ko.value||voices.ko,en:voiceFields.en.value||voices.en,speed:Number($('voiceSpeed').value)};
  try{localStorage.setItem('jarvis.voices',JSON.stringify(next));}
  catch{showPreview('','저장하지 못했습니다. 기존 설정은 그대로 유지됩니다.');return;}
  continuousEnabled=$('continuous').checked;
  if(!continuousEnabled)endConversation();
  Object.assign(voices,next);
  closeVoices();
};
async function speak(text,sample=''){
  if(state==='speaking'){cancel();return;}
  if(!connected||state!=='idle')return;
  const token=++job;
  if(sample)showPreview(sample,'음성을 준비하고 있습니다.');
  setState('speaking','음성 준비 중');
  try{
    context=new AudioContext();
    await context.resume();
    if(token!==job)return;
    const clean=text.replace(/[*#_~\x60]/g,'').trim();
    if(clean.length>1200)notify('긴 답변은 앞부분 1,200자까지 읽습니다.');
    const part=clean.slice(0,1200);
    const lang=/[가-힣ㄱ-ㅎㅏ-ㅣ\u1100-\u11ff]/.test(part)?'ko':'en';
    const voice=sample?voiceFields[sample].value:voices[lang];
    const speed=sample?Number($('voiceSpeed').value):voices.speed;
    const wav=await bridge.request('tts',{text:part,voice,speed});
    if(token!==job)return;
    const buffer=await context.decodeAudioData(wav.buffer.slice(wav.byteOffset,wav.byteOffset+wav.byteLength));
    if(token!==job)return;
    source=context.createBufferSource();
    source.buffer=buffer;
    source.connect(context.destination);
    meter();
    source.onended=()=>{if(token===job){releaseAudio();setState('idle');if(sample)showPreview();else if(continuousUntil)followUp();}};
    if(sample)showPreview(sample,(sample==='ko'?'한국어':'영어')+' 음성을 미리 듣고 있습니다.');
    setState('speaking',sample?'음성 미리 듣기':'AI 음성으로 읽는 중');
    source.start();
    document.body.dataset.playback='true';
  }catch{
    if(token!==job)return;
    releaseAudio();setState('idle');
    if(sample)showPreview('','재생할 수 없습니다. 다른 목소리를 선택하거나 출력 장치를 확인하세요.');
    else {boot.logStep('error','음성 합성','재생 실패');notify('음성을 재생할 수 없습니다. 출력 장치와 음성 설정을 확인하세요.');}
  }
}
const preview=$('artifact');
function developerMode(enabled){
  const button=$('developerMode');
  if(!button)return;
  button.setAttribute('aria-pressed',String(enabled));
  button.textContent=enabled?'개발':'일반';
  $('text').placeholder=enabled?'코드 분석이나 수정 요청을 입력하세요':'메시지를 입력하세요';
}
if($('developerMode'))$('developerMode').onclick=()=>{
  const enabled=$('developerMode').getAttribute('aria-pressed')==='true';
  if(state==='idle')void submit('개발자 모드 '+(enabled?'꺼줘':'켜줘'));
};
let artifactPending=false;
function developerPreview(line,artifact){
  const reopen=document.createElement('button');
  reopen.type='button';reopen.className='reopenArtifact';reopen.textContent='개발 결과 다시 보기';
  line.append(reopen);
  function show(){
    if(!line.isConnected||mode==='mini'||preview.open||$('permission').open)return;
    $('artifactTitle').textContent=artifact.title||'개발 결과';
    $('artifactName').textContent=artifact.project||'';
    const body=$('artifactBody');body.replaceChildren();
    const actions=document.createElement('div');actions.className='devActions';
    const action=(label,kind,file)=>{
      const button=document.createElement('button');button.type='button';button.textContent=label;
      button.onclick=async()=>{
        // Release the preview before the main process opens an approval dialog.
        if(artifactPending)return;
        preview.close();
        artifactPending=true;
        try{const r=await bridge.request('developerArtifact',{id:artifact.id,action:kind,...(file?{file}:{})});notify(r?.text||'작업을 완료하지 못했습니다.');}
        catch{notify('작업을 완료하지 못했습니다.');}
        finally{artifactPending=false;}
      };
      actions.append(button);
    };
    action('복사','copy');if(artifact.hasFolder!==false)action('폴더 열기','folder');
    body.append(actions);
    if(artifact.html){
      const frame=document.createElement('iframe');frame.title='HTML 미리보기';frame.setAttribute('sandbox','');
      const doc=document.createElement('template');doc.innerHTML=artifact.html;
      doc.content.querySelectorAll('script,iframe,object,embed,base,meta,link,form,svg,math').forEach(n=>n.remove());
      for(const el of doc.content.querySelectorAll('*'))for(const attr of [...el.attributes]){
        if(!['class','id','style','title','alt'].includes(attr.name)&&!(el.tagName==='IMG'&&attr.name==='src'&&/^data:image\/(png|jpeg|webp);base64,/i.test(attr.value)))el.removeAttribute(attr.name);
      }
      // srcdoc inherits the dashboard CSP. Serialize only CSS into a local stylesheet.
      const rules=[];
      for(const style of doc.content.querySelectorAll('style')){rules.push(style.textContent);style.remove();}
      for(const el of doc.content.querySelectorAll('[style]')){
        const id='preview-'+rules.length;
        el.classList.add(id);rules.push('.'+id+'{'+el.style.cssText+'}');el.removeAttribute('style');
      }
      const sheet=document.createElement('link');sheet.rel='stylesheet';
      sheet.href='data:text/css;charset=utf-8,'+encodeURIComponent(rules.join('\n'));
      doc.content.prepend(sheet);
      frame.srcdoc='<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src data:; img-src data:; font-src data:">'+doc.innerHTML;
      body.append(frame);
    }
    const pre=document.createElement('pre');pre.className='devCode';
    for(const [i,text] of String(artifact.body||'').slice(0,100000).split('\n').entries()){
      const span=document.createElement('span');
      span.className=text.startsWith('+')?'devAdd':text.startsWith('-')?'devRemove':'';
      span.textContent=text;if(i)pre.append('\n');pre.append(span);
    }
    body.append(pre);
    for(const file of (artifact.files||[]).slice(0,100))action(file,'file',file);
    preview.showModal();body.scrollTop=0;
  }
  reopen.onclick=show;
  show();
}
$('artifactClose').onclick=()=>preview.close();
preview.onclose=()=>{
  $('artifactBody').replaceChildren();
  $('artifactName').textContent='';
};
function addPreview(line,doc,image,name){
  const reopen=document.createElement('button');
  reopen.type='button';reopen.className='reopenArtifact';reopen.textContent='다시 보기';
  reopen.setAttribute('aria-haspopup','dialog');
  reopen.setAttribute('aria-label',(doc?.name||name||'생성 이미지')+' 다시 보기');
  line.append(reopen);
  function show(){
    if(!line.isConnected||mode==='mini'||preview.open||$('permission').open)return;
    $('artifactTitle').textContent=doc?'저장한 문서':'생성 이미지';
    $('artifactName').textContent=doc?.name||name||'Gemini';
    const content=$('artifactBody');
    if(doc)content.textContent=doc.text;
    else content.replaceChildren(image.cloneNode());
    preview.showModal();content.scrollTop=0;
    if($('bootCanvas').dataset.motion==='on')preview.animate([{opacity:0,transform:'translateY(8px)'},{opacity:1,transform:'none'}],{duration:190,easing:'ease-out'});
  }
  reopen.onclick=()=>{if(state==='idle')show();};
  if(image){
    image.onerror=()=>{reopen.remove();image.remove();notify('이미지를 표시할 수 없습니다. 원본 위치를 확인해 주세요.');};
    image.onload=()=>{scroll();if(state==='idle'&&line.checkVisibility())show();};
  }else show();
}
async function submit(text,direct=false){
  if(!connected||state!=='idle'||!text.trim())return;
  if(/^(?:방금 |현재 )?(?:작업을? )?(?:그만|중단해줘|멈춰줘|취소해줘)[.!]?$/.test(text.trim())){
    $('text').value='';bridge.action('emergency');refresh();return;
  }
  const useLive=online&&$('onlineMode').value==='live';
  if(useLive){
    if(!direct||$('developerMode').getAttribute('aria-pressed')==='true'){
      notify('작업과 개발 명령은 Auto 또는 로컬로 전환해 주세요.');return;
    }
    try{if(!await bridge.liveKey('status')){openLiveSettings();return;}}catch{notify('키 상태를 확인하지 못했습니다.');return;}
    if(state!=='idle'||!online||$('onlineMode').value!=='live')return;
  }
  const token=++job;
  notify();
  const fromVoice=voiceDraft;
  clearTimeout(followTimer);
  if(!fromVoice)continuousUntil=0;
  if(fromVoice&&continuousEnabled&&!continuousUntil)continuousUntil=Date.now()+300000;
  voiceDraft=false;$('text').value='';
  row('user',text.trim());
  reply=row('assistant','');
  if(mode==='orb')bridge.action('chat');
  setState('thinking');
  desk.begin(text.trim(),fromVoice,token);
  const prior=online?[]:messages.slice(-24).map(m=>m.content.length>100000?{...m,content:m.content.slice(-100000)}:m);
  prior.push({role:'user',content:text.trim()});
  try{
    const answer=await bridge.request('chat',{online,direct:direct===true,messages:prior,model:$('model').value,onlineMode:online?$('onlineMode').value:'auto',traceId:token});
    if(job!==token)return;
    const local=answer?.kind==='windows';
    if(local&&['attacker','normal'].includes(answer.visualMode))boot.setTheme(answer.visualMode);
    desk.reconcile(answer?.trail);
    const result=answer?.text||(answer?.incomplete?reply.textContent:answer);
    if(!result?.trim())throw Error('empty');
    if(answer.storageError)notify('이 답변을 저장하지 못했습니다. 창을 닫으면 사라질 수 있습니다.');
    if(answer.kind==='model'&&answer.modelName)reply.previousElementSibling.textContent='로컬 · '+answer.modelName;
    if(answer.kind==='live')reply.previousElementSibling.textContent=answer.modelName?'Live · '+answer.modelName:'Live';
    if(answer.kind==='live'||answer.kind==='model'||(answer.kind==='online'&&!answer.image))reply=formatReply(reply,result.trim());
    else reply.textContent=result.trim();
    continuing(false);
    if(typeof answer.incomplete==='string'&&answer.incomplete.trim()){
      const note=document.createElement('p');note.className='incompleteReply';note.textContent=answer.incomplete;
      reply.parentElement.append(note);
      if(answer.kind==='live')offerResume(reply);
    }
    if(resuming&&!answer.incomplete&&answer.historyEligible===true)clearResume();
    if(answer.kind==='live')liveUsage(reply,answer.usage);
    desk.finish();
    if(answer.kind==='developer'){
      if(typeof answer.developer==='boolean')developerMode(answer.developer);
      reply.previousElementSibling.textContent='Jarvis · 개발';
      if(answer.artifact)developerPreview(reply.parentElement,answer.artifact);
      reply=null;setState('idle');return;
    }
    if(answer.kind==='online'){
      reply.previousElementSibling.textContent=answer.image?'Gemini · 이미지':'온라인';
      if(answer.image){
        const image=document.createElement('img');
        image.alt='요청한 생성 이미지';reply.prepend(image);
        addPreview(reply.parentElement,null,image,answer.imageName);
        image.src=answer.image;
      }
    }
    if(local||answer.image){
      // Local filenames, process details and screen text stay out of the model history and TTS.
      if(local)reply.previousElementSibling.textContent='Windows · 내 PC';
      if(local&&answer.savedDocument)addPreview(reply.parentElement,answer.savedDocument);
      reply=null;
      setState('idle');
      if(fromVoice&&!answer.trail?.some(([s])=>['blocked','pending','denied','error'].includes(s)))followUp();
      return;
    }
    playback(reply,result);
    reply=null;
    prior.push({role:'assistant',content:result.trim()});
    if(!online)messages=prior;
    setState('idle');
    if(readAloud||fromVoice)await speak(result);
  }catch{
    if(job!==token)return;
    continuing(false);
    desk.finish('error');
    const partial=reply.textContent.trim();
    reply.textContent=partial ? partial+'\n\n[연결이 끊겨 답변이 중단되었습니다.]' : '답변을 받지 못했습니다.';
    if(useLive&&partial)offerResume(reply);
    reply=null;
    if(!$('text').value&&!(useLive&&(partial||resuming))){$('text').value=text;voiceDraft=fromVoice;}
    setState('idle');
    notify('모델 연결을 확인한 뒤 다시 보내 주세요.');
  }finally{if(useLive)window.dispatchEvent(new Event('live-budget-refresh'));}
}
async function microphone(){
  if(!connected)return;
  if(state==='listening'){
    if(recorder?.state==='recording')recorder.stop();
    else cancel();
    return;
  }
  if(state!=='idle'){cancel();return;}
  const token=++job;
  notify();
  setState('listening','마이크 연결 중');
  try{
    const input=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true},video:false});
    if(token!==job){input.getTracks().forEach(t=>t.stop());return;}
    stream=input;
    context=new AudioContext();
    source=context.createMediaStreamSource(input);
    meter();
    const chunks=[];
    detector=createDictation({onEnd:()=>{if(token===job&&recorder?.state==='recording')recorder.stop();}});
    recorder=new MediaRecorder(input,{mimeType:'audio/webm;codecs=opus'});
    recorder.ondataavailable=e=>{if(e.data.size)chunks.push(e.data);};
    recorder.onerror=()=>{if(token===job){cancel();boot.logStep('error','마이크','녹음 실패');notify('녹음에 실패했습니다. 마이크를 확인하세요.');}};
    recorder.onstop=async()=>{
      if(token!==job)return;
      releaseAudio();
      setState('thinking','음성 인식 중');
      try{
        const audio=new Uint8Array(await new Blob(chunks).arrayBuffer());
        if(token!==job)return;
        const text=await bridge.request('stt',audio);
        if(token!==job)return;
        setState('idle');
        if(!text.trim())throw Error('no speech');
        if(mode!=='chat')bridge.action('chat');
        $('text').value=[$('text').value.trim(),text.trim()].filter(Boolean).join(' ').slice(0,5000);
        voiceDraft=true;refresh();$('text').focus();
        notify('인식한 문장을 확인하고 보내세요. 답변을 소리 내어 읽습니다.',true);
      }catch{
        if(token===job){setState('idle');boot.logStep('error','음성 인식','변환 실패');notify('음성을 인식하지 못했습니다. 다시 말해 주세요.');}
      }
    };
    recorder.start();
    setState('listening');
    autoStop=setTimeout(()=>{if(recorder?.state==='recording')recorder.stop();},60000);
  }catch{
    if(job!==token)return;
    releaseAudio();setState('idle');
    boot.logStep('error','마이크','입력 장치 연결 실패');notify('마이크를 열 수 없습니다. Windows의 마이크 권한과 입력 장치를 확인하세요.');
  }
}
bridge.listen('delta',chunk=>{
  if(!reply)return;
  desk.step('stream','모델 응답을 받고 있습니다.');
  const log=$('history'),pinned=log.scrollHeight-log.scrollTop-log.clientHeight<55;
  reply.append(document.createTextNode(chunk));
  if(pinned)scroll();
});
bridge.listen('continuing',active=>continuing(active===true));
bridge.listen('mode',name=>{
  mode=name;
  if(mode==='mini'&&preview.open)preview.close();
  $('bootCanvas').dataset.mini=String(mode==='mini');
  document.body.dataset.mode=mode;
  refresh();
  if(mode==='chat'){$('text').focus();scroll();}
  else $('sphere').focus({preventScroll:true});
});
bridge.listen('closing',()=>{cancel();setState('closing');});
bridge.listen('notice',notify);
bridge.listen('shortcut',active=>{
  $('panic').title=active?'긴급 중지 (Ctrl+Alt+F10)':'전역 단축키 사용 불가 · 이 버튼 또는 Esc로 중지';
  if(!active)boot.logStep('pending','긴급 중지','전역 단축키 등록 실패 · 버튼 사용');
});
$('panic').onclick=()=>bridge.action('emergency');
bridge.listen('emergency',()=>{
  if(preview.open)preview.close();
  endConversation();
  wake.stop();
  if(voiceDialog.open)closeVoices();
  if(['listening','thinking','speaking'].includes(state))cancel();
  boot.logStep('cancel','긴급 중지','추가 실행을 중단했습니다. 적용된 변경은 유지됩니다.');
  notify('중지 요청을 보냈습니다. 이미 실행한 작업은 되돌리지 않습니다.',true);
});
bridge.listen('reminder',message=>{
  boot.logStep('result','일정 알림',message);notify(message,true);
});
let approvalId;
let permissionParts=[],permissionIndex=0,permissionFull='';
function renderPermissionPage(){
  const multiple=permissionParts.length>1;
  $('permissionPages').hidden=!multiple;
  $('permissionScope').hidden=!multiple;
  $('permissionDetail').textContent=permissionIndex<0?permissionFull:(permissionParts[permissionIndex]||'');
  $('permissionPage').textContent=permissionIndex<0?'전체':(permissionIndex+1)+' / '+permissionParts.length;
  $('permissionPrev').disabled=permissionIndex<=0;
  $('permissionNext').disabled=permissionIndex<0||permissionIndex>=permissionParts.length-1;
  $('permissionDetail').scrollTop=0;
}
$('permissionPrev').onclick=()=>{if(permissionIndex>0){permissionIndex--;renderPermissionPage();}};
$('permissionNext').onclick=()=>{if(permissionIndex>=0&&permissionIndex<permissionParts.length-1){permissionIndex++;renderPermissionPage();}};
$('permissionAll').onclick=()=>{permissionIndex=permissionIndex<0?0:-1;renderPermissionPage();};
function decide(allow){
  if(!approvalId)return;
  bridge.action('decision',{id:approvalId,allow});
  approvalId=null;
  $('permission').close();
}
bridge.listen('permission',request=>{
  if(!request){
    if($('permission').open)$('permission').close();
    approvalId=null;
    permissionParts=[];permissionFull='';permissionIndex=0;
    $('permissionDetail').textContent='';
    return;
  }
  approvalId=request.id;
  if(mode!=='chat'||(state!=='thinking'&&!artifactPending)){decide(false);return;}
  $('permissionTitle').textContent=request.title;
  permissionFull=String(request.detail||'');permissionParts=[];permissionIndex=0;
  const edit=/^(개발 사본 변경|중단된 작업 이어서 적용|체크포인트 복구|중단된 작업 복구)$/.test(request.title);
  $('allow').textContent=edit&&permissionFull.length>2500?'전체 변경안 1회 승인':'이번만 허용';
  const pageSize=edit?2500:permissionFull.length;
  for(let i=0;i<permissionFull.length;){
    let end=Math.min(i+pageSize,permissionFull.length);
    if(end<permissionFull.length&&/[\uD800-\uDBFF]/.test(permissionFull[end-1]))end--;
    permissionParts.push(permissionFull.slice(i,end));i=end;
  }
  renderPermissionPage();
  $('permission').showModal();
  $('permissionDetail').scrollTop=0;
  $('reject').focus();
});
$('reject').onclick=()=>decide(false);
$('allow').onclick=e=>{if(e.isTrusted)decide(true);};
$('permission').oncancel=e=>{e.preventDefault();decide(false);};
$('pc').onclick=()=>$('pcMenu').showModal();
$('examples').onclick=e=>{
  if(!e.target.matches('button')||!connected||state!=='idle')return;
  voiceDraft=false;$('text').value=e.target.textContent;refresh();$('text').focus();
};
$('pcClose').onclick=()=>$('pcMenu').close();
$('pcExamples').onclick=e=>{
  const example=e.target.closest('button[data-prompt]');
  if(!example)return;
  $('pcMenu').close();
  const input=$('text');
  input.setRangeText(example.dataset.prompt,input.selectionStart,input.selectionEnd,'end');
  voiceDraft=false;notify();refresh();input.focus();
};
bridge.listen('status',async(stage,info)=>{
  boot.status(stage,info);
  if(stage==='error'){
    if(voiceDialog.open)closeVoices();
    connected=false;cancel();setState('error');notify(info);return;
  }
  if(stage==='ready'){
    const token=job;
    await new Promise(resolve=>setTimeout(resolve,Math.max(0,1450-(performance.now()-started))));
    if(state==='closing'||token!==job)return;
    $('model').replaceChildren();
    for(const model of info.models){
      $('model').add(new Option({'qwen3:14b':'Qwen3 · 14B','gemma4:12b':'Gemma 4 · 12B'}[model]||'Qwen3 · 4B',model));
    }
    $('model').add(new Option('자동 · 로컬','auto'));
    if(savedModel==='auto'||info.models.includes(savedModel))$('model').value=savedModel;
    savedModel=$('model').value;warmModel();
    await restoreConversation();
    if(state==='closing'||token!==job)return;
    connected=true;
    $('signal').title=info.owned?'앱에서 시작한 로컬 세션':'기존 로컬 세션에 연결됨';
    setState('idle');
    if(mode==='chat')$('text').focus();
    if(info.registerLive){bridge.action('chat');openLiveSettings();}
    return;
  }
  if(stage==='starting')notify();
  setState('boot',stages[stage]);
});
for(const [button,name] of Object.entries({open:'chat',min:'minimize',close:'quit',mini:'mini'})){
  $(button).onclick=()=>bridge.action(name);
}
$('sphere').onclick=()=>bridge.action('chat');
$('themeSwitch').onclick=()=>{if(state==='idle'&&!$('text').value.trim())void submit($('themeSwitch').textContent);};
$('retry').onclick=()=>{notify();setState('boot');bridge.action('connect');};
$('auto').onclick=()=>{readAloud=!readAloud;refresh();if(!readAloud&&state==='speaking')cancel();};
$('talk').onclick=$('mic').onclick=microphone;
$('new').onclick=async()=>{
  if(state!=='idle'||!connected)return;
  setState('linking','새 대화 준비 중');
  try{if(!await bridge.request('newChat'))throw Error();}
  catch{notify('새 대화를 시작하지 못해 현재 대화를 유지합니다.');return;}
  finally{if(state==='linking')setState('idle');}
  desk.clear();
  messages=[];voiceDraft=false;$('history').replaceChildren();$('text').value='';
  document.body.classList.remove('has-chat');notify();refresh();$('text').focus();
};
$('text').oninput=()=>{
  if(!$('text').value.trim()&&voiceDraft){voiceDraft=false;notify();}
  refresh();
};
$('composer').onsubmit=e=>{e.preventDefault();if(state==='idle')void submit($('text').value,true);else if(state!=='linking')cancel();};
$('text').onkeydown=e=>{
  if(e.key==='Enter'&&!e.isComposing&&!e.shiftKey&&e.keyCode!==229){
    e.preventDefault();if(state==='idle')void submit($('text').value,true);
    else if(/^(?:방금 |현재 )?(?:작업을? )?(?:그만|중단해줘|멈춰줘|취소해줘)[.!]?$/.test($('text').value.trim())){$('text').value='';bridge.action('emergency');}
  }
};
window.addEventListener('keydown',e=>{
  if($('liveDialog').open||preview.open||$('permission').open||$('pcMenu').open||voiceDialog.open||$('workPanel').open)return;
  if(!$('bootHud').classList.contains('live'))return;
  if(e.key==='Escape'){
    if(['listening','thinking','speaking'].includes(state))cancel();
    else if(!$('notice').hidden&&state!=='error')notify();
    else if(mode!=='orb')bridge.action('orb');
  }
  if(e.ctrlKey&&e.code==='KeyM')bridge.action(mode==='mini'?'chat':'mini');
  if(e.ctrlKey&&e.code==='KeyN')$('new').click();
});
window.addEventListener('beforeunload',()=>{wake.stop();releaseAudio();});
refresh();
bridge.action('connect');

window.addEventListener('jarvis-project-changed',async()=>{
  desk.clear();clearResume();messages=[];restored=false;$('history').replaceChildren();document.body.classList.remove('has-chat');
  await restoreConversation();refresh();
});
const queued=setupMonitor({submit,notify,cancel});
$('networkMode').onclick=async()=>{
  if(!connected||state!=='idle')return;
  if(queued()){notify('대기 중인 작업이 끝난 뒤 전환해 주세요.');return;}
  if(!online&&!navigator.onLine){notify('인터넷 연결을 확인해 주세요.');return;}
  const enable=!online;
  setState('linking',enable?'구독 확인 중':'로컬로 전환 중');
  try{
    const result=await bridge.request('network',enable);
    const changed=online!==result.online;
    online=result.online;
    if(!online){if($('onlineMode').value==='live')$('onlineMode').value='auto';warmModel();}
    if(changed)desk.switchMode(online);
    const status=((result.textReady?'Codex 인증 확인':'Codex 연결 필요')+' / '+(result.imageReady?'Gemini 인증 확인':'Gemini 연결 필요'));
    $('networkMode').title=online?status+' · 로컬로 전환':'온라인 팀으로 전환';
    notify(online?'일반 대화와 최근 온라인 문답을 선택한 서비스로 보냅니다. 구독 사용량이 소모됩니다.':enable?status:'로컬 모델로 전환했습니다.',true);
  }catch{notify('모드 전환에 실패했습니다. 연결을 확인해 주세요.');}
  finally{if(state==='linking'){setState('idle');$('text').focus();}}
};
window.addEventListener('offline',()=>{
  if(online)notify('인터넷 연결이 끊겼습니다. 로컬로 전환할 수 있습니다.',true);
});

import {logStep} from './boot.js';
const $=id=>document.getElementById(id);
import {transmit,cancelTransmission} from './transmission.js';
const canvas=$('bootCanvas');
const pad=n=>String(n).padStart(2,'0');
const labels={input:'명령 접수',select:'도구 선택 모델',model:'대화 모델',pc:'Windows · 내 PC',approval:'승인 대기',allowed:'승인됨',denied:'승인 거절 · 취소',blocked:'실행 차단',error:'처리 오류',done:'응답 완료',cancel:'중지됨',stream:'답변 생성'};
Object.assign(labels,{plan:'단계 시작',result:'단계 응답',pending:'확인 필요',control:'창 제어',browser:'브라우저',mcp:'MCP',vision:'화면 분석'});
const clock=()=>new Date().toTimeString().slice(0,8);
let active,selected,count=0;
$('logToggle').onclick=()=>{ $('entries').hidden=!$('entries').hidden; $('logToggle').setAttribute('aria-expanded',String(!$('entries').hidden)); };
function show(item){
  selected?.button.removeAttribute('aria-current');
  selected=item;
  item.button.setAttribute('aria-current','true');
  const log=$('history');
  log.scrollTop+=item.line.getBoundingClientRect().top-log.getBoundingClientRect().top-10;
}
export function begin(text,voice,token,restored=false){
  if(!restored)transmit(text);
  const button=document.createElement('button'),time=document.createElement('time'),title=document.createElement('span');
  time.textContent='#'+pad(++count)+(restored?'':'   '+clock());
  title.textContent=text;button.append(time,title);
  const item={id:count,token,received:0,button,line:$('history').lastElementChild.previousElementSibling};
  button.onclick=()=>show(item);
  $('entries').prepend(button);$('entries').scrollTop=0;
  $('total').textContent=pad(count);$('examples').hidden=true;
  if(restored)return;
  active=item;show(item);
  step('input',voice?'음성 인식 · 확인 후 전송':'텍스트 · 입력창에서 전송');
}
export function step(stage,detail){
  if(!active||!labels[stage]||active.stage===stage||active.terminal)return;
  const failed=stage==='error';
  const source=failed?(active.stage==='stream'?'답변 생성':labels[active.stage]||'대화'):labels[stage];
  logStep(stage,'#'+pad(active.id)+' '+source,detail);
  active.stage=stage;
  window.dispatchEvent(new CustomEvent('jarvis-work-stage',{detail:{stage,source,detail}}));
  active.terminal=['error','blocked','denied','cancel','done','pending'].includes(stage);
}
window.jarvis.listen('route',(stage,detail,token,n)=>{
  if(active&&active.token===token&&n===active.received+1){active.received=n;step(stage,detail);}
});
export function reconcile(trail){
  if(active&&Array.isArray(trail))for(const [stage,detail] of trail.slice(active.received))step(stage,detail);
}
export function finish(stage='done'){
  if(!active)return;
  if(stage==='cancel'||stage==='error'||active.stage==='error')cancelTransmission();
  step(stage,stage==='done'?'응답을 명령 기록에 표시했습니다.':stage==='cancel'?'사용자가 응답을 중지했습니다.':'응답을 받지 못했습니다.');
  active=null;
}
export function clear(){
  cancelTransmission();active=selected=null;$('entries').hidden=true;$('logToggle').setAttribute('aria-expanded','false');count=0;
  $('entries').replaceChildren();$('total').textContent='00';
  $('examples').hidden=false;
}
export function switchMode(online){
  if(canvas.dataset.motion==='off'||document.hidden)return;
  const label=$('modeLabel'),button=$('networkMode');
  label.animate([{opacity:0,transform:'translateY('+(online?9:-9)+'px)'},{opacity:1,transform:'none'}],{duration:280,easing:'ease-out'});
  button.animate([{boxShadow:'inset 0 0 16px var(--cyan)'},{boxShadow:'inset 0 0 0 transparent'}],440);
  const svg=document.querySelector('#sphere .tactical');
  if(!svg||canvas.dataset.mini==='true')return;
  for(const delay of [0,105]){
    const wave=document.createElementNS(svg.namespaceURI,'circle');
    wave.setAttribute('r','103');wave.setAttribute('stroke','var(--cyan)');
    wave.setAttribute('stroke-width',delay?'.45':'1');wave.setAttribute('fill','none');
    wave.setAttribute('class','modeWave');wave.style.transformBox='fill-box';wave.style.transformOrigin='center';
    svg.append(wave);
    const fx=wave.animate([{transform:'scale(.22)',opacity:0},{opacity:.9,offset:.32},{transform:'scale(1)',opacity:0}],
      {duration:640,delay,direction:online?'normal':'reverse',easing:'ease-in-out',fill:'both'});
    fx.finished.then(()=>wave.remove(),()=>wave.remove());
  }
}


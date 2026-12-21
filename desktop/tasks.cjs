'use strict';
const organizer = require('./organizer.cjs');
const {scheduleDAG}=require('./scheduler.cjs');
const adapters = [
  organizer, require('./sheet.cjs'), require('./integrations.cjs'),
  require('./windows.cjs')
];
const parallelReads=new Map([['모니터 목록','monitors'],['시스템 음량','volume'],['도구 상태','tool_status'],['현재 CPU 사용량 알려줘','cpu']]);
async function goalRead(id,safe,tools=[...adapters.slice(0,-1),...(safe.extraTools||[]),adapters.at(-1)]){
    const pc=safe,text=[...parallelReads].find(pair=>pair[1]===id)?.[0];
    if(!text)throw Error('허용되지 않은 조회');
    let answer=null;
    try{for(const adapter of tools){pc.signal.throwIfAborted();answer=await adapter.handle(text,safe);if(answer!==null)break;}}catch{pc.signal.throwIfAborted();}
    const confirmed=id==='tool_status'?answer?.startsWith?.('앱 경로 확인'):id==='monitors'?/^모니터 \d+ · \d+×\d+/.test(answer):id==='cpu'?/^CPU 사용률 \d+%$/.test(answer):/^시스템 음량 (?:100|[1-9]?\d)%$/.test(answer);
    const ok=!!confirmed&&typeof answer==='string'&&!!answer.trim();

    return {ok,verified:ok,text:ok?answer:''};
}
async function parallel(input,pc,tools){
  const raw=input.trim().replace(/^자비스(?:야)?[,，]?\s+/,'').replace(/^동시에\s*[:：]/,'');
  const steps=raw.split(/\s*\+\s*/).map(s=>normalize(s.trim()));
  if(steps.length<2||steps.length>4||new Set(steps).size!==steps.length||steps.some(s=>!parallelReads.has(s)))
    return '실행하지 않았습니다. 동시에 실행할 서로 다른 안전 조회 2~4개를 지정해 주세요.';
  const safe=Object.create(pc,{approve:{value:async()=>false}});
  const goal=pc.goals?await pc.goals.create('안전 조회',steps.map(text=>({id:parallelReads.get(text)}))):null;
  const nodes=steps.map(text=>({id:parallelReads.get(text),depends:[],resources:[parallelReads.get(text)],kind:'read'}));
  const scheduleContext=Object.create(pc,{agentEvent:{value:event=>pc.agentEvent?.({...event,tool:event.tool==='volume'?'system_volume':event.tool,stage:event.stage==='execution'?'read':event.state==='success'?'result':'error',state:event.state==='success'?'done':event.state})}});
  let outcome;
  try{outcome=await scheduleDAG(nodes,scheduleContext,async node=>{
    if(goal)await pc.goals.checkpoint(goal.id,{id:node.id,state:'RUNNING'});
    const {ok,text:answer}=await goalRead(node.id,safe,tools);
    const text=steps.find(s=>parallelReads.get(s)===node.id);
    if(goal)await pc.goals.checkpoint(goal.id,{id:node.id,state:ok?'COMPLETED':'FAILED',summary:ok?answer.match(/(?:^|\s)(100|[1-9]?\d)%$/)?.[1]?.concat('%'):undefined});
    return {ok,verified:ok,text:text+' · '+(ok?answer:'조회 결과를 확인하지 못했습니다.')};
  });}finally{if(goal&&pc.signal.aborted)await pc.goals.cancel(goal.id);}
  const results=outcome.results.map(x=>x.result.text);
  return results.join('\n\n');
}

function plan(input) {
  const text=input.trim().replace(/^자비스(?:야)?[,，]?\s+/,'');
  const explicit=/^순서대로\s*[:：]/.test(text);
  const steps=(explicit ? text.replace(/^순서대로\s*[:：]/,'').split(/\s+(?:→|그리고|그다음)\s+/) : [text])
    .map(s=>normalize(s.trim()));
  if(steps.length>5 || steps.some(s=>!s.trim()) ||
    (explicit && (new Set(steps.map(s=>s.trim().toLowerCase().replace(/\s+/g,' '))).size!==steps.length ||
      steps.some(s=>s.length>500 || /[\r\n]/.test(s))))) return null;
  return steps;
}

function normalize(text){
  if (/^(?:현재\s*)?(?:열려\s*있는|실행\s*중인)\s*(?:프로그램|앱|창)(?:을|들|들을)?\s*(?:정리해서\s*)?(?:알려|보여)\s*(?:줘|주세요)[.!?]*$/.test(text))return '창 목록';
  if (/^(?:현재\s*)?(?:모니터|디스플레이)(?:가|는)?\s*(?:몇 개야|몇 대야|목록 보여줘|정보 알려줘)[?.!]*$/.test(text))return '모니터 목록';
  if (/^(?:현재\s*)?(?:시스템\s*)?(?:볼륨|음량)(?:이|을)?\s*(?:얼마야|알려줘|확인해줘)[?.!]*$/.test(text))return '시스템 음량';
  if (/^(?:열려 있는|실행 중인) 창(?:을|들)? (?:보여줘|알려줘)[.!]*$/.test(text))return '창 목록';
  if (/^기억해\s*(?:줘|주세요)(?:\s|[:：])/.test(text))return text.replace(/^기억해\s*(?:줘|주세요)\s*[:：]?\s*/,'기억해줘: ');
  const reminder=/^((?:(?:오늘|내일|모레|이번 주.{2,4}요일)\s*(?:(?:오전|오후|아침|저녁)\s*)?\d{1,2}(?:시|:\d{2})|\d+\s*(?:분|시간)\s*(?:뒤|후)).+?)(?:을|를)?\s*(?:알려|알림 설정해)\s*(?:줘|주세요)[.!]?$/.exec(text);
  if(reminder)return '일정 '+reminder[1];
  if (/^알림\s*추가/.test(text))return text.replace(/^알림/,'일정');
  const volume=/^(?:(?:시스템|컴퓨터)\s*)?(?:볼륨|음량|소리)(?:을|를)?\s*(\d{1,3})\s*(?:%|퍼센트)(?:로)?\s*(?:설정해줘|맞춰줘|바꿔줘|줄여줘|올려줘|내려줘)?[.!]?$/.exec(text);
  if(volume)return '시스템 음량 '+Number(volume[1])+'%';
  return text;
}

// Only split a user-declared sequence. Tool output and model replies never become new commands.
async function execute(input,pc,tools=adapters){
  pc.signal.throwIfAborted();
  if(/^(?:자비스(?:야)?[,，]?\s+)?동시에\s*[:：]/.test(input.trim()))
    return parallel(input,pc,tools===adapters&&pc.extraTools?[...adapters.slice(0,-1),...pc.extraTools,adapters.at(-1)]:tools);
  // Store only the directory the user selects. Never treat a saved path as a command.
  if (/^(?:앞으로\s*)?이 폴더를 (?:작업 폴더|프로젝트)(?:로|라고) 기억해\s*줘[.!]?$/.test(input.trim())) {
    const pick=await pc.dialog.showOpenDialog(pc.win,{properties:['openDirectory'],title:'작업 폴더 선택'});
    pc.signal.throwIfAborted();
    if(pick.canceled||pick.filePaths.length!==1)return '선택을 취소했습니다.';
    const folder=await require('./win-files.cjs').directory(pick.filePaths[0]);
    if(/[\r\n]/.test(folder))return '실행하지 않았습니다. 폴더 이름을 확인해 주세요.';
    const action=await organizer.resolveAlias(pc.stateDir,'작업폴더')?'수정':'등록';
    return organizer.handle('별칭 '+action+': 작업폴더='+folder,pc);
  }
  if (/^(?:지난번 작업하던 프로젝트|작업 ?폴더)(?:를)? 열어\s*줘[.!]?$/.test(input.trim())) {
    const folder=await organizer.resolveAlias(pc.stateDir,'작업폴더');
    if(!folder||!/^([A-Za-z]:\\)/.test(folder))return '실행하지 않았습니다. 먼저 작업 폴더를 지정해 주세요.';
    if(!await pc.approve('작업 폴더 열기',folder))return '취소했습니다.';
    const full=await require('./win-files.cjs').directory(folder);
    pc.signal.throwIfAborted();
    return await pc.shell.openPath(full)?'폴더를 열지 못했습니다.':'탐색기에 열기 요청을 보냈습니다. 결과 미확인';
  }
  const shortcut=/^별칭 실행\s*[:：]\s*([가-힣a-zA-Z0-9 _-]{1,40})$/.exec(input.trim());
  if(shortcut){
    const target=await organizer.resolveAlias(pc.stateDir,shortcut[1]);
    if(!['모니터 목록','시스템 음량','설정 목록','도구 상태','일정 목록'].includes(target))
      return '실행하지 않았습니다. 별칭으로는 모니터·음량·설정·도구·일정 조회만 가능합니다.';
    if(!await pc.approve('저장한 조회 실행',target))return '취소했습니다.';
    input=target;
  }
  if(/^내가 등록한 기억을 보여줘[.!]?$/.test(input.trim()))input='기억 목록';
  const steps=plan(input);
  if(tools===adapters&&pc.extraTools)tools=[...adapters.slice(0,-1),...pc.extraTools,adapters.at(-1)];
  if(!steps)return '실행하지 않았습니다. 서로 다른 명령을 최대 5개까지 “순서대로: 명령 → 명령”으로 입력하세요.';
  const multi=steps.length>1;
  const results=[];
  let denied=false;
  const guarded=Object.create(pc,{approve:{value:async(title,detail)=>{
    pc.signal.throwIfAborted();
    if(denied)return false;
    const allowed=await pc.approve(title,detail)===true;
    if(!allowed)denied=true;
    pc.signal.throwIfAborted();
    return allowed;
  }}});
  for(const [index,raw] of steps.entries()){
    pc.signal.throwIfAborted();
    await pc.checkpoint?.();
    const label=(index+1)+'/'+steps.length;
    if(multi)pc.route('plan',label+' · 대상과 권한 확인');
    let answer=null;
    try{
      const text=raw;
      if(/^(?:관리자 권한으로|결제해|로그인해|비밀번호를? (?:입력|읽|전송))/.test(text))
        answer='실행하지 않았습니다. 인증·결제·권한 상승은 직접 처리해 주세요.';
      else for(const tool of tools){
        pc.signal.throwIfAborted();
        await pc.checkpoint?.();
        if(tool===adapters.at(-1)&&pc.planTask&&!multi&&/(?:보여주고|하고|해서|열고|열어서|찾아서|한 뒤|한 다음|그리고|시켜서|작성하고|분석하고)/.test(text)){
          answer=await pc.planTask(text,guarded);
          if(answer!==null)break;
        }
        answer=await tool.handle(text,guarded);
        if(denied||answer!==null)break;
      }
      if(answer===null&&!denied&&pc.planTask)answer=await pc.planTask(text,guarded);
    }catch{
      pc.signal.throwIfAborted();
      answer='처리 중 오류가 발생했습니다. 변경 여부를 확인한 뒤 다시 요청하세요.';
    }
    pc.signal.throwIfAborted();
    if(!multi&&!denied&&answer===null){
      if (/^(?:로컬\s*(?:MCP|페이지)|창\s*PID|순서대로\s*[:：])/i.test(input.trim()) || /^(?:로컬\s*(?:MCP|페이지)|창\s*PID)/i.test(raw))
        answer='실행하지 않았습니다. 명령 형식과 대상을 확인해 주세요.';
      else return null;
    }
    if(denied && !answer)answer='승인이 거절되었습니다.';
    if(typeof answer!=='string'||!answer.trim())answer='실행하지 않았습니다. 정확한 작업을 확인하지 못했습니다.';
    results.push((multi?label+' · ':'')+answer);
    const failed=denied||/실행하지 않았|하지 못했|실패|오류가 발생|할 수 없|취소했|확인되지 않|거부되|변경됐습니다|결과 미확인|찾을 수 없|(?:입력|선택|등록|요청)해 주세요|저장하지 않|지원하지 않|거절되|재생 중인 파일이 없|유효하지 않|올바르지 않|지원되는 앱과 작업|처리하지 않|수정할 일정이 없|해당 별칭이 없|형식이 잘못|이미 등록된 주소|최대 10개까지 등록|찾지 못했|한도에 도달|등록된 주소가 아|해당 항목이 없|변경할 수 없|실행할 수 없/.test(answer);
    const pending=/요청을 보냈|결과 미확인|확인 불가|확인하지 못|확인해야/.test(answer);
    if(failed||pending){
      if(!denied)pc.route(pending?'pending':answer.startsWith('실행하지')?'blocked':'error',label+' · '+(pending?'실행 요청 후 결과 확인 필요':'작업 중단 · 응답 참조'));
      if(index+1<steps.length)results.push('이후 '+(steps.length-index-1)+'개 작업은 실행하지 않았습니다.');
      break;
    }
    if(multi)pc.route('result',label+' · 응답 수신');
  }
  return results.join('\n\n');
}
module.exports={goalRead,execute,plan,normalize};

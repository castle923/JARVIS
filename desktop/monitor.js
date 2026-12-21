const get=id=>document.getElementById(id);
const failure=new Set(['cancel','denied','blocked','error','pending']);

export function developmentStatus(dev){
  if(!dev)return {progress:'',detail:''};
  const valid=Number.isInteger(dev.done)&&Number.isInteger(dev.total)&&dev.total>0&&dev.done>=0&&dev.done<=dev.total;
  const progress=valid?`완료 ${dev.done}/${dev.total} · ${Math.floor(100*dev.done/dev.total)}% · 남은 작업 ${dev.total-dev.done}개`:'';
  const eta=valid&&Number.isFinite(dev.etaMs)&&dev.etaMs>=0&&!['FAILED','BLOCKED','CANCELLED'].includes(dev.status)
    ?'약 '+Math.ceil(dev.etaMs/1000)+'초':'미확인';
  const fields=[['프로젝트',dev.project],['전체 목표',dev.goal],['현재 단계',dev.step],
    ['진행률',progress||(dev.goal?'미확인':'')],['예상 잔여 시간',dev.goal?eta:''],
    ['처리 파일',dev.file],[/^\d+\/\d+$/.test(dev.range)?'처리 묶음':'코드 구간',dev.range],['모델',dev.model],['담당 역할',dev.role],
    ['빌드 상태',dev.build],['테스트 결과',dev.tests],['오류 위치',dev.location],
    ['오류 원인',dev.error],['수정 진행',dev.status==='REPAIRING'?'수정 중':''],
    ['재시도',Number.isInteger(dev.attempt)?dev.attempt+'회':''],['승인 대기',dev.approval],
    ['다음 단계',dev.next],['산출물',dev.output]];
  return {progress,detail:fields.filter(([,v])=>typeof v==='string'&&v.trim()).map(([k,v])=>k+' · '+v).join('\n')};
}

function setupMetrics(bridge,panel){
  const hud=get('bootHud'), hardware=get('hardwareStatus'), output=get('workMetrics');
  const meters=['gpu','cpu','ram','vram'].map(key=>{
    const row=hardware?.querySelector(`[data-meter="${key}"]`);
    return {key,label:row?.querySelector('output'),meter:row?.querySelector('meter')};
  });
  const watchers=new AbortController();
  const interval=6000;
  let timer=0, started=-Infinity, pending=false, stopped=false, sampled=false, values;

  function surfaces(){
    if(document.hidden||document.body.dataset.mode==='mini')return {work:false,live:false,boot:false};
    const rect=hardware?.getBoundingClientRect();
    const live=Boolean(hud?.classList.contains('live')&&rect&&rect.width>0&&rect.height>0&&
      rect.bottom>0&&rect.right>0&&rect.left<window.innerWidth&&rect.top<window.innerHeight&&
      getComputedStyle(hardware).visibility==='visible');
    const bootRect=hud?.getBoundingClientRect();
    const boot=Boolean(!hud?.classList.contains('live')&&bootRect&&bootRect.width>0&&bootRect.height>0&&bootRect.bottom>0&&bootRect.top<window.innerHeight&&
      getComputedStyle(hud).visibility==='visible');
    return {work:panel.open,live,boot};
  }

  function percent(key){
    const value=values?.[key];
    return Number.isFinite(value)&&value>=0&&value<=100?Math.round(value):null;
  }

  function display({work,live,boot}){
    if(work)output.textContent=sampled?['cpu','ram','gpu','vram'].map(key=>{
      const value=percent(key);
      return `${key.toUpperCase()} ${value===null?'미확인':`${value}%`}`;
    }).join(' · '):'측정 중';
    if(live)for(const {key,label,meter} of meters){
      const value=percent(key);
      if(label)label.textContent=value===null?'—':`${value}%`;
      if(meter){
        meter.value=value??0;
        meter.setAttribute('aria-valuetext',value===null?'미확인':`${value}%`);
      }
    }
    if(boot)for(const [index,key] of ['cpu','gpu','vram'].entries()){
      const gauge=get('btGauge'+index);
      if(!gauge)continue;
      const value=percent(key);
      const text=value===null?(sampled?'미확인':'측정 중'):value+'%';
      if(gauge.textContent!==text)gauge.textContent=text;

    }
  }

  function refresh(){
    clearTimeout(timer);
    if(stopped)return;
    const visible=surfaces();
    if(!visible.work&&!visible.live&&!visible.boot)return;
    display(visible);
    if(pending)return;
    const remaining=started+interval-performance.now();
    if(remaining>0){timer=setTimeout(refresh,Math.ceil(remaining));return;}
    pending=true;
    started=performance.now();
    void (async()=>{
      try{values=await bridge.metrics();}catch{values=undefined;}
      sampled=true;
      pending=false;
      refresh();
    })();
  }

  const changes=new MutationObserver(refresh);
  changes.observe(document.body,{attributes:true,attributeFilter:['data-mode']});
  if(hud)changes.observe(hud,{attributes:true,attributeFilter:['class','hidden','style']});
  if(hardware)changes.observe(hardware,{attributes:true,attributeFilter:['class','hidden','style']});
  const intersection=hardware&&new IntersectionObserver(refresh);
  intersection?.observe(hardware);
  document.addEventListener('visibilitychange',refresh,{signal:watchers.signal});
  window.addEventListener('resize',refresh,{signal:watchers.signal});
  refresh();
  return {refresh,stop(){
    stopped=true;
    clearTimeout(timer);
    changes.disconnect();
    intersection?.disconnect();
    watchers.abort();
  }};
}

const amount=n=>Number.isFinite(n)&&n>=0?'USD '+n.toLocaleString('ko-KR',{maximumFractionDigits:8}):'미확인';
export function budgetView(b){
  if(!b||typeof b!=='object')return {totals:'예산을 확인할 수 없습니다.',warning:'',recent:[]};
  const unknown=Boolean(b.unknown);
  const totals=[b.month,b.model,'월 한도 '+amount(b.limit),'이번 달 추정 '+amount(b.spent),
    Number.isFinite(b.percent)?'예산 사용률 '+b.percent.toLocaleString('ko-KR',{maximumFractionDigits:1})+'%':'',
    '오늘 추정 '+amount(b.today),
    (unknown?'집계된 금액 기준 잔여 ':'추정 잔여 ')+amount(b.remaining)].filter(Boolean).join(' · ');
  const warning=[b.threshold>=100?'예산 한도 도달':b.threshold>=50?'예산 '+b.threshold+'% 도달':'',
    unknown?'일부 요청 비용 미확인':''].filter(Boolean).join(' · ');
  const recent=(Array.isArray(b.recent)?b.recent:[]).map(r=>{
    const d=new Date(r.at);
    const count=k=>Number.isFinite(r[k])?r[k].toLocaleString('ko-KR'):'미확인';
    return [Number.isNaN(d.getTime())?'시각 미확인':d.toLocaleString('ko-KR'),r.model,'추정 '+amount(r.costUsd),
      '입력 '+count('input'),'출력 '+count('output'),'캐시 읽기 '+count('cacheRead'),'캐시 쓰기 '+count('cacheWrite'),
      '호출 '+count('requests'),'추가 비용 '+amount(r.extraUsd)].filter(Boolean).join(' · ');
  });
  return {totals,warning,recent};
}
const timelineLabels={running:'실행 중',paused:'일시정지',finished:'종료',pending:'대기',input:'접수',plan:'계획',model:'모델 호출',pc:'도구 실행',approval:'승인 대기',allowed:'승인',denied:'승인 거절',result:'결과 확인',verify:'검증',verification:'검증',recover:'복구',recovery:'복구',cleanup:'자원 정리',completed:'완료',done:'완료',blocked:'차단',failed:'실패',error:'오류',cancel:'취소',cancelled:'취소'};
function timelineLabel(value){return typeof value==='string'?(Object.hasOwn(timelineLabels,value.toLowerCase())?timelineLabels[value.toLowerCase()]:value):'';}
function timeLabel(iso){const date=new Date(iso);return iso&&!Number.isNaN(date.getTime())?date.toLocaleString('ko-KR'):'';}
export function timelineView(snapshot){
  if(!snapshot)return {stamp:'저장된 실행 기록이 없습니다.',rows:[]};
  const events=Array.isArray(snapshot.events)?snapshot.events.filter(Boolean):[];
  const rows=events.slice().sort((a,b)=>String(a.at||'').localeCompare(String(b.at||''))).slice(-10).map(e=>
    [timeLabel(e.at),Number.isInteger(e.index)&&Number.isInteger(e.total)&&e.total>0?e.index+'/'+e.total:'',
      timelineLabel(e.stage),e.tool,timelineLabel(e.state),Number.isInteger(e.attempt)&&e.attempt>0?e.attempt+'차 시도':''].filter(Boolean).join(' · '));
  return {stamp:[timelineLabel(snapshot.state),timeLabel(snapshot.updated),rows.length?'최근 '+rows.length+'건':'단계 기록 없음'].filter(Boolean).join(' · '),rows};
}
export function setupIntelligence(bridge){
  const root=get('intelligencePanel'),panel=get('workPanel');
  let project=null,version=0,busy=false,editId=null,pending=null;
  const notice=text=>{get('intelligenceNotice').textContent=text;};
  const value=(v,unit='')=>Number.isFinite(v)?v.toLocaleString('ko-KR')+unit:'미확인';
  const btn=(label,act)=>{const b=document.createElement('button');b.type='button';b.textContent=label;b.onclick=act;return b;};
  function rows(id,list,empty,describe,actions){
    const box=get(id);box.replaceChildren();
    if(!list.length){box.textContent=empty;return;}
    for(const item of list){
      const article=document.createElement('article'),p=document.createElement('p');p.textContent=describe(item);article.append(p);
      const buttons=actions?.(item)||[];
      if(buttons.length){const group=document.createElement('div');group.className='work-actions';group.append(...buttons);article.append(group);}
      box.append(article);
    }
  }
  function stopEditing(){editId=null;get('memoryDraft').value='';get('memorySave').textContent='기억 추가';get('memoryReset').hidden=true;}
  function dismiss(){pending=null;get('intelligenceConfirm').hidden=true;}
  function ask(label,action){
    if(busy)return;
    const origin=document.activeElement;
    pending={action,origin};get('intelligenceQuestion').textContent=label;
    get('intelligenceConfirm').hidden=false;get('intelligenceDecline').focus();
  }
  async function call(type,args,after){
    if(busy)return;
    busy=true;root.setAttribute('aria-busy','true');notice('처리 중');
    const index=args.action==='index';
    if(index){get('cancelMemoryIndex').hidden=false;get('cancelMemoryIndex').disabled=false;}
    try{
      const result=await bridge.request(type,args);
      if(args.action!=='search')await refresh();
      if(result?.projectChanged)window.dispatchEvent(new Event('jarvis-project-changed'));
      after?.(result);
      notice(result?.message||'요청 처리가 끝났습니다.');
    }catch{notice('처리하지 못했습니다. 프로젝트와 연결 상태를 확인해 주세요.');}
    finally{busy=false;root.removeAttribute('aria-busy');if(index)get('cancelMemoryIndex').hidden=true;}
  }
  const memory=(action,id,text,after)=>call('memory',{action,id,text},after);
  function draw(s){
    const m=s?.memory,p=s?.performance,goals=s?.goals||[],artifacts=s?.artifacts||[];
    if(project!==(m?.project||null)){stopEditing();dismiss();get('memoryQuery').value='';get('memoryMatches').replaceChildren();project=m?.project||null;}
    const empty=s?'등록된 항목이 없습니다.':'정보를 조회할 수 없습니다.';
    rows('goalRows',goals,empty,g=>{
      const tasks=Array.isArray(g.tasks)?g.tasks:null;
      const counts=new Map();
      for(const t of tasks||[]){const label=timelineLabel(t?.state||t?.status)||'미확인';counts.set(label,(counts.get(label)||0)+1);}
      return [g.title,timelineLabel(g.state),tasks?'전체 '+tasks.length+'개 · '+[...counts].map(([k,n])=>k+' '+n).join(' · '):'작업 수 '+value(g.tasks),tasks?.filter(t=>t.summary).map(t=>t.id+' '+t.summary).join(' · '),g.error].filter(Boolean).join('\n');
    },g=>[
      ...((g.manual??g.resumable)?[btn('재개',()=>call('goal',{action:'resume',id:g.id}))]:[]),
      ...(!['completed','finished','cancelled','canceled','done','완료','취소'].includes(String(g.state).toLowerCase())?[btn('목표 취소',()=>ask(g.title+' 목표를 취소할까요?',()=>call('goal',{action:'cancel',id:g.id})))]:[])
    ]);
    const perf=[p?[(p.model||'모델 미확인'),p.mode,'첫 응답 '+value(p.ttftMs,'ms'),'생성 '+value(p.tps,' tokens/s'),'응답 '+value(p.totalMs,'ms'),'로드 '+value(p.loadMs,'ms'),'입력 '+value(p.input),'출력 '+value(p.output)].filter(Boolean).join(' · '):'응답 측정값 미확인'];
    for(const r of p?.runners||[])perf.push([r.role,r.model,'첫 응답 '+value(r.ttftMs,'ms'),'전체 '+value(r.totalMs,'ms'),'입력 '+value(r.input),'출력 '+value(r.output)].filter(Boolean).join(' · '));
    for(const r of s?.models||[])perf.push([r.model,'메모리 '+value(Number.isFinite(r.bytes)?Math.round(r.bytes/1048576):null,' MiB'),'VRAM '+value(Number.isFinite(r.vramBytes)?Math.round(r.vramBytes/1048576):null,' MiB'),'문맥 '+value(r.context)].join(' · '));
    rows('performanceRows',perf,empty,String);
    get('memoryProject').textContent=project?[project,'색인 문서 '+value(m.index?.files),'최근 색인 '+(timeLabel(m.index?.updated)||'미확인'),m.embedding?'임베딩 사용':'키워드 검색'].join(' · '):'선택한 프로젝트가 없습니다.';
    for(const el of root.querySelectorAll('[data-memory]:not([data-memory="select"]),#memorySave,#memoryQuery,#memoryDraft'))el.disabled=!project;
    rows('memoryRows',m?.records||[],empty,r=>[r.text,timeLabel(r.verifiedAt)].filter(Boolean).join('\n'),r=>[
      btn('수정',()=>{editId=r.id;get('memoryDraft').value=r.text;get('memorySave').textContent='수정 저장';get('memoryReset').hidden=false;get('memoryDraft').focus();}),
      btn('삭제',()=>ask('다음 기억을 삭제할까요?\n'+r.text,()=>memory('remove',r.id,undefined,()=>{if(editId===r.id)stopEditing();get('memoryMatches').replaceChildren();})))
    ]);
    rows('artifactRows',artifacts,empty,a=>[a.name,a.verified?'검증됨':'검증 미확인',timeLabel(a.at)].filter(Boolean).join(' · '),a=>[btn('산출물 열기',()=>call('artifact45',{id:a.id}))]);
  }
  async function refresh(){
    const n=++version;
    let s=null;try{s=await bridge.intelligence();}catch{}
    if(version===n&&panel.open)draw(s);
  }
  for(const section of root.querySelectorAll('details'))section.addEventListener('toggle',()=>{
    if(section.open&&panel.open&&!busy)void refresh();
  });
  get('memoryReset').onclick=stopEditing;
  get('cancelMemoryIndex').onclick=async()=>{
    const b=get('cancelMemoryIndex');if(b.disabled||b.hidden)return;b.disabled=true;notice('색인 중지 요청 중');
    try{await bridge.request('memory',{action:'cancelIndex'});}
    catch{notice('색인 중지를 요청하지 못했습니다.');b.disabled=false;}
  };
  get('memorySave').onclick=()=>{const text=get('memoryDraft').value.trim();if(!text){get('memoryDraft').focus();return;}void memory(editId?'edit':'add',editId||undefined,text,()=>{stopEditing();get('memoryMatches').replaceChildren();});};
  for(const b of root.querySelectorAll('[data-memory]'))b.onclick=()=>{
    const a=b.dataset.memory;
    if(a==='index'){ask(project+'의 문서 색인을 다시 만들까요?',()=>memory(a));return;}
    if(a==='search'){const q=get('memoryQuery').value.trim();if(!q){get('memoryQuery').focus();return;}void memory(a,undefined,q,result=>rows('memoryMatches',Array.isArray(result)?result:[],'검색 결과 없음',r=>[r.text,'출처 '+(r.source||'미확인'),timeLabel(r.verifiedAt)].filter(Boolean).join('\n')));return;}
    void memory(a);
  };
  get('intelligenceDecline').onclick=()=>{const origin=pending?.origin;dismiss();origin?.focus();};
  get('intelligenceAccept').onclick=()=>{const action=pending?.action;dismiss();void action?.();};
  panel.addEventListener('close',()=>{version++;dismiss();});
  return refresh;
}
export function setupMonitor({submit,notify,cancel}){
  const bridge=window.jarvis, panel=get('workPanel'), queue=[];
  const metrics=setupMetrics(bridge,panel);
  let cancellingCurrent=false,work=null, dispatching=false, scheduled=0;
  const state=()=>document.body.dataset.state;
  const busy=()=>work?.state==='running'||work?.state==='paused';
  function redrawQueue(){
    get('queueItems').replaceChildren(...queue.map((text,index)=>{
      const li=document.createElement('li'),remove=document.createElement('button');
      remove.type='button';remove.textContent='삭제';remove.setAttribute('aria-label',(index+1)+'번째 작업 삭제');
      remove.onclick=()=>{queue.splice(index,1);redrawQueue();get('queueInput').focus();};
      li.append(text,remove);return li;
    }));
  }
  function resetQueue(){
    clearTimeout(scheduled);queue.length=0;redrawQueue();
  }
  function schedule(){
    clearTimeout(scheduled);
    scheduled=setTimeout(async()=>{
      if(dispatching||busy()||!queue.length||state()!=='idle'||document.querySelector('dialog[open]'))return;
      // submit normally consumes the composer. Leave a user's unsent draft untouched.
      if(get('text').value.trim())return;
      const command=queue.shift();redrawQueue();dispatching=true;
      try{await submit(command);}catch{resetQueue();notify('대기 중인 작업을 중단했습니다.');}
      finally{dispatching=false;if(queue.length)schedule();}
    },80);
  }
  function render(){
    const stage=({input:'접수',plan:'단계 실행',select:'계획 수립',model:'대화 모델',approval:'승인 대기',allowed:'승인',denied:'승인 거절',result:'결과 확인',pc:'내 PC',cancel:'취소',blocked:'차단',error:'오류',pending:'확인 필요'})[work?.stage]||'', progress=work?.progress;
    const status={running:'실행 중',paused:'다음 단계 대기',finished:'종료됨'}[work?.state]||'대기 중';
    const current=status+(stage?' · '+stage:'');
    if(get('workStatus').textContent!==current)get('workStatus').textContent=current;
    const elapsed=Number.isFinite(work?.elapsedMs)?'경과 '+Math.floor((work.elapsedMs+(busy()?performance.now()-work.received:0))/1000)+'초':'';
    const fraction=progress?'완료 '+progress.completed+'/'+progress.total+' · '+Math.floor(100*progress.completed/progress.total)+'%'+
      (work.stage==='plan'?'':' · '+progress.current+'단계 '+progress.tool):'';
    const batch=work?.dev?.batch,generation=work?.dev?.generation;
    const batchText=batch&&('변경 묶음 '+batch.current+'/'+batch.total+' · 완료 '+batch.completed+'/'+batch.count+' ('+Math.floor(100*batch.completed/batch.count)+'%) · '+(batch.file||''));
    const generationText=generation&&('생성 '+generation.current+'/'+generation.total+' · '+(generation.file||''));
    const dev=work?.dev;
    const development=developmentStatus(dev);
    get('workDetail').textContent=[work?.id?'#'+work.id.slice(0,8):'',work?.detail,development.progress?'':fraction,elapsed,
      development.detail
    ].filter(Boolean).join('\n');
    get('workSummary').hidden=!work;
    get('workSummary').textContent=[current,dev?.step,development.progress,dev?.rollback,batchText,generationText].filter(Boolean).join(' · ');
    if(batchText||generationText)get('workDetail').textContent+=[batchText,generationText].filter(Boolean).map(x=>'\n'+x).join('');
    get('workPause').disabled=!busy()||work?.state!=='paused'&&!((batch||generation)&&['model','pc'].includes(work?.stage))&&['model','approval','pc','error','denied','blocked'].includes(work?.stage);
    get('workPause').textContent=work?.state==='paused'?'재개':'일시정지';
    get('workPause').title='단계 경계에서 일시정지하거나 재개합니다.';
    get('devControls').hidden=get('developerMode').getAttribute('aria-pressed')!=='true';
    get('workCancel').disabled=!busy()&&state()!=='thinking';
  }
  let budgetVersion=0,previousWarning='';
  async function refreshBudget(){
    const version=++budgetVersion;
    let value;try{value=await bridge.budget();}catch{}
    if(version!==budgetVersion)return;
    const view=budgetView(value);
    get('budgetTotals').textContent=view.totals;
    if(get('budgetWarning').textContent!==view.warning)get('budgetWarning').textContent=view.warning;
    get('budgetRecent').replaceChildren(...view.recent.map(t=>{const li=document.createElement('li');li.textContent=t;return li;}));
    if(!view.recent.length)get('budgetRecent').textContent=value?'요청 기록 없음':'조회 실패';
    if(view.warning&&view.warning!==previousWarning&&!panel.open)notify(view.warning,true);
    if(value)previousWarning=view.warning;
  }
  window.addEventListener('live-budget-refresh',refreshBudget);
  let timelineVersion=0,timelineTimer=0;
  async function refreshTimeline(){
    if(!panel.open)return;
    const version=++timelineVersion;
    let data;
    try{data=timelineView(await bridge.agentStatus());}
    catch{data={stamp:'실행 기록을 조회하지 못했습니다.',rows:[]};}
    if(version!==timelineVersion||!panel.open)return;
    if(get('agentStamp').textContent!==data.stamp)get('agentStamp').textContent=data.stamp;
    const list=get('agentSteps');
    if(list.children.length!==data.rows.length||data.rows.some((text,i)=>list.children[i].textContent!==text))
      list.replaceChildren(...data.rows.map(text=>{const li=document.createElement('li');li.textContent=text;return li;}));
    list.hidden=!data.rows.length;
  }
  get('agentTimeline').addEventListener('toggle',()=>{if(get('agentTimeline').open)void refreshTimeline();});
  const refreshIntelligence=setupIntelligence(bridge);
  get('workOpen').onclick=()=>{if(panel.open)return;panel.showModal();render();metrics.refresh();void refreshBudget();void refreshTimeline();void refreshIntelligence();};
  get('compactWork').onclick=get('workOpen').onclick;
  get('workClose').onclick=()=>panel.close();
  get('artifact').addEventListener('close',schedule);
  panel.addEventListener('close',()=>{metrics.refresh();schedule();timelineVersion++;clearTimeout(timelineTimer);});
  get('queueAdd').onclick=()=>{
    const field=get('queueInput'),value=field.value.trim();
    if(!value){field.focus();return;}
    if(queue.length>=10||queue.some(item=>item.replace(/\s+/g,' ')===value.replace(/\s+/g,' '))){
      field.setCustomValidity('서로 다른 작업을 최대 10개까지 추가할 수 있습니다.');field.reportValidity();field.setCustomValidity('');return;
    }
    queue.push(value);field.value='';redrawQueue();field.focus();
  };
  get('workPause').onclick=()=>bridge.action(work?.state==='paused'?'resume':'pause');
  get('workCancelAll').onclick=()=>{resetQueue();if(busy()||state()==='thinking')cancel();render();};
  get('workCancel').onclick=()=>{cancellingCurrent=true;cancel();render();if(busy())get('workStatus').textContent='중지 요청 중';};
  panel.querySelectorAll('[data-manage]').forEach(button=>button.onclick=()=>{
    if(state()!=='idle'||busy()){notify('현재 작업이 끝난 뒤 열 수 있습니다.');return;}
    if(get('text').value.trim()){notify('작성 중인 메시지를 먼저 보내거나 지워 주세요.');return;}
    panel.close();void submit(button.dataset.manage);
  });
  bridge.listen('work',event=>{if(!event)return;
    if(panel.open&&get('agentTimeline').open){clearTimeout(timelineTimer);timelineTimer=setTimeout(refreshTimeline,150);}
    document.body.dataset.waiting=String(event.state==='paused'||(event.state==='running'&&event.stage==='approval'));
    work={...event,received:performance.now()};render();if(!cancellingCurrent&&(failure.has(event.stage)||failure.has(event.state)))resetQueue();else schedule();if(event.state==='finished'||event.stage==='input')cancellingCurrent=false;});
  bridge.listen('emergency',()=>{resetQueue();if(panel.open)panel.close();});
  window.addEventListener('jarvis-work-stage',({detail})=>{
    if(!cancellingCurrent&&failure.has(detail.stage))resetQueue();
    if(!busy()){
      get('workSummary').textContent=[detail.source,detail.detail].filter(Boolean).join(' · ');
      get('workSummary').hidden=false;
    }
  });
  const elapsedTimer=setInterval(()=>{if(panel.open&&busy())render();},1000);
  const observer=new MutationObserver(()=>{if(['error','closing'].includes(state()))resetQueue();render();schedule();});
  observer.observe(document.body,{attributes:true,attributeFilter:['data-state']});
  get('text').addEventListener('input',schedule);
  window.addEventListener('beforeunload',()=>{clearInterval(elapsedTimer);observer.disconnect();metrics.stop();clearTimeout(scheduled);});
  return ()=>queue.length>0||dispatching;
}

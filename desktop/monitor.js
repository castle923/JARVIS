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
  get('workOpen').onclick=()=>{if(panel.open)return;panel.showModal();render();metrics.refresh();};
  get('compactWork').onclick=get('workOpen').onclick;
  get('workClose').onclick=()=>panel.close();
  get('artifact').addEventListener('close',schedule);
  panel.addEventListener('close',()=>{metrics.refresh();schedule();});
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

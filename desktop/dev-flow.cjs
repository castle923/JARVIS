'use strict';
const {randomUUID}=require('node:crypto');
const {hash,valid,secret}=require('./dev-workspace.cjs');
const labels={scan:'프로젝트 분석',plan:'계획 수립',edit:'코드 변경',build:'빌드',run:'실행',test:'테스트',review:'변경 검토',package:'패키지 검증'};
const states={scan:'ANALYZING',plan:'PLANNING',test:'TESTING',review:'REVIEWING'};
const issues=[
 [/거절|취소|권한|denied|EACCES|EPERM/i,'권한'],[/인증|401|expired/i,'인증'],[/한도|429/,'API 한도'],[/네트워크|연결|ECONN|fetch failed/i,'연결'],
 [/디스크|저장 공간|ENOSPC/i,'디스크'],[/VRAM|CUDA/i,'VRAM'],[/메모리|ENOMEM|out of memory/i,'메모리'],[/충돌|conflict|변경되|다릅니다/i,'충돌'],
 [/길이 초과|잘림/,'모델 길이'],[/형식|모델 응답/,'모델 형식'],[/SyntaxError|문법/i,'문법'],[/TS\d{4}|TypeError/i,'타입'],[/ModuleNotFound|ImportError|Cannot find module/i,'import'],[/ENOENT|FileNotFound/i,'파일 누락'],[/version mismatch|ERESOLVE/i,'버전 충돌'],[/dependency|의존성/i,'의존성'],[/AssertionError|assertion failed/i,'논리']
];
function diagnose(log,tool){
 const cause=issues.find(([re])=>re.test(log))?.[1]||({build:'빌드',run:'런타임',test:'테스트'}[tool]||'작업');
 const m=log.match(/(?:File ["']|^|\s|\/)([\w가-힣./-]+\.(?:py|[cm]?js|tsx?))(?::|["'], line )(\d+)/m);
 const location=m?m[1].split('/').at(-1)+':'+m[2]:'';
 const line=log.split('\n').filter(s=>/error|exception|fail|오류/i.test(s)).at(-1)||log.slice(-200);
 return {cause,location,key:hash(cause+location+line.replace(/\d+(\.\d+)?\s*ms/g,''))};
}
function plan(goal,model,files){
 const tests=files.filter(f=>/(^|\/)test_.*\.py$|\.test\.[cm]?js$/i.test(f));
 const repair=/고쳐|수정|해결/.test(goal)&&/오류|실패|에러|버그/.test(goal);
 const edit=!repair&&/추가|구현|변경|작성|개발해|리팩|생성|개선|수정/.test(goal);
 const pack=/배포|패키|zip/i.test(goal);
 const steps=['scan','plan'];
 if(edit)steps.push('edit');
 if(edit||/빌드|컴파일|배포|실행 가능한/.test(goal)||(!edit&&!/런타임|테스트|실행|시험/.test(goal)))steps.push('build');
 if(edit&&!tests.length&&!/테스트|시험/.test(goal)||/런타임|실행|동작|배포/.test(goal)||repair&&!/빌드|테스트|시험/.test(goal))steps.push('run');
 if(tests.length||/테스트|시험/.test(goal))steps.push('test');
 steps.push('review');
 if(pack||/실행\s*가능한\s*프로그램/.test(goal))steps.push('package');
 const id=randomUUID();
 return {id,goal,model,status:'PENDING',created:Date.now(),steps:steps.map((tool,i)=>({
  id:id+'-'+i,tool,priority:i,requires:i?[id+'-'+(i-1)]:[],status:'PENDING',retries:0,
  role:tool==='edit'?model:'Jarvis',expected:labels[tool]+(['run','test','build'].includes(tool)?' · 종료 코드 0':' · 결과 확인'),next:steps[i+1]||null
 }))};
}
function fingerprint(data,memory){
 return hash(JSON.stringify([memory.branch,memory.commit,Object.entries(data.hashes).sort(([a],[b])=>a.localeCompare(b))]));
}
async function run({job,memory,ctx,save,scan,propose,check,finish,entry,initial}){
 let snapshot=initial;
 const started=Date.now(),doneBefore=job.steps.filter(t=>t.status==='COMPLETED').length;
 const track=async(step,status,detail)=>{
  step.status=status;
  job.status=status==='COMPLETED'&&step.next?'READY':status;
  const done=job.steps.filter(t=>t.status==='COMPLETED').length,total=job.steps.length;
  const elapsed=Date.now()-started;
  ctx.phase(status==='BLOCKED'||status==='FAILED'?'error':'plan',detail,{
   goal:job.goal,status:job.status,done,total,step:labels[step.tool],model:job.model,role:step.role,file:step.entry||'',attempt:step.retries,
   etaMs:done>doneBefore?Math.round(elapsed*(total-done)/(done-doneBefore)):null,
   next:labels[step.next]||'결과 확인',error:step.error||'',location:step.location||'',build:job.build,tests:job.tests});
  await save();
 };
 if(job.applied){
  const {id,files}=job.applied,step=job.steps.find(t=>t.id===id);
  if(!step||!job.expected||snapshot.partial||fingerprint(snapshot,memory)!==job.expected||!files.every(([f,h])=>snapshot.hashes[f]===h))throw Error('저장 이후 파일 변경 감지');
  if(step.tool==='edit'){step.status='COMPLETED';step.files=files.map(([f])=>f);step.result='저장 완료 지점 복원';}
  job.fingerprint=job.expected;delete job.expected;delete job.applied;await save();
 }
 if(job.fingerprint&&(snapshot.partial||job.fingerprint!==fingerprint(snapshot,memory)))throw Error('중단 이후 프로젝트 또는 Git이 변경되었습니다. 다시 분석하세요.');
 async function afterWrite(){
  const data=await scan();
  if(!job.expected||data.partial||fingerprint(data,memory)!==job.expected)throw Error('저장 이후 프로젝트 또는 Git 변경 감지 · 후속 실행 차단');
  delete job.expected;
  return data;
 }
 const target=()=>entry||['main.py','index.js','main.js','app.py','index.ts','src/index.ts','index.html'].find(f=>snapshot.files.includes(f))||'';
 for(const step of job.steps){
  if(step.status==='COMPLETED')continue;
  if(!Object.hasOwn(labels,step.tool))throw Error('알 수 없는 개발 단계');
  if(step.requires.some(id=>!job.steps.some(t=>t.id===id&&t.status==='COMPLETED')))throw Error('선행 작업 미완료');
  await ctx.checkpoint();ctx.signal.throwIfAborted();
  step.entry=['build','run'].includes(step.tool)?target():'';
  const tool=step.tool;job.current=step.id;
  await track(step,states[tool]||'RUNNING',labels[tool]);
  try{
   if(tool==='scan'){
    if(snapshot.partial)throw Error('불완전한 색인 · 개발 전 누락 파일을 확인하세요.');
    step.result=snapshot.files.length+'개 파일 확인';
   }
   else if(tool==='plan')step.result=job.steps.map(t=>labels[t.tool]).join(' → ');
   else if(tool==='edit'){
    const item=await propose('');step.files=item.files;step.result=item.files.length+'개 변경·재확인';snapshot=await afterWrite();
   }else if(tool==='review'){
    if(job.steps.some(t=>t.tool==='edit')&&!job.steps.some(t=>['run','test'].includes(t.tool)&&t.status==='COMPLETED'&&t.verified))throw Error('저장 완료 · 기능 미확인. 실행 또는 테스트 근거가 필요합니다.');
    const current=await scan();
    if(fingerprint(current,memory)!==job.fingerprint||current.partial)throw Error('검토 중 변경 또는 불완전한 색인 감지');
    step.result='파일 해시·Git 상태 및 선행 검사 확인';
   }else{
    let result=await check(tool,step.entry);
    while(!result.ok){
     const issue=diagnose(result.body,tool);
     step.error=issue.cause;step.location=issue.location;
     step.log=result.body.slice(-1500);
     step.tried??=[];
     if(tool==='package'||result.exitCode==null||step.retries>=3||step.tried.includes(issue.key)||['권한','연결','인증','디스크','메모리','VRAM','충돌','API 한도'].includes(issue.cause))
      throw Error(issue.cause+' '+issue.location+' · '+step.log);
     step.tried.push(issue.key);step.retries++;
     await track(step,'REPAIRING',issue.cause+' '+issue.location+' · 수정 '+step.retries+'/3');
     const prior=memory.solutions?.find(s=>s.key===issue.key);
     const item=await propose('Repair only the reproduced failure. Preserve all tests. '+(prior?'Previous fix: '+prior.files.join(', '):'')+'\n'+step.log);
     step.files=item.files;snapshot=await afterWrite();
     job.fingerprint=fingerprint(snapshot,memory);
     delete job.applied;await track(step,'TESTING','같은 조건으로 재검증');
     result=await check(tool,step.entry);
     if(result.ok){
      for(const other of job.steps.filter(t=>t.status==='COMPLETED'&&['run','build','test'].includes(t.tool))){
       const regression=await check(other.tool,other.entry);
       if(!regression.ok){other.status='FAILED';throw Error('회귀 검사 실패 · '+regression.body.slice(-450));}
      }
      memory.solutions=[{...issue,files:item.files,tool},...(memory.solutions||[]).filter(s=>s.key!==issue.key)];
      memory.diagnostic=null;step.error='';
     }
    }
    if(result.exitCode!==0)throw Error('실행 결과 미확인');
    step.verified=true;
    if(tool==='build')job.build=result.text;
    if(tool==='test')job.tests=result.text;
    step.result=result.body.slice(-1200);step.files??=result.artifacts||[];
   }
   job.fingerprint=fingerprint(snapshot,memory);
   delete job.applied;await track(step,'COMPLETED',labels[tool]+' 확인');
   if(step.next)job.status='READY';await save();
  }catch(e){
   step.error=(job.steps.some(t=>t.tool==='edit'&&t.status==='COMPLETED')?'저장 완료 · 기능 미확인 · ':'')+(secret.test(e.message)?'민감한 진단 생략':e.message.slice(-450));
   await track(step,ctx.signal.aborted?'CANCELLED':/거절|승인|부족|권한|충돌|변경되/.test(step.error)?'BLOCKED':'FAILED',step.error);
   if(ctx.signal.aborted)throw e;
   throw Error(step.error);
  }
 }
 job.status='COMPLETED';
 const files=[...new Set(job.steps.flatMap(t=>t.files||[]))].filter(f=>valid(f)||f==='jarvis-package.zip');
 const body=job.steps.map(t=>labels[t.tool]+' · '+t.result+(t.retries?' · 수정 '+t.retries+'회':'')).join('\n');
 return finish(true,'계획 '+job.steps.length+'단계 검증 완료\n'+body.slice(-420),{kind:'report',title:'개발 결과',files,body});
}
module.exports={run,plan,diagnose,fingerprint};

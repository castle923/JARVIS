'use strict';
const path=require('node:path'),fs=require('node:fs/promises'),{randomUUID}=require('node:crypto');
const ws=require('./dev-workspace.cjs'),git=require('./dev-git.cjs'),runner=require('./dev-runner.cjs');
const flow=require('./dev-flow.cjs'),records=require('./dev-record.cjs');
const {analyze}=require('./dev-index.cjs');
const clean=value=>ws.secret.test(String(value))?'[민감한 내용 생략]':String(value).replace(/[\u202a-\u202e\u2066-\u2069]/g,'');
function githubDiagnostic(result){
 const hasLimit=/\b\d+\/\d+회/.test(result.quotaText||'');
 return hasLimit&&!result.text.includes(result.quotaText)?result.text+'\n'+result.quotaText:result.text;
}
const isOutput=file=>['jarvis-package.zip','jarvis-reassembled.zip','program.exe'].includes(file)||/^jarvis-package-parts\/part-\d{5}$/.test(file);
const idPattern=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const python=[{path:'main.py',content:'def greet(name="Jarvis"):\n    return "Hello, " + name + "!"\n\nif __name__ == "__main__":\n    print(greet())\n'}];
const consoleApp=[{path:'Program.cs',content:'class Program { static void Main() { System.Console.WriteLine("Hello, Jarvis!"); } }\n'}];
const web=[{path:'index.html',content:'<!doctype html>\n<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>첫 웹 프로젝트</title><link rel="stylesheet" href="style.css"></head>\n<body><main><h1>안녕하세요</h1><p>첫 웹 프로젝트입니다.</p></main></body></html>\n'},
 {path:'style.css',content:'body { margin:0; display:grid; min-height:100vh; place-items:center; background:#061524; color:#effaff; font-family:system-ui; }\nh1 { color:#68e5fa; }\n'}];
function createDeveloper({office,generate=require('./dev-model.cjs').generate}={}){
 let enabled=false;
 const artifacts=new Map();
 async function artifact(data,pc){
  const target=artifacts.get(data?.id);
  if(!target)return {ok:false,text:'이전 결과를 다시 불러오세요.'};
  const {dir,item}=target;
  if(data.action==='copy'){pc.clipboard.writeText(item.body);return {ok:true,text:'표시된 내용을 복사했습니다.'};}
  const fileAction=data.action==='file'&&item.files?.includes(data.file)&&(ws.valid(data.file)||isOutput(data.file));
  if(!target.projectId||(!fileAction&&data.action!=='folder'))throw Error('등록되지 않은 대상입니다.');
  if(target.privateCopy){
   const detail=item.project+'\n'+(fileAction?path.join(dir,data.file):dir)+'\n탐색기에서 위치를 표시합니다.';
   if(!await pc.approve?.('비공개 사본 위치 확인',detail))return {ok:false,text:'비공개 사본 열기를 취소했습니다.'};
  }
  pc.signal?.throwIfAborted();
  await ws.directory(dir);
  if(data.action==='folder'){
   if(await pc.shell.openPath(dir))throw Error('폴더 열기 실패');
  }else if(fileAction){
   const file=path.join(dir,data.file);
   await ws.directory(path.dirname(file));
   if(!await ws.regular(file))throw Error('파일을 찾지 못했습니다.');
   pc.shell.showItemInFolder(file);
  }else throw Error('등록되지 않은 대상입니다.');
  return {ok:true,text:'탐색기에서 위치를 표시했습니다.'};
 }
 async function execute(input,pc){
  const text=input.trim().replace(/^(?:자비스|jarvis)[,\s]*/i,'').replace(/[.!。]+$/,'').trim();
  const start=/^(?:개발자?\s*모드|developer mode)(?:로)?\s*(?:전환|실행|켜|시작|on|진입)/i.test(text);
  const stop=/^(?:일반\s*모드(?:로)?\s*(?:전환|돌아|변경)|(?:개발자?\s*모드|developer mode)\s*(?:꺼|끄|종료|해제|off))/i.test(text);
  const reply=(ok,text,extra)=>({kind:'developer',developer:enabled,ok,text,...extra});
  if(start||stop){
   enabled=start;
   return reply(true,enabled?'개발 모드입니다. GitHub 주소, “로컬 프로젝트 등록”, “새 Python 프로젝트 생성” 또는 “이전 프로젝트 이어서 진행”으로 시작하세요.':'일반 모드로 돌아왔습니다.');
  }
  const quotaRequest=/^(?:GitHub|깃허브)\s*(?:API\s*)?(?:한도|상태|잔여량)(?:\s*(?:확인|알려줘|보여줘|확인해줘))?$/i.test(text);
  const resume=/이전에?\s*(?:진행하던|하던)\s*개발\s*작업.*이어/.test(text)||/^(?:중단(?:된)?\s*|이전\s*)?(?:개발\s*)?(?:작업|프로젝트)\s*(?:이어서|계속|재개)/.test(text);
  if(!enabled&&!(resume&&/^(중단|이전|개발)/.test(text))&&!quotaRequest&&!git.parseRepoUrl(text)&&!/^이전.*프로젝트.*이어/.test(text)&&!/^https:\/\/github\.com\/\S+.*(?:분석|복제|조회)/i.test(text))return null;
  enabled=true;
  const base=path.join(pc.stateDir,'developer'),baseDir=path.join(base,'projects'),registry=path.join(base,'projects.json');
  let goal=text,activeJob=null,catalog,project,dir,cache,memory,progress={done:0,role:'Jarvis'},index;
  const approvals=[];
  function phase(stage,detail,extra={}){
   progress={...progress,project:project?.name,...extra};
   pc.progress?.(progress);pc.route(stage,detail);
  }
  const ctx={...pc,office,baseDir,phase,githubAccount:'castle923',team:/로컬\s*팀/.test(text),
   block:({file,current,total})=>phase('pc',`파일 저장 ${current}/${total} · ${file}`,{file,range:current+'/'+total,next:'전체 파일 재확인'}),
   generation:g=>phase('model',`파일 생성 ${g.current}/${g.total} · ${g.file}`,{generation:g,batch:null,file:g.file,next:'전체 변경안 검토'}),
   batch:b=>phase('pc',`묶음 ${b.current}/${b.total} · ${b.completed}/${b.count}개 확인`,{batch:b,generation:null,file:b.file}),
   rollback:summary=>phase('error',summary,{batch:null,rollback:summary,next:'작업 상태 확인'}),
   file:file=>phase('pc','파일 검증 · '+file,{file}),
   validateSnapshot:async(edits,mode)=>{
    if(!activeJob)return;
    const snapshot=await scan();
    if(mode!=='apply'||snapshot.partial||!activeJob.expected)throw Error('이어서 적용할 계획을 확인할 수 없습니다.');
    const hashes={...snapshot.hashes};
    for(const e of edits){
     if(e.after===null)throw Error('삭제는 자동 개발 범위에서 제외됩니다.');
     hashes[e.file]=e.ops?e.after:ws.hash(e.after);
    }
    if(flow.fingerprint({hashes},memory)!==activeJob.expected)throw Error('승인 중 프로젝트 또는 Git이 변경되었습니다.');
   },
   approve:async(title,detail)=>{
    pc.signal.throwIfAborted();
    const prior=progress.status;
    if(activeJob){activeJob.status='WAITING_APPROVAL';await save();}
    pc.progress?.({...progress,approval:title,status:'WAITING_APPROVAL'});
    const approved=await pc.approve(title,detail);
    if(activeJob)activeJob.status=prior||'RUNNING';
    pc.progress?.({...progress,approval:'',status:prior});
    approvals.push({title,approved,hash:ws.hash(detail)});
    pc.signal.throwIfAborted();return approved;
   }};
  async function save(){
   if(memory)await records.write(path.join(cache,'state.json'),memory);
  }
  // Approval lives only for this command, including paths reached through resume or project selection.
  const approvedCopies=new Set();
  async function confirmCopy(p){
   if(!p.private||approvedCopies.has(p.id))return;
   if(!await ctx.approve('비공개 사본 접근',String(p.url||p.name)+'\n이 요청에서만 로컬 사본과 작업 기록을 읽습니다. 코드 변경과 온라인 전송은 따로 확인합니다.'))throw Error('비공개 사본 접근을 거절했습니다.');
   approvedCopies.add(p.id);
  }
  async function select(p,register=false){
   if(!p||!idPattern.test(p.id))throw Error('등록된 프로젝트가 없습니다. 프로젝트를 먼저 생성하거나 등록하세요.');
   // A new clone/worktree was already approved for this request.
   if(!register)await confirmCopy(p);
   dir=await ws.directory(path.join(baseDir,p.id));
   cache=await ws.directory(path.join(base,'memory',p.id),true);
   project=p;
   memory=await records.read(path.join(cache,'state.json'),{...p,dir,history:[],changed:[]});
   if(register)catalog.items.unshift(p);
   if(catalog.current!==p.id){catalog.current=p.id;await ws.atomic(registry,JSON.stringify(catalog));}
  }
  function publish(item,folder=dir){
   item={...item,id:randomUUID(),project:project?.name||item.project,files:(item.files||[]).filter(x=>ws.valid(x)||isOutput(x))};
   item.hasFolder=!!project;
   artifacts.set(item.id,{dir:folder,item,projectId:project?.id,privateCopy:!!project?.private});
   if(artifacts.size>80)artifacts.delete(artifacts.keys().next().value);
   return item;
  }
  async function finish(ok,message,item){
   pc.signal.throwIfAborted();
   if(item){
    item.body=clean(item.body);
    if(item.body.length>96000)item.body=item.body.slice(0,95900)+'\n… 긴 결과는 앞부분만 표시합니다. 파일별 내용은 “파일명 코드 보여줘”로 확인하세요.';
    if(cache)await ws.atomic(path.join(cache,'artifact.json'),JSON.stringify(item));
   }
   if(memory){
    memory.history.push({time:new Date().toISOString(),request:clean(text).slice(0,360),ok,message:clean(message).slice(0,600),approvals});
    if(memory.history.length>40){
     const archived=memory.history.splice(0,memory.history.length-40);
     await records.write(path.join(cache,'history-'+randomUUID()+'.json'),archived);
    }
    memory.pending=null;
    if(!ok)memory.lastError=clean(message).slice(0,1200);
    memory.next=ok?'결과 검토 또는 다음 요청':'오류 확인 및 재시도';
    await save();
   }
   phase(ok?'result':'error',message.slice(0,140),{output:item?.files?.filter(f=>/\.(zip|exe)$/i.test(f)).join(', '),done:activeJob?progress.done:progress.done+Number(ok),error:ok?'':message.slice(0,100),next:memory?.next});
   return reply(ok,clean(message),{projectDir:dir,...(item?{artifact:publish(item,item.outputId&&idPattern.test(item.outputId)?path.join(cache,item.outputId):dir)}:{})});
  }
  async function scan(){
   phase('plan','프로젝트 분석 · 코드 색인',{next:'관련 파일 검토'});
   const [analysis,status]=await Promise.allSettled([
    analyze(dir,{root:pc.root,cacheDir:cache,query:goal,impactFiles:memory.changed,signal:pc.signal,checkpoint:pc.checkpoint}),
    git.run('status',{dir},ctx)
   ]).then(results=>results.map(r=>{if(r.status==='rejected')throw r.reason;return r.value;}));
   index=analysis;
   if(!status.ok&&(activeJob||automatic()||resume&&memory.job))throw Error('Git 상태 확인 실패 · '+status.text);
   if(status.ok){memory.branch=status.branch;memory.commit=status.sha;}
   if(index.context){
    const position=index.context.match(/^([^\n]+):(\d+)\n/);
    if(position)phase('plan','관련 코드 확인',{file:position[1],range:position[2]+'행부터'});
   }
   if(index.graph)await records.write(path.join(cache,'graph.json'),index.graph);
   memory.summary=clean(index.text.slice(0,1400));
   memory.hashes=index.hashes;
   return index;
  }
  async function change(files,expected){
   const edits=await ws.prepare(dir,files,pc.signal);
   for(const e of edits)if(expected&&(e.before===null?Object.hasOwn(expected,e.file):expected[e.file]!==(e.ops?e.before:ws.hash(e.before))))throw Error('분석 후 변경되었거나 색인되지 않은 파일 · '+e.file);
   phase('plan','변경안 검토 · '+edits.length+'개 파일',{generation:null,batch:null,file:'',next:'체크포인트 및 쓰기'});
   if(activeJob){
    if(!index||index.partial||flow.fingerprint(index,memory)!==activeJob.fingerprint)throw Error('변경 전 색인 또는 Git 상태를 확인하세요.');
    const hashes={...index.hashes};
    for(const e of edits)hashes[e.file]=e.ops?e.after:ws.hash(e.after);
    activeJob.expected=flow.fingerprint({hashes},memory);
    await save();
   }
   const diff=await ws.apply(dir,cache,edits,{...ctx,committed:recordChange});
   return {kind:'diff',title:'변경 비교',files:memory.changed,body:diff};
  }
  async function recordChange(edits,diff){
   memory.approvedSources??={};
   for(const e of edits)if(/\.cs$/i.test(e.file)){
    if(e.after===null)delete memory.approvedSources[e.file];
    else memory.approvedSources[e.file]=e.ops?e.after:ws.hash(e.after);
   }
   memory.changed=edits.map(e=>e.file);memory.diff=diff.slice(0,96001);
   memory.pending=null;
   if(activeJob?.current)activeJob.applied={id:activeJob.current,files:edits.map(e=>[e.file,e.ops?e.after:ws.hash(e.after)])};
   await save();index=null;
   const draft=path.join(cache,'draft.json');
   if(await ws.regular(draft))await fs.unlink(draft);
  }
  async function propose(reason='',draft=null){
   const snapshot=index||await scan();
   const file=path.join(cache,'draft.json');
   if(!draft&&await ws.regular(file))throw Error('중단된 생성 초안이 있습니다. “중단된 작업 이어서 진행” 또는 “중단 작업 폐기”를 요청하세요.');
   const fingerprint=ws.hash(JSON.stringify(snapshot.hashes));
   if(draft&&(office?.online||draft.project!==project.id||draft.model!==pc.model||draft.fingerprint!==fingerprint))
    throw Error('생성 중단 당시와 파일 또는 모델이 다릅니다. 원래 로컬 모델과 프로젝트 상태를 확인하세요.');
   const ranked=snapshot.ranked||snapshot.files;
   const prompt=draft?.prompt??JSON.stringify({request:goal,diagnostic:reason.slice(-1700),files:ranked.slice(0,Math.max(1,ranked.join('\n').slice(0,3200).split('\n').length)),source:snapshot.context.slice(0,6800)});
   const team=draft?.team??ctx.team;
   const result=await generate(prompt,{...ctx,team,draftState:draft?.state,largeFiles:snapshot.largeFiles||[],
    sourceFor:async name=>{
     const source=await ws.sourceFor(dir,name,pc.signal,JSON.parse(prompt).request);
     if(source===null?Object.hasOwn(snapshot.hashes,name):(typeof source==='object'?source.hash:ws.hash(source))!==snapshot.hashes[name])throw Error('분석 이후 변경되었거나 색인되지 않은 파일 · '+name);
     return source;
    },
    draft:async state=>{
     pc.signal.throwIfAborted();
     await records.write(file,{project:project.id,model:pc.model,team,fingerprint,prompt,state});
    }});
   pc.signal.throwIfAborted();await pc.checkpoint();
   return change(result.files,snapshot.hashes);
  }
  async function check(action,entry=''){
   if(project.external&&!['package','split','reassemble'].includes(action)){
    if(!/^외부 코드 격리\s+/.test(text)||!await ctx.approve('외부 코드 격리 실행',project.name+'\n'+dir+'\n'+action+' '+entry+'\n가져온 코드는 기본 분석 전용입니다. 이번 사본만 네트워크 없이 격리 실행합니다.'))
     throw Error('외부 코드는 기본 분석 전용입니다. 신뢰할 수 있는 소스를 검토한 뒤 “외부 코드 격리 실행” 등 명시적 요청과 별도 승인이 필요합니다.');
   }
   phase('plan',({build:'빌드',test:'테스트',run:'실행',package:'패키지 생성',split:'ZIP 분할',reassemble:'ZIP 재결합'})[action]+' · 격리 환경',{role:'Jarvis',file:entry,next:'종료 코드와 출력 확인'});
   const result=await runner.run(action,{dir,entry},ctx);
   pc.signal.throwIfAborted();
   if(action==='test'&&/\bRan 0 tests?\b|^# tests 0\b/m.test(result.stderr+'\n'+result.stdout)){result.ok=false;result.text='테스트 0건 · 확인 필요';}
   const body=clean([action+' · '+result.text,'exit '+(result.exitCode??'미실행'),result.stdout,result.stderr].filter(Boolean).join('\n'));
   memory.lastRun={action,entry,ok:result.ok,body:body.slice(-3200)};
   if(action==='test')memory.tests=memory.lastRun;
   if(!result.ok)memory.diagnostic=memory.lastRun;
   await save();
   return {...result,body};
  }
  function automatic(){
   return /자율\s*개발|알아서.*(?:개발|분할)|배포\s*가능|테스트.*통과할\s*때까지|(?:프로젝트|코드).*오류.*(?:수정|해결)|런타임.*(?:수정|해결)|(?:구현|추가|수정|개발).*?(?:빌드|테스트).*?(?:실행|검증|패키)|실행\s*가능한\s*프로그램/.test(text)&&!/^git\s/i.test(text);
  }
  async function automate(previous){
   if(previous){
    if(previous.model!==pc.model||!!previous.online!==!!office?.online)throw Error('이전 모델과 연결 모드를 선택하세요.');
    goal=previous.goal;
   }
   if(!previous&&await ws.regular(path.join(cache,'draft.json')))throw Error('중단된 작업 이어서 진행 또는 중단 작업 폐기를 먼저 요청하세요.');
   if(!previous&&memory.job&&memory.job.status!=='COMPLETED'&&!await ctx.approve('기존 개발 계획 보관',project.name+' · 이전 계획을 보관하고 새 목표를 시작합니다.'))throw Error('새 목표 거절');
   if(!previous&&memory.job)await records.write(path.join(cache,'job-'+ws.hash(memory.job.id)+'.json'),memory.job);
   const [initial,load]=await Promise.all([scan(),require('./work.cjs').metrics().catch(()=>({}))]);
   ctx.load=load;
   if(load.ram>=98&&require('node:os').freemem()<512*1024*1024)throw Error('메모리 부족 · 프로젝트 기록 보존');
   const entry=goal.match(/(?:^|\s)([\w가-힣./-]+\.(?:py|[cm]?js|tsx?|html|css))(?=\s|$)/i)?.[1]||'';
   activeJob=memory.job=previous||{...flow.plan(goal,pc.model,initial.files),online:!!office?.online};
   if(!previous&&initial.files.length===0&&!activeJob.steps.some(t=>t.tool==='edit'))throw Error('구현할 기능이나 프로젝트를 지정하세요.');
   return flow.run({job:activeJob,memory,ctx,save,scan,propose,check,finish,entry,initial});
  }
  async function verify(action,entry,repair,item){
   if(!entry&&item&&['run','build'].includes(action)){
    const candidates=item.files.filter(f=>/\.(py|[cm]?js|tsx?)$/i.test(f)&&!/(^|\/)test_|\.test\./i.test(f));
    if(candidates.length===1)entry=candidates[0];
   }
   let result=await check(action,entry),log=result.body;
   const causes=new Set();
   for(let n=1;repair&&!result.ok&&result.exitCode!==null&&n<=3;n++){
    const cause=ws.hash(result.body);
    if(causes.has(cause)){log+='\n같은 오류가 반복되어 중단했습니다.';break;}
    causes.add(cause);phase('error','오류 분석 · 수정 시도 '+n+'/3',{error:result.body.slice(-100)});
    item=await propose(result.body);log+='\n'+item.body;
    result=await check(action,entry);log+='\n'+result.body;
   }
   if(result.ok&&causes.size){memory.solution=memory.changed;memory.diagnostic=null;}
   if(result.ok&&action==='build'&&/실행/.test(text)){result=await check('run',entry);log+='\n'+result.body;}
   if(result.ok&&action!=='test'&&/테스트|시험/.test(text)){result=await check('test');log+='\n'+result.body;}
   const files=[...(item?.files||[]),...(result.artifacts||[])];
   return finish(result.ok,(item?'파일 변경 확인 · ':'')+result.text+(result.ok?'': '\n'+result.body.slice(-400)),{kind:'test',title:'실행 결과',body:(item&&!causes.size?item.body+'\n':'')+log,files});
  }
  try{
   if(ws.secret.test(text))throw Error('민감한 입력을 제거해 주세요.');
   pc.signal.throwIfAborted();
   await ws.directory(baseDir,true);
   const volume=await fs.statfs(base);
   if(volume.bavail*volume.bsize<64*1024*1024)throw Error('저장 공간 부족');
   catalog=await ws.readJSON(registry,{items:[]});
   if(/프로젝트\s*목록/.test(text))return reply(true,catalog.items.map((p,i)=>(i+1)+'. '+p.name+' · '+p.id.slice(0,8)).join('\n')||'등록된 프로젝트가 없습니다.');
   if(quotaRequest){
    phase('plan','GitHub 계정 및 API 사용량 확인');
    const r=await git.run('quota',{},ctx);
    return finish(r.ok,r.ok?r.quotaText||r.text:githubDiagnostic(r));
   }
   const link=text.match(/https?:\/\/[^\s]+/i)?.[0];
   const repo=link&&git.parseRepoUrl(link);
   if(link&&!repo)throw Error('GitHub 저장소의 HTTPS 주소만 입력하세요. 예: https://github.com/owner/repo');
   const privateRepo=/비공개/.test(text);
   const clone=repo&&/복제|다운로드|\bclone\b|가져와|분석/i.test(text.replace(link,''));
   const again=/다시\s*복제/.test(text);
   const remoteLookup=/원격\s*조회|최신/.test(text);
   const existing=repo&&!again&&!remoteLookup&&catalog.items.find(p=>p.url&&p.url.toLowerCase()===repo.url.toLowerCase());
   if(existing){
    if(!idPattern.test(existing.id))throw Error('등록 사본 경로를 확인할 수 없습니다.');
    if(existing.private&&!privateRepo)throw Error('비공개 사본입니다. 주소와 “비공개 분석”을 함께 입력하세요.');
    await confirmCopy(existing);
    const localDir=await ws.directory(path.join(baseDir,existing.id));
    const status=await git.run('status',{dir:localDir},ctx);
    if(!status.ok||!status.url||status.url.toLowerCase()!==repo.url.toLowerCase())throw Error('등록 사본의 실제 origin이 요청 주소와 일치하지 않습니다.');
    await select(existing);
    if(automatic())return await automate();
    const data=await scan();
    return finish(true,repo.repo+' 등록 사본을 다시 분석했습니다. 원격 변경은 “원격 조회”로 확인하세요.',{kind:'report',title:'로컬 사본 분석',body:data.text,files:data.files});
   }
   if(repo&&(!clone||remoteLookup)){
    phase('plan','GitHub 저장소 연결');
    const r=await git.run('inspect',{url:repo.url,private:privateRepo},ctx);
    if(!r.ok)throw Error(githubDiagnostic(r));
    dir=baseDir;
    if(!privateRepo&&!r.private)await ws.atomic(path.join(base,'reference.json'),JSON.stringify({url:repo.url,text:clean(r.text).slice(0,3500)}));
    return finish(true,[repo.repo+' 저장소 조회 결과입니다.',r.quotaText].filter(Boolean).join('\n'),{kind:'report',title:'GitHub 분석',project:repo.repo,body:r.text});
   }
   const fresh=/(새|신규|생성|만들).*(프로젝트)|프로젝트.*(생성|만들)/i.test(text)&&!/해당|기존|현재|배포|실행\s*가능|패키지/.test(text);
   const importing=/(?:로컬|폴더).*?(?:등록|가져|불러|열어|선택)/.test(text);
   const type=/JavaScript|자바스크립트|Node\.js/i.test(text)?'JavaScript':/C#|CSharp/i.test(text)?'C#':/웹|html|web/i.test(text)?'웹':'Python';
   if(clone||fresh||importing){
    const id=randomUUID(),target=path.join(baseDir,id);
    let src;
    if(importing&&!clone){
     const choice=await pc.dialog.showOpenDialog(pc.win,{title:'개발 사본을 만들 프로젝트',properties:['openDirectory']});
     if(choice.canceled||!choice.filePaths[0])throw Error('폴더 선택 취소');
     src=choice.filePaths[0];
     if(!await ctx.approve('프로젝트 사본 등록',src+'\n→ '+target+'\n허용된 텍스트 소스만 복사합니다. 원본은 수정하지 않습니다.'))throw Error('등록 거절');
    }
    const r=await git.run(clone?'clone':'init',{url:repo?.url,dir:target,private:privateRepo},ctx);
    if(!r.ok)throw Error(r.text);
    const name=repo?.repo|| (src?path.basename(src):type+' · '+id.slice(0,8));
    await select({id,name,url:repo?.url,private:privateRepo,external:!!(clone||src),purpose:text.slice(0,280)},true);
    if(clone||src){
     const copied=src?await ws.copySources(src,dir,ctx):null;
     if(automatic())return await automate();
     const data=await scan();
     return finish(true,r.text+(copied?' · 복사 '+copied.count+'개, 생략 '+copied.skipped+'개':'')+' · '+data.files.length+'개 파일 '+(data.partial?'부분 ':'')+'분석',{kind:'report',title:'프로젝트 분석',body:data.text,files:data.files});
    }
    if(automatic())return await automate();
    const detailed=/대규모|분할\s*작업|파일별|추가|구현|기능|포함|계산기|게임|도구|사이트|todo|대시보드|서버|관리|React|Electron|TypeScript|PowerShell|Node|JavaScript/i.test(text);
    const item=type==='JavaScript'&&!/추가|구현|기능|포함|계산기/.test(text)?await change([{path:'main.js',content:'console.log("Hello, Jarvis!");\n'}]):detailed?await propose():await change(type==='웹'?web:type==='C#'?consoleApp:python);
    if(item.files.includes('index.html'))item.html=await preview(dir);
    return finish(true,name+' · '+item.files.length+'개 파일 저장 확인. 빌드와 실행은 별도 승인 후 가능합니다.',item);
   }
   const pick=text.match(/프로젝트\s*(\d+)\s*(?:선택|열|전환)/);
   await select(pick?catalog.items[Number(pick[1])-1]:catalog.items.find(p=>p.id===catalog.current));
   const interrupted=await ws.stat(path.join(cache,'pending.json'));
   const draftFile=path.join(cache,'draft.json');
   if(resume&&memory.job?.status!=='COMPLETED'&&memory.job?.current&&(interrupted||await ws.regular(draftFile))){
    if(memory.job.model!==pc.model||memory.job.online!==!!office?.online)throw Error('이전 모델과 연결 모드를 선택하세요.');
    activeJob=memory.job;goal=activeJob.goal;
   }
   if(activeJob&&resume&&!interrupted&&await ws.regular(draftFile)){
    const snap=await scan();
    if(snap.partial||flow.fingerprint(snap,memory)!==activeJob.fingerprint)throw Error('초안 이후 프로젝트 또는 Git 변경 감지');
   }
   if(resume&&interrupted){
    const {detail,edits}=await ws.resume(dir,cache,{...ctx,committed:recordChange});
    if(activeJob)return await automate(activeJob);
    const item={kind:'diff',title:'변경 비교',files:memory.changed,body:detail};
    return finish(true,'중단된 변경 재개 · '+edits.length+'개 파일 전체 재확인 완료. 실행과 빌드는 별도 요청하세요.',item);
   }
   if(!interrupted&&await ws.regular(draftFile)){
    if(resume){
     const draft=await records.read(draftFile,null);
     if(!draft?.state?.plan||typeof draft.prompt!=='string')throw Error('중간 생성 기록 형식을 확인하세요.');
     const item=await propose('',draft);
     if(activeJob)return await automate(activeJob);
     return finish(true,'파일 생성 재개 · '+item.files.length+'개 파일 저장 확인. 실행과 빌드는 별도 요청하세요.',item);
    }
    if(/^중단(?:된)?\s*작업\s*(?:폐기|취소)/.test(text)){
     if(!await ctx.approve('생성 초안 폐기',project.name+' · 아직 적용하지 않은 중간 생성 기록만 지웁니다.'))throw Error('초안을 유지했습니다.');
     await fs.unlink(draftFile);
     return finish(true,'초안을 폐기했습니다. 프로젝트 파일은 그대로입니다.');
    }
   }
   if(/복구|되돌|롤백/.test(text)){
    const body=await ws.undo(dir,cache,interrupted?{...ctx,committed:recordChange}:ctx);memory.diff=body.slice(0,96001);
    return finish(true,'체크포인트 확인 · '+body.slice(0,50),{kind:'diff',title:'복구 결과',body});
   }
   if(interrupted)throw Error('중단된 파일 변경이 있습니다. “중단된 작업 이어서 진행” 또는 “중단 복구”를 요청하세요.');
   if(resume&&memory.job&&memory.job.status!=='COMPLETED')return await automate(memory.job);
   if(pick||resume||/이어|진행\s*상황|재개|수정한\s*파일/.test(text)){
    const previous=memory.hashes||{},old=memory.pending;
    const data=await scan(),status=await git.run('status',{dir},ctx);
    const delta=[...new Set([...Object.keys(previous),...data.files])].filter(k=>previous[k]!==data.hashes[k]);
    const body=[project.name,dir,project.url,status.text,old&&'중단된 요청 · '+old,'기록 이후 파일 차이 · '+delta.join(', '),'마지막 변경 · '+memory.changed.join(', '),...memory.history.slice(-6).map(h=>h.request+' → '+h.message),memory.next].filter(Boolean).join('\n');
    return finish(status.ok,body.slice(0,1300)+'\n상태를 재확인했습니다. 이전 작업은 자동 반복하지 않습니다.');
   }
   if(/오류\s*상세/.test(text))return finish(!!memory.lastError||!!memory.diagnostic,memory.lastError||memory.diagnostic?.body||'기록된 오류가 없습니다.');
   if(automatic())return await automate();
   if(/결과물|산출물|이전\s*결과/.test(text)&&!/실행|테스트|수정/.test(text)){
    const item=await ws.readJSON(path.join(cache,'artifact.json'),null);
    if(!item)throw Error('저장된 결과가 없습니다.');
    return finish(true,'마지막 결과를 불러왔습니다.',item);
   }
   memory.pending=text.slice(0,360);await save();
   if(/변경\s*비교|코드\s*차이|^diff$/i.test(text)){
    if(!memory.diff)throw Error('비교할 변경이 없습니다.');
    return finish(true,'마지막 변경 내역입니다.',{kind:'diff',title:'변경 비교',body:memory.diff,files:memory.changed});
   }
   const command=text.match(/^(?:git\s+)?(status|diff|branch|worktree|commit|fetch|pull|push|pr|브랜치|워크트리|커밋|푸시|깃 상태)(?:\s+(.*))?$/i);
   if(command){
    const action=({'브랜치':'branch','워크트리':'worktree','커밋':'commit','푸시':'push','깃 상태':'status'})[command[1]]||command[1].toLowerCase();
    const arg=command[2]||'',id=randomUUID(),dest=path.join(baseDir,id);
    const remote=['push','pr'].includes(action);
    const [branch,...title]=arg.split(/\s+/);
    if(remote){
     if(!/^git (push|pr)\b/i.test(text)||!project.url)throw Error('등록한 GitHub 프로젝트에서 git push 또는 git pr 대상브랜치 제목 형식을 사용하세요.');
     ctx.allowRemoteWrite=await ctx.approve('이번 원격 쓰기 권한',project.url+'\n'+text+'\n기존 GitHub CLI 인증을 사용합니다. 승인 후 전송 범위를 다시 확인합니다.');
    }
    const r=await git.run(action,{dir,dest,files:memory.changed,message:arg,branch:branch||undefined,title:title.join(' '),private:!!project.private},ctx);
    if(r.ok){if(r.sha)memory.commit=r.sha;if(r.branch)memory.branch=r.branch;}
    if(r.ok&&action==='worktree')await select({id,name:project.name+' / '+(arg||'HEAD'),external:project.external,url:project.url,private:!!project.private},true);
    return finish(r.ok,r.text,{kind:'report',title:'Git · '+action,body:r.text});
   }
   if(/미완|구현되지|미구현|영향\s*범위/.test(text)||/(?:분석|구조|호출|검색|색인|의존성|검토)/.test(text)&&!/수정|추가|구현|작성|실행/.test(text)){
    const data=await scan();
    return finish(true,data.files.length+'개 파일 '+(data.partial?'부분 ':'')+'분석 · 캐시 재사용 '+data.reused,{kind:'report',title:'프로젝트 분석',body:data.text,files:data.files});
   }
   const entry=text.match(/(?:^|\s)([\w가-힣./-]+\.(?:py|[cm]?js|tsx?|html|css|ps1|cs))(?=\s|$)/i)?.[1]||'';
   if(/미리보기|미리 보기|코드\s*(?:열|보여|읽)/.test(text)){
    const file=entry||'index.html',body=await ws.sourceFor(dir,file,pc.signal,text);
    if(body===null)throw Error('파일이 없습니다.');
    if(typeof body==='object')return finish(true,file+' · 대형 파일 발췌 ('+body.size+'바이트)',{kind:'code',title:file,body:body.excerpt,files:[file]});
    return finish(true,file+' · 원본 보기',{kind:'code',title:file,body,files:[file],html:file==='index.html'?await preview(dir):undefined});
   }
   if(/마지막\s*오류/.test(text)&&memory.diagnostic){
    const {action,entry,body}=memory.diagnostic;
    return await verify(action,entry,true,await propose(body));
   }
   const repair=/오류|버그|에러|고쳐/.test(text)&&/수정|해결|고쳐/.test(text);
   const writing=/작성|코드\s*수정|리팩|추가|구현|만들|생성|변경|고쳐|수정|정리|적용|바꿔|개선/.test(text);
   if(/(?:zip|압축|패키지).*?(?:분할|재결합|합쳐)/i.test(text)&&!/대규모|자율/.test(text))return await verify(/재결합|합쳐/.test(text)?'reassemble':'split','',false);
   const action=/패키지|패키징|zip/i.test(text)?'package':/빌드|컴파일/.test(text)?'build':/테스트|시험/.test(text)?'test':/(?:^실행\s|실행(?:해|하|시|할|$|\s*후|\s*(?:오류|실패|에러)))/.test(text)?'run':null;
   if(entry.endsWith('.cs')&&action==='build'){
    if(project.external)throw Error('외부 프로젝트는 호스트에서 빌드하지 않습니다.');
    const outputId=randomUUID(),outputDir=await ws.directory(path.join(cache,outputId),true);
    const r=await require('./dev-exe.cjs').run({dir,entry},{...ctx,outputDir,trustedSha256:memory.approvedSources?.[entry]});
    return finish(r.ok,r.text,r.ok?{kind:'build',title:'Windows 빌드',outputId,files:r.artifacts,body:r.text}:null);
   }
   if(action==='build'&&entry.endsWith('.ps1'))return await syntax(dir,entry,ctx,finish);
   if(action==='run'&&entry.endsWith('.html')){
    const body=await ws.read(dir,entry);if(!body)throw Error('HTML 파일을 확인하세요.');
    return finish(true,'정적 미리보기 · 스크립트와 외부 리소스 차단',{kind:'web',title:entry,body,html:entry==='index.html'?await preview(dir):body,files:[entry]});
   }
   if(action&&(!writing||repair||action==='package'))return await verify(action,entry,repair);
   if(!writing)throw Error('대상을 지정해 “프로젝트 분석”, “코드 수정”, “빌드”, “실행”, “테스트 실행” 중 하나를 요청하세요.');
   let reference='';
   if(project.private&&/저장소.*(?:구현|적용)/.test(text))throw Error('비공개 프로젝트에는 공유 참고 자료를 자동 적용하지 않습니다.');
   if(/저장소.*(?:구현|적용)/.test(text)){
    const ref=await ws.readJSON(path.join(base,'reference.json'),null);
    if(!ref||!await ctx.approve('참고 저장소 선택',ref.url+' → '+project.name+'\n공개 분석 요약을 참고합니다.'))throw Error('참고할 공개 저장소를 먼저 조회하세요.');
    reference='Reference only. Respect license. '+ref.text;
   }
   const item=await propose(reference);
   if(action&&/실행|빌드|테스트|시험/.test(text))return await verify(action,entry,false,item);
   return finish(true,'파일 변경 및 재읽기 확인 · '+memory.changed.join(', ')+' · 실행 결과 미확인',item);
  }catch(error){
   if(pc.signal.aborted){if(activeJob)activeJob.status='CANCELLED';if(memory)await save().catch(()=>{});pc.signal.throwIfAborted();}
   let message=clean(error.message).slice(0,500);
   if(progress.rollback)message+='\n'+progress.rollback;
   if(cache&&await ws.stat(path.join(cache,'pending.json')).catch(()=>false)&&!message.includes('중단된 작업 이어서 진행'))
    message+='\n저장 기록이 남아 있습니다. “중단된 작업 이어서 진행” 또는 “중단 복구”를 요청하세요.';
   else if(cache&&await ws.stat(path.join(cache,'draft.json')).catch(()=>false)&&!message.includes('중단 작업 폐기'))
    message+='\n초안이 남아 있습니다. “중단된 작업 이어서 진행” 또는 “중단 작업 폐기”를 요청하세요.';
   if(memory){memory.lastError=message;memory.next='오류 확인';await save().catch(()=>{});}
   phase('error',message,{error:message,next:'오류 확인'});
   return reply(false,message,{projectDir:dir});
  }
 }
 return {execute,artifact};
}
async function preview(dir){
 const html=await ws.read(dir,'index.html'),css=await ws.read(dir,'style.css');
 return (css?'<style>'+css+'</style>':'')+html;
}
async function syntax(dir,entry,ctx,finish){
 const code=await ws.read(dir,entry);
 if(code===null)throw Error('파일을 찾지 못했습니다.');
 const command='$s=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd()));$tokens=$null;$errors=$null;[void][System.Management.Automation.Language.Parser]::ParseInput($s,[ref]$tokens,[ref]$errors);if($errors.Count){$errors|ForEach-Object {$_.Extent.StartLineNumber};exit 1}';
 const p=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
 const result=await new Promise((resolve,reject)=>{
  const child=require('node:child_process').execFile(p,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(command,'utf16le').toString('base64')],{windowsHide:true,signal:ctx.signal,timeout:8000},(e,out)=>e&&e.code!==1?reject(e):resolve({ok:!e,lines:out.trim()}));
  child.stdin.on('error',()=>{});child.stdin.end(Buffer.from(code).toString('base64'));
 });
 return finish(result.ok,result.ok?'PowerShell 구문 검사 통과 · 실행하지 않음':'PowerShell 구문 오류 줄 '+result.lines);
}
module.exports={createDeveloper};

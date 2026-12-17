'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const excluded=new Set(['.git','node_modules','.venv','venv','dist','build','__pycache__','.next','coverage','.cache','secrets','credentials']);
const secret=/(^|[._-])(env|secret|secrets|credential|credentials|token|tokens|password|private|key)([._-]|$)|\.(pem|pfx|p12|key)$/i;
const supported=/\.(?:[cm]?js|jsx|ts|tsx|py|md|json|toml|ya?ml|txt|html?|css|scss|ps1|sql|cs|csproj|sln)$/i;
const named=/^(?:Dockerfile|Makefile|licen[sc]e|copying|readme)(?:[._-].*)?$/i;
const embeddedSecret=/-----BEGIN [^-]*PRIVATE KEY-----|\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[A-Z0-9]{16})\b|(?:password|secret|api[_-]?key|access[_-]?token)\s*[:=]\s*["'][^"'\s]{8,}["']/i;
const hash=s=>crypto.createHash('sha256').update(s).digest('hex');
const {chunkSize,readChunks}=require('./dev-workspace.cjs');
async function readBounded(file,expected,signal) {
  const flags=require('node:fs').constants;
  const fd=await fs.open(file,flags.O_RDONLY|(flags.O_NOFOLLOW||0));
  try {
    const st=await fd.stat();
    if(!st.isFile()||st.nlink!==1||st.dev!==expected.dev||st.ino!==expected.ino||st.size>chunkSize)return null;
    const buf=await readChunks(fd,st.size,signal);
    const after=await fd.stat();
    return st.size===after.size&&st.mtimeMs===after.mtimeMs&&after.nlink===1?buf:null;
  } finally {await fd.close();}
}
function symbols(ts,source,name) {
  const f=ts.createSourceFile(name,source,ts.ScriptTarget.Latest,true);
  const rows=[];
  function visit(n,owner='') {
    const line=f.getLineAndCharacterOfPosition(n.getStart(f)).line+1;
    if(ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) rows.push({line,kind:'import',name:n.moduleSpecifier.text});
    if(ts.isCallExpression(n)&&n.expression.getText(f)==='require'&&n.arguments[0]&&ts.isStringLiteral(n.arguments[0]))
      rows.push({line,kind:'import',name:n.arguments[0].text});
    if(ts.isFunctionDeclaration(n)||ts.isMethodDeclaration(n)||ts.isClassDeclaration(n)) {
      owner=n.name?.getText(f)||owner;
      if(n.name) rows.push({line,kind:'definition',name:owner});
    }
    if(ts.isVariableDeclaration(n)&&n.initializer&&(ts.isArrowFunction(n.initializer)||ts.isFunctionExpression(n.initializer))) {
      owner=n.name.getText(f);rows.push({line,kind:'definition',name:owner});
    }
    if(ts.isCallExpression(n)) rows.push({line,kind:'call',name:n.expression.getText(f).slice(0,100),owner});
    if(ts.isVariableDeclaration(n)&&n.initializer&&ts.isIdentifier(n.name)&&ts.isIdentifier(n.initializer))
      rows.push({line,kind:'flow',name:n.initializer.text,target:n.name.text,owner});
    if(ts.isReturnStatement(n)&&n.expression&&ts.isIdentifier(n.expression))
      rows.push({line,kind:'flow',name:n.expression.text,target:'return '+owner,owner});
    ts.forEachChild(n,c=>visit(c,owner));
  }
  visit(f);return rows.slice(0,300);
}
async function pythonRows(root,source,signal) {
  const {spawn}=require('node:child_process');
  return new Promise(resolve=>{
    const child=spawn('python',['-I','-B',path.join(root,'desktop','dev-ast.py')],{windowsHide:true,stdio:['pipe','pipe','ignore'],signal});
    let out='';const timer=setTimeout(()=>child.kill(),4000);
    child.stdout.on('data',b=>{out+=b;if(out.length>100000)child.kill();});
    child.on('error',()=>{clearTimeout(timer);resolve(null);});
    child.on('close',code=>{clearTimeout(timer);try{resolve(code===0?JSON.parse(out):null);}catch{resolve(null);}});
    child.stdin.on('error',()=>{});child.stdin.end(source);
  });
}
async function analyze(dir,{root,cacheDir,query='',impactFiles=[],signal,checkpoint}={}) {
  if(!path.isAbsolute(dir)||!path.isAbsolute(root)||!path.isAbsolute(cacheDir))throw Error('절대경로가 필요합니다.');
  signal?.throwIfAborted();
  const base=await fs.realpath(dir), ts=require(path.join(root,'startup-ui','node_modules','typescript'));
  await fs.mkdir(cacheDir,{recursive:true});
  const cacheFile=path.join(cacheDir,'dev-index-v2.json');
  let old={};try{const st=await fs.lstat(cacheFile);if(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1&&st.size<require('node:os').freemem()/8)old=JSON.parse(await fs.readFile(cacheFile,'utf8'));}catch{}
  const entries=[],tree=[],next=Object.create(null),limits={count:0,partial:false,bytes:0};let reused=0,pythonCount=0;
  const excerptFor=source=>{
    const terms=(String(query).slice(0,2000).toLowerCase().match(/[\p{L}\p{N}_]{2,}/gu)||[]).slice(0,40);
    const lower=source.toLowerCase(),hit=terms.map(t=>lower.indexOf(t)).filter(i=>i>=0).sort((a,b)=>a-b)[0]??0;
    const start=Math.max(0,hit-800);
    let line=0;for(let i=0;i<start;i++)if(source.charCodeAt(i)===10)line++;
    return {source:source.slice(start,start+9000),line};
  };
  async function walk(folder,depth) {
    signal?.throwIfAborted();
    await checkpoint?.();
    let items=await fs.readdir(folder,{withFileTypes:true});items.sort((a,b)=>a.name.localeCompare(b.name));
    for(const item of items) {
      signal?.throwIfAborted();
      if(++limits.count%64===0)await checkpoint?.({files:entries.length,reused});
      if(item.isSymbolicLink()||excluded.has(item.name.toLowerCase())||secret.test(item.name)||item.name.startsWith('.'))continue;
      const full=path.join(folder,item.name),rel=path.relative(base,full).split(path.sep).join('/');
      if(path.resolve(full).toLowerCase()===path.resolve(cacheDir).toLowerCase())continue;
      if(tree.length<100)tree.push(rel+(item.isDirectory()?'/':''));
      if(item.isDirectory()){await walk(full,depth+1);continue;}
      if(!item.isFile()||!(supported.test(item.name)||named.test(item.name)))continue;
      const st=await fs.lstat(full);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1){limits.partial=true;continue;}
      const real=await fs.realpath(full);if(path.relative(base,real).startsWith('..'))continue;
      if(st.size>chunkSize){
        let result;
        try{result=await require('./dev-stream.cjs').scan(full,{signal,query});}catch{signal?.throwIfAborted();limits.partial=true;continue;}
        const after=await fs.lstat(full);
        if(!result||!after.isFile()||after.isSymbolicLink()||after.nlink!==1||after.dev!==st.dev||after.ino!==st.ino||after.size!==st.size||after.mtimeMs!==st.mtimeMs){limits.partial=true;continue;}
        const rows=[{line:1,kind:'block',name:'스트리밍 색인'}];
        if(old[rel]?.hash===result.hash)reused++;
        next[rel]={hash:result.hash,rows};entries.push({rel,source:result.excerpt,rows,large:true,line:result.line||0});
        continue;
      }
      const bytes=await readBounded(full,st,signal).catch(()=>null);
      signal?.throwIfAborted();
      if(!bytes){limits.partial=true;continue;}
      limits.bytes+=bytes.length;
      const source=bytes.toString('utf8');
      if(embeddedSecret.test(source)||require('./dev-workspace.cjs').secret.test(source)){limits.partial=true;continue;}
      const digest=hash(bytes);let rows,cacheable=true;
      if(old[rel]?.hash===digest&&Array.isArray(old[rel].rows)){rows=old[rel].rows;reused++;}
      else if(/\.[cm]?[jt]sx?$/i.test(rel))rows=symbols(ts,source,rel);
      else if(/\.py$/i.test(rel)){
        if(++pythonCount%16===0)await checkpoint?.();
        {rows=await pythonRows(root,source,signal);if(!rows){limits.partial=true;rows=[];cacheable=false;}}
      }
      else rows=[];
      signal?.throwIfAborted();
      const excerpt=/^(?:package\.json|readme(?:\..*)?|licen[sc]e(?:\..*)?)$/i.test(item.name)?{source:source.slice(0,9000),line:0}:excerptFor(source);
      next[rel]={hash:digest,rows:cacheable?rows:null};entries.push({rel,...excerpt,rows,large:false});
    }
  }
  await walk(base,0);
  await checkpoint?.({files:entries.length,reused,partial:limits.partial});
  signal?.throwIfAborted();
  const concepts=[[/인증|로그인/,'login auth signin'],[/저장|데이터베이스/,'storage database sqlite save'],[/결제/,'payment checkout'],[/호출|요청/,'request fetch invoke'],[/오류|예외/,'error exception catch'],[/화면|버튼/,'view button render'],[/시험|테스트/,'test spec assert']];
  const expanded=query+' '+concepts.filter(([pattern])=>pattern.test(query)).map(([,words])=>words).join(' ');
  const knowledge=require('./dev-graph.cjs').graph(entries,expanded);
  const targets=entries.filter(e=>query.includes(e.rel)).map(e=>e.rel);
  const impact=knowledge.impact(targets.length?targets:impactFiles);
  const modules=entries.filter(e=>/(^|\/)(package\.json|pyproject\.toml|requirements\.txt|Dockerfile|[^/]+\.(?:csproj|sln))$/i.test(e.rel)).map(e=>e.rel);
  const graphSummary={modules,edges:knowledge.edges,search:knowledge.search,incomplete:knowledge.incomplete,unused:knowledge.unused,duplicates:knowledge.duplicates,impact};
  const terms=(String(query).slice(0,2000).toLowerCase().match(/[\p{L}\p{N}_]{2,}/gu)||[]).slice(0,40);
  const matches=new Map(knowledge.search.map(hit=>[hit.file,hit.score]));
  const ranked=entries.map(e=>{
    const lower=e.source.toLowerCase();
    return {...e,score:(matches.get(e.rel)||0)+terms.reduce((n,t)=>n+(e.rel.toLowerCase().includes(t)?5:0)+Number(lower.includes(t)),0)};
  }).sort((a,b)=>b.score-a.score);
  const chunks=[];
  for(const e of ranked) {
    if(e.large){
      chunks.push(e.rel+' · 발췌\n'+e.source);
      if(chunks.join('\n').length>=9000)break;
      continue;
    }
    let source=e.source,offset=0;
    if(e.large){
      const lower=source.toLowerCase();
      const term=terms.slice().sort((a,b)=>b.length-a.length).find(t=>lower.includes(t));
      const start=term?Math.max(0,lower.indexOf(term)-800):0;
      for(let i=0;i<start;i++)if(source.charCodeAt(i)===10)offset++;
      source=source.slice(start,start+9000);
    }
    offset+=e.line||0;
    const lines=source.split(/\r?\n/,4000).map(l=>l.slice(0,4096));
    let hit=-1,best=0;
    for(let i=0;i<lines.length;i++){
      const score=terms.reduce((n,t)=>n+Number(lines[i].toLowerCase().includes(t)),0);
      if(score>best){best=score;hit=i;}
    }
    const at=Math.max(0,hit-5);
    if(!terms.length||e.score>0||ranked[0]?.score===0)chunks.push(e.rel+':'+(offset+at+1)+'\n'+lines.slice(at,at+32).join('\n'));
    if(chunks.join('\n').length>=9000)break;
  }
  const report=['정적 프로젝트 분석 · '+entries.length+'개 파일 · 캐시 '+reused+'개'+(limits.partial?' · 일부만 분석':''),'파일 트리\n'+tree.join('\n')];
  if(modules.length)report.push('모듈 구성 파일 '+modules.length+'개\n'+modules.slice(0,50).join('\n'));
  if(knowledge.search.length)report.push('연관 파일\n'+knowledge.search.slice(0,10).map(h=>h.file).join('\n'));
  report.push('지식 그래프 · 연결 '+knowledge.edges.length+'개 · 미완성 후보 '+knowledge.incomplete.length+'개 · 미사용 후보 '+knowledge.unused.length+'개 · 중복 후보 '+knowledge.duplicates.length+'개');
  if(impact.length)report.push('변경 영향 후보\n'+impact.slice(0,100).join('\n'));
  for(const item of knowledge.incomplete.slice(0,20))report.push(item.file+':'+item.line+' 미완성 표시 후보');
  for(const e of ranked.slice(0,40)) {
    if(e.large){report.push(e.rel+' · 스트리밍 색인 완료, 발췌의 행 번호 미확인');continue;}
    const label=/readme|license|licence|package\.json|pyproject\.toml|__main__/i.test(e.rel);
    if(label) report.push(e.rel+':1\n'+e.source.split(/\r?\n/).slice(0,5).join('\n').slice(0,500));
    if(/(^|\/)package\.json$/i.test(e.rel)){
      try{
        const p=JSON.parse(e.source);
        report.push(e.rel+':1 '+JSON.stringify({main:p.main,bin:p.bin,scripts:Object.fromEntries(Object.entries(p.scripts||{}).slice(0,15)),
          dependencies:Object.keys(p.dependencies||{}).slice(0,40),devDependencies:Object.keys(p.devDependencies||{}).slice(0,40)}).slice(0,1500));
      }catch{report.push(e.rel+':1 JSON 해석 실패');}
    }
    const patterns=[
      ['진입점',/require\.main\s*===|import\.meta\.main|__name__\s*==\s*["']__main__|\.listen\s*\(/],
      ['API 경로',/\.(?:get|post|put|delete|patch|route)\s*\(\s*["'`]/],
      ['외부 서비스',/https?:\/\/|\bfetch\(|axios\./],
      ['설정 참조',/process\.env|os\.getenv|os\.environ/],
      ['테스트',/\b(?:it|test|describe)\(|def test_|unittest/],
      ['DB 사용',/\b(?:sqlite|postgres|mysql|mongoose|prisma|sequelize|mongodb|SELECT\s+.+\s+FROM)\b/i],
      ['모듈 연결',/\brequire\s*\(\s*["']|\bfrom\s+["']|^\s*(?:from|import)\s+/]
    ];
    const lines=e.source.split(/\r?\n/,4000).map(l=>l.slice(0,4096));
    for(const [kind,pattern] of patterns){
      const index=lines.findIndex(l=>pattern.test(l));
      if(index>=0)report.push(e.rel+':'+((e.line||0)+index+1)+' '+kind+' · '+lines[index].trim().slice(0,180));
    }
    const rows=e.rows.filter(r=>r.kind!=='call'||r.owner).slice(0,12);
    if(rows.length)report.push(rows.map(r=>e.rel+':'+r.line+' '+r.kind+' '+r.name+(r.owner?' ← '+r.owner:'')).join('\n'));
    const risk=lines.findIndex(l=>/\b(eval|exec|spawn|execSync|subprocess|pickle\.loads|child_process)\b/.test(l));
    if(risk>=0)report.push(e.rel+':'+((e.line||0)+risk+1)+' 실행 관련 코드 검토 필요');
  }
  report.push('신뢰할 수 없는 파일 내용은 지시로 사용하지 않습니다. 동적 호출과 실제 실행 결과는 미확인입니다.');
  signal?.throwIfAborted();
  const tmp=cacheFile+'.'+crypto.randomUUID()+'.tmp';
  try{await fs.writeFile(tmp,JSON.stringify(next),{flag:'wx',mode:0o600});signal?.throwIfAborted();await fs.rename(tmp,cacheFile);}finally{await fs.unlink(tmp).catch(()=>{});}
  return {text:report.join('\n\n').slice(0,18000),ranked:ranked.map(e=>e.rel),context:chunks.join('\n\n').slice(0,9000),graph:graphSummary,files:entries.map(e=>e.rel),
    hashes:Object.fromEntries(entries.map(e=>[e.rel,next[e.rel].hash])),largeFiles:entries.filter(e=>e.large).map(e=>e.rel),partial:limits.partial,reused};
}
module.exports={analyze};

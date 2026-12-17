'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),{spawn}=require('node:child_process'),crypto=require('node:crypto'),os=require('node:os'),nativeFs=require('node:fs'),{StringDecoder}=require('node:string_decoder');
const fail=text=>({ok:false,text,exitCode:null,stdout:'',stderr:'',artifacts:[]});
function wslPath(p){const m=/^([a-z]):\\(.*)$/i.exec(p);if(!m)throw Error('로컬 경로만 지원합니다.');return '/mnt/'+m[1].toLowerCase()+'/'+m[2].replace(/\\/g,'/');}
async function digestProject(root,budget){
 const hash=crypto.createHash('sha256'),files={};let count=0,size=0;
 async function visit(dir,relative=''){
  const entries=await fs.readdir(dir,{withFileTypes:true});entries.sort((a,b)=>a.name.localeCompare(b.name));
  for(const e of entries){budget.signal.throwIfAborted();if(e.name.startsWith('.')||['node_modules','__pycache__','jarvis-package-parts'].includes(e.name)||/secret|token|credential|password/i.test(e.name))continue;
   const name=path.posix.join(relative,e.name),file=path.join(dir,e.name);
   if(e.isSymbolicLink())throw Error('연결 파일은 허용되지 않습니다.');
   if(e.isDirectory())await visit(file,name);
   else if(e.isFile()&&/\.(py|js|mjs|cjs|html|css|json|ts|tsx|jsx)$/i.test(e.name)){const stat=await fs.lstat(file);if(!stat.isFile()||stat.nlink!==1)throw Error('연결 파일은 허용되지 않습니다.');size+=stat.size;if(++count>budget.files||size>budget.bytes)throw Error('현재 자원 예산 초과');const fileHash=crypto.createHash('sha256');hash.update(name+'\0');let tail='';const decoder=new StringDecoder('utf8');for await(const block of nativeFs.createReadStream(file,{highWaterMark:65536})){const text=tail+decoder.write(block);if(require('./dev-workspace.cjs').secret.test(text))throw Error('민감한 파일은 실행할 수 없습니다.');tail=text.slice(-4096);hash.update(block);fileHash.update(block);}files[name]=fileHash.digest('hex');}
  }
 }
 await visit(root);return {digest:hash.digest('hex'),files,count,size};
}
async function parts(action,project,ctx){
 const folder=path.join(project,'jarvis-package-parts'),source=path.join(project,'jarvis-package.zip'),target=path.join(project,'jarvis-reassembled.zip');
 const detail=action==='split'?`${source}\n→ ${folder}\n원본을 보존하고 4 MiB 조각 및 해시 명세를 새로 만듭니다.`:`${folder}\n→ ${target}\n명세·각 조각·전체 해시를 확인하고 새 ZIP을 만듭니다.`;
 ctx.signal.throwIfAborted();if(!await ctx.approve(action==='split'?'ZIP 분할 승인':'ZIP 재결합 승인',detail))return fail('작업을 취소했습니다.');ctx.signal.throwIfAborted();await ctx.checkpoint?.();ctx.signal.throwIfAborted();
 let handle=null,created=[],madeDir=false,temp=null;
 try{
  if(action==='split'){
   const stat=await fs.lstat(source);if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1)throw Error('일반 ZIP만 지원합니다.');const disk=await fs.statfs(project);if(stat.size>disk.bavail*disk.bsize/4)throw Error('분할 저장 공간이 부족합니다.');
   await fs.mkdir(folder);madeDir=true;const input=await fs.open(source,'r');let index=0,all=crypto.createHash('sha256'),records=[];
   try{const buffer=Buffer.alloc(4*1024*1024);while(true){ctx.signal.throwIfAborted();const {bytesRead}=await input.read(buffer,0,buffer.length,null);if(!bytesRead)break;if(index>=10000)throw Error('조각 수가 너무 많습니다.');ctx.signal.throwIfAborted();const bytes=buffer.subarray(0,bytesRead),name=`part-${String(++index).padStart(5,'0')}`,file=path.join(folder,name);await fs.writeFile(file,bytes,{flag:'wx'});created.push(file);all.update(bytes);records.push({name,size:bytesRead,sha256:crypto.createHash('sha256').update(bytes).digest('hex')});}}
   finally{await input.close();}
   const after=await fs.lstat(source);if(after.dev!==stat.dev||after.ino!==stat.ino||after.size!==stat.size||after.mtimeMs!==stat.mtimeMs||records.reduce((n,x)=>n+x.size,0)!==stat.size)throw Error('분할 중 원본이 변경되었습니다.');
   const manifest=path.join(folder,'manifest.json');await fs.writeFile(manifest,JSON.stringify({format:'jarvis-zip-parts-v1',size:stat.size,sha256:all.digest('hex'),parts:records}),{flag:'wx'});created.push(manifest);return {ok:true,text:'ZIP 분할 완료',exitCode:0,stdout:'',stderr:'',artifacts:['jarvis-package-parts/manifest.json',...records.map(x=>'jarvis-package-parts/'+x.name)]};
  }
  const dirStat=await fs.lstat(folder);if(!dirStat.isDirectory()||dirStat.isSymbolicLink())throw Error('조각 폴더를 확인하세요.');
  const manifestPath=path.join(folder,'manifest.json'),mstat=await fs.lstat(manifestPath);if(!mstat.isFile()||mstat.isSymbolicLink()||mstat.size>2000000)throw Error('명세를 확인하세요.');
  const m=JSON.parse(await fs.readFile(manifestPath,'utf8'));if(m.format!=='jarvis-zip-parts-v1'||!Array.isArray(m.parts)||!m.parts.length||m.parts.length>10000||!/^([a-f0-9]{64})$/.test(m.sha256)||!Number.isSafeInteger(m.size))throw Error('조각 명세 오류');
  const disk=await fs.statfs(project);if(m.size<1||m.size>disk.bavail*disk.bsize/4)throw Error('재결합 저장 공간이 부족합니다.');
  temp=path.join(project,'.jarvis-join-'+crypto.randomBytes(16).toString('hex')+'.part');handle=await fs.open(temp,'wx');const all=crypto.createHash('sha256');let total=0;
  for(let i=0;i<m.parts.length;i++){ctx.signal.throwIfAborted();const part=m.parts[i];if(part.name!==`part-${String(i+1).padStart(5,'0')}`||!Number.isInteger(part.size)||part.size<1||part.size>4*1024*1024||!/^[a-f0-9]{64}$/.test(part.sha256))throw Error('조각 명세 오류');const file=path.join(folder,part.name),stat=await fs.lstat(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size!==part.size)throw Error('조각이 변경되었습니다.');const bytes=await fs.readFile(file);if(crypto.createHash('sha256').update(bytes).digest('hex')!==part.sha256)throw Error('조각 해시가 다릅니다.');ctx.signal.throwIfAborted();await handle.writeFile(bytes);all.update(bytes);total+=bytes.length;}
  if(total!==m.size||all.digest('hex')!==m.sha256)throw Error('전체 해시가 다릅니다.');await handle.sync();await handle.close();handle=null;ctx.signal.throwIfAborted();await ctx.checkpoint?.();ctx.signal.throwIfAborted();await fs.link(temp,target);return {ok:true,text:'ZIP 재결합 완료',exitCode:0,stdout:'',stderr:'',artifacts:['jarvis-reassembled.zip']};
 }catch(e){if(madeDir){for(const file of created.reverse())await fs.unlink(file).catch(()=>{});await fs.rmdir(folder).catch(()=>{});}return fail(ctx.signal.aborted?'작업을 취소했습니다.':'ZIP 처리 실패: '+e.message);}
 finally{await handle?.close().catch(()=>{});if(temp)await fs.unlink(temp).catch(()=>{});}
}
async function run(action,{dir,entry=''},ctx){
 try{
  if(!['build','test','run','package','split','reassemble'].includes(action))return fail('지원하지 않는 작업입니다.');
  if(typeof dir!=='string'||typeof entry!=='string'||entry.includes('\\')||path.posix.isAbsolute(entry)||entry.split('/').some(x=>x==='..'||x.startsWith('.')))return fail('경로가 올바르지 않습니다.');
  const root=await fs.realpath(ctx.baseDir),project=await fs.realpath(dir),relative=path.relative(root,project);
  if(!relative||relative.startsWith('..')||path.isAbsolute(relative))return fail('전용 프로젝트 경로만 허용됩니다.');
  if(!(await fs.lstat(dir)).isDirectory()||(await fs.lstat(dir)).isSymbolicLink())return fail('일반 폴더만 허용됩니다.');
  if(action==='split'||action==='reassemble')return await parts(action,project,ctx);
  const disk=await fs.statfs(project);const budget={signal:ctx.signal,bytes:Math.floor(Math.min(disk.bavail*disk.bsize/8,os.freemem()/4)),files:Math.floor(os.freemem()/65536)};if(budget.bytes<1048576||budget.files<10)return fail('현재 자원 여유가 부족합니다.');
  const projectDigest=await digestProject(project,budget);
  const timeoutMs=Math.min(600000,Math.max(90000,Math.ceil(projectDigest.size/1048576)*3000+projectDigest.count*50));
  if(entry&&!Object.hasOwn(projectDigest.files,entry))return fail('검사할 일반 파일을 확인해 주세요.');
  ctx.signal.throwIfAborted();await ctx.checkpoint?.();
  if(!await ctx.approve('격리 개발 작업',`${action}: ${project}\n대상: ${entry||'테스트 검색'}\n복사본에서 네트워크 없이 실행합니다.${action==='package'?' 프로젝트 폴더에 jarvis-package.zip을 새로 저장하며 기존 파일은 덮어쓰지 않습니다.':''}`))return fail('작업을 취소했습니다.');
  ctx.signal.throwIfAborted();await ctx.checkpoint?.();
  if((await digestProject(project,budget)).digest!==projectDigest.digest)return fail('승인 후 프로젝트가 변경되어 중단했습니다.');
  
  const script=wslPath(path.join(ctx.root,'desktop','dev-sandbox.py'));
  const temp=action==='package'?path.join(project,'.jarvis-package-'+crypto.randomBytes(16).toString('hex')+'.part'):null;
  let output=null;if(temp)output=await fs.open(temp,'wx');
  try{return await new Promise(resolve=>{
   const child=spawn('wsl.exe',['-d','Ubuntu-24.04','--exec','/usr/bin/python3','-B',script],{windowsHide:true,stdio:['pipe','pipe','pipe']});let buffer='',stderr='',done=false,pending=Promise.resolve(),streamError=null,result=null,total=0;const archiveHash=crypto.createHash('sha256');
   const finish=value=>{if(done)return;done=true;clearTimeout(timer);ctx.signal.removeEventListener('abort',abort);resolve(value);};
   const abort=()=>child.stdin.end();const timer=setTimeout(abort,timeoutMs);ctx.signal.addEventListener('abort',abort,{once:true});if(ctx.signal.aborted)abort();
   child.stdout.setEncoding('utf8');child.stdout.on('data',v=>{buffer+=v;if(buffer.length>1048576){streamError=Error('출력 크기 초과');child.stdin.end();return;}let index;while((index=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,index);buffer=buffer.slice(index+1);if(!line.trim())continue;let msg;try{msg=JSON.parse(line);}catch{streamError=Error('잘못된 출력');child.stdin.end();continue;}if(msg.chunk!==undefined){if(!output||result||typeof msg.chunk!=='string'||msg.chunk.length>44000||!/^[A-Za-z0-9+/]*={0,2}$/.test(msg.chunk)){streamError=Error('잘못된 ZIP 조각');child.stdin.end();continue;}const bytes=Buffer.from(msg.chunk,'base64');total+=bytes.length;if(total>budget.bytes){streamError=Error('ZIP 크기 초과');child.stdin.end();continue;}archiveHash.update(bytes);child.stdout.pause();pending=pending.then(()=>output.writeFile(bytes)).then(()=>child.stdout.resume()).catch(e=>{streamError=e;child.stdin.end();child.stdout.resume();});}else{if(result)streamError=Error('중복 결과');result=msg;}}});
   child.stderr.on('data',v=>{if(stderr.length<32768)stderr+=v.toString().slice(0,32768-stderr.length)});child.stdin.on('error',()=>{});child.on('error',()=>finish(fail('격리 감독자를 시작하지 못했습니다.')));
   child.on('close',async()=>{await pending;if(ctx.signal.aborted)return finish(fail('작업을 취소했습니다.'));try{if(streamError||buffer.trim()||!result)throw Error('격리 출력 오류');if(action==='package'&&result.ok){if(total!==result.archiveSize||archiveHash.digest('hex')!==result.archiveHash)throw Error('ZIP 무결성 오류');await output.sync();await output.close();output=null;ctx.signal.throwIfAborted();await ctx.checkpoint?.();ctx.signal.throwIfAborted();if((await digestProject(project,budget)).digest!==projectDigest.digest)return finish(fail('패키징 중 프로젝트가 변경되었습니다.'));ctx.signal.throwIfAborted();await fs.link(temp,path.join(project,'jarvis-package.zip'));result.artifacts=['jarvis-package.zip'];}finish(result);}catch{finish(fail('격리 실행 결과 또는 패키지 저장을 확인하지 못했습니다.'));}});
   if(!ctx.signal.aborted)child.stdin.write(JSON.stringify({source:wslPath(project),entry,action,manifest:projectDigest.files,budget,timeout:Math.floor(timeoutMs/1000),typescript:wslPath(path.join(ctx.root,'startup-ui','node_modules','typescript','lib'))})+'\n');
  });}finally{await output?.close().catch(()=>{});if(temp)await fs.unlink(temp).catch(()=>{});}

 }catch(e){return fail(ctx.signal.aborted?'작업을 취소했습니다.':'격리 준비 실패: '+e.message);}
}
module.exports={run};

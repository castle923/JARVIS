'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),{createHash,randomUUID}=require('node:crypto');
const {scan}=require('./dev-stream.cjs');
const hash=s=>createHash('sha256').update(s).digest('hex');
const {secret,safeName}=require('./dev-workspace.cjs');
const allowed=/\.(?:[cm]?[jt]sx?|py|json|md|css|html|sql|ps1|txt|csv|pdf|docx|xlsx)$/i;
const binary=/\.(?:pdf|docx|xlsx)$/i;
const excluded=new Set(['node_modules','dist','build','venv','coverage']);
const same=(a,b)=>['dev','ino','size','mtimeMs','ctimeMs','nlink'].every(k=>a[k]===b[k]);
const canonical=p=>process.platform==='win32'?path.resolve(p).toLowerCase():path.resolve(p);
async function checked(folder,file){
 const base=canonical(folder),full=canonical(file),relative=path.relative(base,full);
 if(!relative||relative.startsWith('..')||path.isAbsolute(relative))throw Error('범위 밖 경로');
 let p=path.resolve(folder);
 for(const part of ['',...path.relative(folder,file).split(path.sep)]){
  if(part)p=path.join(p,part);
  const st=await fs.lstat(p);
  if(st.isSymbolicLink()||canonical(await fs.realpath(p))!==canonical(p))throw Error('연결 경로');
 }
 const st=await fs.lstat(file);
 if(!st.isFile()||st.nlink!==1)throw Error('일반 파일이 아닙니다.');
 return st;
}
async function digestFile(file,signal){
 const h=createHash('sha256'),fd=await fs.open(file,'r');
 try{const buf=Buffer.allocUnsafe(192*1024);for(let at=0;;){
  signal?.throwIfAborted();const {bytesRead}=await fd.read(buf,0,buf.length,at);
  if(!bytesRead)break;h.update(buf.subarray(0,bytesRead));at+=bytesRead;
 }return h.digest('hex');}finally{await fd.close();}
}
async function inspect(folder,file,signal,query=''){
 const before=await checked(folder,file);
 let result;
 if(binary.test(file)){
  if(before.size>8388608)throw Error('문서 크기 제한');
  const digest=await digestFile(file,signal);
  let text;
  if(/\.docx$/i.test(file)){
   const docs=require('./documents.cjs');
   if(!docs.readDocx||!docs.checkLocal)throw Error('DOCX 파서 미연결');
   await docs.checkLocal(file);text=await docs.readDocx(file,signal||new AbortController().signal);
  }else text=await require('./portable.cjs').extract(file,signal);
  if(secret.test(text))throw Error('민감정보');
  result={hash:digest,size:before.size,excerpt:text.slice(0,100000)};
 }else{
  result=await scan(file,{signal,query});
  if(secret.test(result.excerpt))throw Error('민감정보');
  if(/\.csv$/i.test(file)&&result.size<=6000)require('./sheet.cjs').summarize(result.excerpt,',');
 }
 if(!same(before,await checked(folder,file)))throw Error('파일 변경');
 return result;
}
async function verify(name,text,size,signal){
 if(size>6000)return '미확인';
 try{
  if(/\.json$/i.test(name)){JSON.parse(text);return '통과';}
  if(/\.[cm]?[jt]sx?$/i.test(name)){
   let ts;try{ts=require('typescript');}catch{}
   if(ts){const f=ts.createSourceFile(name,text,ts.ScriptTarget.Latest,true);return f.parseDiagnostics.length?'오류':'통과';}
   if(/\.(?:cjs|js)$/i.test(name)){
    try{new (require('node:vm').Script)(text,{filename:name});return '통과';}catch{return '미확인';}
   }
   return '미확인';
  }
  if(/\.py$/i.test(name)){
   const {spawn}=require('node:child_process');
   return await new Promise(resolve=>{
    const p=spawn('python',['-I','-B','-c','import ast,sys; ast.parse(sys.stdin.read())'],{windowsHide:true,stdio:['pipe','ignore','ignore'],signal});
    const timer=setTimeout(()=>p.kill(),3000);
    p.on('error',()=>{clearTimeout(timer);resolve('미확인');});
    p.on('close',code=>{clearTimeout(timer);resolve(code===0?'통과':'오류');});
    p.stdin.on('error',()=>{});p.stdin.end(text);
   });
  }
 }catch{signal?.throwIfAborted();return '오류';}
 return '해당 없음';
}
function createMemory({dir,storage,embed}){
 const root=path.resolve(dir),activeFile=path.join(root,'active.enc');
 let project=null,ready,queue=Promise.resolve(),indexController;
 const serial=fn=>{const p=queue.then(async()=>{await init();return fn();});queue=p.catch(()=>{});return p;};
 async function load(file,fallback){
  let st;try{st=await fs.lstat(file);}catch(e){if(e.code==='ENOENT')return fallback;throw e;}
  if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1)throw Error('잘못된 기억 파일');
  if(!storage?.isEncryptionAvailable())throw Error('암호화 사용 불가');
  return JSON.parse(storage.decryptString(await fs.readFile(file)));
 }
 async function save(file,data,signal){
  if(!storage?.isEncryptionAvailable())throw Error('암호화 사용 불가');
  const bytes=storage.encryptString(JSON.stringify(data));
  if(!Buffer.isBuffer(bytes)||!bytes.length)throw Error('암호화 실패');
  await fs.mkdir(root,{recursive:true,mode:0o700});
  const tmp=file+'.'+randomUUID()+'.tmp';
  try{await fs.writeFile(tmp,bytes,{flag:'wx',mode:0o600});signal?.throwIfAborted();await fs.rename(tmp,file);}
  finally{await fs.unlink(tmp).catch(e=>{if(e.code!=='ENOENT')throw e;});}
 }
 async function init(){
  if(ready)return;
  const saved=await load(activeFile,null);
  project=typeof saved?.folder==='string'?saved.folder:null;ready=true;
 }
 function fileFor(folder){return path.join(root,hash(process.platform==='win32'?folder.toLowerCase():folder)+'.enc');}
 const empty=()=>({records:[],files:{},updated:null});
 async function data(){if(!project)throw Error('프로젝트를 선택해 주세요.');return load(fileFor(project),empty());}
 function statusOf(d){return {project:project?path.basename(project):null,records:d.records.map(({id,text,verifiedAt})=>({id,text,verifiedAt})),index:{files:Object.keys(d.files).length,updated:d.updated,
   parser:Object.values(d.files).reduce((counts,f)=>(counts[f.parser]=(counts[f.parser]||0)+1,counts),{})},
   embedding:[...d.records,...Object.values(d.files)].some(r=>Array.isArray(r.embedding)&&r.embedding.length>0&&r.embedding.every(Number.isFinite))};}
 function validate(text){
  if(typeof text!=='string'||!text.trim()||text.length>4000||secret.test(text)||/비밀번호|주민등록번호|인증번호|카드번호/.test(text))throw Error('민감정보 또는 잘못된 기억입니다.');
  return text.trim();
 }
 async function vector(text,signal){
  if(!embed)return null;
  try{const v=await embed(text,signal);signal?.throwIfAborted();return Array.isArray(v)&&v.length>0&&v.length<=8192&&v.every(Number.isFinite)?v:null;}catch{signal?.throwIfAborted();return null;}
 }
 async function select(folder){
  indexController?.abort();
  return serial(async()=>{
   const next=await fs.realpath(folder),st=await fs.stat(next);
   if(!st.isDirectory())throw Error('폴더가 아닙니다.');
   await save(activeFile,{folder:next});project=next;
   return statusOf(await data());
  });
 }
 async function deselect(){indexController?.abort();return serial(async()=>{await save(activeFile,{folder:null});project=null;return statusOf(empty());});}
 const status=()=>serial(async()=>statusOf(project?await data():empty()));
 const add=text=>serial(async()=>{const d=await data(),value=validate(text),id=randomUUID();d.records.push({id,text:value,verifiedAt:new Date().toISOString(),embedding:await vector(value)});await save(fileFor(project),d);return statusOf(d);});
 const edit=(id,text)=>serial(async()=>{const d=await data(),row=d.records.find(r=>r.id===id);if(!row)throw Error('기억 없음');row.text=validate(text);row.embedding=await vector(row.text);row.verifiedAt=new Date().toISOString();await save(fileFor(project),d);return statusOf(d);});
 const remove=id=>serial(async()=>{const d=await data();d.records=d.records.filter(r=>r.id!==id);await save(fileFor(project),d);return statusOf(d);});
 async function index(signal){
  const ctrl=new AbortController();indexController?.abort();indexController=ctrl;
  const combined=signal?AbortSignal.any([signal,ctrl.signal]):ctrl.signal;
  try{return await serial(async()=>{
   combined.throwIfAborted();const d=await data(),files=Object.create(null);
   async function walk(folder,depth){
    combined.throwIfAborted();if(depth>10)return;
    if(canonical(await fs.realpath(folder))!==canonical(folder)||(await fs.lstat(folder)).isSymbolicLink())return;
    for(const item of await fs.readdir(folder,{withFileTypes:true})){
     combined.throwIfAborted();
     if(item.isSymbolicLink()||!safeName(item.name)||excluded.has(item.name))continue;
     const full=path.join(folder,item.name),rel=path.relative(project,full).split(path.sep).join('/');
     if(item.isDirectory()){await walk(full,depth+1);continue;}
     if(!item.isFile()||!allowed.test(item.name))continue;
     let result;try{result=await inspect(project,full,combined);}catch{combined.throwIfAborted();continue;}
     if(d.files[rel]?.hash===result.hash){files[rel]=d.files[rel];continue;}
     const text=result.excerpt.slice(0,binary.test(full)?100000:6000);
     const embedding=await vector(text,combined);
     const parser=await verify(rel,result.excerpt,result.size,combined);
     combined.throwIfAborted();
     files[rel]={hash:result.hash,text,embedding,parser,verifiedAt:new Date().toISOString()};
    }
   }
   await walk(project,0);combined.throwIfAborted();d.files=files;d.updated=new Date().toISOString();
   await save(fileFor(project),d,combined);return statusOf(d);
  });}finally{if(indexController===ctrl)indexController=null;}
 }
 async function find(query,signal){
  signal?.throwIfAborted();
  if(!project)return [];
  const d=await data(),terms=String(query).toLowerCase().match(/[\p{L}\p{N}_]{2,}/gu)||[],v=await vector(String(query),signal);
  signal?.throwIfAborted();
  const cosine=(a,b)=>{if(!a||!b||a.length!==b.length)return 0;let n=0,x=0,y=0;for(let i=0;i<a.length;i++){n+=a[i]*b[i];x+=a[i]**2;y+=b[i]**2;}return x&&y?n/Math.sqrt(x*y):0;};
  const rows=d.records.map(r=>({...r,source:'기억'}));
  for(const [source,r] of Object.entries(d.files)){
   signal?.throwIfAborted();
   const full=path.join(project,...source.split('/'));
   try{
    let text;
    if(binary.test(full)){
     const st=await checked(project,full),digest=await digestFile(full,signal);
     if(!same(st,await checked(project,full))||digest!==r.hash)continue;
     const lower=r.text.toLowerCase(),hit=terms.map(t=>lower.indexOf(t)).find(i=>i>=0)??0;
     text=r.text.slice(Math.max(0,hit-500),Math.max(0,hit-500)+6000);
    }else{
     const result=await inspect(project,full,signal,query);
     if(result.hash!==r.hash)continue;
     text=result.excerpt;
    }
    rows.push({...r,text,id:hash(source),source});
   }catch{signal?.throwIfAborted();/* 변경되거나 접근할 수 없는 파일은 검색에서 제외 */}
  }
  return rows.map(r=>({id:r.id,text:r.text,source:r.source,verifiedAt:r.verifiedAt,score:terms.reduce((n,t)=>n+Number(r.text.toLowerCase().includes(t)),0)+cosine(v,r.embedding)}))
    .filter(r=>r.score>0).sort((a,b)=>b.score-a.score).slice(0,12);
 }
 const search=(query,signal)=>serial(()=>find(query,signal));
 const context=(query,signal)=>serial(async()=> (await find(query,signal)).map(r=>'['+r.source+'] '+r.text).join('\n').slice(0,9000));
 const projectScope=()=>serial(async()=>project?hash(canonical(project)):'');
 return {select,deselect,status,search,add,edit,remove,index,context,projectScope};
}
module.exports={createMemory};

'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID,createHash}=require('node:crypto');
const {TextDecoder}=require('node:util');

const endpoint='https://api.anthropic.com/v1/messages';
const defaultModel='claude-haiku-5-5';
const defaultModelName='Claude Haiku 5.5';
const modelPattern=/^[a-z0-9][a-z0-9._:-]{0,159}$/i;
const keyPattern=/^sk-ant-(?!admin|oauth|(?:oat|aak)(?:\d|[-_.]))[A-Za-z0-9_~.!$%&()+,/:;=?@^{}|#-]{20,512}$/i;
const sensitive=/sk-ant-|-----BEGIN [^\r\n]*PRIVATE KEY|(?:sk-[\w-]{12,}|AIza[\w-]{25,}|gh[pousr]_\w{20,}|github_pat_[\w-]{20,})|\b\d{6}-[1-4]\d{6}|(?:password|비밀번호|인증번호|api[-_ ]?key|access[_ ]?token|bearer)\s*[:=]\s*\S+|[\0\u202a-\u202e\u2066-\u2069]/i;
const workspacePattern=/^wrkspc_[A-Za-z0-9]{1,96}$/;
class PublicError extends Error{
 constructor(message){super(message);this.publicMessage=message;}
}
const storageError=(error,otherwise)=>new PublicError(['EACCES','EPERM','EROFS'].includes(error?.code)
 ?'API 키 저장 폴더의 접근 권한을 확인해 주세요.':otherwise);
function normalizeKey(value){
 if(typeof value!=='string')throw new PublicError('Anthropic 개발자 API 키 형식을 확인해 주세요.');
 let key=value.trim();
 const closer={'"':'"',"'":"'",'`':'`','“':'”','‘':'’'}[key[0]];
 if(closer&&key.endsWith(closer))key=key.slice(1,-1).trim();
 if(!keyPattern.test(key)||/\.{3,}|(?:[-_.=]|^)(?:redacted|masked)(?=[-_.=]|$)|(?:^sk-ant-|-)x{8,}(?=$|[-_.=])/i.test(key)){
  throw new PublicError('Anthropic 개발자 API 키 형식을 확인해 주세요. 관리자 키, OAuth 토큰 또는 마스킹된 키는 사용할 수 없습니다.');
 }
 return key;
}
function normalizeWorkspace(value){
 if(typeof value!=='string'||(value.trim()&&!workspacePattern.test(value.trim())))throw new PublicError('워크스페이스 ID는 wrkspc_로 시작하는 값을 입력해 주세요.');
 return value.trim();
}
class ResponseError extends PublicError{}
const protocol=()=>new ResponseError('Anthropic 응답을 끝까지 확인하지 못했습니다.');
function ensureActive(caller,timer){
 if(caller?.aborted)throw new DOMException('요청이 취소되었습니다.','AbortError');
 if(timer?.aborted)throw new PublicError('Anthropic 응답 대기 시간이 초과되었습니다.');
}
function notify(callback,...args){if(typeof callback==='function')try{callback(...args);}catch{}}
function continuation(previous,emit){
 const tail=previous.slice(-768);
 let buffer='',checked=false;
 function add(part,final=false){
  if(checked){emit(part);return;}
  buffer+=part;
  if(!final&&buffer.length<tail.length){
   for(let size=tail.length;size>buffer.length;size--)if(tail.slice(-size).startsWith(buffer))return;
  }
  let overlap=Math.min(tail.length,buffer.length);
  while(overlap>=4&&!buffer.startsWith(tail.slice(-overlap)))overlap--;
  checked=true;emit(buffer.slice(overlap>=4?overlap:0));buffer='';
 }
 return {add,finish:()=>add('',true)};
}

async function consume(reader,caller,timer,refresh,onDelta,model,maxChars,usage){
 const decoder=new TextDecoder('utf-8',{fatal:true});
 const open=new Map();
 let started=false,stopped=false,reason='',event='',data=[],buffer='',length=0,meaningful=false,pending='',eventSize=0,tail='',pemTail='',pemOpen=false;
 const count=value=>{
  if(value&&typeof value==='object'&&!Array.isArray(value)){
   for(const [name,amount] of Object.entries(value))if(name!=='__proto__')usage[name]=amount;
  }
 };
 function emit(part,final=false){
  if(typeof part!=='string'||length+part.length>maxChars)throw protocol();
  length+=part.length;meaningful||=!!part.trim();
  const normalized=(tail+part.replace(/\s+/g,' ')).replace(/ {2,}/g,' ');
  const line=pemTail+part,firstBreak=part.search(/[-\r\n]/);
  if(sensitive.test(normalized)||sensitive.test(line)||(pemOpen&&/PRIVATE KEY/i.test(pemTail+(firstBreak<0?part:part.slice(0,firstBreak)))))
   throw new ResponseError('민감한 정보가 포함된 응답을 중단했습니다.');
  pemOpen=/-----BEGIN [^-\r\n]*$/i.test(line)||(pemOpen&&firstBreak<0);
  pemTail=line.slice(-32);tail=normalized.slice(-512);
  const next=pending+part;
  let hold=0;
  if(!final){
   // Hold back a fragmented API-key prefix until the following characters can be checked.
   const marker='sk-ant-';
   for(let n=Math.min(next.length,marker.length-1);n>0;n--)if(next.toLowerCase().endsWith(marker.slice(0,n))){hold=n;break;}
  }
  pending=hold?next.slice(-hold):'';
  const visible=hold?next.slice(0,-hold):next;
  if(visible)onDelta(visible);
 }
 function dispatch(){
  if(!data.length){event='';return;}
  let item;
  try{item=JSON.parse(data.join('\n'));}catch{throw protocol();}
  const type=item?.type;
  if(typeof type!=='string'||(event&&event!==type))throw protocol();
  event='';data=[];eventSize=0;
  switch(type){
   case 'error':throw new ResponseError('Anthropic 응답이 도중에 중단되었습니다.');
   case 'message_start':
    if(started||item.message?.role!=='assistant'||item.message.model!==model)throw protocol();
    started=true;count(item.message.usage);break;
   case 'content_block_start':
    if(!started||!Number.isSafeInteger(item.index)||item.index<0||open.has(item.index))throw protocol();
    if(!['thinking','redacted_thinking','text'].includes(item.content_block?.type))throw protocol();
    open.set(item.index,item.content_block.type);
    if(item.content_block.type==='text')emit(item.content_block.text??'');break;
   case 'content_block_delta':
    if(open.get(item.index)==='thinking'&&['thinking_delta','signature_delta'].includes(item.delta?.type))break;
    if(open.get(item.index)!=='text'||item.delta?.type!=='text_delta')throw protocol();
    emit(item.delta.text);break;
   case 'content_block_stop':
    if(!open.delete(item.index))throw protocol();break;
   case 'message_delta':
    if(!started||open.size)throw protocol();
    count(item.usage);
    if(item.delta?.stop_reason){
     if(!['end_turn','stop_sequence','max_tokens'].includes(item.delta.stop_reason))throw protocol();
     reason=item.delta.stop_reason;
    }
    break;
   case 'message_stop':
    if(!started||open.size||!meaningful)throw protocol();
    emit('',true);stopped=true;break;
  }
 }
 while(!stopped){
  ensureActive(caller,timer);
  const {done,value}=await reader.read();
  ensureActive(caller,timer);
  if(done){decoder.decode();break;}
  if(value.byteLength)refresh();
  buffer+=decoder.decode(value,{stream:true});
  for(let newline;!stopped&&(newline=buffer.indexOf('\n'))!==-1;){
   const line=buffer.slice(0,newline).replace(/\r$/,'');buffer=buffer.slice(newline+1);
   eventSize+=line.length+1;
   if(eventSize>262144)throw protocol();
   if(!line){dispatch();eventSize=0;}
   else if(line.startsWith('event:'))event=line.slice(6).trim();
   else if(line.startsWith('data:'))data.push(line.slice(5).replace(/^ /,''));
  }
  if(buffer.length>262144)throw protocol();
 }
 if(!stopped)throw protocol();
 return reason;
}

function createLive(state,safeStorage,fetcher=fetch,ledger){
 const root=path.resolve(state),file=path.join(root,'anthropic-live.enc');
 let listed=null,generation=0;
 const credentialId=record=>createHash('sha256').update(record.key).update('\0').update(record.workspace).digest('hex');
 const validMax=value=>Number.isSafeInteger(value)&&value>0;
 const validModel=(id,name)=>typeof id==='string'&&modelPattern.test(id)&&!sensitive.test(id)&&
   typeof name==='string'&&name.trim()&&name.length<=160&&!/[\x00-\x1f\x7f]/.test(name)&&!sensitive.test(name);
 function checkRoot(){
  const stat=fs.lstatSync(root);
  if(!stat.isDirectory()||stat.isSymbolicLink()||path.relative(root,fs.realpathSync(root)))throw Error('API 키 저장 위치를 확인할 수 없습니다.');
 }
 function regular(){
  let stat;
  try{stat=fs.lstatSync(file);}catch(error){if(error.code==='ENOENT')return null;throw error;}
  if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>8192)throw Error('API 키 저장 파일을 확인할 수 없습니다.');
  return stat;
 }
 function available(){
  let enabled;
  try{enabled=safeStorage?.isEncryptionAvailable?.()&&safeStorage.getSelectedStorageBackend?.()!=='basic_text';}catch{}
  if(!enabled)throw new PublicError('이 Windows 계정에서 API 키 암호화를 사용할 수 없습니다.');
 }
 function load(){
  let encrypted;
  try{
   checkRoot();
   const before=regular();if(!before)return null;
   const fd=fs.openSync(file,'r');
   try{
    const stat=fs.fstatSync(fd);
    if(!stat.isFile()||stat.nlink!==1||stat.ino!==before.ino||stat.dev!==before.dev||stat.size!==before.size)throw Error('identity');
    encrypted=Buffer.alloc(stat.size);
    if(fs.readSync(fd,encrypted)!==encrypted.length||fs.fstatSync(fd).size!==stat.size)throw Error('size');
   }finally{fs.closeSync(fd);}
  }catch(error){
   if(error.code==='ENOENT'&&!encrypted)return null;
   throw storageError(error,'저장된 API 키 파일을 읽을 수 없습니다.');
  }
  available();
  let plain;
  try{plain=safeStorage.decryptString(encrypted);}
  catch{throw new PublicError('저장된 API 키를 복호화하지 못했습니다. 같은 Windows 계정에서 키를 다시 등록해 주세요.');}
  try{
   if(typeof plain!=='string')throw Error('format');
   const record=plain.startsWith('{')?JSON.parse(plain):{version:1,key:plain,workspace:''};
   if(record.version!==1)throw Error('version');
   const id=record.model??defaultModel,name=record.modelName??(id===defaultModel?defaultModelName:id);
   if(!validModel(id,name))throw Error('model');
   return {key:normalizeKey(record.key),workspace:normalizeWorkspace(record.workspace),model:id,modelName:name,
    ...(validMax(record.maxTokens)?{maxTokens:record.maxTokens}:{})};
  }catch{throw new PublicError('복호화한 API 키 기록의 형식을 확인할 수 없습니다. 키를 다시 등록해 주세요.');}
 }
 function status(){try{return load()!==null;}catch{return false;}}
 function info(){
  const record=load();
  return {saved:!!record,last4:record?.key.slice(-4)??'',workspace:record?.workspace??'',
   model:record?.model??defaultModel,modelName:record?.modelName??defaultModelName};
 }
 function persist(record){
  available();
  let encrypted;
  try{encrypted=safeStorage.encryptString(JSON.stringify({version:1,...record}));}
  catch{throw new PublicError('API 키를 암호화하지 못했습니다. Windows 계정의 암호화 상태를 확인해 주세요.');}
  if(!Buffer.isBuffer(encrypted)||!encrypted.length||encrypted.length>8192)throw new PublicError('API 키를 암호화하지 못했습니다.');
  let tmp,fd;
  try{
   fs.mkdirSync(root,{recursive:true,mode:0o700});checkRoot();regular();
   const target=path.join(root,`anthropic-live-${randomUUID()}.tmp`);
   fd=fs.openSync(target,'wx',0o600);tmp=target;
   fs.writeFileSync(fd,encrypted);fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;
   regular();fs.renameSync(tmp,file);tmp=undefined;
   return true;
  }catch(error){throw storageError(error,'암호화한 API 키를 저장하지 못했습니다.');}
  finally{
   if(fd!==undefined)try{fs.closeSync(fd);}catch{}
   if(tmp)try{fs.unlinkSync(tmp);}catch{}
  }
 }
 function save(key,workspace=''){
  key=normalizeKey(key);workspace=normalizeWorkspace(workspace);
  let previous;
  try{previous=load();}catch{}
  const same=previous?.key===key&&previous.workspace===workspace;
  persist(same?previous:{key,workspace,model:defaultModel,modelName:defaultModelName});
  generation++;listed=null;
  return true;
 }
 function remove(){
  generation++;listed=null;
  try{checkRoot();if(!regular())return false;fs.unlinkSync(file);return true;}
  catch(error){if(error.code==='ENOENT')return false;throw storageError(error,'저장된 API 키를 삭제하지 못했습니다.');}
 }
 function credential(){
  const record=load();
  if(!record)throw new PublicError('저장된 Anthropic API 키를 등록해 주세요.');
  return record;
 }
 async function test(signal){
  if(signal?.aborted)throw new DOMException('요청이 취소되었습니다.','AbortError');
  const {key,workspace}=credential();
  return require('./live-check.cjs').checkLive(fetcher,key,workspace,signal);
 }
 async function list(signal,useKeyScope=false){
  if(signal?.aborted)throw new DOMException('요청이 취소되었습니다.','AbortError');
  const record=credential(),id=credentialId(record),sequence=++generation;
  listed=null;
  const workspace=useKeyScope?'':record.workspace;
  const result=await require('./live-check.cjs').listModels(fetcher,record.key,workspace,signal);
  if(signal?.aborted)throw new DOMException('요청이 취소되었습니다.','AbortError');
  if(sequence!==generation||credentialId(credential())!==id)return {ok:false,message:'API 키가 변경되었습니다. 모델 목록을 다시 불러와 주세요.',models:[]};
  if(!result.ok)return {ok:false,message:result.message,models:[]};
  const models=new Map();
  for(const item of result.models??[])if(validModel(item?.id,item?.name)&&!models.has(item.id)){
   models.set(item.id,{id:item.id,name:item.name,...(validMax(item.maxTokens)?{maxTokens:item.maxTokens}:{})});
  }
  if(!models.size)return {ok:false,message:'선택 가능한 Claude 모델을 확인하지 못했습니다.',models:[]};
  listed={credential:id,models,workspace};
  return {ok:true,message:result.message,models:[...models.values()].map(item=>({...item}))};
 }
 function select(id){
  const record=credential(),choice=listed?.models.get(id);
  if(!choice||listed.credential!==credentialId(record))throw new PublicError('현재 API 키로 조회한 모델 목록에서 선택해 주세요.');
  const selected={...record,workspace:listed.workspace,model:id,modelName:choice.name,maxTokens:choice.maxTokens};
  persist(selected);
  listed.credential=credentialId(selected);
  return true;
 }
 function messagesFor(text,history){
  if(typeof text!=='string'||!text.trim()||text.length>24000||sensitive.test(text))throw new PublicError('보낼 메시지의 길이와 민감한 정보를 확인해 주세요.');
  if(!Array.isArray(history)||history.length>12||history.length%2)throw new PublicError('이전 대화 형식을 확인해 주세요.');
  let size=0;
  const messages=history.map((item,i)=>{
   if(item?.role!==(i%2?'assistant':'user')||typeof item.content!=='string'||!item.content.trim()||sensitive.test(item.content))throw new PublicError('이전 대화에 보낼 수 없는 내용이 있습니다.');
   size+=item.content.length;return {role:item.role,content:item.content};
  });
  if(size>6000)throw new PublicError('이전 대화가 6,000자를 초과했습니다.');
  messages.push({role:'user',content:text});
  return messages;
 }
 async function streamRequest(messages,{key,workspace,model},{signal,onDelta,maxTokens,system,usage,group=randomUUID()}){
  ensureActive(signal);
  let settle,rejected=false;
  try{settle=ledger?.reserve(model,messages,system,maxTokens,group);}
  catch(e){throw new PublicError(/^(단가 미확인|월 예산)/.test(e.message)?e.message:'예산 기록을 확인할 수 없어 Live 요청을 중단했습니다.');}
  const idle=new AbortController(),timer=idle.signal;
  const timeout=setTimeout(()=>idle.abort(),90000);
  const combined=signal?AbortSignal.any([signal,timer]):timer;
  try{
   let response;
   try{
    response=await fetcher(endpoint,{method:'POST',redirect:'error',signal:combined,
     headers:{'content-type':'application/json',accept:'text/event-stream','anthropic-version':'2023-06-01','x-api-key':key,
      ...(workspace?{'anthropic-workspace-id':workspace}:{})},
     body:JSON.stringify({model,max_tokens:maxTokens,stream:true,messages,...(system?{system}:{})})});
   }catch{ensureActive(signal,timer);throw new PublicError('Anthropic 서비스에 연결하지 못했습니다. 네트워크를 확인해 주세요.');}
   if(combined.aborted){void response.body?.cancel().catch(()=>{});ensureActive(signal,timer);}
   timeout.refresh();
   if(!response.ok){
    rejected=response.status>=400&&response.status<500;
    const message=await require('./live-check.cjs').failureMessage(response);
    ensureActive(signal,timer);
    throw new PublicError(message);
   }
   if(!response.body||!/^text\/event-stream(?:\s*;|$)/i.test(response.headers.get('content-type')||'')){
    void response.body?.cancel().catch(()=>{});throw protocol();
   }
   const reader=response.body.getReader();
   const cancel=()=>{void reader.cancel().catch(()=>{});};
   combined.addEventListener('abort',cancel,{once:true});
   try{return await consume(reader,signal,timer,()=>timeout.refresh(),onDelta,model,Math.max(128000,maxTokens*24),usage);}
   catch(error){ensureActive(signal,timer);throw error instanceof ResponseError?error:protocol();}
   finally{combined.removeEventListener('abort',cancel);cancel();reader.releaseLock();}
  }finally{
   clearTimeout(timeout);
   try{settle?.(usage,rejected);}catch{throw new PublicError('사용량 정산 실패로 예산 예약을 유지합니다.');}
  }
 }
 async function chat(text,{signal,onDelta,history=[],onUsage,onContinue,onIncomplete}={}){
  ensureActive(signal);
  const messages=messagesFor(text,history),record=credential(),usages=[],group=randomUUID();
  const {outputLimit,usageSummary}=require('./live-models.cjs');
  const maxTokens=outputLimit(record.model,record.maxTokens);
  const system=text.trim().length<=80?'짧고 단순한 질문에는 핵심만 간결하게 답하세요. 자세한 설명을 요청했다면 필요한 내용을 충분히 제공하세요.':undefined;
  let answer='',waiting=false,join;
  function ready(){if(waiting){waiting=false;notify(onContinue,false);}}
  function publish(part){
   if(!part)return;
   ensureActive(signal);
   if(sensitive.test(answer.slice(-512)+part))throw new ResponseError('민감한 정보가 포함된 응답을 중단했습니다.');
   answer+=part;ready();notify(onDelta,part);
  }
  function run(input,emit){
   const usage={};usages.push(usage);
   return streamRequest(input,record,{signal,maxTokens,system,usage,group,onDelta:emit});
  }
  try{
   let reason=await run(messages,publish);
   if(reason==='max_tokens'){
    ensureActive(signal);
    const current=credential();
    if(credentialId(current)!==credentialId(record)||current.model!==record.model)throw new PublicError('API 키나 모델이 변경되어 답변을 이어 쓰지 못했습니다.');
    const original=answer;
    join=continuation(answer,publish);
    waiting=true;notify(onContinue,true);
    ensureActive(signal);
    reason=await run([...messages,{role:'assistant',content:answer},{role:'user',content:'바로 앞 답변이 출력 한도에서 끊겼습니다. 그 다음 내용만 이어서 답하세요. 이미 답한 부분을 반복하거나 머리말을 붙이지 마세요.'}],join.add);
    join.finish();
    if(answer===original)notify(onIncomplete,'새로운 이어쓰기 내용을 확인하지 못했습니다.');
    else if(reason==='max_tokens')notify(onIncomplete,'이어 쓴 답변도 출력 한도에 도달했습니다.');
   }
   ensureActive(signal);
   return answer;
  }catch(error){
   if(!signal?.aborted&&join)try{join.finish();}catch{}
   if(answer)notify(onIncomplete,signal?.aborted?'요청이 취소되어 지금까지 받은 답변만 남겼습니다.':error?.publicMessage||'답변을 끝까지 받지 못했습니다.');
   if(signal?.aborted||!answer)throw error;
   return answer;
  }finally{
   ready();
   if(usages.length)notify(onUsage,usageSummary(record.model,usages));
  }
 }
 async function probe(signal){
  ensureActive(signal);
  const messages=messagesFor('7 더하기 8은? 숫자만 답하세요.',[]);
  let answer='';
  const reason=await streamRequest(messages,credential(),{signal,maxTokens:128,usage:{},onDelta:part=>{answer+=part;}});
  ensureActive(signal);
  if(reason==='max_tokens')throw new PublicError('Anthropic 응답이 출력 한도에 도달해 중단되었습니다.');
  return answer;
 }
 return {status,info,save,remove,chat,test,list,select,probe};
}
module.exports={createLive,continuation};

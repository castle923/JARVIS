'use strict';
const MODEL='claude-haiku-5-5';
async function readBounded(response){
 const reader=response.body?.getReader();
 if(!reader)return null;
 const decoder=new TextDecoder('utf-8',{fatal:true});
 let size=0,body='';
 try{
  if(Number(response.headers.get('content-length'))>65536)throw RangeError();
  while(true){
   const {done,value}=await reader.read();
   if(done)break;
   size+=value.byteLength;
   if(size>65536)throw RangeError();
   body+=decoder.decode(value,{stream:true});
  }
  return JSON.parse(body+decoder.decode());
 }finally{void reader.cancel().catch(()=>{});reader.releaseLock();}
}
// Map provider errors to fixed UI text. Never return the remote body or the credential.
async function failureMessage(response){
 const status=response.status;
 const detail=(await readBounded(response).catch(()=>null))?.error?.message;
 if(status===401)return '인증 실패 · 키가 유효한지, 만료되거나 폐기되지 않았는지 확인해 주세요.';
 if(status===429)return '요청 한도에 도달했습니다. 잠시 후 다시 시도해 주세요.';
 if([400,402,403].includes(status)&&typeof detail==='string'){
  if(/credit balance is too low|insufficient (?:credits|funds)|out of credits/i.test(detail))return 'API 크레딧이 부족합니다. Claude Platform에서 잔액을 확인해 주세요.';
  if(/workspace/i.test(detail))return 'Workspace ID와 해당 키의 워크스페이스 접근 권한을 확인해 주세요.';
 }
 if(status===402)return '결제 오류 · Claude Platform의 결제 상태를 확인해 주세요.';
 if(status===403)return '접근 거부 · 키의 권한과 워크스페이스 설정을 확인해 주세요.';
 if(status===404&&typeof detail==='string'&&/workspace/i.test(detail))return '이 키로 해당 Workspace ID에 접근할 수 없습니다. ID를 비우고 모델 목록을 다시 조회하세요.';
 if(status===404)return '모델 또는 API 경로를 찾지 못했습니다. 목록과 권한을 확인하세요.';
 if(status===400)return '요청이 거부됐습니다. 조직 범위 키라면 Workspace ID를 확인해 주세요.';
 return 'Anthropic 서비스에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.';
}
async function checkLive(fetcher,key,workspace,signal){
 const timeout=AbortSignal.timeout(12000);
 const combined=signal?AbortSignal.any([signal,timeout]):timeout;
 try{
  combined.throwIfAborted();
  const headers={'x-api-key':key,'anthropic-version':'2026-10-21'};
  if(workspace)headers['anthropic-workspace-id']=workspace;
  const response=await fetcher('https://api.anthropic.com/v1/models/'+MODEL,{method:'GET',headers,redirect:'error',signal:combined});
  if(combined.aborted){
   void response.body?.cancel().catch(()=>{});
   combined.throwIfAborted();
  }
  if(!response.ok){
   const message=await failureMessage(response);
   combined.throwIfAborted();
   return {ok:false,message};
  }
  const body=await readBounded(response);
  combined.throwIfAborted();
  if(body?.id!==MODEL)return {ok:false,message:'Haiku 5.5 모델 정보를 확인하지 못했습니다.'};
  return {ok:true,message:'연결 성공 · 키 인증 및 Haiku 5.5 모델 조회를 확인했습니다.'};
 }catch(error){
  if(signal?.aborted)return {ok:false,message:'연결 확인이 취소되었습니다.'};
  if(timeout.aborted)return {ok:false,message:'응답 시간이 초과됐습니다. 네트워크를 확인해 주세요.'};
  if(error instanceof RangeError)return {ok:false,message:'서버 응답이 너무 큽니다.'};
  return {ok:false,message:'연결 실패 · 인터넷 연결과 Anthropic 서비스 상태를 확인해 주세요.'};
 }
}
async function listModels(fetcher,key,workspace,signal){
 const timeout=AbortSignal.timeout(20000),combined=signal?AbortSignal.any([signal,timeout]):timeout;
 const fail=message=>({ok:false,message,models:[]});
 try{
  if(typeof key!=='string'||!key.trim()||/[\r\n]/.test(key)||typeof fetcher!=='function')return fail('API 키를 확인해 주세요.');
  if(workspace&&(typeof workspace!=='string'||workspace.length>200||/[\r\n]/.test(workspace)))return fail('워크스페이스 설정을 확인해 주세요.');
  const headers={'x-api-key':key,'anthropic-version':'2023-06-01'};if(workspace)headers['anthropic-workspace-id']=workspace;
  const models=[],seen=new Set(),cursors=new Set();let cursor='';
  for(let page=0;page<10;page++){
   combined.throwIfAborted();const url=new URL('https://api.anthropic.com/v1/models');url.searchParams.set('limit','100');if(cursor)url.searchParams.set('after_id',cursor);
   const response=await fetcher(url.toString(),{method:'GET',headers,redirect:'error',signal:combined});combined.throwIfAborted();
   if(!response.ok){const message=await failureMessage(response);combined.throwIfAborted();return fail(message);}
   const body=await readBounded(response);combined.throwIfAborted();
   if(!body||!Array.isArray(body.data)||typeof body.has_more!=='boolean')return fail('모델 목록 응답을 확인하지 못했습니다.');
   for(const item of body.data){
    if(!item||typeof item.id!=='string'||!/^claude-[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/.test(item.id)||typeof item.display_name!=='string'||!item.display_name.trim()||item.display_name.length>120||/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(item.display_name))continue;
    if(!seen.has(item.id)){seen.add(item.id);models.push({id:item.id,name:item.display_name.trim(),...(Number.isSafeInteger(item.max_tokens)&&item.max_tokens>0&&item.max_tokens<=1000000?{maxTokens:item.max_tokens}:{})});}
   }
   if(!body.has_more)return {ok:true,message:'사용 가능한 모델 목록을 확인했습니다.',models};
   cursor=body.last_id;if(typeof cursor!=='string'||!/^claude-[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/.test(cursor)||cursors.has(cursor))return fail('모델 목록 페이지를 확인하지 못했습니다.');cursors.add(cursor);
  }
  return fail('모델 목록 페이지 한도를 초과했습니다.');
 }catch(error){if(signal?.aborted)return fail('모델 목록 조회가 취소되었습니다.');if(timeout.aborted)return fail('모델 목록 조회 시간이 초과됐습니다.');if(error instanceof RangeError)return fail('서버 응답이 너무 큽니다.');return fail('모델 목록 연결을 확인하지 못했습니다.');}
}
module.exports={checkLive,failureMessage,listModels};

const get=id=>document.getElementById(id);
let busy=false,epoch=0,testing=false,savedWorkspace='',savedModel='';
function controls(disabled){
 for(const id of ['liveSave','liveRemove','liveTest','liveProbe','liveKey','liveWorkspace','liveModel'])get(id).disabled=disabled;
 get('liveProbe').disabled=disabled||!get('liveModel').value;
}
function present(result){
 if(!result?.ok){get('liveStatus').textContent=result?.message||'설정을 확인하지 못했습니다.';return;}
 get('liveStatus').textContent=result.saved?'키 등록됨'+(result.last4?' · 끝 4자리 '+result.last4:''):'등록된 키 없음';
 savedWorkspace=result.workspace||'';get('liveWorkspace').value=savedWorkspace;
 savedModel=result.model||'';
 if(Array.isArray(result.models)){
  const select=get('liveModel');
  const placeholder=new Option('모델 선택','');placeholder.disabled=true;select.replaceChildren(placeholder);
  for(const model of result.models)if(typeof model.id==='string')select.add(new Option(model.name||model.id,model.id));
  select.value=result.models.some(m=>m.id===result.model)?result.model:'';
 }
}
async function run(action,id){
 if(busy)return;
 const dialog=get('liveDialog'),generation=epoch;
 const key=get('liveKey').value.trim(),workspace=get('liveWorkspace').value.trim();
 if(['test','probe','select'].includes(action)&&(key||(workspace!==savedWorkspace&&!(action==='test'&&!workspace)))){
  get('liveResult').textContent='입력한 키와 Workspace ID를 먼저 저장해 주세요.';
  if(action==='select')get('liveModel').value=savedModel;
  return;
 }
 if(action==='save'&&!key){get('liveStatus').textContent='API 키를 입력해 주세요.';get('liveKey').focus();return;}
 get('liveKey').value='';busy=true;testing=['test','models','probe'].includes(action);controls(true);
 if(action==='test'||action==='models')get('liveResult').textContent='모델 목록 확인 중…';
 if(action==='probe')get('liveResult').textContent='선택한 모델의 응답을 기다리고 있습니다…';
 const active=()=>dialog.open&&epoch===generation;
 try{
  const result=await window.jarvis.liveKey(action,action==='save'?key:action==='select'?id:undefined,workspace);
  if(!active())return;
  if(action!=='probe'&&result?.ok)present(result);
  if(action==='test'&&!result?.ok)get('liveModel').replaceChildren(new Option('목록을 다시 조회하세요',''));
  if(!result?.ok&&['info','save','remove','select'].includes(action))present(result);
  if(action==='select'&&!result?.ok)get('liveModel').value=savedModel;
  if(action==='remove'&&result?.ok){
   get('liveStatus').textContent='키를 삭제했습니다.';
   get('liveModel').replaceChildren(new Option('모델 선택',''));
  }
  if(action==='save'||action==='remove'||action==='select')get('liveResult').textContent=result?.ok?(action==='select'?result.modelName+' 선택을 저장했습니다.':action==='save'?'저장 완료 · 모델 목록을 조회하세요.':'연결 검사 결과 없음'):'연결 검사 결과 없음';
  if(['test','models','probe'].includes(action))get('liveResult').textContent=result?.message||(result?.ok?'확인했습니다.':'요청에 실패했습니다.');
  if(action==='models'&&result?.ok&&!result.models?.length)get('liveResult').textContent='저장된 모델 · '+result.modelName+' / 모델 목록 조회를 눌러 주세요.';
  if(['test','models'].includes(action)&&result?.ok&&result.model&&result.models?.length&&!get('liveModel').value)get('liveResult').textContent='모델 '+result.models.length+'개 조회됨 · 사용하실 모델을 선택하세요.';
 }catch{if(active()){get('liveResult').textContent='요청을 완료하지 못했습니다.';if(action==='select')get('liveModel').value=savedModel;}}
 finally{
  busy=false;testing=false;controls(false);
  if(dialog.open&&epoch!==generation)void run('info');
  else if(active()&&action==='info'&&get('liveStatus').textContent.startsWith('키 등록됨'))void run('models');
 }
}
export function openLiveSettings(){
 const dialog=get('liveDialog');
 if(dialog.open)return;
 epoch++;get('liveKey').value='';get('liveWorkspace').value='';
 get('liveModel').replaceChildren(new Option('모델 선택',''));
 get('liveStatus').textContent='등록 상태 확인 중';get('liveResult').textContent='연결 검사 결과 없음';
 dialog.showModal();get('liveClose').focus();
 if(!busy)void run('info');
}
export function setupLiveSettings(){
 const dialog=get('liveDialog'),key=get('liveKey');
 get('liveSettings').onclick=openLiveSettings;
 get('liveSave').onclick=()=>void run('save');
 get('liveRemove').onclick=()=>void run('remove');
 get('liveTest').onclick=()=>void run('test');
 get('liveProbe').onclick=()=>void run('probe');
 get('liveModel').onchange=e=>{if(e.target.value)void run('select',e.target.value);};
 const clear=()=>{key.value='';get('liveWorkspace').value='';};
 get('liveClose').onclick=()=>{clear();dialog.close();};
 dialog.addEventListener('cancel',clear);
 dialog.addEventListener('close',()=>{
  epoch++;clear();
  if(testing)void window.jarvis.liveKey('cancel').catch(()=>{});
 });
 dialog.addEventListener('keydown',e=>{
  e.stopPropagation();
  if(e.key==='Enter'&&e.target===key){e.preventDefault();void run('save');}
 });
}

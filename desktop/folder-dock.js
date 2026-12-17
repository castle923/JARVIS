import {logStep} from './boot.js';
const $=id=>document.getElementById(id);
const dock=$('folderDock'), list=$('folders');
const names={list:'목록',pick:'추가',drop:'추가',remove:'바로가기 제거',open:'열기'};
function render(items){
  $('folderCount').textContent=items.length+' / 12';
  $('dropHint').hidden=!!items.length;
  list.hidden=!items.length;
  list.replaceChildren(...items.map(({id,path,name})=>{
    const tile=document.createElement('div'),open=document.createElement('button'),remove=document.createElement('button'),label=document.createElement('span');
    open.innerHTML='<svg viewBox="0 0 36 30" aria-hidden="true"><path d="M2 24V5h11l4 4h16v6M2 25l4-12h29l-4 12Z"/></svg>';
    label.textContent=name;open.append(label);open.title=path;
    open.setAttribute('aria-label',name+' 열기 · '+path);
    open.onclick=()=>run('open',id);
    remove.textContent='×';remove.title=name+' 바로가기만 제거';remove.setAttribute('aria-label',remove.title);
    remove.onclick=()=>run('remove',id);
    tile.append(open,remove);return tile;
  }));
}
async function run(action,value){
  const before=list.childElementCount;
  try{
    const {items,error}=await window.jarvis.folders(action,value);
    if(error)throw Error(error);
    if(action!=='open')render(items);
    $('folderStatus').textContent='';
    if(action==='list'||action==='pick'&&before===items.length)return;
    logStep('done','폴더',names[action]+' 완료');
    if(items.length>before)list.scrollLeft=list.scrollWidth;
    if(action==='remove')$('addFolder').focus();
  }catch(e){
    const reason=/^[가-힣]/.test(e.message)?e.message:'폴더 위치와 접근 권한을 확인하세요.';
    $('folderStatus').textContent=reason;
    logStep('error','폴더 '+names[action],reason);
  }
}
$('addFolder').onclick=$('dropHint').onclick=()=>run('pick');
window.addEventListener('dragover',e=>e.preventDefault());
window.addEventListener('drop',e=>e.preventDefault());
dock.ondragover=e=>{e.preventDefault();dock.classList.add('over');};
dock.ondragleave=e=>{if(!dock.contains(e.relatedTarget))dock.classList.remove('over');};
dock.ondrop=async e=>{
  e.preventDefault();dock.classList.remove('over');
  const files=Array.from(e.dataTransfer.files);
  for(const file of files.slice(0,12))await run('drop',file);
  if(files.length>12)$('folderStatus').textContent='한 번에 12개까지 추가할 수 있습니다.';
};
void run('list');

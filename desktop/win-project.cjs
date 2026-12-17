'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {launch} = require('./win-system.cjs');
const ORIGIN='https://project.jarvis.invalid';
const types={'.html':'text/html; charset=utf-8','.htm':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.gif':'image/gif','.webp':'image/webp','.svg':'image/svg+xml','.ico':'image/x-icon','.woff':'font/woff','.woff2':'font/woff2','.ttf':'font/ttf','.wasm':'application/wasm'};
const forbidden=/(^\.|credential|password|passwd|secret|token|api[-_ ]?key|비밀번호|인증|비밀|복구|백업코드)/i;
const CSP="default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'none'; media-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; worker-src 'none'";
const safeSegment=s=>Boolean(s)&&s!=='.'&&s!=='..'&&!forbidden.test(s)&&!/[<>:"/\\|?*\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(s)&&!/[. ]$/.test(s)&&!/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(s);
function abort(signal){if(signal?.aborted)throw Error('취소했습니다.');}
async function safeDir(dir){
  if(typeof dir!=='string'||!path.win32.isAbsolute(dir)||dir.startsWith('\\\\'))throw Error('로컬 폴더만 선택할 수 있습니다.');
  const full=path.resolve(dir),root=path.parse(full).root;let current=root;
  for(const part of full.slice(root.length).split(path.sep).filter(Boolean)){
    current=path.join(current,part);const s=await fs.lstat(current);
    if(!s.isDirectory()||s.isSymbolicLink())throw Error('연결된 폴더는 열 수 없습니다.');
  }
  return full;
}
async function fileAt(root,relative){
  const parts=relative.split('/');if(!parts.length||parts.some(p=>!safeSegment(p)))throw Error('허용되지 않는 경로');
  let target=root;
  for(let i=0;i<parts.length;i++){
    target=path.join(target,parts[i]);const s=await fs.lstat(target);
    if(s.isSymbolicLink()||(i<parts.length-1?!s.isDirectory():!s.isFile()))throw Error('허용되지 않는 파일');
  }
  return target;
}
async function editor(text,ctx,open=launch){
  if(!/^(?:VS ?Code|비주얼 스튜디오 코드)(?:로|에서) (?:(?:이|선택한) )?(?:폴더|프로젝트)(?:를)? 열어\s?줘[.!]?$/i.test(text))return null;
  try{
    abort(ctx.signal);
    const selected=await ctx.dialog.showOpenDialog(ctx.win,{title:'VS Code로 열 폴더 선택',properties:['openDirectory']});
    abort(ctx.signal);if(selected.canceled||selected.filePaths.length!==1)return '폴더 선택을 취소했습니다.';
    const folder=await safeDir(selected.filePaths[0]);abort(ctx.signal);
    return await open('VS Code',ctx.signal,[folder])?`VS Code에 이 폴더를 여는 요청을 보냈습니다.\n${folder}`:'VS Code의 지정된 설치 경로를 찾을 수 없습니다.';
  }catch(error){return ctx.signal?.aborted?'요청이 취소되었습니다.':`폴더를 열지 못했습니다: ${error.message}`;}
}
async function handle(text,ctx){
  if(!/^(?:이|선택한) 프로젝트(?:를)? 실행해\s?줘[.!]?$/.test(text))return null;
  let projectWindow=null, isolated=null, onQuit=null, cleanup=null;
  try{
    abort(ctx.signal);
    const selected=await ctx.dialog.showOpenDialog(ctx.win,{title:'실행할 신뢰할 수 있는 정적 웹 프로젝트 폴더 선택',properties:['openDirectory']});
    abort(ctx.signal);if(selected.canceled||selected.filePaths.length!==1)return '폴더 선택을 취소했습니다.';
    const chosen=await safeDir(selected.filePaths[0]);
    let root,entry;
    for(const candidate of ['index.html','dist/index.html','build/index.html']){
      try{await fileAt(chosen,candidate);const parts=candidate.split('/');root=parts.length===1?chosen:path.join(chosen,parts[0]);entry='index.html';break;}catch{}
    }
    if(!root)return 'index.html, dist/index.html 또는 build/index.html이 없습니다. 정적 빌드 결과물이 필요합니다.';
    const detail=`선택한 폴더: ${chosen}\n표시할 파일: ${path.join(root,entry)}\n신뢰할 수 있는 프로젝트만 여세요. 화면에 표시되는 코드는 이 창에서 실행됩니다. 외부 네트워크, 다른 로컬 폴더, 서버 실행, 다운로드, 팝업 및 공유 쿠키는 차단합니다. 프로젝트 내용을 외부로 전송하지 않습니다.`;
    abort(ctx.signal);if(!await ctx.approve('정적 프로젝트 실행 승인',detail))return '실행을 취소했습니다.';
    abort(ctx.signal);await safeDir(root);await fileAt(root,entry);
    isolated=ctx.session.fromPartition(`jarvis-project-${randomUUID()}`,{cache:false});
    const ownSession=isolated;
    ownSession.setPermissionRequestHandler((_webContents,_permission,callback)=>callback(false));
    ownSession.setPermissionCheckHandler(()=>false);
    ownSession.webRequest.onBeforeRequest((details,callback)=>{
      try{const u=new URL(details.url);callback({cancel:u.origin!==ORIGIN});}catch{callback({cancel:true});}
    });
    ownSession.on('will-download',event=>event.preventDefault());
    ownSession.protocol.handle('https',async request=>{
      try{
        if(request.method!=='GET')return new Response('Forbidden',{status:403});
        const u=new URL(request.url);if(u.origin!==ORIGIN||u.username||u.password)return new Response('Forbidden',{status:403});
        const relative=decodeURIComponent(u.pathname.slice(1));const ext=path.extname(relative).toLowerCase();if(!types[ext])return new Response('Forbidden',{status:403});
        await safeDir(root);const filename=await fileAt(root,relative);const stat=await fs.stat(filename);if(stat.size>20*1024*1024)return new Response('File too large',{status:413});const data=await fs.readFile(filename);
        return new Response(data,{headers:{'Content-Type':types[ext],'Content-Security-Policy':CSP,'X-Content-Type-Options':'nosniff','Cache-Control':'no-store'}});
      }catch{return new Response('Not found',{status:404});}
    });
    cleanup=()=>{
      if(!isolated)return;isolated=null;
      try{ownSession.protocol.unhandle('https');}catch{}
      try{ownSession.webRequest.onBeforeRequest(null);}catch{}
      void ownSession.clearStorageData().catch(()=>{});
      if(onQuit)ctx.app.removeListener('before-quit',onQuit);
    };
    projectWindow=new ctx.BrowserWindow({parent:ctx.win,show:false,width:1100,height:750,title:'로컬 프로젝트 미리보기',webPreferences:{session:ownSession,sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true,webviewTag:false}});
    onQuit=()=>{if(projectWindow&&!projectWindow.isDestroyed())projectWindow.destroy();};ctx.app.once('before-quit',onQuit);
    projectWindow.webContents.setWindowOpenHandler(()=>({action:'deny'}));
    for(const event of ['will-navigate','will-redirect'])projectWindow.webContents.on(event,e=>e.preventDefault());
    projectWindow.once('closed',cleanup);
    abort(ctx.signal);await projectWindow.loadURL(`${ORIGIN}/${entry}`);abort(ctx.signal);projectWindow.show();
    return `선택한 정적 프로젝트를 격리 창에서 열었습니다: ${path.join(root,entry)}`;
  }catch(e){
    if(projectWindow&&!projectWindow.isDestroyed())projectWindow.destroy();
    if(cleanup)cleanup();
    return `프로젝트를 열지 못했습니다: ${e.message}`;
  }
}
module.exports={handle,editor};

'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const execute = promisify(execFile);
const limit = 100*1024*1024;
const types = { '.mp3':'audio/mpeg','.wav':'audio/wav','.ogg':'audio/ogg','.m4a':'audio/mp4','.mp4':'video/mp4','.webm':'video/webm' };
async function localFile(file) {
  if (!/^[a-z]:[\\/]/i.test(file)) return false;
  const drive=file.slice(0,2);
  const {stdout}=await execute(path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),['-NoProfile','-NonInteractive','-Command',
    '[Console]::Write(([System.IO.DriveInfo]::new($env:JARVIS_MEDIA_DRIVE)).DriveType.ToString())'],
    {windowsHide:true,timeout:5000,env:{...process.env,JARVIS_MEDIA_DRIVE:drive}});
  if (stdout.trim()!=='Fixed') return false;
  const real=await fs.realpath(file);
  return path.win32.normalize(real).toLowerCase()===path.win32.normalize(file).toLowerCase() && !(await fs.lstat(file)).isSymbolicLink();
}
async function boundedRead(file) {
  const fd=await fs.open(file,'r');
  try {
    const chunks=[]; let total=0;
    while(total<=limit) {
      const buf=Buffer.allocUnsafe(Math.min(1024*1024,limit+1-total));
      const {bytesRead}=await fd.read(buf);
      if (!bytesRead) break;
      chunks.push(buf.subarray(0,bytesRead)); total+=bytesRead;
    }
    if(total>limit) throw Error('size');
    return Buffer.concat(chunks,total);
  } finally { await fd.close(); }
}
function createMedia({BrowserWindow,readFile=boundedRead,stat=fs.stat,isLocal=localFile}={}) {
  let active = null, busy = false;
  function shutdown() {
    const old = active; active = null;
    if (old && !old.win.isDestroyed()) old.win.close();
  }
  async function handle(text,ctx={}) {
    if (typeof text !== 'string' || /[\r\n]/.test(text)) return null;
    const m = /^(음악|영상)(?:\s*파일)?\s*(재생|일시\s*정지|정지|재개|종료)해(?:줘|주세요)$/.exec(text.trim());
    if (!m) return null;
    if (busy) return '재생 요청을 처리 중입니다.';
    const kind=m[1], action=m[2].replace(/\s/g,'');
    if (action !== '재생') {
      if (!active || active.kind !== kind || active.win.isDestroyed()) return 'Jarvis에서 재생 중인 파일이 없습니다.';
      if (action === '종료' || action === '정지') { shutdown(); return '재생을 종료했습니다.'; }
      try {
        await active.win.webContents.executeJavaScript(action === '재개' ? 'document.querySelector("video").play().then(()=>true)' : 'document.querySelector("video").pause(); true');
        return action === '재개' ? '재생을 재개했습니다.' : '일시 정지했습니다.';
      } catch { return '재생 상태를 변경하지 못했습니다.'; }
    }
    if (!BrowserWindow || !ctx.dialog || !ctx.approve) return '로컬 재생 기능을 사용할 수 없습니다.';
    busy = true;
    try {
      if (ctx.signal?.aborted || !await ctx.approve(kind+' 파일 선택','로컬 파일 선택 창을 엽니다.')) return '취소했습니다.';
      ctx.signal?.throwIfAborted();
      const selection=await ctx.dialog.showOpenDialog(ctx.win,{properties:['openFile'],filters:[{name:kind,extensions:kind==='음악'?['mp3','wav','ogg','m4a']:['mp4','webm']}]});
      if (selection.canceled || selection.filePaths.length!==1) return '취소했습니다.';
      const file=selection.filePaths[0], ext=path.extname(file).toLowerCase();
      if (!(kind==='음악'?['.mp3','.wav','.ogg','.m4a']:['.mp4','.webm']).includes(ext)) return '지원하지 않는 파일입니다.';
      if (!await isLocal(file)) return '로컬 드라이브의 일반 파일만 지원합니다.';
      const info=await stat(file);
      if (!info.isFile() || info.size>100*1024*1024) return '파일 크기 또는 형식을 지원하지 않습니다.';
      if (!await ctx.approve(kind+' 재생',file+'\nJarvis 전용 창에서 재생합니다.')) return '취소했습니다.';
      ctx.signal?.throwIfAborted();
      const now=await stat(file);
      if(!await isLocal(file)||!now.isFile()||now.dev!==info.dev||now.ino!==info.ino||now.size!==info.size||now.mtimeMs!==info.mtimeMs)return '승인 후 파일이 변경됐습니다.';
      ctx.signal?.throwIfAborted();
      const bytes=await readFile(file);
      if (bytes.length>100*1024*1024) return '파일 크기를 지원하지 않습니다.';
      if (!await isLocal(file)) return '로컬 드라이브의 일반 파일만 지원합니다.';
      ctx.signal?.throwIfAborted();
      const win=new BrowserWindow({autoHideMenuBar:true,width:760,height:480,title:'Jarvis 플레이어',webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
      try {
        const stop=()=>{if(!win.isDestroyed())win.close();};
        ctx.signal?.addEventListener('abort',stop,{once:true});
        win.on('closed',()=>ctx.signal?.removeEventListener('abort',stop));
        ctx.signal?.throwIfAborted();
        win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
        win.webContents.on('will-navigate',e=>e.preventDefault());
        const html='<meta charset="utf-8"><body style="background:#101722;color:white;display:grid;place-items:center;height:90vh"><video controls style="max-width:100%;max-height:90vh"></video>';
        await win.loadURL('data:text/html;base64,'+Buffer.from(html).toString('base64'));
        ctx.signal?.throwIfAborted();
        const encoded=bytes.toString('base64');
        await win.webContents.executeJavaScript(`(async()=>{const v=document.querySelector('video');const b=atob('${encoded}');const a=Uint8Array.from(b,c=>c.charCodeAt(0));v.src=URL.createObjectURL(new Blob([a],{type:${JSON.stringify(types[ext])}}));await v.play();const start=v.currentTime;await new Promise(r=>setTimeout(r,150));if(v.paused || v.currentTime<=start)throw Error('playback');return true})()`,true);
        ctx.signal?.throwIfAborted();
        shutdown(); active={win,kind};
        win.on('closed',()=>{if(active?.win===win) active=null;});
        return 'Jarvis 전용 창에서 재생을 시작했습니다.';
      } catch (error) { if (!win.isDestroyed()) win.close(); throw error; }
    } catch { return '로컬 파일을 재생하지 못했습니다.'; }
    finally { busy=false; }
  }
  return {handle,shutdown};
}
let instance;
function get() { return instance ||= createMedia({BrowserWindow:require('electron').BrowserWindow}); }
module.exports={createMedia,handle:(text,ctx)=>get().handle(text,ctx),shutdown:()=>instance?.shutdown()};

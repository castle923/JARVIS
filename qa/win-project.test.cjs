'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {EventEmitter}=require('node:events');
const {handle}=require('../desktop/win-project.cjs');

test('synthetic project approval, isolation, paths and cleanup',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-project-test-'));
  const app=new EventEmitter(), dialogs=[];let lastSession,lastWin,approved=true;
  class Window extends EventEmitter{
    constructor(options){super();this.options=options;this.webContents=new EventEmitter();this.webContents.setWindowOpenHandler=fn=>this.openHandler=fn;lastWin=this;}
    async loadURL(url){this.url=url;const r=await lastSession.handler({url,method:'GET'});assert.equal(r.status,200);}
    show(){this.shown=true;} isDestroyed(){return !!this.destroyed;} destroy(){this.destroyed=true;this.emit('closed');}
  }
  const sessions={fromPartition(name){
    const s=new EventEmitter();s.name=name;s.protocol={handle(_scheme,fn){s.handler=fn},unhandle(){s.unhandled=true}};
    s.webRequest={onBeforeRequest(fn){s.request=fn}};s.setPermissionRequestHandler=fn=>s.permission=fn;s.setPermissionCheckHandler=fn=>s.permissionCheck=fn;
    s.clearStorageData=async()=>{s.cleared=true};return lastSession=s;
  }};
  const ctx={win:{},app,BrowserWindow:Window,session:sessions,dialog:{showOpenDialog:async()=>({canceled:false,filePaths:[dir]})},approve:async(title,detail)=>{dialogs.push([title,detail]);return approved;}};
  try{
    await fs.writeFile(path.join(dir,'index.html'),'<h1>Synthetic</h1>');
    await fs.writeFile(path.join(dir,'.env'),'secret');
    await fs.mkdir(path.join(dir,'assets'));
    await fs.writeFile(path.join(dir,'assets','app.js'),'console.log(1)');
    assert.equal(await handle('이 프로젝트 실행해줘 그리고 삭제해줘',ctx),null);
    approved=false;assert.match(await handle('이 프로젝트 실행해줘',ctx),/취소/);assert.equal(lastSession,undefined);
    approved=true;assert.match(await handle('이 프로젝트 실행해줘',ctx),/격리 창/);assert.ok(dialogs.at(-1)[1].includes(dir));
    assert.equal(lastWin.options.webPreferences.nodeIntegration,false);assert.equal(lastWin.options.webPreferences.sandbox,true);assert.equal(lastWin.shown,true);
    assert.deepEqual(lastWin.openHandler(),{action:'deny'});assert.equal(lastSession.permissionCheck(),false);
    let denied;lastSession.request({url:'https://example.com/'},r=>denied=r.cancel);assert.equal(denied,true);
    lastSession.request({url:'https://project.jarvis.invalid/assets/app.js'},r=>denied=r.cancel);assert.equal(denied,false);
    const req=async url=>lastSession.handler({url,method:'GET'});
    const ok=await req('https://project.jarvis.invalid/assets/app.js');assert.equal(ok.status,200);assert.match(ok.headers.get('Content-Security-Policy'),/connect-src 'none'/);
    assert.notEqual((await req('https://project.jarvis.invalid/.env')).status,200);
    assert.notEqual((await req('https://project.jarvis.invalid/%2e%2e%2foutside.txt')).status,200);
    assert.notEqual((await req('https://example.com/index.html')).status,200);
    assert.notEqual((await lastSession.handler({url:lastWin.url,method:'POST'})).status,200);
    const junction=path.join(dir,'assets','outside');await fs.symlink(os.tmpdir(),junction,'junction');
    assert.notEqual((await req('https://project.jarvis.invalid/assets/outside/index.html')).status,200);
    const held=lastSession;app.emit('before-quit');assert.equal(lastWin.destroyed,true);assert.equal(held.unhandled,true);assert.equal(held.cleared,true);
    await fs.unlink(path.join(dir,'index.html'));assert.match(await handle('이 프로젝트 실행해줘',ctx),/정적 빌드/);
  }finally{await fs.rm(dir,{recursive:true,force:true});}
});

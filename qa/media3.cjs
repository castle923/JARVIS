'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createMedia}=require('../desktop/media.cjs');
test('isolated media control with synthetic window and bytes',async()=>{
  const windows=[];
  class Window {
    constructor(){this.closed=false;this.calls=[];windows.push(this);this.webContents={setWindowOpenHandler(){},on(){},executeJavaScript:async s=>this.calls.push(s)};}
    isDestroyed(){return this.closed;}
    close(){this.closed=true;this.onclose?.();}
    on(event,fn){if(event==='closed')this.onclose=fn;}
    async loadURL(url){assert(url.startsWith('data:text/html;base64,'));}
  }
  const media=createMedia({BrowserWindow:Window,isLocal:async()=>true,stat:async()=>({isFile:()=>true,size:4}),readFile:async()=>Buffer.from('test')});
  const ctx={approve:async()=>true,dialog:{showOpenDialog:async()=>({canceled:false,filePaths:['C:\\synthetic.wav']})}};
  assert.equal(await media.handle('일반 대화',ctx),null);
  assert.match(await media.handle('음악 파일 재생해줘',ctx),/시작/);
  assert.match(await media.handle('음악 일시 정지해줘',ctx),/정지/);
  assert.match(await media.handle('음악 재개해줘',ctx),/재개/);
  assert.equal(windows[0].calls.length,3);
  assert.match(await media.handle('영상 종료해줘',ctx),/없습니다/);
  assert.match(await media.handle('음악 종료해줘',ctx),/종료/);
  assert(windows[0].closed);
  assert.match(await media.handle('음악 재개해줘',ctx),/없습니다/);
  assert.match(await media.handle('음악 재생해줘',{...ctx,approve:async()=>false}),/취소/);
  media.shutdown();
});

test('headless Edge decodes and controls synthetic silent WAV',async()=>{
  const {chromium}=require('playwright-core');
  const browser=await chromium.launch({channel:'msedge',headless:true,args:['--autoplay-policy=no-user-gesture-required']});
  const context=await browser.newContext({offline:true});
  await context.route('**/*',route=>route.abort());
  const page=await context.newPage();
  const wav=Buffer.alloc(44+16000);
  wav.write('RIFF'); wav.writeUInt32LE(wav.length-8,4); wav.write('WAVEfmt ',8);
  wav.writeUInt32LE(16,16); wav.writeUInt16LE(1,20); wav.writeUInt16LE(1,22);
  wav.writeUInt32LE(8000,24); wav.writeUInt32LE(16000,28);
  wav.writeUInt16LE(2,32); wav.writeUInt16LE(16,34); wav.write('data',36); wav.writeUInt32LE(16000,40);
  class Window {
    constructor(){this.closed=false;this.webContents={setWindowOpenHandler(){},on(){},executeJavaScript:async s=>{try{return await page.evaluate(s);}catch(e){console.error(e.message);throw e;}}};}
    isDestroyed(){return this.closed;}
    close(){this.closed=true;}
    on(){}
    async loadURL(url){await page.goto(url);}
  }
  const media=createMedia({BrowserWindow:Window,isLocal:async()=>true,stat:async()=>({isFile:()=>true,size:wav.length}),readFile:async()=>wav});
  const ctx={approve:async()=>true,dialog:{showOpenDialog:async()=>({canceled:false,filePaths:['C:\\synthetic.wav']})}};
  try {
    assert.match(await media.handle('음악 재생해줘',ctx),/시작/);
    assert.equal(await page.evaluate(()=>document.querySelector('video').paused),false);
    assert.match(await media.handle('음악 일시 정지해줘',ctx),/정지/);
    assert.equal(await page.evaluate(()=>document.querySelector('video').paused),true);
    assert.match(await media.handle('음악 재개해줘',ctx),/재개/);
    assert.equal(await page.evaluate(()=>document.querySelector('video').paused),false);
    const video = require('node:child_process').execFileSync('ffmpeg',[
      '-v','error','-f','lavfi','-i','color=c=black:s=64x64:r=10:d=2',
      '-c:v','libvpx','-f','webm','pipe:1'
    ],{timeout:10000});
    const videoMedia=createMedia({BrowserWindow:Window,isLocal:async()=>true,stat:async()=>({isFile:()=>true,size:video.length}),readFile:async()=>video});
    assert.equal(video.subarray(0,4).toString('hex'),'1a45dfa3', 'WebM header');
    assert(video.length>100, 'WebM must contain frames');
    const videoCtx={...ctx,dialog:{showOpenDialog:async()=>({canceled:false,filePaths:['C:\\synthetic.webm']})}};
    media.shutdown();
    try {
      assert.match(await videoMedia.handle('영상 재생해줘',videoCtx),/시작/);
      assert.match(await videoMedia.handle('영상 일시 정지해줘',videoCtx),/정지/);
      assert.equal(await page.evaluate(()=>document.querySelector('video').paused),true);
      assert.match(await videoMedia.handle('영상 재개해줘',videoCtx),/재개/);
      assert.equal(await page.evaluate(()=>document.querySelector('video').paused),false);
    } finally { videoMedia.shutdown(); }
  } finally {media.shutdown();await context.close();await browser.close();}
});

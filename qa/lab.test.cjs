const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {handle}=require('../desktop/lab.cjs');
test('offline exchange, cancellation, private key separation and invalid response',async t=>{
  const root=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'jarvis-lab-'));
  t.after(()=>{if(fs.realpathSync(root)===root)fs.rmSync(root,{recursive:true});});
  const file=path.join(root,'result.json');
  const ctx={app:{getPath:()=>root},signal:new AbortController().signal,paths:{downloads:root},approve:async()=>false,dialog:{showOpenDialog:async()=>({filePaths:[file]})}};
  const create='혼합 훈련 생성해줘',grade='울트론 결과 채점해줘';
  assert.equal(await handle('혼합 훈련 생성해줘 그리고 전송해줘',ctx),null);
  assert.match(await handle(create,ctx),/취소/);
  assert.match(await handle(grade,ctx),/취소/);
  assert.deepEqual(fs.readdirSync(root),[]);
  ctx.approve=async()=>true;
  assert.match(await handle(create,ctx),/40건/);
  const folder=path.join(root,fs.readdirSync(root).find(x=>x.startsWith('Ultron-')));
  assert.deepEqual(fs.readdirSync(folder).sort(),['Ultron.html','events.json']);
  const packet=JSON.parse(fs.readFileSync(path.join(folder,'events.json')));
  const key=JSON.parse(fs.readFileSync(path.join(root,'lab-keys',packet.runId+'.json')));
  const result={format:'ultron-lab-v1',runId:packet.runId,flagged:key.expected};
  fs.writeFileSync(file,JSON.stringify(result));
  assert.match(await handle(grade,ctx),/탐지율 100.0% · 정밀도 100.0%/);
  for(const v of [{...result,runId:'../fake'},{...result,runId:'0'.repeat(32)},{...result,flagged:['E999']},null,'a'.repeat(70000)]){
    fs.writeFileSync(file,JSON.stringify(v));
    assert.match(await handle(grade,ctx),/채점하지 못/);
  }
});

test('attacker mode is the local training guide command',async()=>{
  const {handle:route}=require('../desktop/windows.cjs');
  const ctx={signal:new AbortController().signal};
  for(const text of ['어태커 모드','자비스, 어태커모드!','Attacker 모드']){
    assert.match(await route(text,ctx),/어태커 모드.+Ultron[\s\S]+혼합 훈련 생성해줘/);
  }
  for(const text of ['레드팀 모드','red team 모드','어태커 모드가 뭐야?']){
    assert.equal(await route(text,ctx),null);
  }
});
test('visual mode accepts only explicit mode commands',()=>{
  const {visualMode}=require('../desktop/lab.cjs');
  assert.equal(visualMode('어태커 모드'),'attacker');
  assert.equal(visualMode('일반 모드'),'normal');
  assert.equal(visualMode('어태커 모드 해제'),'normal');
  assert.equal(visualMode('어태커 모드 그리고 실행해줘'),null);
});

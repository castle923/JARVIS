'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {generate,score}=require('./lab-engine.cjs');

async function local(file,dir=false){
  if(!/^[a-z]:\\[^:]+$/i.test(file)||path.relative(file,await fs.realpath(file)))throw Error();
  const stat=await fs.lstat(file);
  if(dir?!stat.isDirectory():!stat.isFile()||stat.size>65536)throw Error();
}
async function read(file){
  await local(file);
  const h=await fs.open(file,'r');
  try{
    const {buffer,bytesRead}=await h.read(Buffer.alloc(65537),0,65537,0);
    if(bytesRead>65536)throw Error();
    return JSON.parse(buffer.toString('utf8',0,bytesRead));
  }finally{await h.close();}
}
async function create(kind,keys,ctx){
  const {packet,key}=generate(kind);
  const base=ctx.paths.downloads,folder=path.join(base,'Ultron-'+packet.runId.slice(0,12));
  if(!await ctx.approve('어태커 모드 · 훈련 만들기',folder+'\n합성 기록 40건과 Ultron.html을 저장합니다. 정답은 자비스에만 보관하며 자동 전송하지 않습니다.'))return '훈련 생성을 취소했습니다.';
  ctx.signal.throwIfAborted();
  await local(base,true);
  await local(path.dirname(keys),true);
  await fs.mkdir(keys,{recursive:true});
  await local(keys,true);
  const html=await fs.readFile(path.join(__dirname,'Ultron.html'));
  await fs.mkdir(folder);
  const made=[];
  try{
    await local(folder,true);
    for(const [name,data] of [[path.join(keys,key.runId+'.json'),JSON.stringify(key)],[path.join(folder,'events.json'),JSON.stringify(packet)],[path.join(folder,'Ultron.html'),html]]){
      ctx.signal.throwIfAborted();
      const h=await fs.open(name,'wx');
      made.push(name);
      try{await h.writeFile(data);}finally{await h.close();}
    }
  }catch(e){
    for(const f of made)await fs.unlink(f).catch(()=>{});
    await fs.rmdir(folder).catch(()=>{});
    throw e;
  }
  return '합성 기록 40건을 만들었습니다.\n'+folder+'\n이 폴더만 두 번째 PC로 복사하세요. Ultron.html을 열고 events.json을 선택한 뒤 의심 기록을 표시하고 결과를 내보내세요. 결과 JSON을 이 PC로 가져와 “울트론 결과 채점해줘”라고 입력하세요.';
}
async function grade(keys,ctx){
  const {canceled,filePaths}=await ctx.dialog.showOpenDialog(ctx.win,{title:'Ultron 결과 JSON 선택',properties:['openFile'],filters:[{name:'Ultron',extensions:['json']}]});
  if(canceled||ctx.signal.aborted)return '채점을 취소했습니다.';
  const [file]=filePaths;
  if(filePaths.length!==1||!/^[a-z]:\\[^:]+\.json$/i.test(file))throw Error();
  if(!await ctx.approve('Ultron 결과 채점',file+'\n선택한 결과와 이 PC의 해당 회차 정답을 대조합니다.'))return '채점을 취소했습니다.';
  ctx.signal.throwIfAborted();
  const result=await read(file);
  if(typeof result.runId!=='string'||!/^[a-f0-9]{32}$/.test(result.runId))throw Error();
  await local(keys,true);
  const key=await read(path.join(keys,result.runId+'.json'));
  const {tp,fp,fn,tn,missed,falseAlarms}=score(key,result);
  const pct=n=>n?(100*tp/n).toFixed(1)+'%':'해당 없음';
  return 'Ultron · Blue Team / '+result.runId.slice(0,12)+'\n탐지율 '+pct(tp+fn)+' · 정밀도 '+pct(tp+fp)+'\n정탐 '+tp+' · 오탐 '+fp+' · 미탐 '+fn+' · 정상 판정 '+tn+'\n놓친 기록 '+(missed.join(', ')||'없음')+'\n잘못 표시한 기록 '+(falseAlarms.join(', ')||'없음')+'\n합성 훈련에 한정된 결과입니다.';
}
function visualMode(text){
  if(/^(?:어태커|attacker)\s*모드[.!]?$/i.test(text))return 'attacker';
  if(/^(?:일반\s*모드|어태커\s*모드\s*해제|attacker\s*mode\s*off)[.!]?$/i.test(text))return 'normal';
  return null;
}
async function handle(text,ctx){
  if(visualMode(text)==='normal')return '일반 모드로 돌아갑니다.';
  if(/^(?:어태커|attacker)\s*모드[.!]?$/i.test(text))return 'Jarvis · 어태커 모드 / Ultron · Blue Team\n로그인 훈련 생성해줘 · 파일 훈련 생성해줘 · 혼합 훈련 생성해줘\n훈련 폴더만 두 번째 PC에 복사하고 결과를 가져온 뒤 “울트론 결과 채점해줘”라고 입력하세요. 실제 PC에 접속하지 않습니다.';
  const m=/^(?:(?:레드\s*팀|red team)\s*)?(로그인|파일|혼합)\s*(?:훈련|시나리오)(?:를)?\s*(?:생성해|만들어)\s*(?:줘|주세요)[.!]?$/i.exec(text);
  if(!m&&!/^(?:울트론|ultron)\s*(?:훈련\s*)?결과(?:를)?\s*채점해\s*(?:줘|주세요)[.!]?$/i.test(text))return null;
  try{
    const keys=path.join(ctx.app.getPath('userData'),'lab-keys');
    return m?await create({로그인:'login',파일:'files',혼합:'mixed'}[m[1]],keys,ctx):await grade(keys,ctx);
  }catch(e){
    if(ctx.signal.aborted)throw e;
    return m?'훈련을 저장하지 못했습니다. 로컬 다운로드 폴더와 저장 권한을 확인하세요.':'채점하지 못했습니다. 이 PC에서 만든 회차의 Ultron 결과 JSON과 정답 파일을 확인하세요.';
  }
}
module.exports={handle,visualMode};

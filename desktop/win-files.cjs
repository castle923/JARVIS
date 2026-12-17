'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const {spawn} = require('node:child_process');

const categories = new Map(Object.entries({
  '.txt':'문서', '.md':'문서', '.pdf':'문서', '.docx':'문서', '.xlsx':'문서', '.pptx':'문서',
  '.jpg':'이미지', '.jpeg':'이미지', '.png':'이미지', '.gif':'이미지', '.webp':'이미지',
  '.mp3':'오디오', '.wav':'오디오', '.mp4':'영상', '.mov':'영상'
}));
const roots = {'바탕화면':'desktop','문서':'documents','다운로드':'downloads'};
const secret = /(^\.|credential|password|passwd|secret|token|api[-_ ]?key|비밀번호|인증|비밀|복구|백업코드|^desktop\.ini$)/i;
const safeName = name => typeof name === 'string' && name.length <= 180 && !secret.test(name) && !/[<>:"/\\|?*\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(name) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name) && !/[. ]$/.test(name);
const cancel = signal => { if(signal?.aborted) throw Error('취소했습니다.'); };
const ps = `$ErrorActionPreference='Stop'; $p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())); $items=@(Get-ChildItem -LiteralPath $p -Force | Where-Object { -not $_.PSIsContainer -and -not ($_.Attributes -band [IO.FileAttributes]::Hidden) -and -not ($_.Attributes -band [IO.FileAttributes]::System) -and -not ($_.Attributes -band ([IO.FileAttributes]::ReparsePoint -bor [IO.FileAttributes]::Offline -bor 0x40000 -bor 0x400000)) } | Select-Object -ExpandProperty Name); [Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $items -Compress))))`;

function visibleFiles(dir, signal) {
  return new Promise((resolve,reject)=>{
    cancel(signal);
    const exe=path.join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
    const child=spawn(exe,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(ps,'utf16le').toString('base64')],{windowsHide:true,stdio:['pipe','pipe','pipe']});
    let data='',done=false;
    const finish=(err,value)=>{if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);err?reject(err):resolve(value);};
    const abort=()=>{child.kill();finish(Error('취소했습니다.'));};
    const timer=setTimeout(()=>{child.kill();finish(Error('파일 목록 확인 시간이 초과됐습니다.'));},10000);
    signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
    child.stdout.setEncoding('ascii');child.stdout.on('data',s=>{data+=s;if(data.length>2_000_000){child.kill();finish(Error('파일 목록이 너무 큽니다.'));}});
    child.stderr.resume();child.stdin.on('error',()=>{});child.on('error',()=>finish(Error('파일 목록을 확인할 수 없습니다.')));
    child.on('close',code=>{if(done)return;if(code!==0)return finish(Error('파일 목록을 확인할 수 없습니다.'));try{let names=JSON.parse(Buffer.from(data,'base64').toString('utf8'));if(!Array.isArray(names))throw Error();finish(null,names);}catch{finish(Error('파일 목록을 해석할 수 없습니다.'));}});
    if(!done)child.stdin.end(Buffer.from(dir,'utf8').toString('base64'));
  });
}

const moveScript = `$ErrorActionPreference='Stop'; $a=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())) | ConvertFrom-Json; $bad=[IO.FileAttributes]::Hidden -bor [IO.FileAttributes]::System -bor [IO.FileAttributes]::ReparsePoint -bor [IO.FileAttributes]::Offline -bor 0x40000 -bor 0x400000; foreach($d in @($a.root,$a.parent)){ $item=Get-Item -LiteralPath $d -Force; if(-not $item.PSIsContainer -or ($item.Attributes -band $bad)){throw 'Unsafe directory'} }; $src=Get-Item -LiteralPath $a.src -Force; if($src.PSIsContainer -or ($src.Attributes -band $bad) -or $src.Length -ne $a.size -or $src.LastWriteTimeUtc.Ticks -ne $a.ticks){throw 'Source changed'}; [IO.File]::Move([string]$a.src,[string]$a.dest)`;
function moveOnce(item,root,signal) {
  cancel(signal);
  return new Promise((resolve,reject)=>{
    const exe=path.join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
    const child=spawn(exe,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(moveScript,'utf16le').toString('base64')],{windowsHide:true,stdio:['pipe','ignore','pipe']});
    let timed=false,aborted=false;const abort=()=>{aborted=true;child.kill();};signal?.addEventListener('abort',abort,{once:true});
    const timer=setTimeout(()=>{timed=true;child.kill();},10000);child.stderr.resume();child.stdin.on('error',()=>{});
    child.on('error',()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);reject(Error('이동 프로세스를 시작하지 못했습니다.'));});
    child.on('close',code=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);if(code===0)resolve();else reject(Error(aborted||timed?'이동이 중단됐습니다. 해당 파일의 위치를 확인해 주세요.':'이동 실패: 파일 상태 또는 대상 충돌을 확인해 주세요.'));});
    if(signal?.aborted)abort();
    child.stdin.end(Buffer.from(JSON.stringify({root,parent:item.targetDir,src:item.src,dest:item.dest,size:Number(item.stat.size),ticks:String(item.stat.mtimeNs/100n+621355968000000000n)}),'utf8').toString('base64'));
  });
}

async function directory(root) {
  if(typeof root!=='string'||!path.win32.isAbsolute(root)||root.startsWith('\\\\'))throw Error('로컬 폴더만 사용할 수 있습니다.');
  const full=path.resolve(root), parsed=path.parse(full);let part=parsed.root;
  for(const segment of full.slice(parsed.root.length).split(path.sep).filter(Boolean)){
    part=path.join(part,segment);const s=await fs.lstat(part);if(!s.isDirectory()||s.isSymbolicLink())throw Error('연결된 폴더는 사용할 수 없습니다.');
  }
  return full;
}
async function sameFile(p, before) {
  const s=await fs.lstat(p,{bigint:true});
  return s.isFile()&&!s.isSymbolicLink()&&s.dev===before.dev&&s.ino===before.ino&&s.size===before.size&&s.mtimeNs===before.mtimeNs;
}
// Only the latest approved batch in this process can be reversed.
let undoBatch=[];
async function undo(ctx){
  if(!undoBatch.length)return '되돌릴 파일 이동이 없습니다.';
  const batch=undoBatch;
  const description=batch.map(item=>item.dest+' → '+item.src).join('\n');
  if(!await ctx.approve('직전 파일 이동 복구',description))return '복구를 취소했습니다.';
  let restored=0;
  try{
    if(batch!==undoBatch)throw Error();
    for(const item of [...batch].reverse()){
      cancel(ctx.signal);
      const root=await directory(path.dirname(item.dest));
      const targetDir=await directory(path.dirname(item.src));
      if(!await sameFile(item.dest,item.stat))throw Error();
      try { await fs.lstat(item.src);throw Error(); } catch(e){ if(e.code!=='ENOENT')throw e; }
      await moveOnce({src:item.dest,dest:item.src,targetDir,stat:item.stat},root,ctx.signal);
      if(!await sameFile(item.src,item.stat))throw Error();
      batch.pop();restored++;
    }
    return restored+'개 파일의 원래 위치를 확인했습니다.';
  }catch{cancel(ctx.signal);return '복구 실패 · 원본 충돌 또는 변경을 확인해 주세요. 복구된 파일 '+restored+'개';}
}
async function handle(text,ctx) {
  if(/^(?:직전 |방금 )?파일 (?:이동|정리|이름 변경) (?:되돌려줘|복구해줘)$/.test(text))return undo(ctx);
  if(typeof text!=='string')return null;
  const find=/^(바탕화면|다운로드|문서)(?:에서|에) ([가-힣a-zA-Z0-9 _.-]{1,80}) 파일(?:을)? (?:찾아줘|찾아 줘|검색해줘|검색해 줘)[.!]?$/.exec(text);
  const rename=/^(바탕화면|다운로드|문서) ([가-힣a-zA-Z0-9 _.-]{1,100}) 이름을 ([가-힣a-zA-Z0-9 _.-]{1,100})로 변경해\s?줘[.!]?$/.exec(text);
  const sort=/^(바탕화면|다운로드|문서)(?:의)? 파일(?:을)? 정리해\s?줘[.!]?$/.exec(text);
  if(!find&&!sort&&!rename)return null;
  let moved=0;
  try {
    const root=await directory(ctx.paths[roots[(find||sort||rename)[1]]]);cancel(ctx.signal);
    const names=await visibleFiles(root,ctx.signal);cancel(ctx.signal);
    if(names.length>1000)return '파일이 너무 많아 안전하게 처리하지 않았습니다. 1,000개 이하인 폴더만 지원합니다.';
    if(find){
      const term=find[2].trim();if(!safeName(term))return '검색어에 사용할 수 없는 문자가 있습니다.';
      const found=names.filter(n=>safeName(n)&&categories.has(path.extname(n).toLowerCase())&&n.toLocaleLowerCase().includes(term.toLocaleLowerCase())).slice(0,50);
      return found.length?`「${find[1]}」의 파일 이름 검색 결과 (최대 50개):\n${found.join('\n')}`:'조건에 맞는 파일 이름을 찾지 못했습니다.';
    }
    const candidates=[];
    if(rename){
      const [, ,from,to]=rename;
      if(!safeName(from)||!safeName(to)||!categories.has(path.extname(from).toLowerCase())||path.extname(from).toLowerCase()!==path.extname(to).toLowerCase()||from.toLowerCase()===to.toLowerCase())return '허용된 같은 종류의 안전한 파일 이름을 지정해 주세요.';
      if(!names.includes(from))return '해당 파일을 찾지 못했습니다.';
      const src=path.join(root,from),dest=path.join(root,to),stat=await fs.lstat(src,{bigint:true});
      if(!stat.isFile()||stat.isSymbolicLink())return '일반 파일만 변경할 수 있습니다.';
      candidates.push({src,dest,targetDir:root,stat});
    }
    for(const name of rename?[]:names){
      if(!safeName(name))continue;
      const category=categories.get(path.extname(name).toLowerCase());if(!category)continue;
      const src=path.join(root,name), targetDir=path.join(root,`Jarvis 정리 - ${category}`), dest=path.join(targetDir,name);
      const stat=await fs.lstat(src,{bigint:true});if(!stat.isFile()||stat.isSymbolicLink())continue;
      candidates.push({src,dest,targetDir,stat});
      if(candidates.length>30)return '한 번에 정리할 수 있는 파일은 30개까지입니다. 파일을 나눈 뒤 다시 요청해 주세요.';
    }
    if(!candidates.length)return '정리할 수 있는 일반 파일이 없습니다.';
    const detail=candidates.map(x=>`${x.src} → ${x.dest}`).join('\n')+'\n\n제외: 숨김·시스템·연결·민감 이름·실행 파일·분류되지 않은 파일. 온라인 전용 파일 및 예약 이름. 기존 파일 덮어쓰기 없음.';
    cancel(ctx.signal);if(!await ctx.approve(rename?'파일 이름 변경 승인':'파일 정리 승인',detail))return '취소했습니다. 파일을 변경하지 않았습니다.';
    cancel(ctx.signal);
    await directory(root);
    const visible=new Set(await visibleFiles(root,ctx.signal));
    for(const item of candidates){
      if(!visible.has(path.basename(item.src))||!await sameFile(item.src,item.stat))throw Error('승인 이후 원본이 바뀌어 변경하지 않았습니다.');
      try{await fs.lstat(item.dest);throw Error('이미 같은 이름의 대상이 있어 변경하지 않았습니다.');}catch(e){if(e.code!=='ENOENT')throw e;}
      try{await directory(item.targetDir);}catch(e){if(e.code!=='ENOENT')throw e;}
    }
    for(const item of candidates){
      cancel(ctx.signal);await directory(root);
      try{await fs.mkdir(item.targetDir,{recursive:false});}catch(e){if(e.code!=='EEXIST')throw e;}
      await directory(item.targetDir);
      if(!(new Set(await visibleFiles(root,ctx.signal))).has(path.basename(item.src))||!await sameFile(item.src,item.stat))throw Error(`원본 변경 감지: ${moved}개만 정리했습니다.`);
      await moveOnce(item,root,ctx.signal);
      if(!await sameFile(item.dest,item.stat))throw Error('이동 결과 미확인');
      if(!moved)undoBatch=[];
      undoBatch.push(item);moved++;
    }
    return rename?'파일 이름을 변경했습니다.':`${moved}개 파일을 분류 폴더로 옮겼습니다.`;
  }catch(e){return `처리하지 못했습니다: ${e.message}${moved ? ` (완료 ${moved}개)` : ""}`;}
}
module.exports={handle,directory};



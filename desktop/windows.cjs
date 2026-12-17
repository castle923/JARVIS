'use strict';

const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const path = require('node:path');
const run = promisify(execFile);
const system = require('./win-system.cjs');
const files = require('./win-files.cjs');
const screen = require('./win-screen.cjs');
const project = require('./win-project.cjs');
const tools = require('./win-tools.cjs');

const help = [
  '보안 상태 확인해줘 · 승인 후 Defender, 방화벽과 최근 7일 탐지 기록을 요약합니다.',
  '이 PC에서 측정한 결과와 실행 요청은 Windows 표시로 구분합니다. 입력줄의 PC 버튼에서 예시를 고르세요.',
  '바로 확인 · CPU, RAM, GPU, 디스크 사용량과 프로세스 목록, 바탕화면·다운로드·문서의 파일 이름',
  '앱 실행 · VS Code, 크롬, 엣지, 메모장, 계산기, 탐색기. 작업에 따라 승인을 요청합니다.',
  '도구 상태 · 도구 이력 · 로컬 MCP 상태 · 설정 목록 · 별칭 목록 · 놓친 일정 목록',
  '선택한 문서 요약해줘 · 메모장 최대화해줘 · 음악 파일 재생해줘 · 파일 정리 되돌려줘',
  '선택 후 열기 · 직접 고른 폴더를 VS Code로 열기',
  '승인 후 처리 · 그 밖의 설치된 앱 열기, 화면 한 번 확인, 파일 정리·이름 변경, 메모장·계산기 창 닫기, 로컬 웹 프로젝트 실행, 진단 명령, 음소거 전환',
  '문장을 자유롭게 쓰면 대화 모델이 위 기능 중에서 고릅니다. 여러 작업을 한 번에 요청할 수도 있습니다. 예: “메모장이랑 계산기 켜줘”',
  '예시\nVS Code로 폴더 열어줘\n메모장 PID 1234 닫아줘\n바탕화면 보고서.txt 이름을 최종.txt로 변경해줘\n명령 실행: git --version',
  '창 목록 · 모니터 목록 · 시스템 음량 · CSV 요약 · 기억 목록 · 일정 목록 · 로컬 MCP 목록',
  '순서대로: 모니터 목록 → 시스템 음량\n창 목록에서 PID와 HWND를 확인한 후 “창 PID 123 HWND 456 안전 화면 분석”처럼 입력하세요.',
  'VS Code 안에서 코드를 직접 고치거나 임의의 화면을 클릭하는 작업은 아직 지원하지 않습니다. 코드 작성과 설명은 대화로 요청할 수 있습니다.',
  '비밀번호를 읽거나 보안 기능을 끄지 않습니다. 임의의 셸 명령과 강제 종료는 지원하지 않습니다.',
].join('\n\n');
const system32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
const programs = process.env.ProgramFiles || 'C:\\Program Files';
const diagnostics = new Map([
  ['node --version', [path.join(programs, 'nodejs', 'node.exe'), ['--version']]],
  ['git --version', [path.join(programs, 'Git', 'cmd', 'git.exe'), ['--version']]],
  ['hostname', [path.join(system32, 'hostname.exe'), []]],
  ['nvidia-smi', [path.join(system32, 'nvidia-smi.exe'), ['--query-gpu=name,driver_version,temperature.gpu,utilization.gpu,memory.used,memory.total','--format=csv']]],
]);
// Send the Windows volume-mute app command to the shell, without injecting keys into a focused app.
const toggle = [
  "$ErrorActionPreference='Stop'",
  "Add-Type -TypeDefinition @'",
  'using System; using System.Runtime.InteropServices;',
  'public class JarvisVolume {',
  ' [DllImport("user32.dll")] public static extern IntPtr GetShellWindow();',
  ' [DllImport("user32.dll")] public static extern IntPtr SendMessageTimeoutW(IntPtr hwnd, uint msg, IntPtr wp, IntPtr lp, uint flags, uint timeout, out IntPtr result);',
  '}',
  "'@",
  '$hwnd=[JarvisVolume]::GetShellWindow(); $answer=[IntPtr]::Zero',
  "if($hwnd -eq [IntPtr]::Zero -or [JarvisVolume]::SendMessageTimeoutW($hwnd,0x319,$hwnd,[IntPtr](8 -shl 16),2,2000,[ref]$answer) -eq [IntPtr]::Zero){throw 'Unavailable'}",
].join('\n');

async function command(text, ctx) {
  const match=/^(?:명령(?:어)?\s*실행|진단 명령)\s*[:：]\s*(.*)$/i.exec(text);
  const mute=/^(?:시스템\s*)?음소거(?:를)?\s*전환해\s*(?:줘|주세요)[.!]?$/.test(text);
  if(!match && !mute)return null;
  const spec=mute?[path.join(system32,'WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(toggle,'utf16le').toString('base64')]]
    :diagnostics.get(match[1].trim().toLowerCase());
  if(!spec)return '실행하지 않았습니다. 사용 가능한 진단 명령은 '+[...diagnostics.keys()].join(', ')+'입니다.';
  const [exe,args]=spec;
  const detail=mute?'Windows의 기본 출력 장치 음소거 상태를 한 번 전환합니다. 소리가 다시 켜질 수 있습니다.'
    :exe+' '+args.join(' ')+'\n\n이 명령의 결과만 현재 대화창에 표시합니다.';
  if(!await ctx.approve(mute?'음소거 전환':'진단 명령 실행',detail))return '취소했습니다. 실행하지 않았습니다.';
  ctx.signal.throwIfAborted();
  // Do not inherit NODE_OPTIONS, preload hooks, or user-supplied shell arguments.
  const opts={windowsHide:true,timeout:12000,maxBuffer:32768,signal:ctx.signal,cwd:system32,
    env:{SystemRoot:process.env.SystemRoot, Path:system32, TEMP:process.env.TEMP, TMP:process.env.TMP, WINDIR:process.env.SystemRoot}};
  try{
    const {stdout}=await run(exe,args,opts);
    if(mute)return 'Windows에 음소거 전환 요청을 보냈습니다.';
    return stdout.trim()||'명령이 종료됐지만 표시할 결과가 없습니다.';
  }catch{return '명령 실행을 확인하지 못했습니다. 설치 위치와 사용 권한을 확인해 주세요.';}
}

// The only input to the Windows dispatcher is the last message submitted in our desktop composer.
// A server reply, an earlier message and a tool result are never parsed as instructions.
async function handle(raw,ctx) {
  if(typeof raw!=='string')return null;
  const text=raw.trim().replace(/^(?:자비스|자비스야)[,，]?\s+/,'').replace(/[ \t]+/g,' ');
  if(!text)return null;
  // No tool can do these either; the patterns only give a clear refusal to a direct request.
  // They match whole requests only, so questions and quotes that mention the same words reach the chat model.
  const ask='\\s*(?:줘|주세요)\\s*[.!]?$';
  const sensitive=new RegExp('(?:비밀번호|패스워드|(?:내|저장된|계정|로그인|윈도우|와이파이)\\s*암호|로그인 정보|액세스 토큰|인증 토큰|자격 증명|API\\s*키)(?:를|을)?\\s*'+
    '(?:(?:목록|전부|모두|다|좀|파일|값)(?:을|를)?\\s*)*(?:찾아|읽어|보여|알려|추출해|전송해|가져와)'+ask+
    '|(?:백신|방화벽|보안 기능|디펜더).{0,20}(?:해제해|꺼|중지해|비활성화해)'+ask+
    '|강제(?:로)?\\s*종료\\s*(?:해|시켜)'+ask+'|관리자\\s*권한으로.{0,40}(?:실행해|실행시켜|열어|켜)'+ask,'i');
  if(sensitive.test(text))return '실행하지 않았습니다. 자격 증명 접근, 보안 해제, 강제 종료 및 권한 상승은 지원하지 않습니다.';
  if(/^(?:PC ?작업|윈도우 작업|로컬 작업)(?: 도움말| 목록| 안내)?[?!.]?$/i.test(text)||
    /^(?:내|이)\s*(?:컴퓨터|PC)에\s*(?:직접\s*)?접근할\s*수\s*있(?:어|나요|어요|니)?[?.!]?$/i.test(text))return help;
  if(text.length<=300&&!/[\x00-\x1f\x7f\u2028\u2029\u202a-\u202e\u2066-\u2069]/.test(text)){
    for(const fn of [require('./control.cjs').handle,require('./lab.cjs').handle,command,system.handle,files.handle,screen.handle,project.editor,project.handle]){
      ctx.signal.throwIfAborted();
      const result=await fn(text,ctx);
      if(result!==null)return result;
    }
  }
  if(/^(?:명령(?:어)?\s*실행\s*[:：]|(?:powershell|cmd)(?:\.exe)?\s+[-/]|\/run\b)/i.test(text)){
    return '요청한 PC 작업을 실행하지 않았습니다. PC 버튼에서 지원하는 예시를 골라 한 번에 한 가지씩 요청해 주세요.';
  }
  return null;
}
// Sentences without a fixed pattern go to the local model, which can only pick from the listed tools.
async function select(raw,ctx,step) {
  if(!tools.relevant(raw))return null;
  if(tools.capability(raw.trim()))return help;
  return tools.route(raw.trim(),ctx,{step,handle});
}
module.exports={handle,select};

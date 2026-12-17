'use strict';
const fs = require('node:fs/promises');
const path = require('node:path').win32;
const history = [];
const root = process.env.SystemRoot || 'C:\\Windows';
const pf = process.env.ProgramFiles || 'C:\\Program Files';
const x86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
const office=exe=>[pf,x86].flatMap(dir=>['root',''].map(sub=>path.join(dir,'Microsoft Office',sub,'Office16',exe+'.EXE')));
const apps = {
  Word:office('WINWORD'),Excel:office('EXCEL'),PowerPoint:office('POWERPNT'),
  '메모장':[path.join(root,'System32','notepad.exe')],
  '계산기':[path.join(root,'System32','calc.exe')],
  '탐색기':[path.join(root,'explorer.exe')],
  'Edge':[path.join(x86,'Microsoft','Edge','Application','msedge.exe'),path.join(pf,'Microsoft','Edge','Application','msedge.exe')],
  'Chrome':[path.join(pf,'Google','Chrome','Application','chrome.exe'),path.join(x86,'Google','Chrome','Application','chrome.exe')],
  'VS Code':[path.join(process.env.LOCALAPPDATA || pf,'Programs','Microsoft VS Code','Code.exe'),path.join(pf,'Microsoft VS Code','Code.exe')],
  'Firefox':[path.join(pf,'Mozilla Firefox','firefox.exe'),path.join(x86,'Mozilla Firefox','firefox.exe')],
  '그림판':[path.join(root,'System32','mspaint.exe')],
  '작업 관리자':[path.join(root,'System32','Taskmgr.exe')],
  '미디어 플레이어':[path.join(pf,'Windows Media Player','wmplayer.exe')]
};
const tools = ['앱 실행','창 제어','화면 조회','파일 작업','일정','기억','클립보드','대화','음성','MCP','브라우저'];
const guide = '사용 예시 · 메모장 열어줘 / 일정 목록 / 클립보드 읽어줘\n승인 기준 · 화면 조회, 파일 변경, 클립보드 읽기와 복사는 사용자 승인 대상입니다.';
function record(tool, durationMs, outcome) {
  if (!tools.includes(tool) || !['성공','실패','취소','미확인','응답'].includes(outcome) || !Number.isFinite(durationMs)) return;
  history.push({tool,durationMs:Math.max(0,Math.round(durationMs)),outcome});
  if (history.length > 30) history.shift();
}
async function appStatus(access = fs.access) {
  return Promise.all(Object.entries(apps).map(async ([name,paths]) => {
    for (const p of paths) {
      try { await access(p); return {name,path:p,exists:true}; } catch {}
    }
    return {name,path:null,exists:false};
  }));
}
async function handle(text,ctx = {}) {
  if (typeof text !== 'string' || /[\r\n]/.test(text)) return null;
  const s = text.trim();
  if (s === '도구 상태') {
    const rows = await appStatus();
    return '앱 경로 확인 (실행 여부 미확인)\n' + rows.map(r=>r.name+' · '+(r.exists?'경로 있음':'경로 없음')).join('\n') +
      '\n내장 기능 · '+tools.join(', ')+'\n'+guide;
  }
  if (s === '도구 이력') return history.length ? history.map(r=>r.tool+' · '+r.durationMs+'ms · '+r.outcome).join('\n') : '도구 이력이 없습니다.';
  const read = /^클립보드\s*(?:읽어줘|보여줘)$/.test(s);
  const copy = /^클립보드\s*복사\s*[:：]\s*(.{1,2000})$/.exec(s);
  if (!read && !copy) return null;
  const sensitive=/비밀번호|비밀키|인증번호|암호|password|secret|token|api.?key|[A-Za-z0-9_-]{35,}|\d{6,}/i;
  if(copy&&sensitive.test(copy[1]))return '실행하지 않았습니다. 민감한 내용은 복사할 수 없습니다.';
  if (!ctx.clipboard || !ctx.approve) return '클립보드 기능을 사용할 수 없습니다.';
  if (ctx.signal?.aborted || !await ctx.approve(read?'클립보드 읽기':'클립보드 복사',read?'현재 텍스트를 Jarvis에 표시합니다.':'클립보드를 다음 텍스트로 바꿉니다.\n'+copy[1]) || ctx.signal?.aborted) return '취소했습니다.';
  try {
    if (read) {
      const value=String(ctx.clipboard.readText());
      if(sensitive.test(value))return '실행하지 않았습니다. 민감할 수 있는 내용은 표시하지 않습니다.';
      return value.slice(0,2000)||'클립보드에 텍스트가 없습니다.';
    }
    ctx.clipboard.writeText(copy[1]); if(ctx.clipboard.readText()!==copy[1])return '복사 결과 미확인'; return '클립보드에 복사했습니다.';
  } catch { return '클립보드를 사용할 수 없습니다.'; }
}
module.exports = {handle,record,appStatus};

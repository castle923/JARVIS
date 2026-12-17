'use strict';

const path = require('node:path');
const { spawn } = require('node:child_process');

const intent = /^(?:(?:지금|현재) )?(?:화면|스크린)(?:에|에는) (?:뭐가|무엇이) (?:보여|보이나요|보여요)[?？]?$/u;
const powershell = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class JarvisScreenWindow {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr hwnd, uint command);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hwnd);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, System.Text.StringBuilder text,int count);
  public static string Title(IntPtr hwnd) {
    var text=new System.Text.StringBuilder(2048);
    if (GetWindowText(hwnd,text,text.Capacity) >= text.Capacity-1) throw new Exception("Unbounded title");
    return text.ToString();
  }
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
}
'@
$request = ConvertFrom-Json ([Console]::In.ReadToEnd())
$hwnd = [JarvisScreenWindow]::GetForegroundWindow()
if ($hwnd -eq [IntPtr]::Zero) { throw 'No foreground window' }
[uint32]$targetPid = 0
[void][JarvisScreenWindow]::GetWindowThreadProcessId($hwnd, [ref]$targetPid)
$behindJarvis = $targetPid -eq [uint32]$request.ownerPid
if ($behindJarvis) {
  for ($i = 0; $i -lt 32 -and $targetPid -eq [uint32]$request.ownerPid; $i++) {
    $hwnd = [JarvisScreenWindow]::GetWindow($hwnd, 2)
    if ($hwnd -eq [IntPtr]::Zero) { break }
    if (-not [JarvisScreenWindow]::IsWindowVisible($hwnd) -or [JarvisScreenWindow]::IsIconic($hwnd)) { continue }
    [void][JarvisScreenWindow]::GetWindowThreadProcessId($hwnd, [ref]$targetPid)
  }
}
if ($hwnd -eq [IntPtr]::Zero -or $targetPid -eq [uint32]$request.ownerPid) { throw 'No other visible window' }
$target = Get-Process -Id $targetPid -ErrorAction Stop
$owner = Get-Process -Id ([int]$request.ownerPid) -ErrorAction Stop
$title = [JarvisScreenWindow]::Title($hwnd)
$blocked = '(?i)(claude|codex|jarvis|1password|keepass|bitwarden|lastpass|credential|password|vault|authenticator|비밀번호|인증 코드|보안 코드|자격 증명|뱅킹|은행|secret|token|api[_ -]?key|복구 코드|otp)'
if ($target.SessionId -ne $owner.SessionId -or $target.Id -eq $owner.Id -or $target.ProcessName -match $blocked -or $title -match $blocked) {
  [Console]::Out.Write((ConvertTo-Json -Compress @{status='blocked'; app=''; lines=@()}))
  exit 0
}
function Confirm-Target {
  [uint32]$actual=0
  [void][JarvisScreenWindow]::GetWindowThreadProcessId($hwnd,[ref]$actual)
  if ($target.HasExited -or $actual -ne $targetPid -or -not [JarvisScreenWindow]::IsWindowVisible($hwnd) -or [JarvisScreenWindow]::IsIconic($hwnd) -or [JarvisScreenWindow]::Title($hwnd) -cne $title) {
    [Console]::Out.Write('{"status":"changed"}')
    exit 0
  }
}
Confirm-Target
$source = if ($behindJarvis) { '자비스 바로 뒤의 창' } else { '현재 전면 창' }
$identity = [ordered]@{ hwnd=[string]$hwnd.ToInt64(); pid=[string]$target.Id; session=[string]$target.SessionId; start=[string]$target.StartTime.ToUniversalTime().Ticks; app=$target.ProcessName; title=$title }
$sha=[Security.Cryptography.SHA256]::Create()
try { $fingerprint=[Convert]::ToBase64String($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $identity -Compress)))) }
finally { $sha.Dispose() }
if ($request.phase -eq 'identify') {
  $info = @{status='target'; app=$target.ProcessName; source=$source; pid=$identity.pid; hwnd=$identity.hwnd; fingerprint=$fingerprint}
  [Console]::Out.Write((ConvertTo-Json -InputObject $info -Compress))
  exit 0
}
if ($request.phase -ne 'read' -or $request.expected -cne $fingerprint) {
  [Console]::Out.Write('{"status":"changed"}')
  exit 0
}
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Confirm-Target
$root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
if ($null -eq $root) { throw 'No accessible foreground window' }
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
$queue = [System.Collections.Generic.Queue[object]]::new()
$queue.Enqueue($root)
$seen = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
$lines = [System.Collections.Generic.List[string]]::new()
$allowed = @(50000,50002,50005,50007,50011,50013,50017,50019,50020,50024,50029,50032,50034,50035,50037)
$sensitive = '(?i)(password|passwd|secret|token|api[_ -]?key|credential|비밀번호|인증|복구 코드|보안 코드|계정 비밀번호|카드 번호|cvv|otp)'
$token = '(?i)\b(?:sk-[a-z0-9_-]{12,}|gh[pousr]_[a-z0-9_]{20,}|[a-f0-9]{32,}|eyJ[a-z0-9_-]+\.[a-z0-9_-]+\.[a-z0-9_-]+)\b'
$visited = 0
while ($queue.Count -gt 0 -and $visited -lt 600 -and $lines.Count -lt 32) {
  $node = $queue.Dequeue()
  $visited++
  try {
    $item = $node.Current
    $type = $item.ControlType.Id
    if ($item.IsPassword -or $type -in @(50004,50030)) { continue }
    $name = ([string]$item.Name -replace '[\x00-\x1f\x7f]', ' ').Trim()
    if ($name -match $sensitive) { continue }
    if (-not $item.IsOffscreen -and $allowed -contains $type) {
      if ($name -and $name.Length -le 400 -and $name -notmatch $sensitive) {
        $name = $name -replace '\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b', '[이메일 생략]'
        $name = $name -replace '\b(?:\d[ -]?){10,}\d\b', '[숫자 정보 생략]'
        $name = $name -replace $token, '[민감 문자열 생략]'
        $name = $name.Substring(0, [Math]::Min(220, $name.Length))
        if ($seen.Add($name)) { $lines.Add($name) }
      }
    }
    $child = $walker.GetFirstChild($node)
    while ($null -ne $child -and ($queue.Count + $visited) -lt 600) {
      $queue.Enqueue($child)
      $child = $walker.GetNextSibling($child)
    }
  } catch { }
}
Confirm-Target
$result = @{status='ok'; app=$target.ProcessName; source=$source; lines=@($lines.ToArray())}
[Console]::Out.Write((ConvertTo-Json -InputObject $result -Compress -Depth 3))
`;
const command = Buffer.from(powershell, 'utf16le').toString('base64');

function cancelled(signal) {
  return Boolean(signal?.aborted);
}

function readForeground(signal, expected) {
  return new Promise((resolve, reject) => {
    if (cancelled(signal)) return reject(new Error('cancelled'));
    const executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    let child;
    let output = '';
    let finished = false;
    const finish = (error, value) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      error ? reject(error) : resolve(value);
    };
    const abort = () => {
      child?.kill();
      finish(new Error('cancelled'));
    };
    const timer = setTimeout(() => {
      child?.kill();
      finish(new Error('timeout'));
    }, 5000);
    signal?.addEventListener('abort', abort, { once: true });
    if (cancelled(signal)) return abort();
    try {
      child = spawn(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', command], {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'ignore'],
      });
    } catch {
      return finish(new Error('unavailable'));
    }
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      output += chunk;
      if (output.length > 32_000) {
        child.kill();
        finish(new Error('oversize'));
      }
    });
    child.stdin.on('error', () => {});
    child.on('error', () => finish(new Error('unavailable')));
    child.on('close', (code) => {
      if (finished) return;
      if (code !== 0) return finish(new Error('unavailable'));
      try {
        const result = JSON.parse(output);
        if (!result || !['ok','target','changed','blocked'].includes(result.status)) throw new Error();
        finish(null, result);
      } catch {
        finish(new Error('invalid-result'));
      }
    });
    if (!finished) child.stdin.end(JSON.stringify({ownerPid:process.pid,phase:expected?'read':'identify',expected}));
  });
}

async function handle(text, ctx) {
  if (typeof text !== 'string' || text.length > 100 || /[\r\n]/.test(text) || !intent.test(text.trim())) return null;
  if (cancelled(ctx?.signal)) return '화면 읽기가 취소되었습니다.';
  if (typeof ctx?.approve !== 'function') return '화면 읽기 승인을 확인할 수 없어 실행하지 않았습니다.';
  let approved = false;
  try {
    approved = await ctx.approve(
      '화면 읽기 · 대상 확인',
      '전면 창의 앱과 창 정보를 한 번 확인합니다. 자비스가 앞에 있으면 바로 뒤의 창을 대상으로 합니다. 창의 제목은 보호 대상과 변경 여부 확인에만 사용합니다. 내용을 읽기 전에 대상 창을 보여 드리고 다시 묻습니다.',
    );
  } catch {
    return '화면 읽기 승인을 확인하지 못했습니다. 화면을 읽지 않았습니다.';
  }
  if (!approved) return '승인하지 않아 화면을 읽지 않았습니다.';
  if (cancelled(ctx.signal)) return '화면 읽기가 취소되었습니다.';
  try {
    const changed='대상 창이 바뀌어 중단했습니다. 원하는 창을 확인하고 다시 요청해 주세요.';
    const target = await readForeground(ctx.signal);
    if(target.status==='blocked')return '보호 대상 또는 다른 세션의 화면은 읽지 않았습니다.';
    if(target.status!=='target'||!/^[A-Za-z0-9+/]{43}=$/.test(target.fingerprint)||
       !/^\d+$/.test(target.pid)||!/^\d+$/.test(target.hwnd)||!target.app)return changed;
    if(cancelled(ctx.signal))return '화면 읽기가 취소되었습니다.';
    const name=String(target.app).replace(/[^\p{L}\p{N} ._-]/gu,'').slice(0,90);
    const which=target.source==='자비스 바로 뒤의 창'?target.source:'현재 전면 창';
    if(!await ctx.approve('이 창의 화면 읽기',which+' · '+name+'\nPID '+target.pid+' · 창 번호 '+target.hwnd+
      '\n\n이 창의 버튼과 메뉴 등 Windows 접근성 텍스트를 한 번 읽습니다. 입력란과 문서 본문은 제외합니다. 창이나 제목이 바뀌면 중단합니다. 화면을 저장하거나 외부로 보내지 않습니다.'))return '승인하지 않아 화면을 읽지 않았습니다.';
    if(cancelled(ctx.signal))return '화면 읽기가 취소되었습니다.';
    const result = await readForeground(ctx.signal,target.fingerprint);
    if (result.status === 'blocked') return '보호 대상 또는 다른 세션의 화면은 읽지 않았습니다.';
    if(result.status!=='ok'||result.app!==target.app)return changed;
    const app = typeof result.app === 'string' && /^[\w .-]{1,64}$/.test(result.app) ? result.app : '알 수 없는 앱';
    const lines = (Array.isArray(result.lines) ? result.lines : typeof result.lines === 'string' ? [result.lines] : [])
      .filter((line) => typeof line === 'string' && line.trim())
      .slice(0, 24)
      .map((line) => line.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 180));
    const source = result.source === '자비스 바로 뒤의 창' ? result.source : '현재 전면 창';
    if (!lines.length) return `${source}(${app})에서 읽을 수 있는 접근성 텍스트가 없습니다. 시각 요소와 문서 본문은 분석하지 않았습니다.`;
    return `${source}(${app})에서 읽은 접근성 텍스트:\n${lines.map((line) => `• ${line}`).join('\n')}\n\n입력란·문서 내용과 화면 이미지는 읽지 않았습니다.`;
  } catch (error) {
    if (error.message === 'cancelled') return '화면 읽기가 취소되었습니다.';
    if (error.message === 'timeout') return '화면 텍스트 확인 시간이 초과되었습니다. 앱의 접근성 응답이 지연되었을 수 있습니다.';
    return '현재 화면의 접근성 텍스트를 확인할 수 없습니다. 화면은 저장되거나 전송되지 않았습니다.';
  }
}

module.exports = { handle };

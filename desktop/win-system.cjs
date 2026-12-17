'use strict';

const { execFile, spawn } = require('node:child_process');
const { access } = require('node:fs/promises');
const path = require('node:path').win32;
const { promisify } = require('node:util');

const execute = promisify(execFile);
const windows = process.env.SystemRoot || 'C:\\Windows';
const system = path.join(windows, 'System32');
const programs = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean);
const apps = {
  '크롬': programs.map((root) => path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe')),
  '엣지': programs.map((root) => path.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe')),
  '메모장': [path.join(system, 'notepad.exe')],
  '계산기': [path.join(system, 'calc.exe')],
  '탐색기': [path.join(windows, 'explorer.exe')],
  'VS Code': [process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs'), process.env.ProgramFiles]
    .filter(Boolean).map((root) => path.join(root, 'Microsoft VS Code', 'Code.exe')),
};
const closable = new Set(['메모장', '계산기']);

const script = String.raw`
$ErrorActionPreference = 'Stop'
$operation = $env:JARVIS_WIN_OPERATION
function Measure-System {
  $os = Get-CimInstance Win32_OperatingSystem
  $cpus = @(Get-CimInstance Win32_Processor)
  $load = @($cpus | Where-Object { $null -ne $_.LoadPercentage })
  [ordered]@{
    cpu = if ($load.Count) { ($load | Measure-Object LoadPercentage -Average).Average } else { $null }
    total = [double]$os.TotalVisibleMemorySize * 1024
    available = [double]$os.FreePhysicalMemory * 1024
    disks = @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object {
      @{ drive=$_.DeviceID; free=$_.FreeSpace; total=$_.Size }
    })
  }
}
function Top-Processes {
  @(Get-Process | Where-Object { $_.Id -gt 4 } | Sort-Object -Property WorkingSet64 -Descending |
    Select-Object -First 8 | ForEach-Object {
      @{ name=$_.ProcessName; pid=$_.Id; memory=$_.WorkingSet64 }
    })
}
function Visible-Programs {
  $session = [Diagnostics.Process]::GetCurrentProcess().SessionId
  $windows = @(Get-Process | Where-Object {
      $_.Id -gt 4 -and $_.SessionId -eq $session -and
      $_.ProcessName -ne 'ApplicationFrameHost' -and
      $_.MainWindowHandle.ToInt64() -ne 0
    } | ForEach-Object {
      @{ name=$_.ProcessName; pid=$_.Id; memory=$_.WorkingSet64 }
    })
  $calculators = @(Get-Process -Name CalculatorApp -ErrorAction SilentlyContinue | ForEach-Object {
    $target = Read-CloseTarget $_.Id 'calculator'
    if ($target -and $target.hostPid) { @{ name='CalculatorApp'; pid=$target.pid; memory=$_.WorkingSet64; app='calculator' } }
  })
  @($calculators + $windows | Sort-Object -Property { $_.name } | Select-Object -First 30)
}
function Read-OwnedProcess([int]$id, [string]$pattern) {
  $p = Get-Process -Id $id -ErrorAction SilentlyContinue
  if (!$p -or $p.SessionId -ne [Diagnostics.Process]::GetCurrentProcess().SessionId) { return $null }
  $p.Refresh()
  if (!$p.Path -or $p.Path -notmatch $pattern) { return $null }
  $wmi = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $id)
  if (!$wmi) { return $null }
  $owner = Invoke-CimMethod -InputObject $wmi -MethodName GetOwnerSid
  if ($owner.ReturnValue -ne 0 -or $owner.Sid -ne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value) { return $null }
  [ordered]@{
    pid=$p.Id; path=$p.Path; session=$p.SessionId; started=[string]$p.StartTime.ToUniversalTime().Ticks
    owner=$owner.Sid; window=[string]$p.MainWindowHandle.ToInt64()
  }
}
function Initialize-WindowCheck {
  if ('JarvisWindowCheck' -as [type]) { return }
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class JarvisWindowCheck {
  private delegate bool WindowProc(IntPtr window, IntPtr unused);
  [DllImport("user32.dll")] private static extern bool EnumWindows(WindowProc callback, IntPtr unused);
  [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr parent, WindowProc callback, IntPtr unused);
  [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] private static extern bool IsWindowEnabled(IntPtr window);
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr window, StringBuilder name, int capacity);
  [DllImport("user32.dll")] private static extern bool PostMessageW(IntPtr window, uint message, IntPtr wparam, IntPtr lparam);

  public sealed class HostedWindow {
    public uint HostPid;
    public long Frame;
    public long Child;
  }

  private static bool HasClass(IntPtr window, string expected, StringBuilder name) {
    return GetClassName(window, name, name.Capacity) != 0 && name.ToString() == expected;
  }

  public static HostedWindow FindHosted(uint appPid) {
    HostedWindow found = null;
    int ownedFrames = 0;
    var name = new StringBuilder(96);
    bool complete = EnumWindows((frame, unused) => {
      if (!IsWindowVisible(frame)) return true;
      uint hostPid;
      if (GetWindowThreadProcessId(frame, out hostPid) == 0) return true;
      if (hostPid == appPid) ownedFrames++;
      if (!HasClass(frame, "ApplicationFrameWindow", name)) return true;

      int coreWindows = 0;
      IntPtr child = IntPtr.Zero;
      EnumChildWindows(frame, (window, ignored) => {
        if (!HasClass(window, "Windows.UI.Core.CoreWindow", name)) return true;
        coreWindows++;
        uint owner;
        if (GetWindowThreadProcessId(window, out owner) != 0 && owner == appPid) child = window;
        return true;
      }, IntPtr.Zero);
      if (child != IntPtr.Zero) {
        ownedFrames++;
        if (coreWindows == 1 && IsWindowVisible(child) && hostPid != appPid)
          found = new HostedWindow { HostPid = hostPid, Frame = frame.ToInt64(), Child = child.ToInt64() };
      }
      return true;
    }, IntPtr.Zero);
    return complete && ownedFrames == 1 ? found : null;
  }

  public static bool CloseHosted(uint appPid, uint hostPid, long frame, long child) {
    var current = FindHosted(appPid);
    if (current == null || current.HostPid != hostPid || current.Frame != frame || current.Child != child) return false;
    var handle = new IntPtr(frame);
    const uint WM_CLOSE = 0x0010;
    return IsWindowEnabled(handle) && PostMessageW(handle, WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
  }

  public static bool Matches(uint process, long expected) {
    int windows = 0;
    bool matching = false;
    bool complete = EnumWindows((window, unused) => {
      uint owner;
      GetWindowThreadProcessId(window, out owner);
      if (owner == process && IsWindowVisible(window)) {
        windows++;
        matching |= window.ToInt64() == expected;
      }
      return true;
    }, IntPtr.Zero);
    return complete && windows == 1 && matching;
  }
}
'@
}
function Read-CloseTarget([int]$id, [string]$app) {
  $device = [regex]::Escape((Join-Path $env:SystemRoot 'System32'))
  $packages = [regex]::Escape((Join-Path $env:ProgramFiles 'WindowsApps'))
  $calculator = '^' + $packages + '\\Microsoft\.WindowsCalculator_\d+\.\d+\.\d+\.\d+_(?:x64|x86|arm64|arm|neutral)__8wekyb3d8bbwe\\CalculatorApp\.exe$'
  $pattern = switch ($app) {
    'notepad' { '^(?:' + $device + '\\notepad\.exe|' + $packages + '\\Microsoft\.WindowsNotepad_[^\\]+\\Notepad\\Notepad\.exe)$' }
    'calculator' { '(?:^' + $device + '\\calc\.exe$|' + $calculator + ')' }
    default { return $null }
  }
  $target = Read-OwnedProcess $id $pattern
  if (!$target) { return $null }
  Initialize-WindowCheck
  if ($app -eq 'calculator' -and $target.path -match $calculator) {
    $frame = [JarvisWindowCheck]::FindHosted([uint32]$id)
    if (!$frame) { return $null }
    $hostProcess = Read-OwnedProcess $frame.HostPid ('^' + $device + '\\ApplicationFrameHost\.exe$')
    if (!$hostProcess -or $hostProcess.session -ne $target.session -or $hostProcess.owner -ne $target.owner) { return $null }
    $target.window = [string]$frame.Frame
    $target.child = [string]$frame.Child
    $target.hostPid = $hostProcess.pid
    $target.hostPath = $hostProcess.path
    $target.hostStarted = $hostProcess.started
    return $target
  }
  if ($target.window -ne '0' -and [JarvisWindowCheck]::Matches([uint32]$id,[long]$target.window)) { return $target }
  return $null
}
$id = 0
switch ($operation) {
  'protection' {
    $result=@{av=$null; realtime=$null; stale=$null; detections=$null; domain=$null; private=$null; public=$null}
    try {
      $s=Get-MpComputerStatus -ErrorAction Stop
      $result.av=$s.AntivirusEnabled
      $result.realtime=$s.RealTimeProtectionEnabled
      $result.stale=$s.DefenderSignaturesOutOfDate
    } catch {}
    try {
      $since=(Get-Date).AddDays(-7)
      $items=@(Get-MpThreatDetection -ErrorAction Stop)
      if(!($items | Where-Object { !$_.InitialDetectionTime })){
        $result.detections=@($items | Where-Object { $_.InitialDetectionTime -ge $since }).Count
      }
    } catch {}
    try {
      foreach($p in (Get-NetFirewallProfile -PolicyStore ActiveStore -ErrorAction Stop)){
        if($p.Name -in 'Domain','Private','Public' -and [string]$p.Enabled -in 'True','False'){
          $result[$p.Name]=([string]$p.Enabled -eq 'True')
        }
      }
    } catch {}
  }
  'metrics' { $result = Measure-System }
  'diagnosis' { $result = @{ metrics=(Measure-System); processes=@(Top-Processes) } }
  'processes' { $result = @{ processes=@(Top-Processes) } }
  'organize' { $result = @{ processes=@(Visible-Programs) } }
  'pid' {
    if (![int]::TryParse($env:JARVIS_WIN_PID,[ref]$id) -or $id -le 0) { throw 'Invalid PID' }
    $p = Get-Process -Id $id -ErrorAction SilentlyContinue
    $result = if ($p) { @{ name=$p.ProcessName; pid=$p.Id; memory=$p.WorkingSet64 } } else { $null }
  }
  { $_ -in 'target','close' } {
    if (![int]::TryParse($env:JARVIS_WIN_PID,[ref]$id) -or $id -le 0) { throw 'Invalid PID' }
    $target = Read-CloseTarget $id $env:JARVIS_WIN_APP
    $result = $null
    if ($target) {
      if ($operation -eq 'target') { $result = $target }
      else {
        $expected = $env:JARVIS_WIN_TARGET | ConvertFrom-Json
        if ($target.pid -eq $expected.pid -and $target.session -eq $expected.session -and $target.owner -ceq $expected.owner -and
            $target.started -ceq $expected.started -and $target.path -ieq $expected.path -and
            $target.window -ceq $expected.window -and $target.child -ceq $expected.child -and
            $target.hostPid -eq $expected.hostPid -and $target.hostPath -ieq $expected.hostPath -and
            $target.hostStarted -ceq $expected.hostStarted) {
          if ($target.hostPid) {
            $result = @{ requested=[JarvisWindowCheck]::CloseHosted([uint32]$id,[uint32]$target.hostPid,
                [long]$target.window,[long]$target.child) }
          } else {
            $p = Get-Process -Id $id -ErrorAction SilentlyContinue
            if (!$p) { break }
            $p.Refresh()
            if ($p.StartTime.ToUniversalTime().Ticks -eq [long]$target.started -and
                $p.SessionId -eq $target.session -and $p.Path -ieq $target.path -and
                $p.MainWindowHandle.ToInt64() -eq [long]$target.window -and
                [JarvisWindowCheck]::Matches([uint32]$id,[long]$target.window)) {
              $result = @{ requested=$p.CloseMainWindow() }
            }
          }
        }
      }
    }
  }
  default { throw 'Invalid operation' }
}
if ($null -eq $result) { 'null' }
else { ConvertTo-Json -InputObject $result -Depth 5 -Compress }
`;

const encoded = Buffer.from(script, 'utf16le').toString('base64');
const powershell = path.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe');

async function query(operation, { pid, app, target } = {}, signal) {
  const env = { ...process.env, JARVIS_WIN_OPERATION: operation, JARVIS_WIN_PID: String(pid || ''),
    JARVIS_WIN_APP: app || '', JARVIS_WIN_TARGET: target ? JSON.stringify(target) : '' };
  const { stdout } = await execute(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
    { env, signal, windowsHide: true, timeout: 12000, maxBuffer: 128 * 1024 });
  return JSON.parse(stdout);
}

async function firstExecutable(candidates) {
  for (const file of candidates) {
    try { await access(file); return file; } catch { /* Try the next fixed installation path. */ }
  }
  return null;
}

async function gpu(signal) {
  const candidates = [path.join(system, 'nvidia-smi.exe'), ...programs.map((root) =>
    path.join(root, 'NVIDIA Corporation', 'NVSMI', 'nvidia-smi.exe'))];
  const file = await firstExecutable(candidates);
  if (!file) return [];
  const { stdout } = await execute(file, [
    '--query-gpu=name,utilization.gpu,memory.used,memory.total', '--format=csv,noheader,nounits',
  ], { signal, windowsHide: true, timeout: 5000, maxBuffer: 16 * 1024 });
  return stdout.trim().split(/\r?\n/).map((line) => {
    const columns = line.split(',').map((part) => part.trim());
    const [vramTotal, vramUsed, utilization] = [columns.pop()||NaN, columns.pop()||NaN, columns.pop()||NaN];
    return { name: columns.join(', '), utilization: Number(utilization), vramUsed: Number(vramUsed), vramTotal: Number(vramTotal) };
  }).filter((device) => device.name && Object.values(device).slice(1).every(Number.isFinite));
}

async function launch(name, signal, args = []) {
  const file = await firstExecutable(apps[name]);
  signal?.throwIfAborted();
  if (!file) return false;
  await new Promise((resolve, reject) => {
    const child = spawn(file, args, { detached: true, stdio: 'ignore', shell: false });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
  return true;
}

const ask = '(?:(?:알려|보여|확인해|조회해)\\s*(?:줘|주세요|주시겠어요)?|얼마(?:나)?(?:\\s*(?:야|예요|돼|되나요))?|어때|알려줄래)';
const prefix = '(?:(?:지금|현재|내 컴퓨터의|내 PC의|지금 내)\\s+)?';
const end = '[.!?]?$';
const metric = new RegExp(`^${prefix}(CPU|RAM|램|메모리|GPU|그래픽 ?카드|디스크|저장 ?공간)(?:의)?(?:\\s*(?:(?:현재|지금)\\s*)?(?:사용량|사용률|점유율|사용 상태|상태|남은 용량))?(?:을|를|은|는|이|가)?\\s*(?:${ask})?${end}`, 'i');
const program = '(크롬|엣지|메모장|계산기|탐색기|VS ?Code|비주얼 스튜디오 코드)';
const appName = (name) => /^(?:VS ?Code|비주얼)/i.test(name) ? 'VS Code' : name;
const openApp = new RegExp(`^${program}(?:을|를)?\\s*(?:실행|열어|켜)\\s*(?:해\\s*)?(?:줘|주세요)${end}`, 'i');
const closeApp = new RegExp(`^${program}\\s+PID\\s*([1-9]\\d{0,9})(?:을|를)?\\s*(?:닫아|종료\\s*해)\\s*(?:줘|주세요)${end}`, 'i');
const inspectPid = new RegExp(`^(?:프로세스\\s+)?PID\\s*([1-9]\\d{0,9})(?:의)?\\s*(?:정보(?:를)?\\s*)?${ask}${end}`, 'i');
const inspectProcesses = new RegExp(`^${prefix}(?:실행\\s*중인\\s*)?(?:프로그램|프로세스)(?:\\s*(?:상위\\s*)?목록)?(?:을|를)?\\s*${ask}${end}`, 'i');
const organize = new RegExp(`^${prefix}(?:실행\\s*중인\\s*)?(?:프로그램|프로세스)(?:을|를)?\\s*정리\\s*해\\s*(?:줘|주세요)${end}`);
const diagnose = new RegExp(`^${prefix}(?:컴퓨터|PC)(?:가|의|는)?\\s*(?:성능(?:이|을)?\\s*)?(?:왜\\s*)?(?:(?:느린지|느려졌는지)\\s*)?(?:진단해|확인해|알려)\\s*(?:줘|주세요)${end}`, 'i');

const gib = (bytes) => `${(Number(bytes) / 2 ** 30).toFixed(1)} GiB`;
const safeLabel = (value) => String(value).replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 100);
const list = (rows) => rows.map((row) => `${row.app === 'calculator' ? '계산기' : safeLabel(row.name)} (PID ${row.pid}, 메모리 ${gib(row.memory)})`).join('\n');
const validPid = (pid) => Number(pid) >= 1 && Number(pid) <= 2147483647;

function cpuInfo(cpu) {
  return Number.isFinite(cpu) ? `CPU 사용률 ${Math.round(cpu)}%` : 'CPU 사용률을 확인할 수 없습니다.';
}
function ramInfo({ total, available }) {
  return `RAM ${gib(total - available)} 사용 중, 총 ${gib(total)} 중 ${gib(available)} 남음`;
}
function diskInfo(disks) {
  return disks.map(({ drive, free, total }) => `${safeLabel(drive)} 드라이브 ${gib(free)} 남음, 총 ${gib(total)}`).join('\n') || '고정 디스크 정보를 확인할 수 없습니다.';
}
function gpuInfo(devices) {
  return devices.map(({ name, utilization, vramUsed, vramTotal }) =>
    `${safeLabel(name)} 사용률 ${utilization}%, VRAM ${vramUsed} / ${vramTotal} MiB`).join('\n')
    || 'NVIDIA GPU 사용량을 확인할 수 없습니다.';
}

const protection=/^(?:(?:내|이)\s*)?(?:(?:PC|컴퓨터|윈도우|Windows)\s*)?(?:보안\s*(?:상태|보고서|점검|진단|경고)|백신\s*상태|(?:Windows\s*)?(?:Defender|디펜더)\s*상태|최근\s*(?:보안\s*경고|위협\s*탐지\s*기록))(?:를|을)?\s*(?:(?:확인해|점검해|보여|알려|작성해|요약해|해)\s*(?:줘|주세요))?[.!?]?$/i;
function protectionReport(s) {
  const state=v=>v===true?'켜짐':v===false?'꺼짐':'확인 불가';
  const count=Number.isSafeInteger(s.detections)&&s.detections>=0?s.detections:null;
  const lines=[
    'Windows 보안 보고서 · '+new Date().toLocaleString('ko-KR'),
    'Microsoft Defender 백신 '+state(s.av)+' · 실시간 보호 '+state(s.realtime),
    '보안 인텔리전스 업데이트 필요 여부 · '+(s.stale===true?'필요':s.stale===false?'만료 표시 없음':'확인 불가'),
    '방화벽 프로필 · 도메인 '+state(s.domain)+' / 개인 '+state(s.private)+' / 공용 '+state(s.public),
    '최근 7일간 Defender 탐지 기록 · '+(count===null?'확인 불가':count+'건'),
  ];
  if(count>0)lines.push('Windows 보안 → 보호 기록에서 탐지 항목과 조치 결과를 확인하세요.');
  if(s.stale===true)lines.push('Windows 보안에서 보호 업데이트를 확인하세요.');
  if([s.av,s.realtime,s.domain,s.private,s.public].includes(false))lines.push('꺼진 항목은 다른 보안 제품 사용 여부와 조직 정책을 확인하세요.');
  if(lines.some(line=>line.includes('확인 불가')))lines.push('확인 불가는 조회 권한이나 서비스 상태 때문에 결과를 얻지 못한 항목입니다.');
  lines.push('남아 있는 기록만 집계했습니다. 새 검사를 실행하지 않았으며 침해 여부를 단정할 수 없습니다.');
  return lines.join('\n');
}

function createHandler({ read = query, readGpu = gpu, open = launch } = {}) {
  return async function handle(text, ctx = {}) {
    if (typeof text !== 'string' || text.length > 250 || /[\r\n]/.test(text)) return null;
    const value = text.trim();
    const { signal } = ctx;
    if(protection.test(value)){
      signal?.throwIfAborted();
      if(!await ctx.approve('Windows 보안 상태 확인','Defender 보호 상태, 방화벽 프로필과 최근 7일간 탐지 건수를 한 번 조회합니다. 파일 경로와 원문은 표시하지 않습니다. 설정은 바꾸지 않습니다.'))return '취소했습니다. 보안 상태를 조회하지 않았습니다.';
      signal?.throwIfAborted();
      const data=await read('protection',{},signal).catch(()=>null);
      signal?.throwIfAborted();
      return protectionReport(data||{});
    }
    const opening = openApp.exec(value);
    const closing = closeApp.exec(value);
    const targetPid = inspectPid.exec(value);
    const measurement = metric.exec(value);
    const cleaning = organize.test(value);
    const processes = cleaning || inspectProcesses.test(value);
    const diagnosis = diagnose.test(value);
    if (!opening && !closing && !targetPid && !measurement && !processes && !diagnosis) return null;
    try {
      signal?.throwIfAborted();
      if (opening) {
        const name = appName(opening[1]);
        return await open(name, signal) ? `${name} 실행 요청을 보냈습니다.` : `${name}의 지정된 설치 경로를 찾을 수 없습니다.`;
      }
      if (closing) {
        const [, name, pid] = closing;
        if (!closable.has(name)) return '이 앱은 종료할 수 없습니다. 메모장과 계산기의 단일 창만 종료를 요청할 수 있습니다.';
        if (!validPid(pid)) return '올바른 PID를 입력해 주세요.';
        const options = { pid: Number(pid), app: name === '메모장' ? 'notepad' : 'calculator' };
        const target = await read('target', options, signal);
        if (!target) return '같은 Windows 세션에서 해당 앱의 단일 창을 확인하지 못했습니다.';
        signal?.throwIfAborted();
        if (await ctx.approve?.('앱 창 닫기', `${name} 창 하나를 닫습니다 (PID ${pid}). 저장 확인이 나오면 직접 선택해 주세요.`) !== true) return '창 닫기를 취소했습니다.';
        signal?.throwIfAborted();
        const result = await read('close', { ...options, target }, signal);
        return result?.requested ? `${name} 창에 닫기 요청을 보냈습니다. 저장 확인이 나오면 직접 선택해 주세요.`
          : '승인한 창이 바뀌었거나 닫기 요청을 받을 수 없는 상태입니다.';
      }
      if (targetPid) {
        if (!validPid(targetPid[1])) return '올바른 PID를 입력해 주세요.';
        const result = await read('pid', { pid: Number(targetPid[1]) }, signal);
        return result ? list([result]) : '해당 PID의 프로세스를 찾을 수 없습니다.';
      }
      if (processes) {
        const result = await read(cleaning ? 'organize' : 'processes', {}, signal);
        const label = cleaning ? '현재 세션의 창이 열린 프로그램' : '메모리 사용량 상위 프로세스';
        return [`${label}\n${list(result.processes) || '표시할 프로세스가 없습니다.'}`,
          cleaning ? '특정 앱의 창을 닫으려면 목록에서 PID를 확인한 뒤 “메모장 PID 1234 닫아줘”처럼 요청해 주세요.' : ''].filter(Boolean).join('\n\n');
      }
      if (diagnosis) {
        const [result, devices] = await Promise.all([read('diagnosis', {}, signal), readGpu(signal).catch(() => [])]);
        const { metrics, processes: rows } = result;
        const pressure = [];
        if (metrics.cpu >= 85) pressure.push('CPU 사용률이 높습니다.');
        if (metrics.total > 0 && metrics.available / metrics.total < .12) pressure.push('사용 가능한 RAM이 적습니다.');
        if (metrics.disks.some(({ free, total }) => total && free / total < .10)) pressure.push('여유 공간이 10% 미만인 드라이브가 있습니다.');
        if (devices.some(({ utilization }) => utilization >= 90)) pressure.push('GPU 사용률이 높습니다.');
        return ['지금 측정한 값입니다. 지연의 원인을 확정하려면 증상이 나타날 때의 지속 사용량이 필요합니다.',
          cpuInfo(metrics.cpu), ramInfo(metrics), gpuInfo(devices), diskInfo(metrics.disks), ...pressure,
          `메모리 사용량 상위 프로세스\n${list(rows.slice(0, 4)) || '표시할 프로세스가 없습니다.'}`].join('\n');
      }
      const name = measurement[1].toLowerCase().replace(' ','');
      if (name === 'gpu' || name === '그래픽카드') return gpuInfo(await readGpu(signal));
      const result = await read('metrics', {}, signal);
      if (name === 'cpu') return cpuInfo(result.cpu);
      if (name === '디스크' || name === '저장공간') return diskInfo(result.disks);
      return ramInfo(result);
    } catch {
      return signal?.aborted ? '요청이 취소되었습니다.' : '현재 Windows 상태를 확인하거나 요청을 처리할 수 없습니다.';
    }
  };
}

module.exports = { gpu, handle: createHandler(), createHandler, launch, names: Object.keys(apps) };

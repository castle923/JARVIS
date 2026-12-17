$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$request = ConvertFrom-Json ([Console]::In.ReadLine())
$cancel = [Console]::OpenStandardInput().ReadAsync([byte[]]::new(1),0,1)
function Check-Cancel { if ($cancel.IsCompleted) { throw 'Cancelled' } }
function Write-Result($value) { [Console]::WriteLine((ConvertTo-Json -InputObject $value -Compress -Depth 7)) }
Add-Type @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class JarvisControl {
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct Point { public int X,Y; }
  delegate bool Iterate(IntPtr h, IntPtr unused);
  [DllImport("user32.dll")] static extern bool EnumWindows(Iterate callback, IntPtr unused);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr h,Iterate callback, IntPtr unused);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h,int action);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool PostMessageW(IntPtr h,uint message,IntPtr wp,IntPtr lp);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hwnd,uint flag);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(Point point);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out Point point);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h,out Rect rect);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h,IntPtr after,int x,int y,int w,int height,uint flags);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h,IntPtr dc,uint flags);
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h,StringBuilder title,int size);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h,StringBuilder text,int size);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
  public static int Pid(IntPtr h) { uint pid; return GetWindowThreadProcessId(h,out pid) == 0 ? 0 : (int)pid; }
  public static string Title(IntPtr h) { var title=new StringBuilder(1024); if(GetWindowText(h,title,title.Capacity)>=1023) throw new InvalidOperationException(); return title.ToString(); }
  private static string ClassName(IntPtr h) { var text=new StringBuilder(128); GetClassName(h,text,text.Capacity); return text.ToString(); }
  public static bool IsCoreWindow(IntPtr h) { return ClassName(h)=="Windows.UI.Core.CoreWindow"; }
  public static bool IsFrameWindow(IntPtr h) { return ClassName(h)=="ApplicationFrameWindow"; }
  public static bool HasCoreWindow(IntPtr frame) {
    bool found=false;
    EnumChildWindows(frame,(h,p)=>{ if(IsCoreWindow(h)) found=true; return !found; },IntPtr.Zero);
    return found;
  }
  public static IntPtr CoreWindow(IntPtr frame) {
    if (ClassName(frame)!="ApplicationFrameWindow") return IntPtr.Zero;
    int count=0;
    IntPtr core=IntPtr.Zero;
    EnumChildWindows(frame,(h,p)=>{
      if(ClassName(h)=="Windows.UI.Core.CoreWindow") { count++; if(IsWindowVisible(h)) core=h; }
      return true;
    },IntPtr.Zero);
    return count==1 ? core : IntPtr.Zero;
  }
  public static IntPtr[] Windows() {
    var result=new List<IntPtr>();
    if (!EnumWindows((h,p)=>{ if(IsWindowVisible(h)) result.Add(h); return true; },IntPtr.Zero)) throw new InvalidOperationException();
    return result.ToArray();
  }
  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class Enumerator {}
  [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IEnumerator {
    [PreserveSig] int EnumAudioEndpoints(int flow,int mask,out IntPtr endpoints);
    [PreserveSig] int GetDefaultAudioEndpoint(int flow,int role,out IDevice device);
  }
  [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IDevice {
    [PreserveSig] int Activate(ref Guid id,int context,IntPtr parameters,[MarshalAs(UnmanagedType.IUnknown)] out object instance);
  }
  [ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IVolume {
    [PreserveSig] int Register(IntPtr p); [PreserveSig] int Unregister(IntPtr p); [PreserveSig] int ChannelCount(out uint n);
    [PreserveSig] int SetVolume(float level, ref Guid id); [PreserveSig] int SetScalar(float level,ref Guid id);
    [PreserveSig] int GetVolume(out float level); [PreserveSig] int GetScalar(out float level);
  }
  public static int Audio(int value, Func<bool> cancelled) {
    var devices=(IEnumerator)new Enumerator(); IDevice device=null; object endpoint=null;
    try {
      Marshal.ThrowExceptionForHR(devices.GetDefaultAudioEndpoint(0,1,out device));
      var id=typeof(IVolume).GUID;
      Marshal.ThrowExceptionForHR(device.Activate(ref id,23,IntPtr.Zero,out endpoint));
      var volume=(IVolume)endpoint;
      if(value>=0) {
        if(cancelled()) throw new InvalidOperationException();
        var call=Guid.Empty;
        Marshal.ThrowExceptionForHR(volume.SetScalar(value/100f,ref call));
      }
      float actual;
      Marshal.ThrowExceptionForHR(volume.GetScalar(out actual));
      return (int)Math.Round(actual*100);
    } finally {
      if(endpoint!=null) Marshal.ReleaseComObject(endpoint);
      if(device!=null) Marshal.ReleaseComObject(device);
      Marshal.ReleaseComObject(devices);
    }
  }
}
'@
[void][JarvisControl]::SetProcessDpiAwarenessContext([IntPtr](-4))
$windowsDir = [Environment]::GetFolderPath('Windows')
$programs = [Environment]::GetFolderPath('ProgramFiles')
$own = Get-Process -Id ([int]$request.ownerPid)
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value

function Identify([IntPtr]$handle, [int]$expectedPid) {
  if (!$handle -or ![JarvisControl]::IsWindowVisible($handle) -or
      [JarvisControl]::GetAncestor($handle,2) -ne $handle) { return $null }
  $framePid = [JarvisControl]::Pid($handle)
  if ($framePid -le 4 -or $framePid -eq $own.Id) { return $null }
  $process = Get-Process -Id $framePid -ErrorAction SilentlyContinue
  if (!$process -or $process.SessionId -ne $own.SessionId -or !$process.Path) { return $null }
  $frameStarted = ''
  $uiaHandle = $handle
  if ($process.Path -ieq (Join-Path $windowsDir 'System32\ApplicationFrameHost.exe')) {
    $uiaHandle = [JarvisControl]::CoreWindow($handle)
    if (!$uiaHandle -or [JarvisControl]::GetAncestor($uiaHandle,2) -ne $handle) { return $null }
    $frame = Get-CimInstance Win32_Process -Filter ('ProcessId='+$framePid)
    if (!$frame) { return $null }
    $frameOwner = Invoke-CimMethod -InputObject $frame -MethodName GetOwnerSid
    if ($frameOwner.ReturnValue -ne 0 -or $frameOwner.Sid -ne $sid) { return $null }
    $frameStarted = [string]$process.StartTime.ToUniversalTime().Ticks
    $process = Get-Process -Id ([JarvisControl]::Pid($uiaHandle)) -ErrorAction SilentlyContinue
    if (!$process -or $process.SessionId -ne $own.SessionId -or !$process.Path) { return $null }
  }
  $id = $process.Id
  if ($id -le 4 -or $id -eq $own.Id -or ($expectedPid -and $id -ne $expectedPid)) { return $null }
  $path = $process.Path
  $notepad = '^' + [regex]::Escape((Join-Path $programs 'WindowsApps')) + '\\Microsoft\.WindowsNotepad_[\d.]+_(x64|x86|arm64)__8wekyb3d8bbwe\\Notepad\\Notepad\.exe$'
  $calc = '^' + [regex]::Escape((Join-Path $programs 'WindowsApps')) + '\\Microsoft\.WindowsCalculator_[\d.]+_(x64|x86|arm64)__8wekyb3d8bbwe\\CalculatorApp\.exe$'
  $app = if ($path -ieq (Join-Path $windowsDir 'System32\notepad.exe') -or $path -match $notepad) { 'Notepad' }
    elseif ($path -ieq (Join-Path $windowsDir 'System32\calc.exe') -or $path -match $calc) { 'Calculator' }
    elseif ($path -ieq (Join-Path $programs 'Windows Media Player\wmplayer.exe')) { 'Media Player' }
    elseif ($path -iin @($programs,${env:ProgramFiles(x86)} | Where-Object {$_} | ForEach-Object {Join-Path $_ 'Microsoft\Edge\Application\msedge.exe'})) { 'Edge' }
    elseif ($path -iin @($programs,${env:ProgramFiles(x86)} | Where-Object {$_} | ForEach-Object {Join-Path $_ 'Google\Chrome\Application\chrome.exe'})) { 'Chrome' }
    else { return $null }
  if ($frameStarted -and $app -ne 'Calculator') { return $null }
  if ($app -eq 'Calculator' -and !$frameStarted -and [JarvisControl]::IsCoreWindow($handle)) { return $null }
  $title = [JarvisControl]::Title($handle)
  if ($title -match 'Claude|Codex|Jarvis|password|credential|secret|token|비밀번호|금융|결제|인증') { return $null }
  $instance = Get-CimInstance Win32_Process -Filter ('ProcessId='+$id)
  if (!$instance) { return $null }
  $owner = Invoke-CimMethod -InputObject $instance -MethodName GetOwnerSid
  if ($owner.ReturnValue -ne 0 -or $owner.Sid -ne $sid) { return $null }
  $hash = [Security.Cryptography.SHA256]::Create()
  try { $fingerprint = [Convert]::ToBase64String($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes($title))) }
  finally { $hash.Dispose() }
  return @{app=$app; pid=$id; hwnd=[string]$handle.ToInt64(); path=$path; session=$process.SessionId;
    started=[string]$process.StartTime.ToUniversalTime().Ticks; titleHash=$fingerprint;
    framePid=$framePid; frameStarted=$frameStarted; uiaHwnd=[string]$uiaHandle.ToInt64()}
}

function Matches-Core($target,$expected) {
  if (!$target -or !$expected -or $target.app -ne 'Calculator' -or $expected.app -ne 'Calculator' -or
      !$target.frameStarted -or !$expected.frameStarted) { return $false }
  foreach ($field in 'pid','path','session','started','titleHash','uiaHwnd') {
    if ($target[$field] -cne $expected.$field) { return $false }
  }
  return $true
}

function Rebind-Calculator($expected) {
  if (!$expected -or $expected.app -ne 'Calculator' -or !$expected.frameStarted) { return $null }
  $core=[IntPtr]([long]$expected.uiaHwnd)
  if (![JarvisControl]::IsCoreWindow($core) -or [JarvisControl]::Pid($core) -ne [int]$expected.pid) { return $null }
  $top=[JarvisControl]::GetAncestor($core,2)
  if ($top -and $top -ne $core) {
    $target=Identify $top ([int]$expected.pid)
    if (Matches-Core $target $expected) { return $target }
    return $null
  }
  $frame=[IntPtr]([long]$expected.hwnd)
  if (![JarvisControl]::IsFrameWindow($frame) -or ![JarvisControl]::IsIconic($frame) -or
      [JarvisControl]::Pid($frame) -ne [int]$expected.framePid -or [JarvisControl]::HasCoreWindow($frame)) { return $null }
  $title=[JarvisControl]::Title($frame)
  $hash=[Security.Cryptography.SHA256]::Create()
  try { $fingerprint=[Convert]::ToBase64String($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes($title))) }
  finally { $hash.Dispose() }
  if ($fingerprint -cne $expected.titleHash) { return $null }
  $process=Get-Process -Id ([int]$expected.pid) -ErrorAction SilentlyContinue
  $hostProcess=Get-Process -Id ([int]$expected.framePid) -ErrorAction SilentlyContinue
  $calculatorPath='^'+[regex]::Escape((Join-Path $programs 'WindowsApps'))+'\\Microsoft\.WindowsCalculator_[\d.]+_(x64|x86|arm64)__8wekyb3d8bbwe\\CalculatorApp\.exe$'
  if (!$process -or !$hostProcess -or $process.SessionId -ne $own.SessionId -or $hostProcess.SessionId -ne $own.SessionId -or
      $process.SessionId -ne $expected.session -or $process.Path -cne $expected.path -or $process.Path -cnotmatch $calculatorPath -or
      $hostProcess.Path -ine (Join-Path $windowsDir 'System32\ApplicationFrameHost.exe') -or
      [string]$process.StartTime.ToUniversalTime().Ticks -cne $expected.started -or
      [string]$hostProcess.StartTime.ToUniversalTime().Ticks -cne $expected.frameStarted) { return $null }
  foreach ($id in $process.Id,$hostProcess.Id) {
    $instance=Get-CimInstance Win32_Process -Filter ('ProcessId='+$id)
    if (!$instance) { return $null }
    $owner=Invoke-CimMethod -InputObject $instance -MethodName GetOwnerSid
    if ($owner.ReturnValue -ne 0 -or $owner.Sid -ne $sid) { return $null }
  }
  if ([JarvisControl]::Pid($core) -ne $process.Id -or [JarvisControl]::Pid($frame) -ne $hostProcess.Id -or
      [JarvisControl]::GetAncestor($core,2) -ne $core -or [JarvisControl]::HasCoreWindow($frame) -or
      ![JarvisControl]::IsIconic($frame)) { return $null }
  return @{app='Calculator';pid=$process.Id;hwnd=[string]$frame.ToInt64();path=$process.Path;session=$process.SessionId;
    started=$expected.started; titleHash=$fingerprint;framePid=$hostProcess.Id;frameStarted=$expected.frameStarted;
    uiaHwnd=[string]$core.ToInt64();detached=$true}
}

function Same-Window {
  try {
    $target = Identify $handle ([int]$request.target.pid)
    foreach ($field in 'app','pid','hwnd','path','session','started','titleHash','framePid','frameStarted','uiaHwnd') {
      if (!$target -or $target[$field] -cne $request.identity.$field) { return $false }
    }
    return $true
  } catch { return $false }
}
function Rect-Of($handle) {
  $rect = New-Object JarvisControl+Rect
  if (![JarvisControl]::GetWindowRect($handle,[ref]$rect)) { throw 'No rectangle' }
  return $rect
}
function Guard {
  if (!(Same-Window)) { throw 'Window changed' }
  Check-Cancel
}
function Single-EditorTab {
  Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
  $window=[Windows.Automation.AutomationElement]::FromHandle($handle)
  $filter=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty,[Windows.Automation.ControlType]::TabItem)
  $tabs=$window.FindAll([Windows.Automation.TreeScope]::Descendants,$filter)
  if ($window.Current.ProcessId -ne $request.identity.pid) { return $false }
  if ($tabs.Count -eq 0) { return $request.identity.path -ieq (Join-Path $env:SystemRoot 'System32\notepad.exe') }
  return $tabs.Count -eq 1 -and !$tabs[0].Current.IsOffscreen -and $tabs[0].Current.ProcessId -eq $request.identity.pid
}
function Monitors {
  Add-Type -AssemblyName System.Windows.Forms
  return @([Windows.Forms.Screen]::AllScreens | Sort-Object DeviceName)
}

if ($request.action -eq 'windows') {
  $rows = @([JarvisControl]::Windows() | Select-Object -First 150 | ForEach-Object {
    Check-Cancel
    $match = Identify $_ 0
    if ($match) { @{app=$match.app; pid=$match.pid; hwnd=$match.hwnd; started=$match.started;
      minimized=[JarvisControl]::IsIconic($_); maximized=[JarvisControl]::IsZoomed($_)} }
  })
  Write-Result @{windows=$rows}; return
}
if ($request.action -eq 'monitors') {
  $index=0
  $monitors = @(Monitors | ForEach-Object { $index++; @{index=$index;width=$_.Bounds.Width;height=$_.Bounds.Height;primary=$_.Primary} })
  Write-Result @{monitors=$monitors}; return
}
if ($request.action -eq 'calculatorPresence') {
  $present=@(Get-Process CalculatorApp,calc -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $own.SessionId }).Count -gt 0
  Write-Result @{present=$present}; return
}
if ($request.action -in 'volume','volumeRead') {
  $level = if ($request.action -eq 'volume') { [int]$request.volume } else { -1 }
  if ($level -lt -1 -or $level -gt 100) { throw 'Invalid volume' }
  Check-Cancel
  $actual = [JarvisControl]::Audio($level, [Func[bool]]{ $cancel.IsCompleted })
  $status = if ($level -eq -1 -or $actual -eq $level) { 'verified' } else { 'unconfirmed' }
  Write-Result @{status=$status; volume=$actual}; return
}

$handle = [IntPtr]([long]$request.target.hwnd)
if ($request.action -eq 'recoverCalculator') {
  if ([int]$request.target.pid -ne [int]$request.identity.pid) { Write-Result @{identity=$null}; return }
  Write-Result @{identity=(Rebind-Calculator $request.identity)}; return
}
if ($request.action -eq 'identify') {
  Write-Result @{identity=(Identify $handle ([int]$request.target.pid))}; return
}
$result = @{status='unconfirmed'}
if ($request.action -in 'focus','minimize','maximize','restore','close') {
  $expected=$request.identity
  $calculator=$expected.app -eq 'Calculator' -and $expected.frameStarted
  $verified=$null
  if ($calculator) {
    if ([int]$request.target.pid -ne [int]$expected.pid) { Write-Result @{status='blocked'}; return }
    $verified=Rebind-Calculator $expected
    if (!$verified) { Write-Result @{status='blocked'}; return }
    $handle=[IntPtr]([long]$verified.hwnd)
    if ($request.action -eq 'close' -and $verified.detached) {
      Check-Cancel
      [void][JarvisControl]::ShowWindowAsync($handle,9)
      for ($i=0; $i -lt 12; $i++) {
        Check-Cancel
        $verified=Rebind-Calculator $expected
        if ($verified -and !$verified.detached) { break }
        Start-Sleep -Milliseconds 75
      }
      if (!$verified -or $verified.detached) { Write-Result $result; return }
      $handle=[IntPtr]([long]$verified.hwnd)
    }
    Check-Cancel
  } else { Guard }
  switch ($request.action) {
    'focus' {
      if ([JarvisControl]::IsIconic($handle)) { [void][JarvisControl]::ShowWindowAsync($handle,9) }
      [void][JarvisControl]::SetForegroundWindow($handle)
    }
    'minimize' { [void][JarvisControl]::ShowWindowAsync($handle,6) }
    'maximize' { [void][JarvisControl]::ShowWindowAsync($handle,3) }
    'restore' { [void][JarvisControl]::ShowWindowAsync($handle,9) }
    'close' {
      if ($expected.app -eq 'Notepad') {
        if (!(Single-EditorTab)) { Write-Result @{status='blocked'}; return }
        Guard
      }
      if ($calculator -and ([JarvisControl]::CoreWindow($handle) -ne [IntPtr]([long]$expected.uiaHwnd) -or
          [JarvisControl]::Pid([IntPtr]([long]$expected.uiaHwnd)) -ne [int]$expected.pid)) { Write-Result @{status='blocked'}; return }
      [void][JarvisControl]::PostMessageW($handle,0x10,[IntPtr]::Zero,[IntPtr]::Zero)
    }
  }
  for ($i=0; $i -lt 12; $i++) {
    Check-Cancel
    $done = switch ($request.action) {
      'focus' { [JarvisControl]::GetForegroundWindow() -eq $handle }
      'minimize' { [JarvisControl]::IsIconic($handle) }
      'maximize' { [JarvisControl]::IsZoomed($handle) -and ![JarvisControl]::IsIconic($handle) }
      'restore' { ![JarvisControl]::IsZoomed($handle) -and ![JarvisControl]::IsIconic($handle) }
      'close' {
        (!$calculator -and ![JarvisControl]::IsWindow($handle)) -or
        ($calculator -and ![JarvisControl]::IsWindow([IntPtr]([long]$expected.uiaHwnd)) -and
          (![JarvisControl]::IsWindow($handle) -or [JarvisControl]::Pid($handle) -ne [int]$verified.framePid))
      }
    }
    if ($done) {
      if ($request.action -eq 'close') { $result.status='verified'; break }
      if (!$calculator -and (Same-Window)) { $result.status='verified'; break }
      if ($calculator) {
        $rebound=Rebind-Calculator $expected
        if ($rebound -and ($request.action -eq 'minimize' -or !$rebound.detached)) { $result.status='verified'; break }
      }
    }
    if ($calculator -and $request.action -ne 'close' -and ![JarvisControl]::IsWindow($handle)) {
      $rebound=Rebind-Calculator $expected
      if ($rebound) { $handle=[IntPtr]([long]$rebound.hwnd) }
    }
    Start-Sleep -Milliseconds 75
  }
  Write-Result $result; return
}
if (!(Same-Window)) { Write-Result @{status='blocked'}; return }
if ([JarvisControl]::IsIconic($handle)) { Write-Result @{status='blocked'}; return }
if ($request.action -in 'mouse','type') {
  $watch = [Diagnostics.Stopwatch]::StartNew()
  while ([JarvisControl]::GetForegroundWindow() -ne $handle) {
    Guard
    if ($watch.ElapsedMilliseconds -ge 5000) { Write-Result @{status='blocked'}; return }
    Start-Sleep -Milliseconds 100
  }
}
if ($request.action -in 'move','resize','drag') {
  if ([JarvisControl]::IsZoomed($handle)) { Write-Result @{status='blocked'}; return }
  $current = Rect-Of $handle
  $screens = @(Monitors)
  $screen = [Windows.Forms.Screen]::FromHandle($handle)
  $width = $current.Right-$current.Left; $height = $current.Bottom-$current.Top
  if ($request.action -eq 'move') {
    $index = [int]$request.monitor-1
    if ($index -lt 0 -or $index -ge $screens.Length) { Write-Result @{status='blocked'}; return }
    $screen = $screens[$index]
    $width = [Math]::Min($screen.WorkingArea.Width,$width)
    $height = [Math]::Min($screen.WorkingArea.Height,$height)
  } elseif ($request.action -eq 'resize') {
    $width = [int]$request.width; $height = [int]$request.height
  }
  $area = $screen.WorkingArea
  if ($width -lt 160 -or $height -lt 110 -or $width -gt $area.Width -or $height -gt $area.Height) { Write-Result @{status='blocked'}; return }
  $x = [Math]::Max($area.Left,[Math]::Min($current.Left,$area.Right-$width))
  $y = [Math]::Max($area.Top,[Math]::Min($current.Top,$area.Bottom-$height))
  if ($request.action -eq 'drag') {
    $x=$current.Left+[int]$request.dx; $y=$current.Top+[int]$request.dy
    if ($x -lt $area.Left -or $y -lt $area.Top -or $x+$width -gt $area.Right -or $y+$height -gt $area.Bottom) { Write-Result @{status='blocked'}; return }
  }
  Guard
  if ([JarvisControl]::SetWindowPos($handle,[IntPtr]::Zero,$x,$y,$width,$height,0x14)) {
    $after = Rect-Of $handle
    if ((Same-Window) -and $after.Left -eq $x -and $after.Top -eq $y -and $after.Right-$after.Left -eq $width -and $after.Bottom-$after.Top -eq $height -and
        [Windows.Forms.Screen]::FromHandle($handle).DeviceName -eq $screen.DeviceName) { $result.status='verified' }
  }
  Write-Result $result; return
}
if ($request.action -eq 'mouse') {
  $rect = Rect-Of $handle
  $relativeX = [int]$request.x; $relativeY = [int]$request.y
  $point = New-Object JarvisControl+Point
  $point.X = $rect.Left+$relativeX; $point.Y = $rect.Top+$relativeY
  Guard
  if ($relativeX -ge 0 -and $relativeY -ge 0 -and $point.X -lt $rect.Right -and $point.Y -lt $rect.Bottom -and
      [JarvisControl]::GetForegroundWindow() -eq $handle -and
      [JarvisControl]::GetAncestor([JarvisControl]::WindowFromPoint($point),2) -eq $handle -and
      [JarvisControl]::SetCursorPos($point.X,$point.Y)) {
    $after = New-Object JarvisControl+Point
    if ([JarvisControl]::GetCursorPos([ref]$after) -and (Same-Window) -and $after.X -eq $point.X -and $after.Y -eq $point.Y) { $result.status='verified' }
  }
  Write-Result $result; return
}

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$root = [Windows.Automation.AutomationElement]::FromHandle([IntPtr]([long]$request.identity.uiaHwnd))
$walker = [Windows.Automation.TreeWalker]::ControlViewWalker
$app = $request.identity.app
function Elements {
  $queue = [Collections.Generic.Queue[object]]::new()
  $queue.Enqueue($root)
  for ($i=0; $queue.Count -and $i -lt 180; $i++) {
    Check-Cancel
    $node = $queue.Dequeue()
    try {
      $current = $node.Current
      if ($current.ProcessId -ne [int]$request.target.pid -or $current.IsPassword -or $current.IsOffscreen) { continue }
      $node
      if ($current.ControlType.Id -in 50004,50030) { continue }
      $child=$walker.GetFirstChild($node)
      while ($child -and $queue.Count -lt 180) { $queue.Enqueue($child); $child=$walker.GetNextSibling($child) }
    } catch {}
  }
}
function Safe-Button($item) {
  if ($item.ControlType.Id -ne 50000 -or !$item.IsEnabled) { return $false }
  if ($app -eq 'Calculator') { return $item.Name -match '^(?:[0-9]|제로|일|이|삼|사|오|육|칠|팔|구|Zero|One|Two|Three|Four|Five|Six|Seven|Eight|Nine|Plus|Minus|Multiply|Divide|Equals|더하기|빼기|곱하기|나누기|등호)$' }
  if ($app -eq 'Media Player') { return $item.Name -in 'Play','Pause','재생','일시 정지' }
  return $app -eq 'Notepad' -and $item.Name -in 'Find','찾기'
}
function Find-Box {
  @(Elements | Where-Object { $_.Current.ControlType.Id -eq 50004 -and $_.Current.IsEnabled -and
      $_.Current.Name -in 'Find','찾기','Find what','찾을 내용' -and $_.Current.AutomationId -ne '' })
}

function Calculator-Display {
  $items=@(Elements | Where-Object { $_.Current.AutomationId -ceq 'CalculatorResults' })
  if ($items.Count -ne 1) { return $null }
  $item=$items[0]
  $current=$item.Current
  if ($current.ProcessId -ne [int]$request.target.pid -or $current.IsOffscreen -or $current.IsPassword -or
      !$current.Name -or $current.Name.Length -gt 96 -or $current.Name -notmatch '\p{Nd}') { return $null }
  $runtime=@($item.GetRuntimeId())
  if (!$runtime.Length -or $null -eq $runtime[0]) { return $null }
  return @{runtime=($runtime -join ':'); value=$current.Name}
}

function Calculator-Digit($item,$name) {
  if ($item.ProcessId -ne [int]$request.target.pid -or $item.IsOffscreen -or $item.IsPassword -or
      $item.ControlType.Id -ne 50000 -or !$item.IsEnabled -or $item.AutomationId -cnotmatch '^num[0-9]Button$') { return $false }
  return $item.Name -ceq $name -or ($name -cmatch '^[0-9]$' -and $item.AutomationId -ceq ('num'+$name+'Button'))
}

function Capture-Layout($rect) {
  $items = [Collections.Generic.Dictionary[string,object]]::new([StringComparer]::Ordinal)
  $width=$rect.Right-$rect.Left; $height=$rect.Bottom-$rect.Top
  foreach ($button in @(Elements)) {
    $current=$button.Current
    if (!(Safe-Button $current) -or $current.IsPassword -or $current.IsOffscreen -or $current.ProcessId -ne [int]$request.target.pid) { continue }
    $b=$current.BoundingRectangle
    $x=[int]([Math]::Ceiling($b.Left)-$rect.Left+2); $y=[int]([Math]::Ceiling($b.Top)-$rect.Top+2)
    $w=[int]([Math]::Floor($b.Width)-4); $h=[int]([Math]::Floor($b.Height)-4)
    if ($w -lt 5 -or $h -lt 5 -or $w -gt 160 -or $h -gt 100 -or $x -lt 0 -or $y -lt 0 -or $x+$w -gt $width -or $y+$h -gt $height) { continue }
    $runtime=@($button.GetRuntimeId())
    if (!$runtime.Length -or $null -eq $runtime[0]) { throw 'Button identity unavailable' }
    $items.Add(($runtime -join ':'),[ordered]@{
      runtime=$runtime; automationId=$current.AutomationId; name=$current.Name; type=$current.ControlType.Id;
      bounds=@($b.Left,$b.Top,$b.Width,$b.Height); crop=@($x,$y,$w,$h)
    })
  }
  $buttons=@($items.Keys | Sort-Object | ForEach-Object { $items[$_] })
  return @{buttons=$buttons; fingerprint=(ConvertTo-Json -Compress -Depth 5 -InputObject @($rect.Left,$rect.Top,$rect.Right,$rect.Bottom,$buttons))}
}

if ($request.action -eq 'vision') {
  if ($app -notin 'Calculator','Notepad') { Write-Result @{status='blocked'}; return }
  Add-Type -AssemblyName System.Drawing
  $rect = Rect-Of $handle
  $width=$rect.Right-$rect.Left; $height=$rect.Bottom-$rect.Top
  if ($width -le 0 -or $height -le 0 -or $width -gt 2500 -or $height -gt 1800) { Write-Result @{status='blocked'}; return }
  $before=Capture-Layout $rect
  if (!$before.buttons.Length) { Write-Result @{status='blocked'}; return }
  $source = [Drawing.Bitmap]::new($width,$height)
  $masked = [Drawing.Bitmap]::new($width,$height)
  $capture = [Drawing.Graphics]::FromImage($source)
  $paint = [Drawing.Graphics]::FromImage($masked)
  $bytes = [IO.MemoryStream]::new()
  try {
    Guard
    $dc=$capture.GetHdc()
    try { $printed=[JarvisControl]::PrintWindow($handle,$dc,2) }
    finally { $capture.ReleaseHdc($dc) }
    if (!$printed -or !(Same-Window)) { Write-Result $result; return }
    $after=Capture-Layout (Rect-Of $handle)
    if ($after.fingerprint -cne $before.fingerprint -or !(Same-Window)) { Write-Result $result; return }
    $paint.Clear([Drawing.Color]::Black)
    foreach ($button in $before.buttons) {
      $x,$y,$w,$h=$button.crop
      $safe=[Drawing.Rectangle]::new($x,$y,$w,$h)
      $paint.DrawImage($source,$safe,$safe,[Drawing.GraphicsUnit]::Pixel)
    }
    Check-Cancel
    if (!(Same-Window)) { Write-Result $result; return }
    $masked.Save($bytes,[Drawing.Imaging.ImageFormat]::Png)
    if ($bytes.Length -lt 24 -or $bytes.Length -gt 650000) { Write-Result $result; return }
    $regions=@()
    $sha=[Security.Cryptography.SHA256]::Create()
    try {
      foreach ($button in $before.buttons) {
        $region=[Drawing.Rectangle]::new($button.crop[0],$button.crop[1],$button.crop[2],$button.crop[3])
        $part=$masked.Clone($region,$masked.PixelFormat)
        $buffer=[IO.MemoryStream]::new()
        try {
          $part.Save($buffer,[Drawing.Imaging.ImageFormat]::Png)
          $regions+=@{box=$button.crop; digest=[Convert]::ToBase64String($sha.ComputeHash($buffer.ToArray()))}
        } finally { $buffer.Dispose(); $part.Dispose() }
      }
    } finally { $sha.Dispose() }
    Guard
    $result=@{status='verified'; regions=$regions; png=[Convert]::ToBase64String($bytes.ToArray())}
  } finally { $bytes.Dispose(); $paint.Dispose(); $capture.Dispose(); $masked.Dispose(); $source.Dispose() }
  Write-Result $result; return
}

if ($request.action -eq 'scroll') {
  if ($app -ne 'Notepad' -or $request.direction -notin 'up','down') { Write-Result @{status='blocked'}; return }
  $items = @(Elements | Where-Object { $p=$null; $_.TryGetCurrentPattern([Windows.Automation.ScrollPattern]::Pattern,[ref]$p) -and $p.Current.VerticallyScrollable })
  if ($items.Length -eq 1) {
    $pattern=$items[0].GetCurrentPattern([Windows.Automation.ScrollPattern]::Pattern)
    $before=$pattern.Current.VerticalScrollPercent
    $amount=if ($request.direction -eq 'up') { 'SmallDecrement' } else { 'SmallIncrement' }
    Guard
    $pattern.Scroll('NoAmount',$amount)
    if ((Same-Window) -and $pattern.Current.VerticalScrollPercent -ne $before) { $result.status='verified' }
  }
} elseif ($request.action -eq 'type') {
  if ($app -ne 'Notepad' -or $request.value -isnot [string] -or $request.value.Length -gt 800) { Write-Result @{status='blocked'}; return }
  $items = @(Elements | Where-Object { $_.Current.ControlType.Id -eq 50030 -and $_.Current.IsEnabled })
  if ($items.Length -eq 1) {
    $editor = $items[0]
    $pattern = $null
    if ($editor.TryGetCurrentPattern([Windows.Automation.ValuePattern]::Pattern,[ref]$pattern) -and !$pattern.Current.IsReadOnly) {
      Guard
      if (!(Single-EditorTab)) { Write-Result @{status='blocked'}; return }
      Guard
      if ($editor.Current.ProcessId -ne [int]$request.target.pid -or $editor.Current.IsPassword -or $pattern.Current.Value -cne '') { Write-Result @{status='blocked'}; return }
      if ([JarvisControl]::GetForegroundWindow() -ne $handle) { Write-Result @{status='blocked'}; return }
      $pattern.SetValue([string]$request.value)
      if ([JarvisControl]::Pid($handle) -eq $request.identity.framePid -and $pattern.Current.Value -ceq $request.value) { $result.status='verified' }
    }
  }
} elseif ($request.action -eq 'input') {
  if ($app -ne 'Notepad' -or $request.value -notmatch '^[\p{L}\p{N} .,_-]{1,64}$') { Write-Result @{status='blocked'}; return }
  $items=@(Find-Box)
  if ($items.Length -eq 1) {
    $pattern=$items[0].GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern)
    if (!$pattern.Current.IsReadOnly) {
      Guard
      $pattern.SetValue([string]$request.value)
      if ((Same-Window) -and $pattern.Current.Value -ceq $request.value) { $result.status='verified' }
    }
  }
} elseif ($request.action -eq 'find') {
  if ($app -ne 'Notepad') { Write-Result @{status='blocked'}; return }
  Guard
  $open=@(Find-Box)
  if ($open.Count -eq 1 -and (Same-Window)) { Write-Result @{status='already'}; return }
  if ($open.Count) { Write-Result @{status='blocked'}; return }
  $buttons=@(Elements | Where-Object { Safe-Button $_.Current })
  if ($buttons.Count -ne 1) { Write-Result @{status='blocked'}; return }
  $button=$buttons[0]
  $pattern=$null
  if (!$button.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern,[ref]$pattern)) { Write-Result @{status='blocked'}; return }
  if (@(Find-Box).Length) { Write-Result $result; return }
  Guard
  $current=$button.Current
  if (!(Safe-Button $current) -or $current.IsPassword -or $current.IsOffscreen -or $current.ProcessId -ne [int]$request.target.pid) {
    Write-Result @{status='blocked'}; return
  }
  Check-Cancel
  $pattern.Invoke()
  for ($i=0; $i -lt 8; $i++) {
    Check-Cancel
    if (@(Find-Box).Length -eq 1 -and (Same-Window)) { $result.status='verified'; break }
    Start-Sleep -Milliseconds 50
  }
} elseif ($request.action -eq 'button' -and $app -eq 'Calculator' -and
    $request.button -notin 'Plus','Minus','Multiply','Divide','Equals','더하기','빼기','곱하기','나누기','등호') {
  $name=[string]$request.button
  $items=@(Elements | Where-Object { Calculator-Digit $_.Current $name })
  if ($items.Count -ne 1) { Write-Result @{status='blocked'}; return }
  $button=$items[0]
  $pattern=$null
  if (!$button.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern,[ref]$pattern)) { Write-Result $result; return }
  Guard
  $before=Calculator-Display
  if (!$before -or !(Calculator-Digit $button.Current $name)) { Write-Result $result; return }
  $digit=([string]$button.Current.AutomationId).Substring(3,1)
  Guard
  if (!(Calculator-Digit $button.Current $name) -or $button.Current.AutomationId -cne ('num'+$digit+'Button')) {
    Write-Result $result; return
  }
  Check-Cancel
  $pattern.Invoke()
  for ($i=0;$i -lt 8;$i++) {
    Check-Cancel
    $after=Calculator-Display
    if (!$after -or $after.runtime -cne $before.runtime) { break }
    if ($after.value -cne $before.value) {
      $digits=[regex]::Matches($after.value,'\p{Nd}')
      if ($digits.Count -and $digits[$digits.Count-1].Value -ceq $digit -and (Same-Window)) { $result.status='verified' }
      break
    }
    Start-Sleep -Milliseconds 50
  }
} elseif ($request.action -in 'button','media') {
  if ($request.action -eq 'media' -and $app -ne 'Media Player') { Write-Result @{status='blocked'}; return }
  $names = if ($request.action -eq 'button') { @([string]$request.button) }
    elseif ($request.play) { @('Play','재생') } else { @('Pause','일시 정지') }
  $items=@(Elements | Where-Object { (Safe-Button $_.Current) -and $_.Current.Name -cin $names })
  if ($items.Length -eq 1) {
    $item=$items[0]
    $pattern=$item.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern)
    Guard
    if (!(Safe-Button $item.Current) -or $item.Current.ProcessId -ne [int]$request.target.pid -or $item.Current.Name -cnotin $names) { Write-Result $result; return }
    $pattern.Invoke()
    if ((Same-Window) -and (($app -eq 'Notepad' -and @(Find-Box).Length -eq 1) -or
        ($app -eq 'Media Player' -and $item.Current.Name -cnotin $names))) { $result.status='verified' }
  }
} else { $result.status='blocked' }
Write-Result $result

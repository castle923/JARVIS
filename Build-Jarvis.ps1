param([switch]$StageOnly)
$ErrorActionPreference = 'Stop'
$target = Join-Path $PSScriptRoot 'Jarvis'
$exe = Join-Path $target 'Jarvis.exe'
if (!$StageOnly -and (Get-Process -Name Jarvis -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe })) {
    throw 'Close Jarvis before building.'
}
if (-not (Test-Path -LiteralPath $exe)) {
    $zip = Get-ChildItem -LiteralPath "$env:LOCALAPPDATA\electron\Cache" -Recurse -File -Filter 'electron-v45.2.3-win32-x64.zip' | Select-Object -First 1
    if (-not $zip -or (Get-FileHash -LiteralPath $zip.FullName -Algorithm SHA256).Hash -ne '489CD061908E697394B004298BF5FFD345C935D10E8CA197BA819F019AB2DEC0') {
        throw 'Cannot find the verified Electron 45.2.3 x64 archive.'
    }
    if (Test-Path -LiteralPath $target) { throw 'Unexpected directory at the runtime path.' }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [System.IO.Compression.ZipFile]::ExtractToDirectory($zip.FullName, $target)
    Rename-Item -LiteralPath (Join-Path $target 'electron.exe') -NewName 'Jarvis.exe'
}
node (Join-Path $PSScriptRoot 'startup-ui/node_modules/typescript/bin/tsc') --project (Join-Path $PSScriptRoot 'startup-ui')
if ($LASTEXITCODE) {throw 'Startup UI typecheck failed'}
node (Join-Path $PSScriptRoot 'startup-ui/build.mjs')
if ($LASTEXITCODE) {throw 'Startup UI build failed'}
$dest = if ($StageOnly) { Join-Path $PSScriptRoot 'evidence\mods6\staged-app' } else { Join-Path $target 'resources\app' }
[void][System.IO.Directory]::CreateDirectory($dest)
if (!$StageOnly) {
    $obsolete = Join-Path $dest 'figure.js'
    $archive = Join-Path $PSScriptRoot 'evidence\v2161\previous-source\installed-figure.js'
    if (Test-Path -LiteralPath $obsolete -PathType Leaf) {
        if ((Resolve-Path -LiteralPath $obsolete).Path -ne (Join-Path $PSScriptRoot 'Jarvis\resources\app\figure.js')) { throw 'Unexpected path' }
        [void][System.IO.Directory]::CreateDirectory((Split-Path -Parent $archive))
        Move-Item -LiteralPath $obsolete -Destination $archive
    }
}
foreach ($file in 'package.json','main.cjs','online.cjs','ponytail-mcp.cjs','live-models.cjs','budget.cjs','agent-journal.cjs','performance.cjs','local-router.cjs','goals.cjs','project-memory.cjs','resource-ledger.cjs','artifacts.cjs','scheduler.cjs','local-speed.cjs','conversation.cjs','markdown.js','live-settings.js','live.cjs','live-check.cjs','live-route.cjs','developer.cjs','dev-git.cjs','dev-index.cjs','dev-flow.cjs','dev-graph.cjs','dev-record.cjs','dev-ast.py','dev-model.cjs','dev-workspace.cjs','dev-diff.cjs','dev-stream.cjs','dev-runner.cjs','dev-sandbox.py','dev-exe.cjs','tasks.cjs','planner.cjs','catalog.cjs','media.cjs','portable.cjs','portable.ps1','work.cjs','monitor.js','dictation.js','documents.cjs','pc-apps.cjs','control.cjs','control.ps1','sheet.cjs','organizer.cjs','integrations.cjs','browser.cjs','speaker.js','wake.js','preload.cjs','api.cjs','backend.cjs','voice.cjs','speech.cjs','supertonic.py','windows.cjs','win-system.cjs','win-files.cjs','win-project.cjs','win-screen.cjs','win-tools.cjs','lab.cjs','lab-engine.cjs','Ultron.html','index.html','style.css','app.js','boot.js','boot-core.js','hologram.js','core-tokens.js','boot-network.js','boot.css','startup.css','dashboard.js','transmission.js','folders.cjs','folder-dock.js','dashboard.css') {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot "desktop\$file") -Destination $dest
}
if ($StageOnly) { Write-Output $dest } else { Write-Output $exe }

'use strict';

const { spawn, execFile } = require('node:child_process');
const ledger=require('./resource-ledger.cjs');
const { join } = require('node:path');
const { createInterface } = require('node:readline');
const { promisify } = require('node:util');
const { setTimeout: wait } = require('node:timers/promises');

const system = join(process.env.SystemRoot || 'C:\\Windows', 'System32');
const powershell = join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const wsl = join(system, 'wsl.exe');
const listenerCheck = String.raw`
$ErrorActionPreference = 'Stop'
$wslPath = [regex]::Escape((Join-Path $env:ProgramFiles 'WSL'))
$systemPath = [regex]::Escape((Join-Path $env:SystemRoot 'System32'))
$storePath = [regex]::Escape((Join-Path $env:ProgramFiles 'WindowsApps'))
$wslExe = '^(?:' + $wslPath + '|' + $systemPath + '|' + $storePath + '\\MicrosoftCorporationII\.WindowsSubsystemForLinux_[^\\]+)\\(?:wslrelay|wslhost|wslservice)\.exe$'
$listeners = Get-CimInstance -Namespace 'root/StandardCimv2' -ClassName 'MSFT_NetTCPConnection' -Filter 'State = 2 AND (LocalPort = 18743 OR LocalPort = 18744)' | Where-Object {
    $_.LocalAddress -in '127.0.0.1', '0.0.0.0', '::', '::ffff:127.0.0.1'
}
foreach ($listener in $listeners) {
    $owner = Get-Process -Id $listener.OwningProcess -ErrorAction SilentlyContinue
    if ($listener.LocalAddress -ne '127.0.0.1' -or $owner.Path -notmatch $wslExe) {
        [Console]::WriteLine('UNKNOWN')
        exit 0
    }
    [Console]::WriteLine($listener.LocalPort)
}
`;

async function checkListeners(ready) {
  const { stdout } = await promisify(execFile)(powershell, [
    '-NoProfile', '-NonInteractive', '-Command', listenerCheck,
  ], { windowsHide: true, timeout: 10000 });
  const ports = stdout.trim().split(/\r?\n/).filter(Boolean);
  if (ports.some((port) => port !== '18743' && port !== '18744')) {
    throw new Error('다른 프로그램이 OpenJarvis 포트를 사용 중이거나 소유권을 확인할 수 없습니다.');
  }
  return !ready || (ports.includes('18743') && ports.includes('18744'));
}

function createBackend({ spawnProcess = spawn, verifyListeners = checkListeners,
  startupMs = 300000, shutdownMs = 30000, retryMs = 350 } = {}) {
  let active;

  function start(root, onStage, onLost) {
    if (active) {
      if (active.stopping) return Promise.reject(new Error('OpenJarvis를 종료하는 중입니다.'));
      return active.ready;
    }

    const state = { stopping: false, started: false };
    const ready = Promise.withResolvers();
    const closed = Promise.withResolvers();
    state.ready = ready.promise;
    state.closed = closed.promise;
    active = state;
    const cancelled = new Error('OpenJarvis 시작이 취소되었습니다.');

    function requestStop(error) {
      if (state.stopping) return;
      state.stopping = true;
      clearTimeout(timer);
      ready.reject(error);
      state.child?.stdin.end();
    }

    function finish(error) {
      clearTimeout(timer);
      active = undefined;
      closed.resolve();
      if (!state.started) ready.reject(error || cancelled);
      else if (!state.stopping) onLost(error?.message || 'OpenJarvis WSL 세션이 종료되었습니다.');
    }

    const timer = setTimeout(() => {
      requestStop(new Error('OpenJarvis의 시작 시간이 초과되었습니다.'));
    }, startupMs);
    state.requestStop = () => requestStop(cancelled);

    void (async () => {
      try {
        onStage('starting');
        await verifyListeners(false);
        if (state.stopping) {
          finish();
          return;
        }
        const child = spawnProcess(wsl, ['-d', 'Ubuntu-24.04', '--cd', root,
          '--exec', '/usr/bin/python3', './desktop/session.py'], {
          windowsHide: true, cwd: root, stdio: ['pipe', 'pipe', 'ignore'],
        });
        ledger.track(child,'wsl-backend');
        state.child = child;
        let failure;
        let confirming = false;
        child.stdin.on('error', () => {});
        child.on('error', () => { failure = new Error('WSL 실행기를 시작할 수 없습니다.'); });
        child.once('close', () => finish(failure));
        const lines = createInterface({ input: child.stdout });
        lines.on('line', (line) => {
          if (state.stopping) return;
          let message;
          try { message = JSON.parse(line); } catch { return; }
          if (!message || typeof message !== 'object') return;
          if (message.event === 'stage' && ['ollama', 'jarvis', 'attached'].includes(message.stage)) {
            onStage(message.stage);
          }
          if (message.event === 'error' && typeof message.message === 'string') {
            failure = new Error(message.message);
          }
          if (message.event !== 'ready' || confirming || typeof message.owned !== 'boolean') return;
          confirming = true;
          // Linux may be ready before Windows exposes both loopback relays.
          async function confirm() {
            const total = 8;
            for (let i = 0; i < total; i++) {
              if (active !== state || state.stopping || failure) return;
              if (await verifyListeners(true) !== false) return;
              if (active !== state || state.stopping || failure) return;
              onStage('relay', { attempt: i + 1, total });
              if (i + 1 < total) await wait(retryMs);
            }
            throw new Error('로컬 서버는 준비됐지만 Windows에 연결 포트가 열리지 않았습니다.');
          }
          void confirm().then(() => {
            if (active !== state || state.stopping || failure) return;
            clearTimeout(timer);
            state.started = true;
            ready.resolve({ owned: message.owned });
          }, error => {
            requestStop(/^[가-힣]/.test(error.message) ? error : new Error('로컬 서버 연결 포트를 확인할 수 없습니다.'));
          });
        });
      } catch (error) {
        finish(/^[가-힣]/.test(error.message) ? error : new Error('로컬 포트 또는 WSL 실행 경로를 확인할 수 없습니다.'));
      }
    })();
    return state.ready;
  }

  async function stop() {
    const state = active;
    if (!state) return;
    state.requestStop();
    let timer;
    try {
      await Promise.race([state.closed, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('OpenJarvis가 아직 종료 중입니다.')), shutdownMs);
      })]);
    } finally {
      clearTimeout(timer);
    }
  }

  return { start, stop };
}

module.exports = { ...createBackend(), createBackend };

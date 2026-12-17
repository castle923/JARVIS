'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');

const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$request = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadLine())) | ConvertFrom-Json
$speaker = New-Object System.Speech.Synthesis.SpeechSynthesizer
$stream = $null
try {
  $voices = @($speaker.GetInstalledVoices() | Where-Object {
    $_.Enabled -and $_.VoiceInfo.Culture.TwoLetterISOLanguageName -in 'ko','en'
  } | ForEach-Object { $_.VoiceInfo })
  if ($request.operation -ceq 'list') {
    $items = @($voices | ForEach-Object {
      @{ name=$_.Name; lang=$_.Culture.TwoLetterISOLanguageName; culture=$_.Culture.Name }
    })
    $json = ConvertTo-Json -InputObject $items -Compress
    [Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($json)))
    return
  }
  if ($request.operation -cne 'speak' -or $request.text -isnot [string] -or
      [string]::IsNullOrWhiteSpace($request.text) -or $request.text.Length -gt 1200 -or
      $request.lang -cnotin 'ko','en' -or $request.rate -notin -2,-1,0,1,2) {
    throw 'Invalid synthesis request'
  }
  $voice = $voices | Where-Object {
    $_.Culture.TwoLetterISOLanguageName -ceq $request.lang -and
    ($(if ($request.legacy -eq $true) { $_.Name -match 'Heami' } else { $_.Name -ceq $request.name }))
  } | Select-Object -First 1
  if (!$voice) { throw 'Requested voice and language are unavailable' }
  $speaker.SelectVoice($voice.Name)
  if ($speaker.Voice.Name -cne $voice.Name) { throw 'Voice name mismatch' }
  $speaker.Rate = [int]$request.rate
  $stream = New-Object System.IO.MemoryStream
  $speaker.SetOutputToWaveStream($stream)
  $cancel = [Console]::OpenStandardInput().ReadAsync([byte[]]::new(1),0,1)
  if ($cancel.IsCompleted) { return }
  $prompt = $speaker.SpeakAsync([string]$request.text)
  $timer = [Diagnostics.Stopwatch]::StartNew()
  while (-not $prompt.IsCompleted) {
    if ($cancel.IsCompleted -or $timer.ElapsedMilliseconds -gt 24000) {
      $speaker.SpeakAsyncCancelAll()
      if ($cancel.IsCompleted) { return }
      throw 'Speech synthesis timed out'
    }
    Start-Sleep -Milliseconds 25
  }
  $speaker.SetOutputToNull()
  [Console]::Out.Write([Convert]::ToBase64String($stream.ToArray()))
} finally {
  try { $speaker.Dispose() }
  finally { if ($stream) { $stream.Dispose() } }
}
`;

const encoded = Buffer.from(script, 'utf16le').toString('base64');
const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const rates = new Map([[.8, -2], [.9, -1], [1, 0], [1.1, 1], [1.2, 2]]);

function requestSpeech(input, signal) {
  if (signal?.aborted) return Promise.reject(new Error('Speech request cancelled.'));
  return new Promise((resolve, reject) => {
    const child = spawn(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
    });
    let output = '', settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      child.stdin.end();
      if (error) reject(error); else resolve(value);
    };
    const abort = () => finish(new Error('Speech request cancelled.'));
    const timer = setTimeout(() => finish(new Error('Windows speech request timed out.')), 30000);
    signal?.addEventListener('abort', abort, { once: true });
    child.stdout.setEncoding('ascii');
    child.stdout.on('data', chunk => {
      if (settled) return;
      output += chunk;
      if (output.length > 24 * 1024 * 1024) finish(new Error('Speech output exceeded the size limit.'));
    });
    child.stdin.on('error', () => {});
    child.on('error', () => finish(new Error('Could not start Windows speech.')));
    child.on('close', code => {
      if (code !== 0) finish(new Error('The requested Windows speech operation failed.'));
      else finish(null, Buffer.from(output.trim(), 'base64'));
    });
    if (signal?.aborted) abort();
    if (!settled) child.stdin.write(`${Buffer.from(JSON.stringify(input), 'utf8').toString('base64')}\n`);
  });
}

async function windowsVoices(signal) {
  const json = await requestSpeech({ operation: 'list' }, signal);
  return JSON.parse(json.toString('utf8')).map(({ name, lang, culture }) => {
    const label = name.replace(/^Microsoft\s+/i, '').split(' - ')[0].replace(/\s+Desktop$/i, '');
    return { id: `win:${name}`, lang, label: `${label} · Windows`, culture };
  });
}

async function synthesize(text, signal, options) {
  if (typeof text !== 'string' || !text.trim() || text.length > 1200) {
    throw new Error('Text must contain 1 to 1200 characters.');
  }
  const wav = await requestSpeech({ operation: 'speak', text, ...options }, signal);
  if (wav.length <= 44 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('Speech synthesis returned invalid WAV data.');
  }
  return new Uint8Array(wav);
}

function koreanWav(text, signal) {
  return synthesize(text, signal, { lang: 'ko', rate: 0, legacy: true });
}

async function windowsWav(text, signal, id, lang, speed = 1) {
  if (typeof id !== 'string' || !/^win:[^\x00-\x1f\x7f]{1,256}$/.test(id)) throw new Error('Invalid Windows voice ID.');
  if (lang !== 'ko' && lang !== 'en') throw new Error('Unsupported Windows voice language.');
  if (!rates.has(speed)) throw new Error('Unsupported Windows voice speed.');
  return synthesize(text, signal, { name: id.slice(4), lang, rate: rates.get(speed) });
}

module.exports = { koreanWav, windowsVoices, windowsWav };

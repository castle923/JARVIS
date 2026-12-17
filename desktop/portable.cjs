'use strict';

const { execFile, spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const { promisify } = require('node:util');

const maxBytes = 16 * 1024 * 1024;
const script = "& ([scriptblock]::Create([IO.File]::ReadAllText($env:JARVIS_PORTABLE_SCRIPT)))";
const system = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
const exe = path.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const checkFile = String.raw`
$ErrorActionPreference='Stop'
$file=$env:JARVIS_PORTABLE_FILE
$root=[IO.Path]::GetPathRoot($file)
if ([IO.DriveInfo]::new($root).DriveType -ne [IO.DriveType]::Fixed) { throw 'Local fixed drive required' }
$build=$root
foreach ($part in ($file.Substring($root.Length) -split '[\\/]')) {
  $build=[IO.Path]::Combine($build,$part)
  $attributes=[IO.File]::GetAttributes($build)
  if (($attributes -band [IO.FileAttributes]::ReparsePoint) -or ($attributes -band [IO.FileAttributes]::Offline)) { throw 'Offline or redirected path' }
}
`;
const execute = promisify(execFile);

async function snapshot(file, signal) {
  const resolved = await fs.realpath(file);
  if (path.normalize(file).toLowerCase() !== resolved.toLowerCase()) throw new Error('문서 경로를 다시 확인해 주세요.');
  const handle = await fs.open(resolved, 'r');
  try {
    const before = await handle.stat();
    if (!before.isFile() || !before.size || before.size > maxBytes) throw new Error('문서 크기가 지원 한도를 벗어났습니다.');
    const bytes = Buffer.alloc(before.size);
    let offset = 0;
    while (offset < bytes.length) {
      signal?.throwIfAborted();
      const { bytesRead } = await handle.read(bytes, offset, Math.min(256 * 1024, bytes.length - offset), offset);
      if (!bytesRead) throw new Error('문서가 읽는 동안 변경됐습니다.');
      offset += bytesRead;
    }
    const [after, current, finalPath] = await Promise.all([handle.stat(), fs.stat(resolved), fs.realpath(file)]);
    if (finalPath.toLowerCase() !== resolved.toLowerCase() || [after,current].some((info) =>
      info.dev !== before.dev || info.ino !== before.ino || info.size !== before.size ||
      info.mtimeMs !== before.mtimeMs || info.ctimeMs !== before.ctimeMs)) throw new Error('문서가 읽는 동안 변경됐습니다.');
    return bytes;
  } finally { await handle.close(); }
}

async function extract(file, signal) {
  if (typeof file !== 'string' || !/^[a-z]:[\\/]/i.test(file) || /[\x00-\x1f]/.test(file) ||
    /[:{}]/.test(file.slice(2)) || path.normalize(file).toLowerCase() !== file.replaceAll('/','\\').toLowerCase()) {
    throw new Error('로컬 문서 경로가 필요합니다.');
  }
  const ext = path.extname(file).toLowerCase();
  if (ext !== '.pdf' && ext !== '.xlsx') throw new Error('PDF와 XLSX 문서만 지원합니다.');
  signal?.throwIfAborted();
  try {
    await execute(exe,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(checkFile,'utf16le').toString('base64')],
      { cwd:system, windowsHide:true, env:{ ...process.env, JARVIS_PORTABLE_FILE:file }, maxBuffer:4096 });
  } catch { throw new Error('로컬 고정 드라이브의 사용 가능한 문서만 읽을 수 있습니다.'); }
  signal?.throwIfAborted();
  const bytes = await snapshot(file, signal);
  if (ext === '.pdf' ? bytes.toString('ascii', 0, 5) !== '%PDF-' : bytes.subarray(0, 4).toString('hex') !== '504b0304') {
    throw new Error('파일 형식과 확장자가 일치하지 않습니다.');
  }
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(exe, ['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')], {
      cwd:system, windowsHide:true, stdio:['pipe','pipe','ignore'],
      env:{ ...process.env, JARVIS_PORTABLE_SCRIPT:path.join(__dirname,'portable.ps1') },
    });
    let stdout = '', done = false;
    const finish = (error, text) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      child.stdin.end();
      if (error) reject(error);
      else resolve(text);
    };
    const cancel = () => finish(new Error('문서 읽기가 취소됐습니다.'));
    const timer = setTimeout(() => finish(new Error('문서 읽기 시간이 초과됐습니다.')), 45000);
    signal?.addEventListener('abort',cancel,{once:true});
    child.stdin.on('error',()=>{});
    child.stdout.setEncoding('ascii');
    child.stdout.on('data',(chunk) => {
      if (done) return;
      stdout += chunk;
      if (stdout.length > 150000) finish(new Error('문서 추출량이 한도를 초과했습니다.'));
    });
    child.once('error',()=>finish(new Error('문서 처리기를 시작할 수 없습니다.')));
    child.once('close',(code) => {
      if (done) return;
      if (code !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(stdout.trim())) return finish(new Error('지원되는 문서 내용을 확인하지 못했습니다.'));
      const text = Buffer.from(stdout.trim(),'base64').toString('utf8').trim();
      if (!text || text.length > 24000) return finish(new Error('읽을 수 있는 문서 텍스트가 없습니다.'));
      finish(null,text);
    });
    if (signal?.aborted) cancel();
    if (!done) child.stdin.write(`${ext}\n${bytes.toString('base64')}\n`);
  });
}

module.exports = { extract };

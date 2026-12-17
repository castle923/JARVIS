const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawn } = require('node:child_process');

const framework = 'C:/Windows/Microsoft.NET/Framework64/v4.0.30319';
const compiler = `${framework}/csc.exe`;
const artifact = 'program.exe';
const running = new Set();

function inside(parent, child) {
  const relative = path.relative(parent, child);
  return !!relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

async function verified(candidate, kind) {
  const info = await fs.lstat(candidate);
  if (info.isSymbolicLink() || (kind === 'dir' ? !info.isDirectory() : !info.isFile() || info.nlink !== 1) ||
    path.relative(candidate, await fs.realpath(candidate))) throw Error('빌드 경로의 링크 또는 파일 형식이 허용되지 않습니다.');
  return info;
}

function absolute(value) {
  if (typeof value !== 'string' || !path.isAbsolute(value) || /[\x00-\x1f]/.test(value) || !/^[a-z]:[\\/]/i.test(value)) throw Error('로컬 Windows 절대경로가 필요합니다.');
  const result = path.resolve(value);
  if (result.slice(2).includes(':') || result.split(path.sep).some(part => /^\.git$/i.test(part))) throw Error('허용되지 않는 빌드 경로입니다.');
  return result;
}

function checkSignal(signal) {
  if (signal?.aborted) throw Error('EXE 빌드가 취소되었습니다.');
}

async function readSource(file, hash) {
  const info = await verified(file, 'file');
  if (!info.size || info.size > 128 * 1024) throw Error('C# 단일 소스 크기는 1바이트~128KiB여야 합니다.');
  const bytes = await fs.readFile(file);
  if (createHash('sha256').update(bytes).digest('hex') !== hash) throw Error('검토한 합성 C# 소스와 SHA-256이 다릅니다.');
  return bytes;
}

async function empty(dir) {
  await verified(dir, 'dir');
  if ((await fs.readdir(dir)).length) throw Error('새로 만들어진 빈 출력 폴더가 필요합니다.');
}

function compile(temp, signal) {
  checkSignal(signal);
  const args = ['/nologo', '/noconfig', '/nostdlib+', `/reference:${framework}/mscorlib.dll`, '/target:exe',
    '/platform:anycpu', '/optimize+', '/debug-', '/unsafe-', '/utf8output', `/out:${artifact}`, 'source.cs'];
  return new Promise((resolve, reject) => {
    const proc = spawn(compiler, args, { cwd: temp, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      env: { SystemRoot: 'C:\\Windows', WINDIR: 'C:\\Windows', TEMP: temp, TMP: temp, PATH: 'C:\\Windows\\System32' } });
    const output = [];
    let size = 0;
    let failure;
    const stop = message => { failure ??= Error(message); proc.kill(); };
    const cancel = () => stop('EXE 빌드가 취소되었습니다.');
    const timeout = setTimeout(() => stop('C# 컴파일 시간이 초과되었습니다.'), 20000);
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) cancel();
    for (const stream of [proc.stdout, proc.stderr]) stream.on('data', chunk => {
      size += chunk.length;
      if (size > 32768) stop('컴파일러 출력이 제한을 초과했습니다.');
      else output.push(chunk);
    });
    proc.once('error', () => { failure ??= Error('지정된 Windows C# 컴파일러를 시작하지 못했습니다.'); });
    proc.once('close', code => {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', cancel);
      if (failure) return reject(failure);
      if (code === 0) return resolve();
      const diagnostics = Array.from(Buffer.concat(output).toString('utf8').matchAll(/(?:source\.cs\((\d+),(\d+)\)[^\r\n]*?)?\b(CS\d{4})\b/gi),
        ([, line, column, id]) => `${id}${line ? ` (${line}행 ${column}열)` : ''}`).slice(0, 8);
      reject(Error(`C# 컴파일에 실패했습니다.${diagnostics.length ? ` ${diagnostics.join(', ')}` : ''}`));
    });
  });
}

async function consoleExecutable(file) {
  const info = await verified(file, 'file');
  if (info.size < 512 || info.size > 8 * 1024 * 1024) throw Error('실행파일 크기를 검증하지 못했습니다.');
  const bytes = await fs.readFile(file);
  const pe = bytes.readUInt32LE(60);
  const optional = pe + 24;
  if (bytes.readUInt16LE(0) !== 0x5a4d || optional + 216 > bytes.length || bytes.readUInt32LE(pe) !== 0x4550) throw Error('PE 실행파일을 확인하지 못했습니다.');
  const magic = bytes.readUInt16LE(optional);
  const directories = magic === 0x10b ? 96 : magic === 0x20b ? 112 : 0;
  const clr = optional + directories + 14 * 8;
  if (!directories || clr + 8 > bytes.length || bytes.readUInt16LE(pe + 20) < directories + 120 ||
    (bytes.readUInt16LE(pe + 22) & 0x2002) !== 2 || bytes.readUInt16LE(optional + 68) !== 3 ||
    !bytes.readUInt32LE(clr) || bytes.readUInt32LE(clr + 4) < 72) throw Error('관리형 Windows 콘솔 EXE를 확인하지 못했습니다.');
}

async function run(args = {}, ctx = {}) {
  let temp, lock, result;
  try {
    checkSignal(ctx.signal);
    if (process.platform !== 'win32') throw Error('Windows .NET Framework 빌드 기능입니다.');
    if (!/^[a-f0-9]{64}$/.test(ctx.trustedSha256 ?? '')) throw Error('검토한 합성 C# 소스의 신뢰 근거가 필요합니다.');
    const base = absolute(ctx.baseDir);
    const dir = absolute(args.dir);
    const output = absolute(ctx.outputDir);
    if (!inside(base, dir) || path.relative(base, output) === '' || inside(dir, output) || inside(output, dir)) throw Error('관리 프로젝트와 별도의 출력 폴더를 지정하세요.');
    const entry = args.entry;
    if (typeof entry !== 'string' || !/^[a-z0-9_][a-z0-9_.-]{0,79}\.cs$/i.test(entry) || entry !== entry.trim()) throw Error('프로젝트 루트의 단일 .cs 파일을 지정하세요.');
    const source = path.join(dir, entry);
    const key = output.toLowerCase();
    if (running.has(key)) throw Error('같은 출력 경로에서 빌드가 실행 중입니다.');
    running.add(key);
    lock = key;
    await verified(base, 'dir');
    await verified(dir, 'dir');
    await empty(output);
    await readSource(source, ctx.trustedSha256);
    if (typeof ctx.approve !== 'function' || !await ctx.approve('Windows EXE 컴파일 승인',
      `${source}\nSHA-256 ${ctx.trustedSha256}\n출력 ${path.join(output, artifact)}\nWindows에서 실행 가능한 파일을 만듭니다. 실행하면 사용자 권한으로 동작합니다. Jarvis는 이 파일을 실행하지 않습니다.`)) throw Error('EXE 빌드 승인이 거절되었습니다.');
    checkSignal(ctx.signal);
    const checkpoint = await ctx.checkpoint?.(dir, 'C# EXE compile');
    if (checkpoint === false || checkpoint?.ok === false) throw Error('빌드 전 프로젝트 체크포인트를 확인하지 못했습니다.');
    checkSignal(ctx.signal);
    const contents = await readSource(source, ctx.trustedSha256);
    await empty(output);
    temp = await fs.mkdtemp(path.join(output, '.jarvis-csc-'));
    await fs.writeFile(path.join(temp, 'source.cs'), contents, { flag: 'wx' });
    await compile(temp, ctx.signal);
    const produced = path.join(temp, artifact);
    await consoleExecutable(produced);
    checkSignal(ctx.signal);
    await verified(output, 'dir');
    if (!(await fs.readdir(output)).every(entry => entry === path.basename(temp))) throw Error('빌드 중에 출력 폴더가 변경됐습니다.');
    checkSignal(ctx.signal);
    await fs.link(produced, path.join(output, artifact));
    // The link operation is the publication point. Cancellation applies up to that point.
    result = { ok: true, text: 'Windows 콘솔 EXE를 컴파일하고 형식을 확인했습니다.', artifacts: [artifact] };
  } catch (error) {
    result = { ok: false, text: error?.code ? '빌드 입력 또는 출력 경로에 접근할 수 없습니다.' : error.message, artifacts: [] };
  } finally {
    try {
      if (temp) {
        await verified(temp, 'dir');
        for (const name of ['source.cs', artifact]) {
          await fs.unlink(path.join(temp, name)).catch(error => { if (error.code !== 'ENOENT') throw error; });
        }
        await fs.rmdir(temp);
        await fs.lstat(temp).then(() => { throw Error('temp exists'); }, error => { if (error.code !== 'ENOENT') throw error; });
      }
    } catch {
      result = { ...result, ok: false, text: '빌드 임시 폴더 정리를 확인하지 못했습니다.' };
    } finally {
      if (lock) running.delete(lock);
    }
  }
  return result;
}

module.exports = { run };

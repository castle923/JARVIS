const fs = require('node:fs/promises');
const path = require('node:path');
const childProcess = require('node:child_process');
const { createHash } = require('node:crypto');
const { TextDecoder } = require('node:util');

const GIT = process.platform === 'win32' ? 'C:/Program Files/Git/cmd/git.exe' : '/usr/bin/git';
const GH = process.platform === 'win32' ? 'C:/Program Files/GitHub CLI/gh.exe' : '/usr/bin/gh';
const LIMIT = 512 * 1024;
const ACTIONS = new Set(['inspect', 'quota', 'clone', 'init', 'status', 'diff', 'branch', 'worktree', 'fetch', 'pull', 'commit', 'push', 'pr']);
const ACCOUNT = 'castle923';
const RELOGIN = '필요하면 터미널에서 gh auth login --hostname github.com으로 castle923 계정을 다시 인증하세요.';
let lastQuota;
const busy = new Set();
const SENSITIVE_PATH = /(?:^|\/)(?:\.env(?:\.|$)|\.npmrc$|\.netrc$|id_(?:rsa|ed25519)(?:\.|$)|credentials(?:\.|$)|[^/]+\.(?:pem|key|p12|pfx)$)/i;

function parseRepoUrl(value) {
  if (typeof value !== 'string' || value !== value.trim()) return null;
  const match = /^https:\/\/github\.com\/([a-z\d](?:[a-z\d-]{0,37}[a-z\d])?)\/([a-z\d_.-]{1,104})\/?$/i.exec(value);
  if (!match) return null;
  const [, owner, slug] = match;
  const repo = slug.replace(/\.git$/i, '');
  if (!repo || repo.length > 100 || /^(?:\.|\.\.)$/.test(repo)) return null;
  return { owner, repo, url: `https://github.com/${owner}/${repo}` };
}

function abort(ctx) {
  if (ctx.signal?.aborted) throw Error('Git 작업이 취소되었습니다.');
}

function redact(value, limit = 3500) {
  return String(value ?? '').slice(0, limit)
    .replace(/\b(?:github_pat_[\w-]+|gh[pousr]_[\w-]+|sk-[\w-]{8,})\b/gi, '[가림]')
    .replace(/(?:https?:\/\/)[^\s/@]+@/gi, '[가림]@')
    .replace(/\b(?:bearer\s+|(?:[\w-]*(?:token|password|api[_-]?key|secret)[\w-]*)["']?\s*[=:]\s*)[^\s,;]+/gi, '[가림]')
    .replace(/[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '');
}

function included(parent, target) {
  const relative = path.relative(parent, target);
  return !!relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

async function real(node, type) {
  const stat = await fs.lstat(node);
  if (stat.isSymbolicLink() || (type === 'directory' ? !stat.isDirectory() : !stat.isFile())) {
    throw Error('링크 또는 예상과 다른 형식의 Git 경로입니다.');
  }
  const resolved = await fs.realpath(node);
  if (path.relative(node, resolved) || (type === 'file' && stat.nlink !== 1)) {
    throw Error('관리 경로 외부로 연결된 파일은 사용할 수 없습니다.');
  }
  return stat;
}

async function absent(node) {
  try { await fs.lstat(node); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  throw Error('대상 경로가 이미 존재합니다.');
}

async function managed(base, value, fresh = false) {
  if (typeof value !== 'string' || !path.isAbsolute(value) || /[\x00-\x1f]/.test(value)) throw Error('관리 프로젝트의 절대경로를 지정하세요.');
  const full = path.resolve(value);
  if (!included(base, full)) throw Error('Jarvis 전용 관리 경로만 사용할 수 있습니다.');
  const parts = path.relative(base, full).split(path.sep);
  let current = base;
  for (const part of parts.slice(0, -1)) {
    if (/^\.git$/i.test(part)) throw Error('Git 내부 경로는 사용할 수 없습니다.');
    current = path.join(current, part);
    await real(current, 'directory');
    await absent(path.join(current, '.git'));
  }
  if (/^\.git$/i.test(parts.at(-1))) throw Error('Git 내부 경로는 사용할 수 없습니다.');
  if (fresh) await absent(full);
  else await real(full, 'directory');
  return full;
}

async function smallFile(file) {
  const stat = await real(file, 'file');
  if (stat.size > 64 * 1024) throw Error('Git 설정의 크기가 제한을 초과합니다.');
  return fs.readFile(file, 'utf8');
}

function child(exe, args, cwd, ctx, extra = {}, stdin) {
  abort(ctx);
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(SYSTEMROOT|WINDIR|SYSTEMDRIVE|TEMP|TMP|USERPROFILE|HOME|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA)$/i.test(key)) env[key] = value;
  }
  Object.assign(env, { PATH: process.platform === 'win32' ? `${path.dirname(exe)};${process.env.SystemRoot || 'C:\\Windows'}\\System32` : '/usr/bin:/bin',
    LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    GIT_TERMINAL_PROMPT: '0', GIT_LITERAL_PATHSPECS: '1', GIT_LFS_SKIP_SMUDGE: '1', GH_PROMPT_DISABLED: '1', ...extra });
  return new Promise((resolve, reject) => {
    const proc = childProcess.spawn(exe, args, { cwd, env, stdio: [stdin===undefined?'ignore':'pipe', 'pipe', 'ignore'], windowsHide: true });
    const chunks = [];
    let size = 0;
    let failure;
    function stop(message) {
      failure ??= Error(message);
      proc.kill();
    }
    const cancel = () => stop('Git 작업이 취소되었습니다.');
    const timer = setTimeout(() => stop('Git 응답 시간이 초과되었습니다.'), 45000);
    ctx.signal?.addEventListener('abort', cancel, { once: true });
    if (ctx.signal?.aborted) cancel();
    proc.on('error', () => { failure ??= Error('고정 경로에서 Git 도구를 시작할 수 없습니다.'); });
    proc.stdout.on('data', chunk => {
      size += chunk.length;
      if (size > LIMIT) stop('Git 출력이 제한을 초과했습니다. 작업 상태를 다시 확인하세요.');
      else chunks.push(chunk);
    });
    proc.once('close', code => {
      clearTimeout(timer);
      ctx.signal?.removeEventListener('abort', cancel);
      if (failure) reject(failure);
      else resolve({ code, out: Buffer.concat(chunks).toString('utf8') });
    });
    if(stdin!==undefined){
      proc.stdin.on('error', () => {});
      proc.stdin.end(stdin);
    }
  });
}

const FIXED = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'core.symlinks=false',
  '-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always', '-c', 'http.followRedirects=false',
  '-c', 'credential.helper=', '-c', 'submodule.recurse=false', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false',
  '-c', 'core.quotepath=false', '-c', 'commit.gpgSign=false', '-c', 'core.ignorecase=true', '-c', 'http.sslVerify=true',
  '-c', 'core.protectNTFS=true', '-c', 'core.protectHFS=true', '-c', 'fetch.fsckObjects=true', '-c', 'transfer.fsckObjects=true',
  '-c', 'http.lowSpeedLimit=1024', '-c', 'http.lowSpeedTime=15'];

function git(cwd, args, ctx, token, stdin) {
  const extra = token ? { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.https://github.com/.extraHeader',
    GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}` } : {};
  return child(GIT, ['--no-pager', '--no-optional-locks', ...FIXED, ...args], cwd, ctx, extra, stdin);
}

async function command(cwd, args, ctx, token, stdin) {
  const { code, out } = await git(cwd, args, ctx, token, stdin);
  if (code !== 0) throw Error('Git 작업을 완료하지 못했습니다. 저장소 상태와 대상 브랜치를 확인하세요.');
  return out;
}

async function repository(base, dir, ctx) {
  let common = path.join(dir, '.git');
  await real(path.dirname(common), 'directory');
  const dotGit = await fs.lstat(common);
  if (dotGit.isFile()) {
    const gitdir = /^gitdir: (.+)\r?\n?$/.exec(await smallFile(common))?.[1];
    if (!gitdir) throw Error('워크트리 연결을 검증할 수 없습니다.');
    const work = path.resolve(dir, gitdir);
    common = path.dirname(path.dirname(work));
    if (path.basename(common) !== '.git' || path.basename(path.dirname(work)) !== 'worktrees') throw Error('관리 워크트리 연결이 아닙니다.');
    await managed(base, path.dirname(common));
    await real(common, 'directory');
    await real(path.dirname(work), 'directory');
    await real(work, 'directory');
    const back = (await smallFile(path.join(work, 'gitdir'))).trimEnd();
    if (path.relative(path.resolve(work, back), path.join(dir, '.git')) || (await smallFile(path.join(work, 'commondir'))).trim() !== '../..') {
      throw Error('워크트리 연결을 검증할 수 없습니다.');
    }
    await inspectLayout(work, ['config.worktree', 'index', 'HEAD', 'logs', 'refs']);
    await absent(path.join(work, 'config.worktree'));
    await refLayout(work);
  } else {
    await real(common, 'directory');
  }
  await inspectLayout(common, ['objects', 'refs', 'logs', 'index', 'HEAD', 'packed-refs', 'shallow', 'worktrees', 'info']);
  await refLayout(common);
  await inspectLayout(path.join(common, 'objects'), ['info', 'pack']);
  for (const name of ['alternates', 'http-alternates']) await absent(path.join(common, 'objects', 'info', name));
  const config = path.join(common, 'config');
  await smallFile(config);
  const settings = await command(base, ['config', '--no-includes', '--file', config, '--null', '--list'], ctx);
  let remote = null;
  let seenFetch = false;
  for (const item of settings.split('\0').filter(Boolean)) {
    const separator = item.indexOf('\n');
    const key = item.slice(0, separator);
    const value = item.slice(separator + 1);
    if (/^core\.(filemode|logallrefupdates|ignorecase|symlinks)$/.test(key) && /^(true|false)$/.test(value)) continue;
    if (/^(core\.bare\nfalse|core\.repositoryformatversion\n0)$/.test(item)) continue;
    if (/^branch\.[\w./-]+\.remote$/.test(key) && value === 'origin') continue;
    if (/^branch\.[\w./-]+\.merge$/.test(key) && /^refs\/heads\/[\w./-]+$/.test(value)) continue;
    if (key === 'remote.origin.fetch' && value === '+refs/heads/*:refs/remotes/origin/*' && !seenFetch) { seenFetch = true; continue; }
    if (key === 'remote.origin.url' && !remote && (remote = parseRepoUrl(value))) continue;
    throw Error('관리 저장소에서 허용하지 않는 Git 설정입니다.');
  }
  if (!!remote !== seenFetch) throw Error('저장소의 원격 URL 또는 추적 규칙을 검증할 수 없습니다.');
  return { common, remote };
}

async function inspectLayout(dir, entries) {
  for (const name of entries) {
    const file = path.join(dir, name);
    let stat;
    try { stat = await fs.lstat(file); }
    catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    await real(file, stat.isDirectory() ? 'directory' : 'file');
  }
}

async function refLayout(dir) {
  const pending = [path.join(dir, 'refs'), path.join(dir, 'logs')];
  let count = 0;
  while (pending.length) {
    const root = pending.pop();
    const entries = await fs.readdir(root, { withFileTypes: true }).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    count += entries.length;
    if (count > 8000) throw Error('Git 참조 경로의 검증 한도를 초과했습니다.');
    for (const entry of entries) {
      const file = path.join(root, entry.name);
      await real(file, entry.isDirectory() ? 'directory' : 'file');
      if (entry.isDirectory()) pending.push(file);
    }
  }
}

function branchName(branch) {
  if (typeof branch !== 'string' || branch !== branch.trim() || !/^[a-z\d][\w./-]{0,79}$/i.test(branch) || branch.includes('..') ||
    branch.split('/').some(part => !part || part.startsWith('.') || part.endsWith('.') || part.endsWith('.lock'))) {
    throw Error('허용된 브랜치 이름을 지정하세요.');
  }
  return branch;
}

function commitMessage(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 300 || /[\x00-\x1f\x7f]/.test(value)) throw Error('300자 이하의 커밋 메시지를 입력하세요.');
  return value.trim();
}

async function stagedFiles(dir, items) {
  if (!Array.isArray(items) || !items.length || new Set(items.map(item=>typeof item==='string'?item.toLowerCase():item)).size !== items.length) throw Error('중복 없이 커밋할 파일을 직접 지정하세요.');
  for (const file of items) {
    if (typeof file !== 'string' || file.length > 240 || !/^[^\\/:*?"<>|\x00-\x1f]+(?:\/[^\\/:*?"<>|\x00-\x1f]+)*$/.test(file)) throw Error('프로젝트 상대 파일 경로를 사용하세요.');
    const parts = file.split('/');
    if (parts.some(part => /^(?:\.{1,2}|\.git)$/i.test(part) || /[ .]$/.test(part))) throw Error('허용되지 않는 커밋 파일입니다.');
    let current = dir;
    for (const part of parts.slice(0, -1)) {
      current = path.join(current, part);
      await real(current, 'directory');
    }
    try { await real(path.join(dir, file), 'file'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return items;
}

async function fingerprints(dir, files, ctx) {
  const hash = createHash('sha256');
  const buffer=Buffer.alloc(192*1024);
  for (const file of files) {
    abort(ctx);
    hash.update(file).update('\0');
    const full=path.join(dir,file);
    let stat;
    try {
      stat=await real(full, 'file');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      hash.update('missing\0');continue;
    }
    const handle=await fs.open(full,'r');
    const same=next=>stat.dev===next.dev&&stat.ino===next.ino&&stat.size===next.size&&stat.mtimeMs===next.mtimeMs&&stat.ctimeMs===next.ctimeMs&&next.nlink===1;
    try{
      if(!same(await handle.stat()))throw Error('검사 중 커밋 원본이 바뀌었습니다.');
      hash.update(stat.size+'\0');
      for(let position=0;position<stat.size;){
        abort(ctx);
        const {bytesRead}=await handle.read(buffer,0,Math.min(buffer.length,stat.size-position),position);
        if(!bytesRead)throw Error('검사 중 커밋 원본이 바뀌었습니다.');
        hash.update(buffer.subarray(0,bytesRead));position+=bytesRead;
      }
      if(!same(await handle.stat())||!same(await real(full,'file')))throw Error('검사 중 커밋 원본이 바뀌었습니다.');
    }finally{await handle.close();}
  }
  return hash.digest('hex');
}

async function approve(ctx, title, detail, limit=4500) {
  abort(ctx);
  if (typeof ctx.approve !== 'function' || !await ctx.approve(title, redact(detail, limit))) throw Error('승인이 거절되었습니다.');
  abort(ctx);
}

function quotaText(state = {}) {
  const counts = Number.isInteger(state.remaining) ? `${state.remaining}/${state.limit ?? '?'}회` : '미확인';
  const reset = state.reset ? new Date((state.reset + 9 * 3600) * 1000).toISOString().slice(0, 19).replace('T', ' ') + ' KST' : '미확인';
  const account = state.account ? `${state.account}${state.verified === false ? ' (인증 미확인)' : ''}` : '비인증';
  return `GitHub ${account} · 잔여 ${counts} · 초기화 ${reset}`;
}

function captureQuota(state, record) {
  if (!state) return;
  for (const name of ['limit', 'remaining', 'reset']) {
    const raw = record[name];
    if (raw == null || !/^\d{1,10}$/.test(String(raw))) continue;
    const value = Number(raw);
    if (name === 'reset' && value > 253402300799) continue;
    if (name === 'remaining' && Number.isInteger(state.remaining) && Number(record.reset) === state.reset) {
      state.remaining = Math.min(state.remaining, value);
    } else state[name] = value;
  }
  if (Number.isInteger(state.remaining) && state.verified !== false) lastQuota = { account: state.account, limit: state.limit, remaining: state.remaining, reset: state.reset };
}

class GitHubFailure extends Error {
  constructor(message, state) {
    super(message);
    this.state = state;
  }
}

async function github(route, ctx, options = {}) {
  abort(ctx);
  const signal = AbortSignal.any([AbortSignal.timeout(15000), ...(ctx.signal ? [ctx.signal] : [])]);
  const headers = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'Jarvis-Developer' };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.body) headers['Content-Type'] = 'application/json';
  let response;
  try {
    response = await fetch(`https://api.github.com${route}`, { headers, redirect: 'error', signal, method: options.body ? 'POST' : 'GET',
      body: options.body ? JSON.stringify(options.body) : undefined });
    const header = name => response.headers.get(name);
    captureQuota(options.state, { limit: header('x-ratelimit-limit'), remaining: header('x-ratelimit-remaining'), reset: header('x-ratelimit-reset') });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      const failure = message => { throw new GitHubFailure(message, options.state); };
      if (response.status === 401) failure(`GitHub 인증이 만료되었거나 유효하지 않습니다 (401). ${RELOGIN}`);
      if (response.status === 429 || (response.status === 403 && (header('x-ratelimit-remaining') === '0' || header('retry-after')))) {
        const wait=header('retry-after');
        failure('GitHub 호출 한도에 도달했습니다 ('+response.status+'). '+(/^\d{1,8}$/.test(wait||'')?wait+'초 후 다시 요청하세요.':'초기화 시각 이후 다시 요청하세요.'));
      }
      if (response.status === 403) failure('GitHub가 접근을 거부했습니다 (403). 계정의 접근 권한을 확인하세요.');
      if ((response.status === 404 || response.status === 409) && !options.required) return null;
      if (response.status === 404) failure('GitHub에서 저장소 또는 요청 대상을 찾지 못했습니다 (404). 주소와 접근 권한을 확인하세요.');
      if (options.body) return null;
      failure(`GitHub API 응답을 확인할 수 없습니다 (${response.status}).`);
    }
    const reader = response.body.getReader();
    const chunks = [];
    let length = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        length += value.byteLength;
        if (length > LIMIT) throw new GitHubFailure('GitHub 응답이 허용 크기를 초과했습니다.', options.state);
        chunks.push(value);
      }
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    try { return JSON.parse(new TextDecoder().decode(Buffer.concat(chunks))); }
    catch { throw new GitHubFailure('GitHub API 응답의 데이터 형식을 확인하지 못했습니다.', options.state); }
  } catch (error) {
    abort(ctx);
    if (error instanceof GitHubFailure) throw error;
    throw new GitHubFailure('GitHub 네트워크 연결이 끊겼거나 응답 시간이 초과되었습니다.', options.state);
  }
}

const success = (text, extra = {}) => ({ ok: true, text, ...extra });

let recentPublic;
async function inspect(args, ctx) {
  const repo = parseRepoUrl(args.url);
  if (!repo) throw Error('GitHub 저장소의 HTTPS URL을 입력하세요.');
  const identity=ctx.githubAccount===ACCOUNT?'GitHub CLI의 '+ACCOUNT+' 계정 인증으로':'비인증으로';
  await approve(ctx, 'GitHub 저장소 조회', repo.url+'\n'+identity+' 저장소 정보, 공개 README와 파일 트리, 이슈, PR을 조회합니다. 비공개 세부정보는 별도 승인합니다.');
  ctx.route?.('running', 'GitHub 저장소 조회');
  const root = `/repos/${repo.owner}/${repo.repo}`;
  const state = {};
  const token = await githubToken(ctx, state);
  if (args.private === true && !token) throw new GitHubFailure('비공개 조회에는 castle923 계정 인증이 필요합니다.', state);
  const api = (route, required = false) => github(route, ctx, { token, state, required });
  const meta = await api(root, true);
  const actual = parseRepoUrl(meta?.html_url);
  if (!actual || actual.url.toLowerCase() !== repo.url.toLowerCase() || typeof meta.private !== 'boolean') throw new GitHubFailure('GitHub 저장소 주소와 공개 범위를 확인하지 못했습니다.', state);
  if (meta.private) {
    state.private = true;
    if (recentPublic?.root === root) recentPublic = undefined;
    if (args.private !== true) return { ok: false, text: '비공개 저장소입니다. 비공개 조회를 명시하고 별도로 승인해야 합니다.', quotaText: quotaText(state), private: true };
    try { await approve(ctx, 'GitHub 비공개 세부정보 조회 승인', `${repo.url}\n${ACCOUNT} 계정으로 README, 파일 트리, 커밋, 이슈와 PR을 조회합니다.`); }
    catch (error) { throw new GitHubFailure(error.message, state); }
  }
  const head = await api(root+'/commits/HEAD');
  if(!meta.private && head?.sha && recentPublic?.sha===head.sha && recentPublic.root===root && recentPublic.account===state.account && Date.now()-recentPublic.time<300000)
    return success(recentPublic.text+'\n공개 여부와 HEAD 재조회 · 나머지는 5분 이내 캐시', {evidence:structuredClone(recentPublic.evidence), quotaText:quotaText(state), private:false});
  const endpoints = ['readme', 'license', 'releases?per_page=5', 'tags?per_page=5', 'issues?state=open&per_page=8', 'pulls?state=open&per_page=5', 'languages'];
  const [readme, license, releases, tags, issues, pulls, languages] = await Promise.all(endpoints.map(endpoint => api(`${root}/${endpoint}`)));
  const sha = /^[a-f0-9]{40}$/.test(head?.sha) ? head.sha : null;
  const treeSha = head?.commit?.tree?.sha;
  const tree = /^[a-f0-9]{40}$/.test(treeSha) ? await api(`${root}/git/trees/${treeSha}?recursive=1`) : null;
  const summarize = (list, summarizeItem) => Array.isArray(list) ? list.slice(0, 8).map(summarizeItem) : null;
  const evidence = {
    url: repo.url, branch: redact(meta.default_branch, 80), sha, description: redact(meta.description, 400),
    readme: readme?.encoding === 'base64' && typeof readme.content === 'string' ? redact(Buffer.from(readme.content, 'base64').toString('utf8'), 1800) : null,
    tree: Array.isArray(tree?.tree) ? tree.tree.slice(0, 160).map(item => redact(item?.path, 150)) : null,
    languages: languages && typeof languages === 'object' ? Object.keys(languages).slice(0, 8).map(item => redact(item, 50)) : null,
    license: license?.license?.spdx_id ? redact(license.license.spdx_id, 80) : null,
    releases: summarize(Array.isArray(releases) && !meta.private ? releases.filter(item => !item?.draft) : releases, item => redact(item?.tag_name, 100)), tags: summarize(tags, item => redact(item?.name, 100)),
    issues: summarize(Array.isArray(issues) ? issues.filter(item => item && !item.pull_request) : null, item => `#${Number(item.number) || 0} ${redact(item.title, 110)}`),
    pulls: summarize(pulls, item => `#${Number(item?.number) || 0} ${redact(item?.title, 110)}`),
  };
  const tooling = new Map([['package.json', 'Node.js'], ['pyproject.toml', 'Python'], ['Cargo.toml', 'Cargo'], ['go.mod', 'Go modules'], ['pom.xml', 'Maven'], ['vite.config.ts', 'Vite'], ['next.config.js', 'Next.js'], ['next.config.ts', 'Next.js'], ['nuxt.config.ts', 'Nuxt']]);
  evidence.tooling = Array.isArray(tree?.tree) ? [...new Set(tree.tree.map(item => tooling.get(item?.path?.split("/").at(-1))).filter(Boolean))] : null;
  const list = value => value === null ? '미확인' : value.length ? value.join(', ') : '없음';
  const report=success([repo.url, evidence.description, `기본 브랜치 ${evidence.branch || '미확인'} · HEAD ${sha || '미확인'}`,
    `파일 트리 (최대 160개) ${list(evidence.tree)} · 라이선스 ${evidence.license || '미확인'}`, `언어 ${list(evidence.languages)} · 설정에서 확인한 도구 ${list(evidence.tooling)}`,
    `릴리스 ${list(evidence.releases)} · 태그 ${list(evidence.tags)}`,
    `열린 이슈 ${list(evidence.issues)} · 열린 PR ${list(evidence.pulls)}`, `README\n${evidence.readme || '미확인'}`].filter(Boolean).join('\n'), { evidence, quotaText: quotaText(state), private: meta.private });
  if(!meta.private && sha && evidence.readme && evidence.tree)recentPublic={root,time:Date.now(),sha,account:state.account,text:report.text,evidence:structuredClone(evidence)};
  return report;
}

async function headBranch(dir, ctx) {
  const result = await git(dir, ['symbolic-ref', '--quiet', '--short', 'HEAD'], ctx);
  if (result.code !== 0) throw Error('현재 브랜치를 확인할 수 없습니다.');
  return branchName(result.out.trim());
}

async function githubToken(ctx, state, dir = path.dirname(GH)) {
  if (ctx.githubAccount == null) return undefined;
  if (ctx.githubAccount !== ACCOUNT) throw new GitHubFailure('설정한 GitHub 계정이 승인된 castle923 계정과 다릅니다.', state);
  state.account = ACCOUNT;
  state.verified = false;
  let response;
  try { response = await child(GH, ['auth', 'token', '--hostname', 'github.com', '--user', ACCOUNT], dir, ctx); }
  catch { abort(ctx); throw new GitHubFailure(`GitHub CLI를 시작하지 못했습니다. ${RELOGIN}`, state); }
  const { code, out } = response;
  const token = out.trim();
  if (code !== 0 || !/^[a-z\d_]{16,255}$/i.test(token)) throw new GitHubFailure(`GitHub CLI의 castle923 인증을 확인하지 못했습니다. ${RELOGIN}`, state);
  const account = await github('/user', ctx, { token, state, required: true });
  if (typeof account?.login !== 'string' || account.login.toLowerCase() !== ACCOUNT) throw new GitHubFailure('GitHub 토큰의 계정이 승인된 castle923 계정과 다릅니다.', state);
  state.verified = true;
  return token;
}

async function quota(ctx) {
  await approve(ctx, 'GitHub API 호출 한도 확인', (ctx.githubAccount===ACCOUNT?'GitHub CLI의 '+ACCOUNT+' 계정 인증으로':'비인증으로')+' GitHub API 잔여량과 초기화 시각을 조회합니다.');
  const state = {};
  const token = await githubToken(ctx, state);
  const limits = await github('/rate_limit', ctx, { token, state, required: true });
  state.remaining = undefined;
  captureQuota(state, limits?.resources?.core || {});
  if (!Number.isInteger(state.remaining)) throw new GitHubFailure('GitHub 기본 API 호출 한도를 확인하지 못했습니다.', state);
  return success(quotaText(state), { quotaText: quotaText(state), private: false });
}

async function approvedToken(ctx, dir) {
  const token = await githubToken(ctx, {}, dir);
  if (!token) throw Error('원격 작업에는 승인된 castle923 계정 인증이 필요합니다.');
  return token;
}

async function describeDiff(dir, staged, ctx) {
  const args = ['diff', ...(staged ? ['--cached'] : []), '--no-ext-diff', '--no-textconv', '--no-renames', '--ignore-submodules=all'];
  const names = (await command(dir, [...args, '--name-only', '-z'], ctx)).split('\0').filter(Boolean);
  const files = names.filter(name => !SENSITIVE_PATH.test(name)).slice(0, 15);
  const patch = files.length ? await command(dir, [...args, '--', ...files], ctx) : '';
  const shown = redact(patch.trimEnd(), 3000);
  return [shown || '표시할 변경 없음', names.length > files.length ? '민감 경로 또는 표시 한도를 초과한 파일은 생략했습니다.' : '',
    patch.trimEnd().length > 3000 ? '변경 내용은 앞부분만 표시합니다.' : ''].filter(Boolean).join('\n');
}

async function local(action, args, ctx, base, dir) {
  if (action === 'init' || action === 'clone') {
    const repo = action === 'clone' ? parseRepoUrl(args.url) : null;
    if (action === 'clone' && !repo) throw Error('GitHub 저장소의 HTTPS URL을 입력하세요.');
    const privateRepo = action === 'clone' && args.private === true;
    await approve(ctx, action === 'clone' ? (privateRepo ? 'GitHub 비공개 복제 승인' : 'Git 복제 승인') : 'Git 초기화 승인',
      repo ? `${repo.url}\n${dir}${privateRepo ? '\ncastle923 계정으로 비공개 파일을 복제합니다.' : ''}` : dir);
    const token = privateRepo ? await approvedToken(ctx, base) : undefined;
    await managed(base, dir, true);
    ctx.route?.('running', '관리 저장소 준비');
    if (repo) await command(base, ['clone', '--template=', '--no-recurse-submodules', '--', `${repo.url}.git`, dir], ctx, token);
    else await command(base, ['init', '--template=', '--initial-branch=main', '--', dir], ctx);
    await repository(base, dir, ctx);
    return success(repo ? 'GitHub 저장소를 복제했습니다.' : '빈 Git 저장소를 초기화했습니다.', { dir, private: privateRepo });
  }
  const initial = await repository(base, dir, ctx);
  const statusArgs = ['status', '--porcelain=v1', '--untracked-files=normal', '--ignore-submodules=all'];
  if (action === 'status') {
    const status = await command(dir, ['status', '--short', '--branch', '--ignore-submodules=all'], ctx);
    const commit=await git(dir,['rev-parse','--verify','HEAD'],ctx);
    const sha=commit.code===0?commit.out.trim():null;
    const account = ctx.githubAccount === ACCOUNT ? ACCOUNT : undefined;
    const quotaLine = lastQuota && lastQuota.account === account ? `${quotaText(lastQuota)} (최근 조회)` : quotaText({ account, verified: !account });
    return success((redact(status.trim()) || '작업 트리가 깨끗합니다.')+(sha?'\nHEAD '+sha:'')+`\n${quotaLine}`,{
      sha, branch:await headBranch(dir,ctx).catch(()=>null), url: initial.remote?.url ?? null, quotaText: quotaLine,
    });
  }
  if (action === 'diff') {
    const [working, staged] = await Promise.all([describeDiff(dir, false, ctx), describeDiff(dir, true, ctx)]);
    return success(`작업 트리\n${working}\n스테이징\n${staged}`);
  }
  if (action === 'branch' && args.branch == null) {
    return success(redact((await command(dir, ['branch', '--list', '--no-color'], ctx)).trim()) || '등록된 브랜치가 없습니다.');
  }
  const before = await command(dir, statusArgs, ctx);
  const head = (await git(dir, ['rev-parse', '--verify', 'HEAD'], ctx)).out;
  const current = await git(dir, ['symbolic-ref', '--quiet', 'HEAD'], ctx);
  const recheck = async () => {
    abort(ctx);
    await managed(base, dir);
    const now = await repository(base, dir, ctx);
    if (path.relative(initial.common, now.common) || now.remote?.url !== initial.remote?.url || before !== await command(dir, statusArgs, ctx) ||
      head !== (await git(dir, ['rev-parse', '--verify', 'HEAD'], ctx)).out || current.out !== (await git(dir, ['symbolic-ref', '--quiet', 'HEAD'], ctx)).out) {
      throw Error('승인 중 저장소 상태가 바뀌었습니다. 대상을 다시 확인하세요.');
    }
    ctx.route?.('running', '승인된 Git 작업 실행');
  };

  if (action === 'branch') {
    const name = branchName(args.branch);
    const sha = head.trim();
    if (!/^[a-f0-9]{40}$/.test(sha)) throw Error('첫 커밋을 만든 후 브랜치를 만들 수 있습니다.');
    await approve(ctx, 'Git 브랜치 만들기', `${dir}\n${name}`);
    await recheck();
    await command(dir, ['branch', '--', name, sha], ctx);
    return success(`${name} 브랜치를 만들었습니다.`, { branch: name });
  }
  if (action === 'worktree') {
    const destination = await managed(base, args.dest, true);
    const name = args.branch == null ? null : branchName(args.branch);
    const existing = name && await git(dir, ['show-ref', '--verify', '--quiet', `refs/heads/${name}`], ctx);
    await approve(ctx, 'Git 워크트리 추가', `${dir}\n${destination}\n${name || '현재 커밋 (분리 HEAD)'}`);
    await recheck();
    await managed(base, destination, true);
    const spec = !name ? ['--detach', '--', destination, head.trim()] : existing.code === 0 ? ['--', destination, name] : ['-b', name, '--', destination, head.trim()];
    await command(dir, ['worktree', 'add', ...spec], ctx);
    await repository(base, destination, ctx);
    return success('별도 Git 워크트리를 만들었습니다.', { dir: destination, branch: name });
  }
  if (action === 'commit') {
    const files = await stagedFiles(dir, args.files);
    const message = commitMessage(args.message);
    if (files.some(file => SENSITIVE_PATH.test(file))) throw Error('비밀값이 포함될 수 있는 파일은 커밋할 수 없습니다.');
    const fingerprint = await fingerprints(dir, files, ctx);
    if (before.split('\n').some(line => line && ![' ', '?'].includes(line[0]))) throw Error('이미 스테이징한 변경을 먼저 정리하세요.');
    const sections=new Map();
    for(const file of files){
      const group=file.includes('/')?file.split('/')[0]:'.';
      if(!sections.has(group))sections.set(group,[]);
      sections.get(group).push(file);
    }
    const listing=[...sections].map(([group,items])=>`[${group}] ${items.length}개\n${items.join('\n')}`).join('\n');
    const approval=`${dir}\n${message}\n작성자 Jarvis <jarvis@localhost>\n지정 파일 ${files.length}개\n${listing}`;
    await approve(ctx, 'Git 커밋 승인', approval, approval.length);
    await recheck();
    await stagedFiles(dir, files);
    if (fingerprint !== await fingerprints(dir, files, ctx)) throw Error('승인 중 커밋할 파일이 바뀌었습니다.');
    await ctx.checkpoint?.(dir, 'git commit');
    await recheck();
    await stagedFiles(dir, files);
    if (fingerprint !== await fingerprints(dir, files, ctx)) throw Error('커밋 직전 지정 파일이 바뀌었습니다.');
    const pathspec=['--pathspec-from-file=-','--pathspec-file-nul'];
    const paths=Buffer.from(files.join('\0')+'\0');
    await command(dir, ['add', '--intent-to-add', ...pathspec], ctx, undefined, paths);
    await command(dir, ['-c', 'user.name=Jarvis', '-c', 'user.email=jarvis@localhost', 'commit', '--only', '-m', message, ...pathspec], ctx, undefined, paths);
    const sha = (await command(dir, ['rev-parse', '--verify', 'HEAD'], ctx)).trim();
    if (!/^[a-f0-9]{40}$/.test(sha) || sha === head.trim()) throw Error('새 커밋을 확인하지 못했습니다.');
    return success(`커밋 ${sha.slice(0, 12)}을 만들었습니다.`, { sha });
  }

  const repo = initial.remote;
  if (!repo) throw Error('검증된 GitHub origin이 없습니다. GitHub 복제로 만든 저장소를 선택하세요.');
  if (args.url != null && parseRepoUrl(args.url)?.url.toLowerCase() !== repo.url.toLowerCase()) throw Error('요청 URL이 관리 저장소의 origin과 다릅니다.');
  const branch = action === 'fetch' ? null : await headBranch(dir, ctx);
  if (action === 'fetch' || action === 'pull') {
    if (action === 'pull' && (before || (args.branch != null && branchName(args.branch) !== branch))) throw Error('깨끗한 작업 트리와 동일한 현재 브랜치에서만 fast-forward pull을 지원합니다.');
    const privateRepo = args.private === true;
    await approve(ctx, `${privateRepo ? 'GitHub 비공개 ' : 'Git '}${action === 'fetch' ? 'fetch' : 'fast-forward pull'} 승인`,
      `${repo.url}\n${dir}${branch ? `\n${branch}` : ''}${privateRepo ? '\ncastle923 계정으로 비공개 변경을 가져옵니다.' : ''}`);
    await recheck();
    await ctx.checkpoint?.(dir, `git ${action}`);
    const token = privateRepo ? await approvedToken(ctx, base) : undefined;
    await recheck();
    const options = ['fetch', '--atomic', '--no-recurse-submodules', '--', 'origin'];
    if (action === 'fetch') await command(dir, options, ctx, token);
    else {
      await command(dir, [...options, `refs/heads/${branch}`], ctx, token);
      const target = (await command(dir, ['rev-parse', '--verify', 'FETCH_HEAD'], ctx)).trim();
      if (!/^[a-f0-9]{40}$/.test(target)) throw Error('원격 브랜치 커밋을 확인하지 못했습니다.');
      await recheck();
      const merged = await git(dir, ['merge', '--ff-only', '--no-overwrite-ignore', '--', target], ctx);
      if (merged.code !== 0) throw Error('원격 추적 정보는 갱신됐으며 작업 트리에는 fast-forward를 적용하지 못했습니다.');
      const after = (await command(dir, ['rev-parse', '--verify', 'HEAD'], ctx)).trim();
      if (after !== target) throw Error('현재 브랜치가 원격보다 앞서 있거나 갱신 결과를 확인하지 못했습니다.');
    }
    return success(action === 'fetch' ? '원격 추적 정보를 갱신했습니다.' : '현재 브랜치가 원격 브랜치와 일치하거나 fast-forward로 갱신됐습니다.', { branch, private: privateRepo });
  }
  if (ctx.allowRemoteWrite !== true) throw Error('현재 실행 범위에서는 원격 push와 PR 쓰기가 허용되지 않습니다.');
  if (before || !/^[a-f0-9]{40}\s*$/.test(head)) throw Error('원격 쓰기는 깨끗하고 커밋된 작업 트리에서만 가능합니다.');
  if (action === 'push') {
    if (args.branch != null && branchName(args.branch) !== branch) throw Error('현재 브랜치만 푸시할 수 있습니다.');
    await approve(ctx, 'GitHub push 승인', `${repo.url}\nrefs/heads/${branch}\n커밋 ${head.trim()} 및 브랜치 이력을 전송합니다. 로컬 GitHub CLI 인증을 사용합니다.`);
    await recheck();
    const token = await approvedToken(ctx, base);
    await recheck();
    await command(dir, ['push', '--porcelain', '--no-verify', '--no-follow-tags', '--', 'origin', `${head.trim()}:refs/heads/${branch}`], ctx, token);
    return success(`${branch} 브랜치를 원격에 푸시했습니다.`, { branch });
  }
  const target = branchName(args.branch);
  if (target === branch) throw Error('PR의 대상 브랜치가 현재 브랜치와 같습니다.');
  const title = commitMessage(args.title);
  const body = args.body ?? '';
  if (typeof body !== 'string' || body.length > 2500 || body.includes('\0') || redact(title) !== title || redact(body) !== body) throw Error('PR에 사용할 일반 텍스트와 길이를 확인하세요.');
  await approve(ctx, 'GitHub PR 생성 승인', `${repo.url}\n${branch} → ${target}\n${title}\n${body}\n로컬 GitHub CLI 인증을 사용합니다.`);
  await recheck();
  const token = await approvedToken(ctx, base);
  await recheck();
  const api = `/repos/${repo.owner}/${repo.repo}`;
  const refs = await github(`${api}/git/ref/heads/${branch.split('/').map(encodeURIComponent).join('/')}`, ctx, { token });
  if (refs?.object?.sha !== head.trim()) throw Error('원격 소스 브랜치가 승인한 커밋과 일치하지 않습니다.');
  const created = await github(`${api}/pulls`, ctx, { token, body: { title, body, head: branch, base: target } });
  if (!Number.isSafeInteger(created?.number) || created.number < 1) throw Error('PR 생성 성공을 확인하지 못했습니다. 원격에서 기존 생성 여부를 확인하세요.');
  const url = `${repo.url}/pull/${created.number}`;
  return success(`PR #${created.number}을 만들었습니다.\n${url}`, { url });
}

async function run(action, args = {}, ctx = {}) {
  let lock;
  try {
    abort(ctx);
    if (!ACTIONS.has(action)) throw Error('지원하지 않는 Git 작업입니다.');
    if (!args || typeof args !== 'object') throw Error('Git 작업 입력을 확인하세요.');
    if (action === 'inspect') return await inspect(args, ctx);
    if (action === 'quota') return await quota(ctx);
    if (typeof ctx.baseDir !== 'string' || !path.isAbsolute(ctx.baseDir)) throw Error('Jarvis 관리 경로가 필요합니다.');
    const base = path.resolve(ctx.baseDir);
    await real(base, 'directory');
    await absent(path.join(base, '.git'));
    const dir = await managed(base, args.dir, action === 'clone' || action === 'init');
    const key = process.platform === 'win32' ? base.toLowerCase() : base;
    if (busy.has(key)) throw Error('관리 경로에서 다른 Git 작업이 실행 중입니다.');
    busy.add(key);
    lock = key;
    return await local(action, args, ctx, base, dir);
  } catch (error) {
    const message = error?.code ? '관리 Git 경로를 읽을 수 없거나 Git 상태를 확인하지 못했습니다.' : (error instanceof Error ? redact(error.message, 300) : 'Git 작업 상태를 확인하지 못했습니다.');
    const api = action === 'inspect' || action === 'quota' || error instanceof GitHubFailure;
    return api ? { ok: false, text: message, quotaText: quotaText(error?.state), private: error?.state?.private === true } : { ok: false, text: message };
  } finally {
    if (lock) busy.delete(lock);
  }
}

module.exports = { parseRepoUrl, run };

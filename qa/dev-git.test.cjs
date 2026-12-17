const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { EventEmitter } = require('node:events');
const childProcess = require('node:child_process');
const { parseRepoUrl, run } = require('../desktop/dev-git.cjs');

test('canonical GitHub URL and hostile alternatives', () => {
  assert.deepEqual(parseRepoUrl('https://github.com/OpenAI/example.git/'), {
    owner: 'OpenAI', repo: 'example', url: 'https://github.com/OpenAI/example',
  });
  for (const url of ['https://github.com.evil.test/o/r', 'https://github.com@evil.test/o/r', 'https://x@github.com/o/r',
    'https://github.com:443/o/r', 'https://github.com/o/r/pulls', 'https://github.com/o/r?token=fake',
    'https://github.com/o/%2e%2e', 'https://github.com/o/..', 'https://github.com/o/r\n', 'http://github.com/a/b',
    'git@github.com:o/r', 'https://github.com/o/.git']) assert.equal(parseRepoUrl(url), null, url);
});

test('inspect uses only bounded public endpoints and verified SHA', async t => {
  const calls = [];
  const sha = 'a'.repeat(40);
  const tree = 'b'.repeat(40);
  const responses = {
    '': { html_url: 'https://github.com/synthetic/example', private: false, default_branch: 'main' },
    '/commits/HEAD': { sha, commit: { tree: { sha: tree } } },
    [`/git/trees/${tree}?recursive=1`]: { tree: [{ path: 'package.json' }, { path: 'next.config.ts' }] },
    '/readme': { encoding: 'base64', content: Buffer.from('Example README\nAuthorization: bearer aaa-secret').toString('base64') },
    '/license': { license: { spdx_id: 'MIT' } },
    '/releases?per_page=5': [{ tag_name: 'v1.0.0' }],
    '/tags?per_page=5': [{ name: 'v1.0.0' }],
    '/issues?state=open&per_page=8': [{ number: 1, title: 'Example' }, { number: 2, pull_request: {} }],
    '/pulls?state=open&per_page=5': [{ number: 2, title: 'Example PR' }],
    '/languages': { JavaScript: 12 },
  };
  const approve = async () => true;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const root = 'https://api.github.com/repos/synthetic/example';
    assert.ok(url.startsWith(root));
    assert.equal(options.redirect, 'error');
    assert.equal(options.method, 'GET');
    assert.equal(options.headers.Authorization, undefined);
    const endpoint = url.slice(root.length);
    assert.ok(Object.hasOwn(responses, endpoint), endpoint);
    calls.push(endpoint);
    return new Response(JSON.stringify(responses[endpoint]));
  });
  const url = 'https://github.com/synthetic/example';
  assert.equal((await run('inspect', { url }, { approve: async () => false })).ok, false);
  assert.equal(calls.length, 0);
  const result = await run('inspect', { url }, { approve });
  assert.equal(result.ok, true, result.text);
  assert.equal(result.evidence.sha, sha);
  assert.deepEqual(result.evidence.issues, ['#1 Example']);
  assert.deepEqual(result.evidence.pulls, ['#2 Example PR']);
  assert.deepEqual(result.evidence.tooling, ['Node.js', 'Next.js']);
  assert.deepEqual(result.evidence.languages, ['JavaScript']);
  assert.match(result.text, /MIT|Example README/);
  assert.doesNotMatch(result.text, /aaa-secret/);
  assert.equal(calls.length, 10);
  responses[''].private = true;
  assert.equal((await run('inspect', { url }, { approve })).ok, false);
  assert.equal(calls.length, 11);
});

test('account checks, private approvals, quota and API failures use mock services', async t => {
  const token = 'ghp_mock_fixture_token_123';
  const urls = [];
  let cliCalls = 0;
  let login = 'castle923';
  let failure;
  let identityLimited = false;
  const fixture = 'https://github.com/synthetic/private-fixture';
  t.mock.method(childProcess, 'spawn', (exe, args) => {
    assert.match(exe, /(?:GitHub CLI\/gh\.exe|\/usr\/bin\/gh)$/);
    assert.deepEqual(args, ['auth', 'token', '--hostname', 'github.com', '--user', 'castle923']);
    cliCalls++;
    const proc = new EventEmitter();
    proc.stdout = new EventEmitter();
    queueMicrotask(() => {
      proc.stdout.emit('data', Buffer.from(`${token}\n`));
      proc.emit('close', 0);
    });
    return proc;
  });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, `Bearer ${token}`);
    const address = new URL(url);
    assert.equal(address.origin, 'https://api.github.com');
    urls.push(address.pathname);
    const headers = { 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': '4990', 'x-ratelimit-reset': '1770001000' };
    if (address.pathname === '/user') return identityLimited
      ? new Response('', { status: 403, headers: { ...headers, 'x-ratelimit-remaining': '0' } })
      : Response.json({ login }, { headers });
    if (failure === 'network') throw Error('mock network');
    if (failure) return new Response('', { status: failure.code, headers: { ...headers, ...failure.headers } });
    if (address.pathname === '/rate_limit') return Response.json({ resources: { core: { remaining: 4890, limit: 5000, reset: 1770001000 } } });
    if (address.pathname === '/repos/synthetic/private-fixture') return Response.json({ html_url: fixture, private: true }, { headers });
    if (address.pathname.endsWith('/commits/HEAD')) return Response.json({ sha: 'b'.repeat(40) }, { headers });
    if (address.pathname.endsWith('/readme')) return Response.json({ encoding: 'base64', content: Buffer.from('Mock private README').toString('base64') }, { headers });
    return new Response('', { status: 404, headers });
  });
  const ctx = { githubAccount: 'castle923', approve: async () => true };
  assert.equal((await run('quota', {}, { ...ctx, approve: async () => false })).ok, false);
  assert.equal((await run('quota', {}, { ...ctx, githubAccount: 'another' })).ok, false);
  assert.equal(cliCalls, 0);
  login = 'another';
  assert.equal((await run('quota', {}, ctx)).ok, false);
  assert.deepEqual(urls.splice(0), ['/user']);
  login = 'castle923';
  identityLimited = true;
  const limitedIdentity = await run('quota', {}, ctx);
  assert.equal(limitedIdentity.ok, false);
  assert.match(limitedIdentity.quotaText, /castle923 \(인증 미확인\).*0\/5000.*KST/);
  assert.deepEqual(urls.splice(0), ['/user']);
  identityLimited = false;
  const quota = await run('quota', {}, ctx);
  assert.equal(quota.ok, true, quota.text);
  assert.match(quota.quotaText, /castle923.*4890\/5000.*KST/);
  const blocked = await run('inspect', { url: fixture }, ctx);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.private, true);
  assert.equal(urls.includes('/repos/synthetic/private-fixture/commits/HEAD'), false);
  const declined = await run('inspect', { url: fixture, private: true }, { ...ctx, approve: async title => !title.includes('세부정보') });
  assert.equal(declined.ok, false);
  assert.equal(declined.private, true);
  assert.equal(urls.includes('/repos/synthetic/private-fixture/readme'), false);
  for (let index = 0; index < 2; index++) {
    const reviewed = await run('inspect', { url: fixture, private: true }, ctx);
    assert.equal(reviewed.ok, true, reviewed.text);
    assert.equal(reviewed.private, true);
    assert.match(reviewed.text, /Mock private README/);
    assert.doesNotMatch(JSON.stringify(reviewed), /ghp_mock_fixture_token_123/);
  }
  assert.equal(urls.filter(url => url.endsWith('/readme')).length, 2);
  for (const [problem, message] of [[{ code: 401 }, /401.*gh auth login/], [{ code: 403 }, /거부.*403/],
    [{ code: 403, headers: { 'x-ratelimit-remaining': '0' } }, /한도.*403/], [{ code: 429 }, /한도.*429/],
    [{ code: 404 }, /404/], ['network', /네트워크/]]) {
    failure = problem;
    urls.length = 0;
    const result = await run('inspect', { url: fixture }, ctx);
    assert.equal(result.ok, false);
    assert.match(result.text, message);
    assert.equal(urls.length, 2);
  }
});

test('isolated Git lifecycle, scoped commits and worktrees', async () => {
  const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'jarvis-dev-git-'));
  const dir = path.join(baseDir, 'fixture');
  const dest = path.join(baseDir, 'worktree');
  const blocked = path.join(baseDir, 'denied');
  const ctx = { baseDir, approve: async () => true };
  const expectOk = async (action, args, custom = ctx) => {
    const result = await run(action, { dir, ...args }, custom);
    assert.equal(result.ok, true, `${action}: ${result.text}`);
    return result;
  };
  try {
    assert.equal((await run('init', { dir: blocked }, { ...ctx, approve: async () => false })).ok, false);
    await assert.rejects(fs.lstat(blocked), { code: 'ENOENT' });
    assert.equal((await run('init', { dir: path.dirname(baseDir) }, ctx)).ok, false);
    await expectOk('init');
    assert.equal((await expectOk('status')).url, null);
    await fs.writeFile(path.join(dir, 'tracked.txt'), 'one\n');
    await fs.writeFile(path.join(dir, 'other.txt'), 'unrelated\n');
    assert.match((await expectOk('status')).text, /\?\? tracked.txt/);
    assert.equal((await run('commit', { dir, message: 'Denied', files: ['../other.txt'] }, ctx)).ok, false);
    assert.equal((await run('commit', { dir, message: 'Denied', files: ['.env'] }, ctx)).ok, false);
    const changedDuringApproval = await run('commit', { dir, message: 'Fixture', files: ['tracked.txt'] }, {
      ...ctx, approve: async () => { await fs.writeFile(path.join(dir, 'tracked.txt'), 'two\n'); return true; },
    });
    assert.equal(changedDuringApproval.ok, false);
    assert.match(changedDuringApproval.text, /바뀌었습니다/);
    const first = await expectOk('commit', { message: 'First fixture commit', files: ['tracked.txt'] });
    assert.match(first.sha, /^[a-f0-9]{40}$/);
    assert.match((await expectOk('status')).text, /\?\? other.txt/);
    await fs.writeFile(path.join(dir, 'tracked.txt'), 'updated\ngithub_pat_fixture_only\n');
    const diff = await expectOk('diff');
    assert.match(diff.text, /\+updated/);
    assert.doesNotMatch(diff.text, /github_pat_fixture_only/);
    await expectOk('branch', { branch: 'feature/example' });
    assert.match((await expectOk('branch')).text, /feature\/example/);
    await expectOk('worktree', { dest, branch: 'feature/example' });
    assert.equal(await fs.readFile(path.join(dest, 'tracked.txt'), 'utf8'), 'two\n');
    assert.match((await expectOk('status', { dir: dest })).text, /feature\/example/);
    await fs.rm(path.join(dir, 'tracked.txt'));
    await expectOk('commit', { message: 'Delete fixture', files: ['tracked.txt'] });
    assert.doesNotMatch((await expectOk('status')).text, /tracked.txt/);
    assert.equal((await run('clone', { dir: blocked, url: 'file:///rejected' }, ctx)).ok, false);
    await fs.appendFile(path.join(dir, '.git', 'config'), '\n[filter "unsafe"]\nclean = exit 77\n');
    assert.match((await run('status', { dir }, ctx)).text, /허용하지 않는 Git 설정/);
  } finally {
    // Only the unique directory created by this test is owned here.
    assert.equal(path.dirname(await fs.realpath(baseDir)), await fs.realpath(os.tmpdir()));
    await fs.rm(baseDir, { recursive: true, force: true });
    await assert.rejects(fs.lstat(baseDir), { code: 'ENOENT' });
  }
});

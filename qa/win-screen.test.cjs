'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const childProcess = require('node:child_process');

const realSpawn = childProcess.spawn;
const launched = [];
const target={status:'target',app:'notepad',pid:'21',hwnd:'300',fingerprint:Buffer.alloc(32,7).toString('base64')};
let next = { payload: { status: 'ok', app: 'notepad', lines: ['내용'] } };
childProcess.spawn = (exe, args, options) => {
  const spec = Array.isArray(next)?next.shift():next;
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  child.killed = false;
  child.kill = () => {
    child.killed = true;
    setImmediate(() => child.emit('close', 1));
    return true;
  };
  launched.push({ exe, args, options, child, input: '' });
  const launch = launched.at(-1);
  child.stdin.on('data', (chunk) => { launch.input += chunk.toString(); });
  child.stdin.on('finish', () => {
    if (spec.hang) return;
    if (spec.error) return setImmediate(() => child.emit('error', new Error(spec.error)));
    if (spec.payload) child.stdout.end(JSON.stringify(spec.payload));
    else child.stdout.end('');
    setImmediate(() => child.emit('close', spec.code ?? 0));
  });
  return child;
};

const { handle } = require('../desktop/win-screen.cjs');
test.after(() => { childProcess.spawn = realSpawn; });

const request = '지금 화면에 뭐가 보여?';
const context = (approve, signal) => ({ approve, signal, paths: {}, win: {}, app: {}, dialog: {} });

test('only an unquoted, direct, one-line Korean screen question matches', async () => {
  const approve = () => assert.fail('unmatched text must not request approval');
  for (const text of [
    '“지금 화면에 뭐가 보여?”',
    '지금 화면에 뭐가 안 보여?',
    '지금 화면에 뭐가 보여? 그리고 파일도 열어줘',
    '‘지금 화면에 뭐가 보여?’를 설명해줘',
    '지금 화면에 뭐가 보여?\n추가 지시',
  ]) assert.equal(await handle(text, context(approve)), null);
  assert.equal(launched.length, 0);
});

test('approval denial does not start PowerShell or read the screen', async () => {
  next = { payload: { status: 'ok', app: 'notepad', lines: ['must not read'] } };
  let approvals = 0;
  const result = await handle(request, context(async (title, detail) => {
    approvals++;
    assert.match(title, /화면 읽기/);
    assert.match(detail, /한 번/);
    return false;
  }));
  assert.equal(approvals, 1);
  assert.match(result, /승인하지 않아 화면을 읽지 않았습니다/);
  assert.equal(launched.length, 0);
});

test('approved query returns bounded accessibility text from one foreground window', async () => {
  next = [{payload:target},{ payload: { status: 'ok', app: 'notepad', lines: ['제목', '읽을 수 있는 문장'] } }];
  let approvals = 0;
  const result = await handle(request, context(async (_,detail) => {
    if(++approvals===2)assert.match(detail,/notepad\nPID 21 · 창 번호 300/);
    return true;
  }));
  assert.equal(approvals, 2);
  assert.equal(JSON.parse(launched.at(-2).input).phase,'identify');
  assert.equal(JSON.parse(launched.at(-1).input).expected,target.fingerprint);
  assert.match(result, /현재 전면 창\(notepad\)/);
  assert.match(result, /읽을 수 있는 문장/);
  assert.match(result, /화면 이미지는 읽지 않았습니다/);
  const launch = launched.at(-1);
  assert.equal(launch.args[0], '-NoLogo');
  assert.equal(launch.args[4], '-EncodedCommand');
  assert.equal(launch.options.shell, undefined);
  assert.equal(JSON.parse(launch.input).ownerPid, process.pid);
  const script = Buffer.from(launch.args[5], 'base64').toString('utf16le');
  assert.match(script, /GetForegroundWindow/);
  assert.match(script, /GetWindowText/);
  assert.doesNotMatch(script,/MainWindowTitle/);
  assert(script.indexOf('$request.expected -cne $fingerprint')<script.indexOf('AutomationElement]::FromHandle'));
  assert.match(script, /IsPassword/);
  assert.match(script, /50004,50030/);
  assert.doesNotMatch(script, /지금 화면에 뭐가 보여/);
});

test('rejecting a specific window stops before UIA, identity changes discard the result',async()=>{
  next=[{payload:target}];
  const count=launched.length;
  let requests=0;
  assert.match(await handle(request,context(async()=>++requests===1)),/승인하지 않아/);
  assert.equal(launched.length,count+1);
  assert.equal(JSON.parse(launched.at(-1).input).phase,'identify');
  next=[{payload:target},{payload:{status:'changed',lines:['do not return this']}}];
  const changed=await handle(request,context(async()=>true));
  assert.match(changed,/대상 창이 바뀌어/);
  assert.doesNotMatch(changed,/do not return this/);
});

test('protected windows are refused and PowerShell errors are sanitized', async () => {
  next = { payload: { status: 'blocked', app: '', lines: [] } };
  assert.match(await handle(request, context(async () => true)), /보호 대상 또는 다른 세션/);
  next = { code: 1, error: 'secret screen text' };
  const result = await handle(request, context(async () => true));
  assert.match(result, /접근성 텍스트를 확인할 수 없습니다/);
  assert.doesNotMatch(result, /secret screen text/);
});

test('pre-cancel and cancellation during UIA do not return screen text', async () => {
  const before = new AbortController();
  before.abort();
  assert.match(await handle(request, context(() => assert.fail('cancelled request must not ask'), before.signal)), /취소/);
  const controller = new AbortController();
  next = { hang: true };
  const pending = handle(request, context(async () => true, controller.signal));
  setTimeout(() => controller.abort(), 10);
  assert.match(await pending, /취소/);
  assert.equal(launched.at(-1).child.killed, true);
});

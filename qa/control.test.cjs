'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createHandler } = require('../desktop/control.cjs');

const target = { pid: 3210, hwnd: '67890' };
const identity = { ...target, app: 'Notepad', started: '1234', titleHash: 'window-a' };
const prefix = '창 PID 3210 HWND 67890 ';

function harness(result) {
  const calls = [];
  const handle = createHandler({ read: async (spec) => {
    calls.push(spec);
    if (spec.action === 'identify') return { identity };
    if (spec.action === 'windows') return { windows: [identity] };
    if (spec.action === 'monitors') return { monitors: [{ index: 2, width: 1920, height: 1080 }] };
    return result;
  }, vision: async (png) => { calls.push({ action: 'vision model', png }); return '찾기 버튼이 있습니다.'; } });
  return { calls, handle };
}

test('lists only the supplied window identity and monitor measurements without approval', async () => {
  const { calls, handle } = harness();
  assert.match(await handle('창 목록', { approve: assert.fail }), /PID 3210 HWND 67890/);
  assert.match(await handle('모니터 목록', { approve: assert.fail }), /모니터 2 · 1920×1080/);
  assert.deepEqual(calls, [{ action: 'windows' }, { action: 'monitors' }]);
});

test('explicit operations require approval and pass the original target fingerprint', async () => {
  for (const [instruction, action] of [['모니터 2로 이동','move'], ['크기 800x600','resize'], ['스크롤 아래','scroll'],
    ['버튼 "Find" 클릭','button'], ['찾기 입력 "회의"','input'], ['단축키 Ctrl+F','find'], ['미디어 일시 정지','media'], ['마우스 이동 80 30','mouse']]) {
    const { calls, handle } = harness({ status: 'verified' });
    const result = await handle(prefix + instruction, { approve: async (_, detail) => {
      assert.match(detail, /Notepad · PID 3210 HWND 67890/);
      assert.deepEqual(calls, [{ action: 'identify', target }]);
      return true;
    } });
    assert.match(result, /확인했습니다|입력됐습니다/);
    assert.equal(calls[1].action, action);
    assert.deepEqual(calls[1].identity, identity);
  }
});

test('denial, abort, changed target and unconfirmed checks never retry a mutation', async () => {
  const denied = harness({ status: 'verified' });
  assert.match(await denied.handle(prefix + '크기 800x600', { approve: async () => false }), /취소/);
  assert.equal(denied.calls.length, 1);
  const aborted = new AbortController();
  const cancelled = harness();
  assert.match(await cancelled.handle(prefix + '모니터 2로 이동', { signal: aborted.signal,
    approve: async () => { aborted.abort(); return true; } }), /취소/);
  assert.equal(cancelled.calls.length, 1);
  for (const status of ['blocked', 'unconfirmed']) {
    const moved = harness({ status });
    const response = await moved.handle(prefix + '모니터 2로 이동', { approve: async () => true });
    assert.doesNotMatch(response, /이동한 창을 확인했습니다/);
    assert.equal(moved.calls.length, 2);
  }
});

test('unsafe control, credential input, malformed identifiers, and multi-action text are refused', async () => {
  const { calls, handle } = harness();
  for (const text of [prefix + '찾기 입력 "password"', prefix + '버튼 "삭제" 클릭', prefix + '단축키 Alt+F4',
    prefix + '버튼 "Find" 클릭하고 저장해줘', '창 PID 9999999999 HWND 67890 마우스 이동 3 3', '시스템 음량 101%']) {
    assert.match(await handle(text), /실행하지 않았습니다/);
  }
  assert.equal(await handle('창 위치 조정은 무엇인가요?'), null);
  assert.deepEqual(calls, []);
});

test('only an approved verified masked window image is passed to vision', async () => {
  const ready = harness({ status: 'verified', png: 'synthetic-masked-image' });
  const result = await ready.handle(prefix + '안전 화면 분석', { approve: async (_, detail) => {
    assert.match(detail, /나머지는 검게 가립니다/);
    return true;
  } });
  assert.match(result, /로컬 Gemma 분석/);
  assert.deepEqual(ready.calls.map(({ action }) => action), ['identify', 'vision', 'vision model']);
  const unavailable = harness({ status: 'unconfirmed' });
  assert.match(await unavailable.handle(prefix + '안전 화면 분석', { approve: async () => true }), /중단했습니다/);
  assert.equal(unavailable.calls.length, 2);
});

test('system volume requires approval and only reports a verified level', async () => {
  const { calls, handle } = harness({ status: 'verified', volume: 42 });
  assert.match(await handle('시스템 음량 42%', { approve: async () => false }), /취소/);
  assert.deepEqual(calls, []);
  assert.match(await handle('시스템 음량 42%', { approve: async () => true }), /42%를 확인했습니다/);
  assert.deepEqual(calls, [{ action: 'volume', volume: 42, identity: undefined }]);
});

test('reports an already open Find field separately from a performed action', async () => {
  const { calls, handle } = harness({ status:'already' });
  assert.equal(await handle(prefix + '단축키 Ctrl+F', { approve:async (_, detail) => {
    assert.match(detail, /찾기 버튼/);
    assert.doesNotMatch(detail, /Alt\+Tab/);
    return true;
  } }), '찾기 입력란이 이미 열려 있습니다.');
  assert.deepEqual(calls.map(({action})=>action), ['identify','find']);
});
test('compares only approved button regions without sending a second image',async()=>{
  const capture={status:'verified',png:'synthetic',regions:[{box:[10,20,30,40],digest:'first'}]};
  const {handle,calls}=harness(capture);
  const inspect=()=>handle(prefix+'안전 화면 분석',{approve:async()=>true});
  assert.doesNotMatch(await inspect(),/직전 승인/);
  assert.match(await inspect(),/변화 0곳/);
  capture.regions[0].digest='second';
  assert.match(await inspect(),/변화 1곳.*10,20,30,40/);
  assert.equal(calls.filter(c=>c.action==='vision model').length,3);
});

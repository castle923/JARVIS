'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createHandler } = require('../desktop/win-system.cjs');
test('protection only reads after one-time consent and never returns raw events',async()=>{
  let reads=0;
  const handle=createHandler({read:async op=>{
    assert.equal(op,'protection');reads++;
    return {av:true,realtime:false,domain:true,public:true,private:true,stale:true,detections:3,path:'DO_NOT_DISPLAY'};
  }});
  for(const text of ['보안 상태 확인하지 마','보안 보고서란 뭐야?','보안 상태 확인해줘\n다른 작업','보안 상태 확인해줘 그리고 삭제해줘'])
    assert.equal(await handle(text),null);
  assert.match(await handle('보안 상태 확인해줘',{approve:async()=>false}),/취소/);
  assert.equal(reads,0);
  const output=await handle('내 컴퓨터 보안 상태 확인해줘',{approve:async()=>true});
  assert.equal(reads,1);assert.match(output,/실시간 보호 꺼짐/);assert.match(output,/3건/);
  assert.match(output,/보호 기록/);assert.doesNotMatch(output,/DO_NOT_DISPLAY/);
});
test('unavailable and empty threat histories are distinct and cancellation drops results',async()=>{
  const ctx={approve:async()=>true};
  const report=read=>createHandler({read})('보안 보고서 작성해줘',ctx);
  for(const data of [{},{detections:null},{detections:-2},{detections:'0'}]){
    assert.match(await report(async()=>data),/탐지 기록 · 확인 불가/);
  }
  assert.doesNotMatch(await report(async()=>{throw Error('failure')}),/0건|failure/);
  assert.match(await report(async()=>({detections:0})),/탐지 기록 · 0건/);
  const ctrl=new AbortController();ctx.signal=ctrl.signal;
  await assert.rejects(report(async()=>{ctrl.abort();return {detections:2}}),{name:'AbortError'});
});

const target = { pid: 1250, path: 'C:\\Windows\\System32\\notepad.exe', session: 1, owner: 'user-sid', started: '12345', window: '225' };
const processes = [{ name: 'Notepad', pid: target.pid, memory: 2 ** 30 }];
const metrics = { cpu: 93, total: 32 * 2 ** 30, available: 3 * 2 ** 30,
  disks: [{ drive: 'C:', free: 6 * 2 ** 30, total: 128 * 2 ** 30 }] };

function harness({ close = { requested: true }, found = target, windows = processes } = {}) {
  const actions = [];
  const handle = createHandler({
    read: async (operation, options) => {
      actions.push([operation, options]);
      return { metrics, diagnosis: { metrics, processes }, processes: { processes }, organize: { processes: windows },
        pid: processes[0], target: found, close }[operation];
    },
    readGpu: async () => {
      actions.push(['gpu']);
      return [{ name: 'RTX Test', utilization: 91, vramUsed: 800, vramTotal: 1600 }];
    },
    open: async (app) => { actions.push(['open', app]); return true; },
  });
  return { handle, actions };
}

test('hardware status and diagnosis use measurements instead of guessing', async () => {
  const { handle, actions } = harness();
  assert.match(await handle('현재 GPU 사용량 알려줘'), /RTX Test 사용률 91%/);
  assert.match(await handle('CPU 사용률 보여줘'), /CPU 사용률 93%/);
  assert.match(await handle('RAM 사용량을 알려줘'), /총 32\.0 GiB/);
  assert.match(await handle('디스크 남은 용량 알려줘'), /C: 드라이브 6\.0 GiB/);
  const diagnostic = await handle('컴퓨터 성능이 왜 느린지 확인해줘');
  assert.match(diagnostic, /지연의 원인을 확정하려면/);
  assert.match(diagnostic, /GPU 사용률이 높습니다/);
  assert.match(diagnostic, /여유 공간이 10% 미만/);
  assert.match(diagnostic, /Notepad \(PID 1250/);
  assert.deepEqual(actions.map(([action]) => action), ['gpu', 'metrics', 'metrics', 'metrics', 'diagnosis', 'gpu']);
});

test('direct launch uses an allowed app id and list cleanup only reads', async () => {
  const { handle, actions } = harness();
  assert.match(await handle('크롬 실행해줘'), /요청을 보냈습니다/);
  const result = await handle('현재 실행 중인 프로그램 정리해줘', { approve: assert.fail });
  assert.match(result, /현재 세션의 창이 열린 프로그램/);
  assert.match(result, /Notepad \(PID 1250/);
  assert.match(result, /메모장 PID 1234 닫아줘/);
  assert.deepEqual(actions, [['open', '크롬'], ['organize', {}]]);
  assert.match(await handle('프로세스 PID 1250 정보를 알려줘'), /Notepad/);
  assert.match(await handle('PID 9999999999 알려줘'), /올바른 PID/);
  assert.equal(actions.at(-1)[1].pid, 1250);
});

test('negations, quotes, multiple actions and executable paths are not accepted', async () => {
  const { handle, actions } = harness();
  const invalid = ['크롬 실행하지 마', '“크롬 실행해줘”', '크롬 실행해줘. 메모장도 켜줘',
    '크롬 실행해줘\n메모장 종료해줘', 'C:\\Windows\\notepad.exe 실행해줘',
    'https://example.org 크롬으로 열어줘', '메모장 전부 닫아줘', '메모장 PID 1234 또는 4321 닫아줘'];
  for (const instruction of invalid) assert.equal(await handle(instruction), null, instruction);
  assert.deepEqual(actions, []);
});

test('explicit eligible window requires approval and sends its original identity to recheck', async () => {
  const { handle, actions } = harness();
  const result = await handle('메모장 PID 1250 닫아줘', { approve: async (title, message) => {
    assert.equal(title, '앱 창 닫기');
    assert.match(message, /PID 1250/);
    assert.match(message, /저장 확인/);
    assert.deepEqual(actions, [['target', { pid: 1250, app: 'notepad' }]]);
    return true;
  } });
  assert.match(result, /닫기 요청을 보냈습니다/);
  assert.deepEqual(actions.at(-1), ['close', { pid: 1250, app: 'notepad', target }]);
});

test('reject a protected app or missing window and respect an approval refusal', async () => {
  const { handle, actions } = harness();
  assert.match(await handle('크롬 PID 1250 닫아줘', { approve: assert.fail }), /종료할 수 없습니다/);
  assert.deepEqual(actions, []);
  assert.match(await handle('메모장 PID 1250 종료해줘', { approve: async () => false }), /취소/);
  assert.equal(actions.length, 1);
  const missing = harness({ found: null });
  assert.match(await missing.handle('계산기 PID 1250 닫아줘', { approve: assert.fail }), /단일 창을 확인하지 못했습니다/);
  assert.deepEqual(missing.actions.map(([action]) => action), ['target']);
});

test('changed window and abort after approval do not claim shutdown', async () => {
  const changed = harness({ close: null });
  assert.match(await changed.handle('메모장 PID 1250 닫아줘', { approve: async () => true }), /창이 바뀌었거나/);
  const pending = harness();
  const controller = new AbortController();
  const result = await pending.handle('메모장 PID 1250 닫아줘', { signal: controller.signal,
    approve: async () => { controller.abort(); return true; } });
  assert.match(result, /요청이 취소되었습니다/);
  assert.deepEqual(pending.actions.map(([action]) => action), ['target']);
});

test('hosted calculator is listed by app PID and passes both window identities to the recheck', async () => {
  const found = { ...target, pid: 9450, window: '300', child: '310', hostPid: 9970,
    hostPath: 'C:\\Windows\\System32\\ApplicationFrameHost.exe', hostStarted: '1100',
    path: 'C:\\Program Files\\WindowsApps\\Microsoft.WindowsCalculator_1.2.3.4_x64__8wekyb3d8bbwe\\CalculatorApp.exe' };
  const windows = [{ name: 'CalculatorApp', app: 'calculator', pid: 9450, memory: 10 ** 8 }];
  const { handle, actions } = harness({ found, windows });
  const listed = await handle('현재 실행 중인 프로그램 정리해줘');
  assert.match(listed, /계산기 \(PID 9450,/);
  assert.doesNotMatch(listed, /9970/);
  const rejected = await handle('계산기 PID 9450 닫아줘', { approve: async () => false });
  assert.equal(rejected, '창 닫기를 취소했습니다.');
  assert.deepEqual(actions.map(([action]) => action), ['organize', 'target']);
  const requested = await handle('계산기 PID 9450 닫아줘', { approve: async () => true });
  assert.match(requested, /닫기 요청을 보냈습니다/);
  assert.deepEqual(actions.at(-1), ['close', { pid: 9450, app: 'calculator', target: found }]);
});

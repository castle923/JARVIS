'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createAdapter } = require('../desktop/pc-apps.cjs');

const clock = 1797400000000;
const target = { app:'Notepad', pid:1250, hwnd:'20034', started:String(BigInt(clock + 62135596800000) * 10000n + 5000n), path:'C:\\Windows\\System32\\notepad.exe', titleHash:'empty' };
const approve = async () => true;

function fixture(initial = []) {
  let visible = initial;
  const effects = [];
  const desk = createAdapter({ now:()=>clock, wait:async()=>{},
    read: async ({ action, target: handle }) => action === 'windows' ? {windows:visible}
      : {identity:visible.find((row)=>row.pid===handle.pid&&row.hwnd===handle.hwnd)},
    start: async (app) => { effects.push(['open',app]); visible=[target]; return true; },
    execute: async (spec) => { effects.push([spec.action,spec]); return {ok:true,text:'verified'}; },
  });
  return { desk,effects,change:(rows)=>{visible=rows;} };
}

test('matches a named browser by unique window and refuses an ambiguous one', async () => {
  const edge = { ...target, app:'Edge' };
  const {desk,effects,change}=fixture([edge]);
  assert.equal(await desk.handle('브라우저를 두 번째 모니터로 옮겨줘.',{approve}), 'verified');
  assert.equal(effects[0][1].monitor,2);
  assert.deepEqual(effects[0][1].expected,edge);
  change([edge,{...edge,app:'Chrome',hwnd:'1234'}]);
  assert.match((await desk.run('move',{app:'브라우저',monitor:2},{approve})).text,/여러 개/);
  assert.equal(effects.length,1);
});

test('starts once after approval and refuses typing or closing an unrelated or changed window', async () => {
  const existing=fixture([target]);
  assert.equal((await existing.desk.run('type',{app:'메모장',text:'테스트 문장'},{approve})).ok,false);
  assert.equal((await existing.desk.run('close',{app:'메모장'},{approve})).ok,false);
  assert.deepEqual(existing.effects,[]);
  const {desk,effects,change}=fixture();
  assert.equal((await desk.run('open',{app:'메모장'},{approve:async()=>false})).ok,false);
  assert.equal((await desk.run('open',{app:'메모장'},{approve})).ok,true);
  assert.equal((await desk.run('open',{app:'메모장'},{approve})).ok,true);
  assert.deepEqual(effects,[['open','Notepad']]);
  change([{...target,titleHash:'changed'}]);
  assert.equal((await desk.run('close',{app:'메모장'},{approve})).ok,false);
  change([target]);
  assert.equal((await desk.run('close',{app:'메모장'},{approve})).ok,true);
  assert.equal(effects.at(-1)[0],'close');
});

test('rejects invalid arguments and accepts one verified edit of a fresh blank Notepad', async () => {
  const {desk,effects}=fixture();
  await desk.run('open',{app:'메모장'},{approve});
  assert.equal((await desk.run('resize',{app:'메모장',width:-1,height:720},{approve})).ok,false);
  assert.equal((await desk.run('type',{app:'메모장',text:'비밀번호 1234'},{approve})).ok,false);
  assert.equal((await desk.run('type',{app:'메모장',text:'합성 회의 기록'},{approve})).ok,true);
  assert.equal(effects.at(-1)[1].value,'합성 회의 기록');
  assert.equal((await desk.run('type',{app:'메모장',text:'다시 쓰기'},{approve})).ok,false);
  assert.equal(await desk.handle('메모장으로 무엇을 할 수 있어?'),null);
});

test('reuses a previously verified Calculator identity only when the core survives rehosting', async () => {
  const calculator = { ...target, app:'Calculator', path:'C:\\Program Files\\WindowsApps\\CalculatorApp.exe',
    framePid:50, frameStarted:'90', uiaHwnd:'315' };
  const rebound = { ...calculator, hwnd:'20058', framePid:51, frameStarted:'91' };
  let windows = [calculator];
  let recovered = rebound;
  const mutations = [];
  const { run } = createAdapter({
    read:async ({ action, identity }) => action === 'windows' ? {windows} :
      action === 'recoverCalculator' ? (assert.equal(identity.uiaHwnd,'315'),{identity:recovered}) : {identity:calculator},
    execute:async (spec) => { mutations.push(spec); return {ok:true,text:'verified'}; },
  });
  assert.equal((await run('minimize',{app:'계산기'},{approve})).ok,true);
  windows = [];
  assert.equal((await run('restore',{app:'계산기'},{approve})).ok,true);
  assert.equal(mutations.at(-1).target.hwnd,'20058');
  recovered = {...rebound,uiaHwnd:'999'};
  assert.equal((await run('restore',{app:'계산기'},{approve})).ok,false);
  assert.equal(mutations.length,2);
});

test('does not launch when Calculator already has a process without a verified window', async () => {
  const { run } = createAdapter({
    read:async ({action}) => action === 'windows' ? {windows:[]} : {present:true},
    start:assert.fail,
  });
  const result = await run('open',{app:'계산기'},{approve});
  assert.equal(result.ok,false);
  assert.match(result.text,/추가 실행을 중단/);
});

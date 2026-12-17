'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const api = require('../desktop/api.cjs');
const { handle, select } = require('../desktop/windows.cjs');
const { relevant, route, schema, check, openInstalled } = require('../desktop/win-tools.cjs');

const ctx = (approve = async () => assert.fail('Unexpected approval')) => ({ signal: new AbortController().signal, approve });
const call = (name, args = {}, id = 'c1') => ({ id, name, arguments: JSON.stringify(args) });
const script = (...turns) => { const seen = []; return { seen, step: async ({ messages }) => { seen.push(structuredClone(messages)); return turns.shift() || []; } }; };

test('calls outside the fixed list, values or types are refused', () => {
  for (const bad of [call('run_shell', { command: 'dir' }), call('constructor'), call('__proto__'), call('open_app', { app: 'cmd.exe' }),
    call('open_app'), call('run_diagnostic', { command: 'node --version & calc' }), call('close_app', { app: '메모장', pid: -1 }),
    call('close_app', { app: '크롬', pid: 5 }), call('close_app', { app: '메모장', pid: { toString: 1 } }), call('close_app', { app: '메모장', pid: true }),
    call('rename_file', { folder: '문서', from: 'a.txt', to: 'b.txt 이름을 c.txt' }), call('rename_file', { folder: '문서', from: 'a.txt\nx', to: 'b.txt' }),
    { id: 'x', name: 'open_app', arguments: '{' }, { id: 'x', name: 'open_app', arguments: '[]' }]) assert.equal(check(bad), null, bad.name);
  assert.deepEqual(check(call('open_app', { app: 'VS Code', extra: 1 })).args, { app: 'VS Code' });
});

test('every listed tool value is understood by the fixed handlers', async () => {
  const samples = { integer: 1234, query: '보고서', from: 'a b.txt', to: 'c.txt' };
  for (const { function: { name, parameters } } of schema.filter((item) => item.function.name !== 'open_installed_app' && item.function.name !== 'other_pc_action')) {
    const keys = Object.keys(parameters.properties);
    const variants = keys.length && parameters.properties[keys[0]].enum ? parameters.properties[keys[0]].enum : [null];
    for (const value of variants) {
      const args = Object.fromEntries(keys.map((key, index) => [key, index === 0 && value ? value : samples[key] ?? samples.integer]));
      const valid = check(call(name, args));
      assert.ok(valid, name);
      const aborted = new AbortController();
      const text = valid.tool.text(valid.args);
      // A cancelled signal proves the sentence is claimed without starting the operation.
      const claimed = [require('../desktop/win-system.cjs').handle, require('../desktop/win-files.cjs').handle, require('../desktop/control.cjs').handle].map((fn) => {
        aborted.abort();
        return fn(text, { signal: aborted.signal, paths: {} });
      });
      const handled = (await Promise.all(claimed)).some((result) => result !== null)
        || ['open_folder_in_vscode', 'read_screen', 'toggle_mute', 'run_diagnostic', 'run_web_project', 'pc_help'].includes(name);
      assert.ok(handled, text);
    }
  }
});

test('several tools run in order and only their own results are returned', async () => {
  const ran = [];
  const { seen, step } = script([call('open_app', { app: '메모장' }), call('open_app', { app: '계산기' }, 'c2')], [call('open_app', { app: '메모장' }, 'c3')]);
  const result = await route('메모장이랑 계산기 켜줘', ctx(), { step, handle: async (text) => { ran.push(text); return `${text} 완료`; } });
  assert.deepEqual(ran, ['메모장 실행해줘', '계산기 실행해줘']);
  assert.equal(result, '메모장 실행해줘 완료\n\n계산기 실행해줘 완료');
  assert.equal(seen.length, 1);
});

test('a window list can feed a later close request', async () => {
  const { seen, step } = script([call('pc_status', { item: 'open_windows' })], [call('close_app', { app: '메모장', pid: 4321 }, 'c2')]);
  const ran = [];
  await route('메모장 닫아줘', ctx(), { step, handle: async (text) => { ran.push(text); return 'Notepad (PID 4321)'; } });
  assert.deepEqual(ran, ['실행 중인 프로그램 정리해줘', '메모장 PID 4321 닫아줘']);
  assert.deepEqual(seen[1].slice(-1).map((message) => [message.role, message.tool_call_id, message.content]), [['tool', 'c1', 'Notepad (PID 4321)']]);
});

test('questions about working inside an app get the help text without a model call', async () => {
  assert.match(await select('vscode를 실행시켜서 해당 화면에서 코드 작업이 가능해?', ctx(), assert.fail), /아직 지원하지 않습니다/);
  assert.equal(await select('GPU로 학습이 가능한 모델이 뭐야?', ctx(), async () => []), null);
});

test('unsupported work is refused by its own tool, and declined or unrelated text is not selected', async () => {
  assert.match(await select('볼륨 30으로 낮춰줘', ctx(), script([call('other_pc_action', { action: '볼륨 조절' })]).step), /^볼륨 조절: .*실행하지 않았습니다/);
  for (const text of ['음소거는 하지 마', '크롬 열지 마세요', '소리 끄지 말아줘']) assert.equal(relevant(text), false, text);
  assert.equal(relevant('크롬은 열지 말고 엣지 열어줘'), true);
  assert.equal(await select('도커를 실행해서 DB 테스트하는 게 가능해?', ctx(), async () => []), null);
});

test('skipped or broken work is reported next to finished work', async () => {
  const six = ['VS Code', '크롬', '엣지', '메모장', '계산기', '탐색기'].map((app, i) => call('open_app', { app }, `c${i}`));
  const ok = async () => 'ok';
  assert.match(await route('x', ctx(), { step: script(six).step, handle: ok }), /(?:ok\n\n){5}한 번에 5가지/);
  assert.match(await route('x', ctx(), { step: script([call('open_app', { app: '메모장' }), call('close_app', { app: '크롬', pid: 1 })]).step, handle: ok }), /ok\n\n요청한 작업 중 일부/);
  assert.equal(await route('x', ctx(), { step: script([call('read_screen'), call('open_app', { app: '메모장' }, 'c2')]).step, handle: ok }), 'ok\n\nok');
  assert.match(await route('x', ctx(), { step: script([call('open_app', { app: '메모장' })]).step, handle: async () => { throw new Error('boom'); } }), /완료하지 못했습니다/);
});

test('only the window the user named can be closed', async () => {
  const step = () => script([call('close_app', { app: '메모장', pid: 4321 })]).step;
  assert.match(await route('크롬 창 닫아줘', ctx(), { step: step(), handle: assert.fail }), /실행하지 않았습니다/);
  assert.equal(await route('메모장 닫아줘', ctx(), { step: step(), handle: async () => 'ok' }), 'ok');
});

test('screen text is never sent back to the model', async () => {
  const { seen, step } = script([call('read_screen'), call('find_files', { folder: '문서', query: 'a' }, 'c2')]);
  await route('x', ctx(), { step, handle: async (text) => text.includes('화면') ? 'PRIVATE' : 'a.txt' });
  assert.equal(seen.length, 2);
  assert.ok(!JSON.stringify(seen).includes('PRIVATE'));
});

test('a refused approval stops the remaining tools', async () => {
  const { step } = script([call('toggle_mute'), call('run_diagnostic', { command: 'hostname' }, 'c2')]);
  let asked = 0;
  const result = await route('음소거하고 hostname 실행', ctx(async () => { asked++; return false; }), { step, handle });
  assert.match(result, /취소/);
  assert.equal(asked, 1);
});

test('changing tools still ask for approval when the model picks them', async () => {
  for (const item of [call('toggle_mute'), call('run_diagnostic', { command: 'hostname' })]) {
    let asked = 0;
    await route('실행', ctx(async () => { asked++; return false; }), { step: script([item]).step, handle });
    assert.equal(asked, 1, item.name);
  }
});

test('no call, unusable calls, endless calls and cancellation', async () => {
  assert.equal(await route('안녕', ctx(), { step: script().step, handle: assert.fail }), null);
  assert.match(await route('x', ctx(), { step: script([call('run_shell')]).step, handle: assert.fail }), /실행하지 않았습니다/);
  let rounds = 0;
  await route('x', ctx(), { step: async () => { rounds++; return [call('run_shell')]; }, handle: assert.fail });
  assert.equal(rounds, 4);
  let pid = 0;
  let ran = 0;
  await route('x', ctx(), { step: async () => [call('find_files', { folder: '문서', query: `q${++pid}` })], handle: async () => { ran++; return 'ok'; } });
  assert.equal(ran, 4);
  await assert.rejects(route('x', ctx(), { step: async () => { throw new Error('down'); }, handle }), /down/);
  const stop = new AbortController();
  await assert.rejects(route('x', { signal: stop.signal, approve: assert.fail },
    { step: async () => { stop.abort(); return [call('open_app', { app: '메모장' })]; }, handle: assert.fail }), /aborted/);
  assert.equal(relevant('피타고라스 정리 설명해줘'), false);
  assert.equal(relevant(`파일 ${'가'.repeat(600)}`), false);
});

test('installed apps need one match and approval, and links or uninstallers are hidden', async () => {
  const list = async () => [{ Name: 'Discord', AppID: 'com.squirrel.Discord' }, { Name: 'Steam', AppID: 'Valve.Steam' }, { Name: 'Steam Link', AppID: 'Valve.Link' },
    { Name: 'Steam 제거', AppID: 'x' }, { Name: 'Steam Support', AppID: 'https://example.org/' }, { Name: 'Bad', AppID: 'a"b' }, { Name: 'Git GUI', AppID: 'g1' }, { Name: 'Git LFS', AppID: 'g2' },
    { Name: '명령 프롬프트', AppID: '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\cmd.exe' }, { Name: 'Website', AppID: 'C:\\a\\b.url' }, { Name: '편집기', AppID: '{F38BF404-1D43-42F2-9305-67DE0B28FC23}\\regedit.exe' },
    { Name: '로컬 보안 정책', AppID: 'Microsoft.AutoGenerated.{22635044}' }, { Name: 'Mail', AppID: 'mailto:x' }, { Name: '카카오톡', AppID: '{6D809377-6AF0-444B-8957-A3773F02200E}\\Kakao\\KakaoTalk.exe' }];
  const opened = [];
  const io = { list, open: async (id) => opened.push(id) };
  assert.match(await openInstalled('없는앱', ctx(), io), /찾지 못했/);
  assert.match(await openInstalled('Bad', ctx(), io), /찾지 못했/);
  for (const name of ['명령 프롬프트', 'Website', '편집기', '로컬 보안 정책', 'Mail', 'cmd']) assert.match(await openInstalled(name, ctx(), io), /찾지 못했/, name);
  assert.match(await openInstalled('KakaoTalk', ctx(async () => false), io), /취소/);
  assert.match(await openInstalled('git', ctx(), io), /여러 개[\s\S]*Git GUI/);
  assert.match(await openInstalled('discord', ctx(async () => false), io), /실행하지 않았습니다/);
  assert.deepEqual(opened, []);
  assert.match(await openInstalled('steam', ctx(async (title, detail) => detail.includes('Valve.Steam')), io), /Steam 실행 요청/);
  assert.deepEqual(opened, ['Valve.Steam']);
});

test('tool selection reads streamed calls, drops plain answers and reports broken streams', async (t) => {
  const real = global.fetch;
  t.after(() => { global.fetch = real; });
  const reply = (...events) => { global.fetch = async (url, init) => { reply.body = JSON.parse(init.body); reply.url = url;
    return new Response(events.map((event) => `data: ${typeof event === 'string' ? event : JSON.stringify(event)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } }); }; };
  const delta = (value) => ({ choices: [{ delta: value }] });
  const request = { messages: [{ role: 'user', content: 'x' }], tools: schema, model: 'gemma4:12b' };
  reply(delta({ tool_calls: [{ id: 'a', function: { name: 'open_app', arguments: '{"app":"메모장"}' } }] }), '[DONE]');
  assert.deepEqual(await api.selectTools(request), [{ id: 'a', name: 'open_app', arguments: '{"app":"메모장"}' }]);
  assert.equal(reply.url, 'http://127.0.0.1:18744/v1/chat/completions');
  assert.equal(reply.body.temperature, 0);
  assert.equal(reply.body.tools.length, schema.length);
  reply(delta({ content: '없음' }), '[DONE]');
  assert.deepEqual(await api.selectTools(request), []);
  reply(delta({ content: '없음' }));
  await assert.rejects(api.selectTools(request), /interrupted/);
  reply(delta({ tool_calls: [{ id: 'a', function: { name: 'toggle_mute', arguments: '{}' } }] }));
  await assert.rejects(api.selectTools(request), /interrupted/);
  reply(delta({ content: '\n\nError during generation: x' }), '[DONE]');
  await assert.rejects(api.selectTools(request), /failed/);
  await assert.rejects(api.selectTools({ ...request, model: 'other' }), /approved/);
});

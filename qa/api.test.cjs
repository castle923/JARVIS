'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const api = require('../desktop/api.cjs');

function mockFetch(t, handler) {
  const previous = global.fetch;
  let current = handler;
  global.fetch = (...args) => current(...args);
  t.after(() => { global.fetch = previous; });
  return (next) => { current = next; };
}

function sseResponse(events) {
  const bytes = new TextEncoder().encode(events.join(''));
  return new Response(new ReadableStream({
    start(controller) {
      for (let offset = 0; offset < bytes.length; offset += 11) {
        controller.enqueue(bytes.slice(offset, offset + 11));
      }
      controller.close();
    },
  }), { headers: { 'content-type': 'text/event-stream' } });
}

test('chat streams only visible assistant content and accepts multi-turn input', async (t) => {
  let request;
  mockFetch(t, async (url, init) => {
    request = { url, init, payload: JSON.parse(init.body) };
    return sseResponse([
      'data: {"choices":[{"delta":{"content":"안녕 <thi"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"nk>숨김</think>하세요"}}]}\n\n',
      'data: [DONE]\n\n',
    ]);
  });
  const chunks = [];
  const result = await api.chat({
    model: 'qwen3:4b-instruct',
    messages: [
      { role: 'user', content: 'synthetic', tool_calls: [{ id: 'not-forwarded' }] },
      { role: 'assistant', content: 'prior' },
      { role: 'user', content: 'again' },
    ],
  }, (chunk) => chunks.push(chunk));
  assert.equal(result, '안녕 하세요');
  assert.equal(chunks.join(''), result);
  assert.equal(request.url, 'http://127.0.0.1:18744/v1/chat/completions');
  assert.equal(request.init.redirect, 'manual');
  assert.equal(request.payload.stream, true);
  assert.deepEqual(request.payload.messages.map(({ role }) => role), ['user', 'assistant', 'user']);
  assert.deepEqual(request.payload.messages[0], { role: 'user', content: 'synthetic' });
});

test('PC rules go with ordinary chat but not with server file and document requests', async (t) => {
  let roles;
  mockFetch(t, async (url, init) => {
    roles = JSON.parse(init.body).messages.map(({ role }) => role);
    return sseResponse(['data: [DONE]\n\n']);
  });
  for (const [content, expected] of [['예제.txt를 읽고 프로젝트 이름을 알려 줘', ['user']], ['로컬을 검색해서 등록된 문서를 요약해 줘', ['user']],
    ['볼륨 30으로 낮춰줘', ['system', 'user']], ['보고서.txt 삭제해줘', ['system', 'user']], ['경복궁을 처음 세운 조선의 왕은?', ['user']]]) {
    await api.chat({ model: 'qwen3:14b', messages: [{ role: 'user', content }] });
    assert.deepEqual(roles, expected, content);
  }
  await api.chat({ model: 'qwen3:14b', messages: [{ role: 'user', content: '볼륨 낮춰줘' }, { role: 'assistant', content: '할 수 없습니다.' }, { role: 'user', content: '그럼 20으로 해줘' }] });
  assert.equal(roles[0], 'system');
});

test('chat rejects invalid model and message payload before network access', async (t) => {
  mockFetch(t, () => assert.fail('invalid input must not reach the API'));
  await assert.rejects(api.chat({ model: 'other', messages: [{ role: 'user', content: 'x' }] }), /approved local chat model/);
  await assert.rejects(api.chat({ model: 'qwen3:14b', messages: [{ role: 'system', content: 'x' }] }), /invalid role or content/);
});

test('chat refuses redirects and does not expose error response bodies', async (t) => {
  const setFetch = mockFetch(t, async (_url, init) => {
    assert.equal(init.redirect, 'manual');
    return new Response('private synthetic payload', { status: 302, headers: { location: 'http://example.invalid/' } });
  });
  await assert.rejects(api.chat({ model: 'qwen3:14b', messages: [{ role: 'user', content: 'synthetic' }] }), /redirect refused/);
  setFetch(async () => new Response('private synthetic payload', { status: 500 }));
  await assert.rejects(
    api.models(),
    (error) => error.message === 'OpenJarvis request failed (500)' && !error.message.includes('private'),
  );
  setFetch(async () => ({ status: 200, ok: true, url: 'https://example.invalid/', json: async () => ({ data: [] }) }));
  await assert.rejects(api.models(), /response origin refused/);
});

test('chat handles caller cancellation and request timeout', async (t) => {
  const cancelled = new AbortController();
  cancelled.abort();
  const setFetch = mockFetch(t, () => assert.fail('pre-aborted signal must not reach the API'));
  await assert.rejects(
    api.chat({ model: 'qwen3:14b', messages: [{ role: 'user', content: 'synthetic' }] }, undefined, cancelled.signal),
    /cancelled/,
  );

  const originalTimeout = AbortSignal.timeout;
  AbortSignal.timeout = () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException('timed out', 'TimeoutError')), 5);
    return controller.signal;
  };
  t.after(() => { AbortSignal.timeout = originalTimeout; });
  setFetch((_url, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  }));
  await assert.rejects(api.models(), /timed out/);
  const schedule=global.setTimeout;
  t.mock.method(global,'setTimeout',(callback,ms,...args)=>schedule(callback,ms===120000?5:ms,...args));
  setFetch((_url, init) => new Response(new ReadableStream({
    start(controller) {
      init.signal.addEventListener('abort', () => controller.error(new Error('aborted')), { once: true });
    },
  }), { headers: { 'content-type': 'text/event-stream' } }));
  await assert.rejects(
    api.chat({ model: 'qwen3:14b', messages: [{ role: 'user', content: 'synthetic' }] }),
    /timed out/,
  );
});

test('transcribe sends WebM Opus as Korean multipart audio', async (t) => {
  const audio = Uint8Array.from([1, 2, 3, 4]);
  mockFetch(t, async (url, init) => {
    assert.equal(url, 'http://127.0.0.1:18744/v1/speech/transcribe');
    const file = init.body.get('file');
    assert.equal(file.name, 'recording.webm');
    assert.equal(file.type, 'audio/webm;codecs=opus');
    assert.deepEqual([...new Uint8Array(await file.arrayBuffer())], [...audio]);
    assert.equal(init.body.get('language'), 'ko');
    return Response.json({ text: 'synthetic transcription' });
  });
  assert.equal(await api.transcribe(audio), 'synthetic transcription');
  await assert.rejects(api.transcribe(new Uint8Array()), /non-empty Uint8Array/);
});

test('synthesize returns validated WAV bytes', async (t) => {
  const wav = new Uint8Array(48);
  wav.set(new TextEncoder().encode('RIFF'), 0);
  wav.set(new TextEncoder().encode('WAVE'), 8);
  mockFetch(t, async (url, init) => {
    assert.equal(url, 'http://127.0.0.1:18744/v1/speech/synthesize');
    assert.equal(JSON.parse(init.body).text, 'synthetic voice');
    return new Response(wav, { headers: { 'content-type': 'audio/wav' } });
  });
  assert.deepEqual(await api.synthesize('synthetic voice'), wav);
  await assert.rejects(api.synthesize(' '), /1 to 5000 characters/);
});

test('local Kokoro uses only the selected voice and speed and checks the response', async (t) => {
  let returned='bm_george';
  mockFetch(t,async(_,init)=>{
    assert.deepEqual(JSON.parse(init.body),{text:'Hello',voice_id:'bm_george',speed:1.1});
    return new Response('RIFF0000WAVE'+'0'.repeat(40),{headers:{'X-Voice-Id':returned}});
  });
  assert.equal((await api.synthesize('Hello',undefined,'bm_george',1.1)).length,52);
  returned='af_heart';
  await assert.rejects(api.synthesize('Hello',undefined,'bm_george',1.1),/Unexpected voice/);
  await assert.rejects(api.synthesize('Hello',undefined,'bad',1),/Invalid Kokoro/);
  await assert.rejects(api.synthesize('Hello',undefined,'af_heart','1'),/Invalid Kokoro/);
});

test('models returns only the approved local chat models', async (t) => {
  mockFetch(t, async (url, init) => {
    assert.equal(url, 'http://127.0.0.1:18744/v1/models');
    assert.equal(init.redirect, 'manual');
    return Response.json({ data: [
      { id: 'qwen3:14b' }, { id: 'gemma4:12b' }, { id: 'gemma4:31b-cloud' }, { id: 'cloud/example' }, { id: 'qwen3:4b-instruct' }, { id: 'qwen3:14b' },
    ] });
  });
  assert.deepEqual(await api.models(), ['qwen3:14b', 'gemma4:12b', 'qwen3:4b-instruct']);
});
test('length continuation runs once and reports progress',async t=>{let calls=0,progress=[];mockFetch(t,async(_url,init)=>{const body=JSON.parse(init.body);assert.equal(body.max_tokens,262144);calls++;return sseResponse([`data: ${JSON.stringify({choices:[{delta:{content:calls===1?'first':' second'},finish_reason:calls===1?'length':'stop'}]})}\n\n`,'data: [DONE]\n\n']);});const result=await api.chat({model:'gemma4:12b',messages:[{role:'user',content:'설명'}],onContinue:x=>progress.push(x)});assert.equal(result,'first second');assert.equal(calls,2);assert.deepEqual(progress,[true,false]);});
test('server tool request does not continue on length',async t=>{let calls=0,reasons=[];mockFetch(t,async()=>{calls++;return sseResponse(['data: {"choices":[{"delta":{"content":"partial"},"finish_reason":"length"}]}\n\n','data: [DONE]\n\n']);});const result=await api.chat({model:'gemma4:12b',messages:[{role:'user',content:'예제.txt 읽어줘'}],onIncomplete:x=>reasons.push(x)});assert.equal(result,'partial');assert.equal(calls,1);assert.deepEqual(reasons,['length']);});

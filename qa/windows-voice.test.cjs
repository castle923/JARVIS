'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { koreanWav, windowsVoices, windowsWav } = require('../desktop/voice.cjs');

function wavBytes(audio) {
  assert.ok(audio instanceof Uint8Array);
  const bytes = Buffer.from(audio);
  assert.ok(bytes.length > 44);
  assert.equal(bytes.toString('ascii', 0, 4), 'RIFF');
  assert.equal(bytes.toString('ascii', 8, 12), 'WAVE');
  assert.equal(bytes.readUInt32LE(4) + 8, bytes.length);
  return bytes.length;
}

test('Windows voice rejects invalid IDs, language, speed, and text before synthesis', async () => {
  const id = 'win:Microsoft Zira Desktop';
  await assert.rejects(windowsWav('Hello.', undefined, 'Microsoft Zira Desktop', 'en'), /voice ID/);
  await assert.rejects(windowsWav('Hello.', undefined, 'win:\nZira', 'en'), /voice ID/);
  await assert.rejects(windowsWav('Hello.', undefined, id, 'es'), /language/);
  for (const speed of [0, 0.7, 1.21, '1', NaN]) {
    await assert.rejects(windowsWav('Hello.', undefined, id, 'en', speed), /speed/);
  }
  await assert.rejects(windowsWav(' ', undefined, id, 'en'), /1200/);
  await assert.rejects(windowsWav('a'.repeat(1201), undefined, id, 'en'), /1200/);
  const abort = AbortSignal.abort();
  await assert.rejects(windowsVoices(abort), /cancelled/);
  await assert.rejects(windowsWav('Hello.', abort, id, 'en'), /cancelled/);
  await assert.rejects(koreanWav('안녕하세요.', abort), /cancelled/);
});

test('lists enabled Korean/English voices and renders Heami, Zira and the legacy API to memory', {
  skip: process.platform !== 'win32', timeout: 20000,
}, async (context) => {
  const voices = await windowsVoices();
  assert.ok(Array.isArray(voices));
  for (const voice of voices) {
    assert.match(voice.id, /^win:.+$/);
    assert.match(voice.label, / · Windows$/);
    assert.match(voice.lang, /^(ko|en)$/);
    assert.equal(voice.culture.split('-')[0].toLowerCase(), voice.lang);
  }
  const heami = voices.find(({ id, lang }) => id.includes('Heami') && lang === 'ko');
  const zira = voices.find(({ id, lang }) => id.includes('Zira') && lang === 'en');

  await context.test('Heami and legacy Korean WAV', { skip: !heami }, async () => {
    assert.equal(heami.label, 'Heami · Windows');
    const slow = wavBytes(await windowsWav('안녕하세요. 좋은 아침입니다.', undefined, heami.id, 'ko', 0.8));
    const fast = wavBytes(await windowsWav('안녕하세요. 좋은 아침입니다.', undefined, heami.id, 'ko', 1.2));
    assert.ok(slow > fast);
    wavBytes(await koreanWav('자비스입니다.'));
  });

  await context.test('Zira, exact identity and language matching', { skip: !zira }, async () => {
    assert.equal(zira.label, 'Zira · Windows');
    wavBytes(await windowsWav('Hello, this is Jarvis.', undefined, zira.id, 'en', 1.1));
    await assert.rejects(windowsWav('Hello.', undefined, zira.id, 'ko'), /operation failed/);
    await assert.rejects(windowsWav('Hello.', undefined, zira.id.toLowerCase(), 'en'), /operation failed/);
    await assert.rejects(windowsWav('Hello.', undefined, 'win:Uninstalled Test Voice', 'en'), /operation failed/);
  });
});

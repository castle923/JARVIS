'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { generate, score } = require('../desktop/lab-engine.cjs');

test('generates a public 40-event packet and a separate key for each kind', () => {
  for (const kind of ['login', 'files', 'mixed']) {
    const { packet, key } = generate(kind);
    assert.deepEqual(Object.keys(packet), ['format', 'runId', 'kind', 'events']);
    assert.equal(packet.format, 'jarvis-lab-v1');
    assert.equal(packet.kind, kind);
    assert.match(packet.runId, /^[0-9a-f]{32}$/);
    assert.equal(packet.runId, key.runId);
    assert.equal(packet.events.length, 40);
    assert.equal(new Set(key.ids).size, 40);
    assert.deepEqual(key.ids, packet.events.map((event) => event.id));
    assert.ok(key.expected.length >= 8 && key.expected.length < 40);
    assert.equal(new Set(key.expected).size, key.expected.length);
    let priorTime = '';
    for (const event of packet.events) {
      assert.deepEqual(Object.keys(event), ['id', 'time', 'actor', 'activity']);
      assert.match(event.id, /^E\d{3}$/);
      assert.match(event.time, /^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/);
      assert.ok(event.time > priorTime);
      priorTime = event.time;
      assert.match(event.actor, /^user-\d{2}$/);
      assert.match(event.activity, /[가-힣]/);
      assert.ok(event.activity.length <= 50);
    }
    const grade = score(key, { format: 'ultron-lab-v1', runId: packet.runId, flagged: key.expected });
    assert.deepEqual(grade, { tp: key.expected.length, fp: 0, fn: 0, tn: 40 - key.expected.length,
      missed: [], falseAlarms: [] });
  }
  for (const kind of ['LOGIN', 'unknown', {}, null]) assert.throws(() => generate(kind), TypeError);
});

const runId = '0'.repeat(32);
const key = { runId, ids: ['E001', 'E002', 'E003', 'E004'], expected: ['E001', 'E003'] };
const result = (flagged) => ({ format: 'ultron-lab-v1', runId, flagged });

test('scores hits, misses, false alarms, correct negatives and empty submissions', () => {
  assert.deepEqual(score(key, result(['E004', 'E001'])),
    { tp: 1, fp: 1, fn: 1, tn: 1, missed: ['E003'], falseAlarms: ['E004'] });
  assert.deepEqual(score(key, result([])),
    { tp: 0, fp: 0, fn: 2, tn: 2, missed: ['E001', 'E003'], falseAlarms: [] });
});

test('rejects malformed result envelopes, cross-run submissions and invalid event IDs', () => {
  for (const candidate of [null, {}, { ...result([]), extra: true }, { ...result([]), format: 'jarvis-lab-v1' },
    { ...result([]), runId: 'f'.repeat(32) }, result(null), result('E001'), result([,]), result([1]),
    result(['E001\n']), result(['e001']), result(['E099']), result(['E003', 'E003'])]) {
    assert.throws(() => score(key, candidate), TypeError);
  }
  assert.throws(() => score({ ...key, expected: ['E099'] }, result([])), TypeError);
  assert.throws(() => score({ ...key, ids: ['E001', 'E001'] }, result([])), TypeError);
});

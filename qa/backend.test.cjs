'use strict';

const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const { PassThrough } = require('node:stream');
const test = require('node:test');
const { createBackend } = require('../desktop/backend.cjs');

function harness(options = {}) {
  const stages = [];
  const losses = [];
  const children = [];
  const app = createBackend({
    startupMs: 5000, shutdownMs: 5000, verifyListeners: async () => {},
    spawnProcess(_command, args, settings) {
      assert.equal(settings.windowsHide, true);
      assert.ok(args.includes('./desktop/session.py'));
      const child = new EventEmitter();
      child.stdin = new PassThrough();
      child.stdout = new PassThrough();
      child.owned = false;
      child.exits = 0;
      child.close = () => { child.stdout.end(); child.emit('close'); };
      child.send = (message) => child.stdout.write(`${JSON.stringify(message)}\n`);
      child.stdin.once('finish', () => {
        if (child.owned) child.exits += 1;
        child.close();
      });
      children.push(child);
      return child;
    }, ...options,
  });
  return { app, children, stages, losses,
    start: () => app.start('C:\\project root', (stage, detail) => stages.push(detail ? [stage, detail] : stage), (loss) => losses.push(loss)),
  };
}

test('one owned WSL startup for duplicate requests, with graceful stop and retry', async () => {
  const h = harness();
  const first = h.start();
  assert.equal(h.start(), first);
  await Promise.resolve();
  assert.equal(h.children.length, 1);
  const child = h.children[0];
  child.owned = true;
  child.send(null);
  child.send({ event: 'stage', stage: 'ollama' });
  child.send({ event: 'stage', stage: 'jarvis' });
  child.send({ event: 'ready', owned: true });
  assert.deepEqual(await first, { owned: true });
  assert.deepEqual(h.stages, ['starting', 'ollama', 'jarvis']);
  await Promise.all([h.app.stop(), h.app.stop()]);
  assert.equal(child.exits, 1);
  assert.deepEqual(h.losses, []);
  const retried = h.start();
  await Promise.resolve();
  h.children[1].send({ event: 'ready', owned: true });
  assert.deepEqual(await retried, { owned: true });
  await h.app.stop();
});

test('the attached WSL services survive stopping the desktop session', async () => {
  const h = harness();
  const ready = h.start();
  await Promise.resolve();
  const child = h.children[0];
  child.send({ event: 'stage', stage: 'attached' });
  child.send({ event: 'ready', owned: false });
  assert.deepEqual(await ready, { owned: false });
  assert.deepEqual(h.stages, ['starting', 'attached']);
  await h.app.stop();
  assert.equal(child.exits, 0);
});

test('cancel during preflight with no spawn', async () => {
  const scan = Promise.withResolvers();
  const h = harness({ verifyListeners: () => scan.promise });
  const ready = assert.rejects(h.start(), /취소/);
  const stopped = h.app.stop();
  scan.resolve();
  await Promise.all([ready, stopped]);
  assert.equal(h.children.length, 0);
});

test('reject an unknown Windows listener without spawning Linux', async () => {
  const h = harness({ verifyListeners: async () => { throw new Error('unknown'); } });
  await assert.rejects(h.start(), /포트/);
  assert.equal(h.children.length, 0);
});

test('backend refusal and later service loss surface without hanging', async () => {
  const h = harness();
  const first = assert.rejects(h.start(), /unknown socket/);
  await Promise.resolve();
  h.children[0].send({ event: 'error', message: 'unknown socket' });
  h.children[0].close();
  await first;
  const retried = h.start();
  await Promise.resolve();
  h.children[1].send({ event: 'ready', owned: false });
  await retried;
  h.children[1].close();
  assert.equal(h.losses.length, 1);
});

test('startup timeout closes stdin and invokes no forced termination', async () => {
  const h = harness({ startupMs: 10 });
  const ready = assert.rejects(h.start(), /초과/);
  await Promise.resolve();
  const child = h.children[0];
  child.owned = true;
  const closed = once(child, 'close');
  await Promise.all([ready, closed]);
  assert.equal(child.exits, 1);
});

test('a failed Windows check after WSL readiness cancels startup', async () => {
  const h = harness({ verifyListeners: async (ready) => {
    if (ready) throw new Error('unknown');
  } });
  const ready = assert.rejects(h.start(), /포트/);
  await Promise.resolve();
  const child = h.children[0];
  child.owned = true;
  const closed = once(child, 'close');
  child.send({ event: 'ready', owned: true });
  await Promise.all([ready, closed]);
  assert.equal(child.exits, 1);
});

test('a delayed WSL relay is awaited without starting a second server', async () => {
  let checks = 0;
  const h = harness({ retryMs: 1, verifyListeners: async ready => !ready || ++checks === 3 });
  const pending = h.start();
  await Promise.resolve();
  h.children[0].send({ event: 'ready', owned: true });
  assert.deepEqual(await pending, { owned:true });
  assert.equal(checks, 3);
  assert.equal(h.children.length, 1);
  assert.deepEqual(h.stages, ['starting',['relay',{attempt:1,total:8}],['relay',{attempt:2,total:8}]]);
  await h.app.stop();
});

test('missing relay has a finite deadline and never declares ready', async () => {
  let checks = 0;
  const h = harness({ retryMs: 1, verifyListeners: async ready => {
    if (ready) checks++;
    return !ready;
  }});
  const pending = assert.rejects(h.start(), /포트/);
  await Promise.resolve();
  h.children[0].send({ event: 'ready', owned: true });
  await pending;
  await h.app.stop();
  assert.equal(checks, 8);
  assert.deepEqual(h.losses, []);
});

test('ownership failure after a relay wait is not retried', async () => {
  let checks = 0;
  const h = harness({ retryMs: 1, verifyListeners: async ready => {
    if (!ready) return true;
    if (++checks === 1) return false;
    throw new Error('포트 소유권 불일치');
  }});
  const pending = assert.rejects(h.start(), /소유권/);
  await Promise.resolve();
  h.children[0].send({ event: 'ready', owned: false });
  await pending;
  await h.app.stop();
  assert.equal(checks, 2);
});

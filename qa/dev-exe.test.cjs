const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const test = require('node:test');
const { run } = require('../desktop/dev-exe.cjs');

const sha = contents => createHash('sha256').update(contents).digest('hex');

test('build managed console PE without running it, and reject unapproved inputs', { skip: process.platform !== 'win32' }, async () => {
  const fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'jarvis-dev-exe-'));
  try {
    const baseDir = path.join(fixture, 'managed');
    const dir = path.join(baseDir, 'project');
    const outputDir = path.join(fixture, 'artifact');
    await fs.mkdir(dir, { recursive: true });
    await fs.mkdir(outputDir);
    const file = path.join(dir, 'Main.cs');
    const safe = 'using System; public static class Program { public static void Main() { Console.WriteLine("fixture"); } }';
    await fs.writeFile(file, safe);
    const args = { dir, entry: 'Main.cs' };
    let approvals = 0;
    const ctx = { baseDir, outputDir, trustedSha256: sha(safe), approve: async (title, detail) => {
      ++approvals;
      assert.match(title, /컴파일 승인/);
      assert.ok(detail.includes(file));
      assert.ok(detail.includes(path.join(outputDir, 'program.exe')));
      return true;
    } };
    assert.equal((await run(args, { ...ctx, trustedSha256: '' })).ok, false);
    assert.equal((await run({ ...args, entry: '../Main.cs' }, ctx)).ok, false);
    assert.equal((await run(args, { ...ctx, trustedSha256: 'a'.repeat(64) })).ok, false);
    assert.equal(approvals, 0);
    assert.equal((await run(args, { ...ctx, approve: async () => false })).ok, false);
    assert.deepEqual(await fs.readdir(outputDir), []);
    const ctrl = new AbortController();
    const canceled = await run(args, { ...ctx, signal: ctrl.signal, approve: async () => { ctrl.abort(); return true; } });
    assert.equal(canceled.ok, false);
    assert.match(canceled.text, /취소/);
    assert.deepEqual(await fs.readdir(outputDir), []);
    const bad = 'public static class Program { public static void Main( { } }';
    await fs.writeFile(file, bad);
    const invalid = await run(args, { ...ctx, trustedSha256: sha(bad) });
    assert.equal(invalid.ok, false);
    assert.match(invalid.text, /CS\d{4}/);
    assert.deepEqual(await fs.readdir(outputDir), []);
    await fs.writeFile(file, safe);
    const changed = await run(args, { ...ctx, approve: async () => { await fs.writeFile(file, `${safe}\n`); return true; } });
    assert.equal(changed.ok, false);
    assert.match(changed.text, /SHA-256/);
    await fs.writeFile(file, safe);
    const result = await run(args, ctx);
    assert.equal(result.ok, true, result.text);
    assert.deepEqual(result.artifacts, ['program.exe']);
    assert.deepEqual(await fs.readdir(outputDir), ['program.exe']);
    assert.equal((await fs.readFile(path.join(outputDir, 'program.exe'))).subarray(0, 2).toString(), 'MZ');
    assert.equal(await fs.readFile(file, 'utf8'), safe);
    assert.equal((await run(args, ctx)).ok, false);
  } finally {
    assert.equal(path.dirname(await fs.realpath(fixture)), await fs.realpath(os.tmpdir()));
    await fs.rm(fixture, { recursive: true });
    await assert.rejects(fs.lstat(fixture), { code: 'ENOENT' });
  }
});

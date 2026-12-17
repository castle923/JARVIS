const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
const { handle } = require('../desktop/integrations.cjs');
test('registration requires approval and rejects combined requests', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jarvis-mcp-'));
    try {
        const ctx = { stateDir: dir, signal: new AbortController().signal, approve: async () => false };
        assert.match(await handle('로컬 MCP 등록 http://127.0.0.1:4444/mcp', ctx), /취소/);
        assert.equal(await handle('로컬 MCP 등록 http://127.0.0.1:4444/mcp 그리고 실행', ctx), null);
        ctx.approve = async () => true;
        assert.match(await handle('로컬 MCP 등록 http://127.0.0.1:4444/mcp', ctx), /등록했습니다/);
        assert.match(await handle('로컬 MCP 목록', ctx), /127\.0\.0\.1/);
    }
    finally {
        await fs.rm(dir, { recursive: true, force: true });
    }
});
test('MCP initialize, notification, session and argument call over loopback', async () => {
    const http = require('node:http');
    const server = http.createServer((req, res) => {
        if (req.method === 'DELETE') {
            res.writeHead(200);
            return res.end();
        }
        let body = '';
        req.on('data', x => body += x);
        req.on('end', () => {
            const v = JSON.parse(body);
            if (v.method === 'notifications/initialized') {
                assert.equal(req.headers['mcp-session-id'], 's1');
                res.writeHead(202);
                return res.end();
            }
            res.setHeader('Content-Type', 'application/json');
            if (v.method === 'initialize') {
                res.setHeader('Mcp-Session-Id', 's1');
                return res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-03-26' } }));
            }
            assert.equal(req.headers['mcp-session-id'], 's1');
            if (v.method === 'tools/list')
                return res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { tools: [{ name: 'echo' }] } }));
            res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { value: v.params.arguments.n } }));
        });
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jarvis-mcp-session-'));
    try {
        const ctx = { stateDir: dir, signal: new AbortController().signal, approve: async () => true };
        const url = `http://127.0.0.1:${server.address().port}/mcp`;
        await handle('로컬 MCP 등록 ' + url, ctx);
        assert.match(await handle('로컬 MCP 호출 ' + url + ' echo {"n":42}', ctx), /42/);
    }
    finally {
        await new Promise(r => server.close(r));
        await fs.rm(dir, { recursive: true, force: true });
    }
});
test('installed Edge and Playwright read only a synthetic loopback page', async () => {
    const http = require('node:http');
    const core = require('./node_modules/playwright-core');
    const exe = path.join(process.env['ProgramFiles(x86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe');
    const server = http.createServer((q, r) => r.end('<title>Synthetic</title><p>Local test</p>'));
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    let browser;
    try {
        browser = await core.chromium.launch({ executablePath: exe, headless: true });
        const page = await browser.newPage();
        await page.goto(`http://127.0.0.1:${server.address().port}/`);
        assert.match(await page.locator('body').innerText(), /Local test/);
    }
    finally {
        if (browser)
            await browser.close();
        await new Promise(r => server.close(r));
    }
});
test('actual local browser path inputs, clicks and reads synthetic page', async () => {
    const http = require('node:http');
    const server = http.createServer((req, res) => (res.setHeader('Content-Type', 'text/html'), res.end(`<input id="field"><button type="button" id="go" onclick="document.getElementById('out').textContent=document.getElementById('field').value">Go</button><p id="out"></p>`)));
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    try {
        const ctx = { root: path.resolve(__dirname, '..'), signal: new AbortController().signal, approve: async () => true };
        const result = await handle(`로컬 페이지 시험 http://127.0.0.1:${server.address().port}/ field synthetic go`, ctx);
        assert.match(result, /synthetic/);
    }
    finally {
        await new Promise(r => server.close(r));
    }
});
test('sensitive inputs are refused and cancelled requests do not open browser', async () => {
    const http = require('node:http');
    const server = http.createServer((req, res) => {
        res.setHeader('Content-Type', 'text/html');
        res.end('<input id="field" type="password"><button id="go" type="button">Go</button>');
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    try {
        const ctx = { root: path.resolve(__dirname, '..'), signal: new AbortController().signal, approve: async () => true };
        const q = `로컬 페이지 http://127.0.0.1:${server.address().port}/ field example go`;
        assert.match(await handle(q, ctx), /일반 텍스트/);
        ctx.approve = async () => false;
        assert.match(await handle(q, ctx), /취소/);
    }
    finally {
        await new Promise(r => server.close(r));
    }
});
test('high privilege MCP operations never reach approval or transport', async () => {
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'jarvis-mcp-deny-'));
    const url = 'http://127.0.0.1:41879/mcp';
    let approvals = 0;
    try {
        await fs.writeFile(path.join(stateDir, 'local-mcp.json'), JSON.stringify([url]));
        const ctx = { stateDir, signal: new AbortController().signal, approve: async () => {
                approvals++;
                return false;
            } };
        for (const op of ['run_as_admin', 'make_payment', 'user_login', 'echo {"nested":{"pass\\u0077ord":"x"}}', 'echo {"action":"결 제"}']) {
            assert.match(await handle('로컬 MCP 호출 ' + url + ' ' + op, ctx), /^실행하지 않았습니다/);
        }
        assert.equal(approvals, 0);
    }
    finally {
        await fs.rm(stateDir, { recursive: true, force: true });
    }
});
test('MCP registration status, disable and session history',async()=>{const dir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-mcp-manage-'));try{const ctx={stateDir:dir,signal:new AbortController().signal,approve:async()=>true};const url='http://127.0.0.1:45678/mcp';assert.match(await handle('로컬 MCP 등록 '+url,ctx),/등록했습니다/);assert.match(await handle('로컬 MCP 상태',ctx),/45678/);assert.match(await handle('로컬 MCP 비활성화 '+url,ctx),/해제/);assert.match(await handle('로컬 MCP 이력',ctx),/등록 해제/);}finally{await fs.rm(dir,{recursive:true,force:true});}});

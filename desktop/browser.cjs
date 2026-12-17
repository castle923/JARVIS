'use strict';
const path = require('node:path'), fs = require('node:fs');
async function handle(text, ctx) {
    const local = /^로컬 페이지(?: 시험)? (http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/) ([a-zA-Z0-9_-]{1,40}) ([가-힣a-zA-Z0-9 ]{1,100}) ([a-zA-Z0-9_-]{1,40})$/.exec(text);
    if (local)
        return localPage(local, ctx);
    const m = /^웹 검색: ([^\r\n]{1,200})$/.exec(text);
    if (!m)
        return null;
    const query = m[1].trim();
    if (!query)
        return '검색어를 입력해 주세요.';
    if (!await ctx.approve('웹 검색', `검색어: ${query}\nMicrosoft Bing에 검색어를 전송합니다. 독립 브라우저 세션을 사용합니다.`))
        return '검색을 취소했습니다.';
    ctx.signal.throwIfAborted();
    let browser;
    try {
        const core = require(path.join(ctx.root, 'qa', 'node_modules', 'playwright-core'));
        const candidates = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles].filter(Boolean).map(p => path.join(p, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
        const exe = candidates.find(p => fs.existsSync(p));
        if (!exe)
            throw Error('Microsoft Edge를 찾을 수 없습니다.');
        browser = await core.chromium.launch({ executablePath: exe, headless: true });
        const stop = () => void browser.close();
        ctx.signal.addEventListener('abort', stop, { once: true });
        try {
            const c = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: false });
            await c.routeWebSocket('**/*', ws => ws.close());
            await c.route('**/*', route => {
                let u;
                try {
                    u = new URL(route.request().url());
                }
                catch {
                    return route.abort();
                }
                return u.protocol === 'https:' && u.hostname === 'www.bing.com' ? route.continue() : route.abort();
            });
            const page = await c.newPage();
            await page.goto('https://www.bing.com/search?q=' + encodeURIComponent(query), { waitUntil: 'domcontentloaded', timeout: 15000 });
            ctx.signal.throwIfAborted();
            const content = await page.locator('body').innerText({ timeout: 5000 });
            return '웹 검색 결과 (외부 자료):\n' + content.slice(0, 4000);
        }
        finally {
            ctx.signal.removeEventListener('abort', stop);
        }
    }
    catch (e) {
        if (ctx.signal.aborted)
            throw e;
        return '웹 검색 실패: ' + e.message;
    }
    finally {
        if (browser)
            await browser.close().catch(() => { });
    }
}
async function localPage(m, ctx) {
    const [, url, input, value, button] = m;
    if (!await ctx.approve('로컬 페이지 작업', `${url}\n입력란 #${input}: ${value}\n버튼 #${button} 클릭 후 화면을 읽습니다.`))
        return '작업을 취소했습니다.';
    ctx.signal.throwIfAborted();
    let browser;
    try {
        const core = require(path.join(ctx.root, 'qa', 'node_modules', 'playwright-core'));
        const exe = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles].filter(Boolean).map(p => path.join(p, 'Microsoft', 'Edge', 'Application', 'msedge.exe')).find(p => fs.existsSync(p));
        if (!exe)
            throw Error('Edge 없음');
        browser = await core.chromium.launch({ executablePath: exe, headless: true });
        const stop = () => void browser.close();
        ctx.signal.addEventListener('abort', stop, { once: true });
        try {
            const c = await browser.newContext({ acceptDownloads: false, serviceWorkers: 'block' });
            await c.routeWebSocket('**/*', ws => ws.close());
            await c.route('**/*', r => {
                try {
                    const u = new URL(r.request().url());
                    return u.origin === new URL(url).origin && r.request().method() === 'GET' ? r.continue() : r.abort();
                }
                catch {
                    return r.abort();
                }
            });
            const page = await c.newPage();
            page.on('dialog', d => void d.dismiss());
            page.on('download', d => void d.cancel());
            await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 10000 });
            const field = page.locator('#' + input);
            const risky = /password|secret|token|auth|login|card|payment|delete|remove|send|submit|비밀|암호|인증|로그인|결제|삭제|전송|제출/i;
            const fieldInfo = await field.evaluate(e => ({ tag: e.tagName, type: e.type, info: [e.id, e.name, e.placeholder, e.autocomplete, e.getAttribute('aria-label')].join(' ') }));
            if (fieldInfo.tag !== 'INPUT' || !['text', 'search'].includes(fieldInfo.type) || risky.test(fieldInfo.info))
                throw Error('일반 텍스트 입력란만 사용할 수 있습니다.');
            const target = page.locator('#' + button);
            const buttonInfo = await target.evaluate(e => ({ tag: e.tagName, type: e.type, info: [e.id, e.name, e.textContent, e.getAttribute('aria-label')].join(' ') }));
            if (buttonInfo.tag !== 'BUTTON' || buttonInfo.type !== 'button' || risky.test(buttonInfo.info))
                throw Error('안전한 일반 버튼만 클릭할 수 있습니다.');
            ctx.signal.throwIfAborted();
            await field.fill(value, { timeout: 3000 });
            ctx.signal.throwIfAborted();
            await target.click({ timeout: 3000 });
            ctx.signal.throwIfAborted();
            return '로컬 페이지 내용:\n' + (await page.locator('body').innerText()).slice(0, 4000);
        }
        finally {
            ctx.signal.removeEventListener('abort', stop);
        }
    }
    catch (e) {
        if (ctx.signal.aborted)
            throw e;
        return '로컬 페이지 작업 실패: ' + e.message;
    }
    finally {
        if (browser)
            await browser.close().catch(() => { });
    }
}
module.exports = { handle };

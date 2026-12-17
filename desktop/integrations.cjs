'use strict';
const history=[];
const probes=new Map();
async function save(ctx,items){
    const file=path.join(ctx.stateDir,'local-mcp.json');
    const temp=file+'.'+process.pid+'.tmp';
    const raw=JSON.stringify(items);
    const fd=await fs.open(temp,'wx',0o600);
    try{
        try{await fd.writeFile(raw,{signal:ctx.signal});}finally{await fd.close();}
        ctx.signal.throwIfAborted();
        await fs.rename(temp,file);
        if(await fs.readFile(file,'utf8')!==raw)throw Error('등록 결과 미확인');
    }finally{await fs.unlink(temp).catch(error=>{if(error.code!=='ENOENT')throw error;});}
}
const fs = require('node:fs/promises'), path = require('node:path'), http = require('node:http');
const endpoint = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/(?:mcp)?$/;
async function load(ctx) {
    try {
        const v = JSON.parse(await fs.readFile(path.join(ctx.stateDir, 'local-mcp.json'), 'utf8'));
        return Array.isArray(v) ? v.filter(x => typeof x === 'string' && endpoint.test(x)).slice(0, 10) : [];
    }
    catch (e) {
        if (e.code === 'ENOENT')
            return [];
        throw Error('연결 목록을 읽을 수 없습니다.');
    }
}
function request(url, method, params, signal, session, version) {
    return new Promise((resolve, reject) => {
        const m = endpoint.exec(url);
        if (!m || +m[1] > 65535)
            return reject(Error('루프백 주소만 허용됩니다.'));
        if (signal?.aborted)
            return reject(Error('취소했습니다.'));
        const notification = method === 'notifications/initialized';
        const body = JSON.stringify({ ...{ jsonrpc: '2.0', method, params }, ...(!notification ? { id: 1 } : {}) });
        const headers = { 'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream', 'Content-Length': Buffer.byteLength(body) };
        if (session)
            headers['Mcp-Session-Id'] = session;
        if (version)
            headers['MCP-Protocol-Version'] = version;
        const req = http.request(url, { method: 'POST', headers, timeout: 5000 }, res => {
            res.on('error', () => reject(Error('MCP 응답이 중단됐습니다.')));
            let data = '';
            res.setEncoding('utf8');
            res.on('data', s => {
                data += s;
                if (data.length > 65536)
                    req.destroy(Error('응답이 너무 큽니다.'));
            });
            res.on('end', () => {
                try {
                    if (notification && res.statusCode === 202)
                        return resolve({});
                    if (res.statusCode !== 200)
                        throw Error();
                    if ((res.headers['content-type'] || '').includes('text/event-stream'))
                        data = data.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).join('\n');
                    const v = JSON.parse(data);
                    if (!v.result || typeof v.result !== 'object' || Array.isArray(v.result) || v.error || v.id !== 1 || v.jsonrpc !== '2.0')
                        throw Error();
                    resolve({ result: v.result, session: res.headers['mcp-session-id'] });
                }
                catch {
                    reject(Error('MCP 응답을 확인할 수 없습니다.'));
                }
            });
        });
        const stop = () => req.destroy(Error('취소했습니다.'));
        signal?.addEventListener('abort', stop, { once: true });
        req.on('close', () => signal?.removeEventListener('abort', stop));
        req.on('timeout', () => req.destroy(Error('연결 시간이 초과됐습니다.')));
        req.on('error', reject);
        req.end(body);
    });
}
async function handle(text, ctx) {
    const browser = await require('./browser.cjs').handle(text, ctx);
    if (browser !== null)
        return browser;
    const add = /^로컬 MCP (?:등록|활성화) (http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/(?:mcp)?)$/.exec(text);
    if (text === '로컬 MCP 이력') return history.length ? history.join('\n') : '이번 실행의 MCP 이력이 없습니다.';
    const list = text === '로컬 MCP 목록' || text === '로컬 MCP 상태';
    const remove = /^로컬 MCP (?:등록 해제|비활성화) (http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/(?:mcp)?)$/.exec(text);
    const tools = /^로컬 MCP (?:도구 목록|연결 시험) (http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/(?:mcp)?)$/.exec(text);
    const call = /^로컬 MCP 호출 (http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/(?:mcp)?) ([a-zA-Z0-9_.-]{1,64})(?: (\{.{0,2000}\}))?$/.exec(text);
    if (!add && !list && !tools && !call && !remove)
        return null;
    try {
        ctx.signal.throwIfAborted();
        const items = await load(ctx);
        if(text==='로컬 MCP 상태'&&items.length)return items.map(url=>url+' · '+(probes.get(url)||'등록됨 · 연결 미확인')).join('\n');
        if (list)
            return items.length ? '등록된 로컬 MCP:\n' + items.join('\n') : '등록된 로컬 MCP가 없습니다.';
        const url = (add || tools || call || remove)[1];
        if (!endpoint.test(url) || Number(endpoint.exec(url)[1]) > 65535)
            throw Error('주소가 올바르지 않습니다.');
        if (remove) {
            if (!items.includes(url))
                return '등록된 주소가 아닙니다.';
            if (!await ctx.approve('MCP 등록 해제', url + '\n등록된 주소를 제거합니다.'))
                return '등록 해제를 취소했습니다.';
            ctx.signal.throwIfAborted();
            await save(ctx,items.filter(x=>x!==url));probes.delete(url);
            history.push('로컬 MCP 등록 해제');if(history.length>30)history.shift();return '등록을 해제했습니다.';
        }
        if (add) {
            if (items.includes(url))
                return '이미 등록된 주소입니다.';
            if (items.length >= 10)
                return '최대 10개까지 등록할 수 있습니다.';
            if (!await ctx.approve('로컬 MCP 등록', `${url}\n이 PC의 루프백 서버 주소를 등록합니다.`))
                return '등록을 취소했습니다.';
            ctx.signal.throwIfAborted();
            await fs.mkdir(ctx.stateDir, { recursive: true });
            await save(ctx,[...items,url]);
            history.push('로컬 MCP 등록');if(history.length>30)history.shift();return '로컬 MCP 주소를 등록했습니다.';
        }
        if (!items.includes(url))
            return '먼저 로컬 MCP 주소를 등록해 주세요.';
        let args = {};
        if (call?.[3]) {
            args = JSON.parse(call[3]);
            if (!args || typeof args !== 'object' || Array.isArray(args))
                throw Error('인자는 JSON 객체여야 합니다.');
        }
        // Inspect decoded values too, before showing arguments or contacting a server.
        if (call) {
            const intent = (call[2] + ' ' + JSON.stringify(args)).normalize('NFKC').replace(/[\s_.-]/g, '');
            if (/administrator|admin|elevate|runas|sudo|credential|password|passwd|secret|apikey|token|login|signin|oauth|authenticate|payment|checkout|purchase|transferfunds|비밀번호|암호|인증|관리자|권한상승|결제|송금|로그인/i.test(intent))
                return '실행하지 않았습니다. 인증·결제·권한 상승은 직접 처리해 주세요.';
        }
        if (!await ctx.approve(call ? 'MCP 도구 호출' : 'MCP 도구 목록 확인', `${url}\n${call ? '도구: ' + call[2] + '\n인자: ' + JSON.stringify(args) : '서버에 도구 목록을 요청합니다.'}\n서버는 파일 변경이나 외부 전송 등 자체 동작을 수행할 수 있습니다.`))
            return '요청을 취소했습니다.';
        ctx.signal.throwIfAborted();
        const started=Date.now();
        probes.set(url,'최근 연결 미확인');
        const init = await request(url, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'Jarvis', version: '1' } }, ctx.signal);
        const version = init.result?.protocolVersion;
        if (!['2025-03-26', '2025-06-18', '2024-11-05'].includes(version))
            throw Error('지원하지 않는 MCP 버전입니다.');
        try {
            await request(url, 'notifications/initialized', {}, ctx.signal, init.session, version);
            if (call) {
                const inventory = await request(url, 'tools/list', {}, ctx.signal, init.session, version);
                if (!Array.isArray(inventory.result?.tools) || !inventory.result.tools.some(t => t.name === call[2]))
                    throw Error('등록된 도구를 찾지 못했습니다.');
            }
            ctx.signal.throwIfAborted();
            const response = await request(url, call ? 'tools/call' : 'tools/list', call ? { name: call[2], arguments: args } : {}, ctx.signal, init.session, version);
            if (response.result?.isError)
                throw Error('도구가 오류를 반환했습니다.');
            if(!call&&!Array.isArray(response.result?.tools))throw Error('도구 목록을 확인하지 못했습니다.');
            const elapsed=Date.now()-started;
            probes.set(url,'최근 응답 '+new Date().toLocaleTimeString('ko-KR')+' · '+elapsed+'ms');
            const output = JSON.stringify(response.result);
            if (output.length > 4000)
                throw Error('응답이 표시 한도를 초과했습니다.');
            history.push(call?'MCP 도구 호출 성공':'MCP 목록 조회 성공');if(history.length>30)history.shift();return output;
        }
        finally {
            if (init.session)
                await new Promise(resolve => {
                    const req = http.request(url, { method: 'DELETE', headers: { 'Mcp-Session-Id': init.session, 'MCP-Protocol-Version': version }, timeout: 2000 }, res => {
                        res.on('error', resolve);
                        res.on('end', resolve);
                        res.resume();
                    });
                    req.on('error', resolve);
                    req.on('timeout', () => req.destroy());
                    req.end();
                });
        }
    }
    catch (e) {
        if (ctx.signal.aborted)
            throw e;
        return '로컬 MCP 요청 실패: ' + e.message;
    }
}
module.exports = { handle };

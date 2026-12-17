'use strict';

const control = require('./control.cjs');
const system = require('./win-system.cjs');
const { spawn } = require('node:child_process');
const { access } = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const aliases = new Map([
  ['메모장', 'Notepad'], ['계산기', 'Calculator'], ['미디어 플레이어', 'Media Player'],
  ['edge','Edge'], ['엣지','Edge'], ['chrome','Chrome'], ['크롬','Chrome'], ['브라우저','Browser'],
]);
const launchNames = { Notepad:'메모장', Calculator:'계산기', Edge:'엣지', Chrome:'크롬' };
const labels = { Notepad:'메모장', Calculator:'계산기', Edge:'Edge', Chrome:'Chrome', 'Media Player':'미디어 플레이어' };
const actions = new Set(['open','close','focus','minimize','maximize','restore','move','resize','play','pause','find','type','vision','drag']);
const unsafe = /비밀번호|인증번호|로그인|결제|송금|암호|비밀키|password|token|api[_ -]?key|secret|otp|(?:\d[ -]?){10,}/i;
const reply = (ok, text) => ({ ok, text });
const windowFields = ['pid','hwnd','started','path','session','framePid','frameStarted','uiaHwnd'];
const sameWindow = (a, b) => {
  if (!a || !b || a.app !== b.app) return false;
  const fields = a.app === 'Calculator' && a.frameStarted && b.frameStarted
    ? ['pid','started','path','session','uiaHwnd'] : windowFields;
  return fields.every((field) => a[field] === b[field]);
};

async function launch(name, signal) {
  if (launchNames[name]) return system.launch(launchNames[name], signal, ['Chrome','Edge'].includes(name) ? ['--new-window', 'about:blank'] : []);
  const file = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Windows Media Player', 'wmplayer.exe');
  try { await access(file); } catch { return false; }
  signal?.throwIfAborted();
  await new Promise((resolve, reject) => {
    const child = spawn(file, [], { shell: false, detached: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
  return true;
}

function createAdapter({ read = control.native, execute = control.run, start = launch, wait = delay, now = Date.now } = {}) {
  const owned = new Map();
  const opening = new Set();
  const changing = new Set();
  let lastCalculator;
  const list = async (app, signal) => (await read({ action:'windows' }, signal)).windows.filter(({ app:name }) =>
    app === 'Browser' ? name === 'Edge' || name === 'Chrome' : app === name);
  const identity = async (row, signal) => (await read({ action:'identify', target:{ pid:row.pid, hwnd:row.hwnd } }, signal)).identity;

  async function run(action, args, ctx = {}) {
    let app = typeof args?.app === 'string' && aliases.get(args.app.trim().toLowerCase());
    if (!actions.has(action) || !app) return reply(false, '지원되는 앱과 작업을 지정해 주세요.');
    if (action === 'open' && app === 'Browser' && ctx.stateDir) {
      const pref=await require('./organizer.cjs').readPreferences(ctx.stateDir);
      app=aliases.get(pref.browser)||app;
    }
    if (action === 'open' && app === 'Browser') return reply(false, '열 브라우저를 Edge 또는 Chrome으로 지정해 주세요.');
    if (action === 'type' && (app !== 'Notepad' || typeof args.text !== 'string' || !args.text.trim() ||
       args.text.length > 800 || unsafe.test(args.text) || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e]/.test(args.text))) {
      return reply(false, '메모장에 입력할 일반 텍스트를 지정해 주세요.');
    }
    const spec = { action };
    if (action === 'move' || action === 'resize' || action === 'drag') {
      const limits = action === 'move' ? [['monitor',1,16]] : action === 'resize' ? [['width',160,8000],['height',110,6000]] : [['dx',-2000,2000],['dy',-2000,2000]];
      for (const [field, min, max] of limits) {
        if (!Number.isInteger(args[field]) || args[field] < min || args[field] > max) return reply(false, '창 변경에 필요한 수치가 범위를 벗어났습니다.');
        spec[field] = args[field];
      }
    }
    const signal = ctx.signal;
    try {
      signal?.throwIfAborted();
      const candidates = await list(app, signal);
      if (candidates.length > 1) return reply(false, '같은 앱의 창이 여러 개입니다. 작업할 창 하나를 남기거나 명시적으로 선택해 주세요.');
      if (action === 'open') {
        if (candidates.length) return reply(true, `${labels[app]} 창이 이미 열려 있습니다.`);
        if (opening.has(app)) return reply(false, '같은 앱의 시작을 확인하는 중입니다.');
        opening.add(app);
        try {
          if (await ctx.approve?.('앱 실행', `${labels[app]}의 새 창을 실행합니다.`) !== true) return reply(false, '앱 실행을 취소했습니다.');
          signal?.throwIfAborted();
          if ((await list(app, signal)).length) return reply(false, '승인 후 대상 앱의 창이 나타나 실행을 중단했습니다.');
          if (app === 'Calculator' && (await read({action:'calculatorPresence'}, signal)).present !== false) {
            return reply(false, '실행 중인 계산기 프로세스의 창을 확인할 수 없어 추가 실행을 중단했습니다.');
          }
          const started = BigInt(now() + 62135596800000) * 10000n;
          if (!(await start(app, signal))) return reply(false, `${labels[app]} 실행 파일을 확인하지 못했습니다.`);
          for (let attempt = 0; attempt < 6; attempt++) {
            await wait(350, undefined, { signal });
            const rows = await list(app, signal);
            if (rows.length > 1) return reply(false, '새 창을 하나로 식별하지 못했습니다. 앱을 다시 시작하지 않았습니다.');
            if (!rows.length) continue;
            const found = await identity(rows[0], signal);
            if (!found || found.app !== app) continue;
            if (/^\d+$/.test(found.started) && BigInt(found.started) >= started) owned.set(app, { identity:found, wrote:false });
            return reply(true, `${labels[app]} 창이 열린 것을 확인했습니다.`);
          }
          return reply(false, '앱 시작을 요청했지만 새 창을 확인하지 못했습니다.');
        } finally { opening.delete(app); }
      }
      let [row] = candidates;
      let found = row && await identity(row, signal);
      if (!found && app === 'Calculator' && lastCalculator?.frameStarted && ['focus','minimize','maximize','restore','close'].includes(action)) {
        const previous = lastCalculator;
        const candidate = (await read({ action:'recoverCalculator', target:{pid:previous.pid,hwnd:previous.hwnd}, identity:previous }, signal)).identity;
        if (sameWindow(previous,candidate) && previous.titleHash === candidate.titleHash) row = found = candidate;
      }
      if (!row) return reply(false, '실행 중인 지원 창을 찾지 못했습니다.');
      if (!found || found.app !== row.app) return reply(false, '대상 창이 변경됐습니다.');
      if (found.app === 'Calculator' && found.frameStarted) lastCalculator = found;
      const windowKey = `${found.pid}:${found.uiaHwnd || found.hwnd}`;
      if (changing.has(windowKey)) return reply(false, '이 창에서 다른 작업을 처리하고 있습니다.');
      changing.add(windowKey);
      try {
        const historical = owned.get(row.app);
        if (action === 'close' || action === 'type') {
          if (!sameWindow(historical?.identity, found) || historical.identity.titleHash !== found.titleHash)
            return reply(false, 'Jarvis가 연 원래 작업 창의 소유권과 상태를 확인하지 못했습니다.');
          if (action === 'type' && historical.wrote) return reply(false, '이 작업 창에는 이미 텍스트를 입력했습니다.');
        }
        if ((action === 'play' || action === 'pause') && found.app !== 'Media Player') return reply(false, '로컬 Windows Media Player의 재생만 제어할 수 있습니다.');
        if (action === 'type') spec.value = args.text.replace(/\r\n/g, '\n');
        if (action === 'play' || action === 'pause') { spec.action = 'media'; spec.play = action === 'play'; }
        const result = await execute({ ...spec, target:{pid:found.pid,hwnd:found.hwnd}, expected:found }, ctx);
        if (result.ok && action === 'close') {
          owned.delete(row.app);
          if (row.app === 'Calculator') lastCalculator = undefined;
        }
        if (result.ok && action === 'type') {
          historical.wrote = true;
          const updated = await identity(row, signal).catch(() => null);
          if (sameWindow(found, updated)) historical.identity = updated;
        }
        return result;
      } finally { changing.delete(windowKey); }
    } catch {
      return reply(false, signal?.aborted ? 'PC 작업을 취소했습니다.' : 'PC 작업 결과를 확인하지 못했습니다.');
    }
  }

  async function handle(text, ctx) {
    if (typeof text !== 'string' || text.length > 190 || /[\r\n]/.test(text)) return null;
    const match = /^(메모장|계산기|미디어 플레이어|엣지|Edge|크롬|Chrome|브라우저)(?: 창)?(?:을|를)?\s+(.+?)(?:[.!?])?$/iu.exec(text.trim());
    if (!match) return null;
    const [, app, command] = match;
    const variant = /^([1-9]\d?|첫|두|세|네)(?:\s*번째)?\s*모니터로 옮겨\s*(?:줘|주세요)?$/u.exec(command);
    let target;
    if (variant) return (await run('move', { app, monitor: {첫:1,두:2,세:3,네:4}[variant[1]] ?? Number(variant[1]) }, ctx)).text;
    const direct = {'실행해줘':'open','열어줘':'open','켜줘':'open','닫아줘':'close','종료해줘':'close','활성화해줘':'focus',
      '최소화해줘':'minimize','최대화해줘':'maximize','복원해줘':'restore','재생해줘':'play','일시 정지해줘':'pause',
      '찾기 열어줘':'find','화면 분석해줘':'vision'};
    target = Object.hasOwn(direct, command) ? direct[command] : null;
    return target ? (await run(target, { app }, ctx)).text : null;
  }
  return { handle, run };
}

module.exports = { ...createAdapter(), createAdapter };

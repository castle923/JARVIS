'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const empty = () => ({ version: 1, notifications: true, memoryEnabled: false, browser: 'edge', aliases: {}, memories: [], events: [], missed: [] });
const sensitive = /비밀번호|암호|인증번호|주민등록|카드번호|api.?key|password|secret|token|sk-[\w-]{12,}|\b\d{6}-[1-4]\d{6}\b/i;
const periods = { daily: 86400000, weekly: 604800000 };
function naturalTime(value, now = new Date()) {
  let m = /^(\d+)\s*(분|시간)\s*(?:뒤|후)$/.exec(value.trim());
  if (m) return Date.now() + Number(m[1]) * (m[2] === '시간' ? 3600000 : 60000);
  m = /^(오늘|내일|모레)\s*(?:오전|오후|아침|저녁)?\s*(\d{1,2})(?::(\d{2}))?\s*시?(?:\s*(\d{1,2})분)?$/.exec(value.trim());
  if (m) {
    const day = new Date(now); day.setDate(day.getDate() + ({ 오늘: 0, 내일: 1, 모레: 2 })[m[1]]);
    let hour = Number(m[2]), minute = Number(m[3] || m[4] || 0);
    if (/오전|오후|아침|저녁/.test(value) && (hour<1||hour>12))return NaN;
    if (/오후|저녁/.test(value) && hour < 12) hour += 12;
    if ((/오전|아침/.test(value)) && hour === 12) hour = 0;
    if (hour > 23 || minute > 59) return NaN;
    day.setHours(hour, minute, 0, 0); return day.getTime();
  }
  m = /^이번\s*주\s*(월|화|수|목|금|토|일)요일\s*(?:오전|오후)?\s*(\d{1,2})(?::(\d\d))?\s*시?$/.exec(value.trim());
  if (m) {
    const weekdays = { 일: 0, 월: 1, 화: 2, 수: 3, 목: 4, 금: 5, 토: 6 };
    const day = new Date(now), delta = (weekdays[m[1]] - day.getDay() + 7) % 7;
    day.setDate(day.getDate() + delta);
    let hour = Number(m[2]); if (/오전|오후/.test(value) && (hour<1||hour>12))return NaN;
    if (/오후/.test(value) && hour < 12) hour += 12;
    if (/오전/.test(value) && hour === 12) hour = 0;
    if (hour > 23 || Number(m[3] || 0) > 59) return NaN;
    day.setHours(hour, Number(m[3] || 0), 0, 0); return day.getTime();
  }
  return NaN;
}
function advance(time, period, now) {
  const interval = periods[period];
  return interval ? time + (Math.floor(Math.max(0, now - time) / interval) + 1) * interval : null;
}
function createOrganizer(stateDir) {
  const file = path.join(stateDir, 'organizer.json');
  let queue = Promise.resolve();
  const serial = fn => {
    const next = queue.then(fn);
    queue = next.catch(() => {});
    return next;
  };
  async function read() {
    try {
      const stat = await fs.lstat(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1024 * 1024) throw Error('Invalid organizer file');
      const data = JSON.parse(await fs.readFile(file, 'utf8'));
      if (data.version !== 1 || typeof data.notifications !== 'boolean' || typeof data.memoryEnabled !== 'boolean' ||
          !Array.isArray(data.memories) || !Array.isArray(data.events)) throw Error('Invalid organizer data');
      if (!data.aliases || typeof data.aliases !== 'object' || Array.isArray(data.aliases)) data.aliases = {};
      if (typeof data.browser !== 'string') data.browser = 'edge';
      if (!Array.isArray(data.missed)) data.missed = [];
      return data;
    } catch (error) {
      if (error.code === 'ENOENT') return empty();
      throw error;
    }
  }
  async function save(data,signal) {
    await fs.mkdir(stateDir, { recursive: true, mode: 0o700 });
    const temp = path.join(stateDir, 'organizer-' + randomUUID() + '.tmp');
    try {
      const json=JSON.stringify(data);
      if(Buffer.byteLength(json)>1024*1024)throw Error('Organizer limit');
      await fs.writeFile(temp, json, { flag: 'wx', mode: 0o600,signal });
      signal?.throwIfAborted();
      await fs.rename(temp, file);
      if(await fs.readFile(file,'utf8')!==json)throw Error('Organizer verification failed');
    } finally { await fs.unlink(temp).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
  }
  async function handle(text, pc) {
    if (typeof text !== 'string' || /[\r\n]/.test(text)) return null;
    const s = text.trim().replace(/^(?:이번\s*주\s*[월화수목금토일]요일|내일|모레|오늘)(?=\s*(?:오전|오후|저녁|아침|\d))/,'일정 $&');
    const revise = /^기억\s*수정\s*([a-f\d-]{36})\s*[:：]\s*(.+)$/.exec(s);
    const memory = /^기억해(?:줘|주세요)\s*[:：]\s*(.+)$/.exec(s);
    const add = /^(?:일정|알림|타이머)(?:을)?\s*추가(?:해줘|해주세요)?\s*[:：]?\s*(?:(\d{4}-\d\d-\d\d[ T]\d\d:\d\d)|(.+?))\s+(?:알려줘\s*)?(.+?)(?:\s+반복=(매일|매주))?$/.exec(s);
    const naturalAdd = /^(?:일정|알림|타이머)(?:을)?\s*(?:추가|설정)?(?:해줘|해주세요)?\s*[:：]?\s*(\d+\s*(?:분|시간)\s*(?:뒤|후)|(?:오늘|내일|모레)\s*(?:(?:오전|오후|아침|저녁)\s*)?\d{1,2}(?::\d{2})?(?:\s*시(?:\s*\d{1,2}분)?)?|이번\s*주\s*(?:월|화|수|목|금|토|일)요일\s*(?:(?:오전|오후)\s*)?\d{1,2}(?::\d{2})?\s*시?)\s*(?:에\s*)?(.+)$/.exec(s);
    const alias = /^별칭\s*(등록|수정)\s*[:：]\s*([^=]{1,40})\s*=\s*(.{1,240})$/.exec(s);
    const aliasDelete = /^별칭\s*삭제\s*[:：]\s*(.{1,40})$/.exec(s);
    const browser = /^(?:내가 사용하는 )?기본\s*브라우저(?:를)?\s*(Edge|Chrome|Firefox|엣지|크롬|파이어폭스)(?:(?:으)?로)?\s*(?:기억해(?:줘|주세요)|변경해(?:줘|주세요))$/.exec(s);
    const naturalBrowser = /^(?:기본\s*브라우저를\s*)?(Edge|Chrome|Firefox|엣지|크롬|파이어폭스)(?:(?:으)?로)\s*(?:기억해줘|기본\s*브라우저로\s*설정해줘)$/.exec(s);
    const modify = /^일정\s*수정\s*([a-f\d-]{36})\s*[:：]\s*((?:\d+\s*(?:분|시간)\s*(?:뒤|후)|(?:오늘|내일|모레)\s*(?:(?:오전|오후|아침|저녁)\s*)?\d{1,2}(?::\d{2})?(?:\s*시(?:\s*\d{1,2}분)?)?|이번\s*주\s*(?:월|화|수|목|금|토|일)요일\s*(?:(?:오전|오후)\s*)?\d{1,2}(?::\d{2})?\s*시?))\s+(.+)$/.exec(s);
    const remove = /^(기억|일정|알림)\s*(삭제|취소)\s*([a-f\d-]{36})(?:해줘|해주세요)$/.exec(s);
    const history = /^일정 이력(?: 보여줘)?[.!]?$/.test(s);
    const list = /^(기억|일정|알림|설정|타이머|놓친 일정|별칭)(?:을|를)?\s*(?:목록|확인|보여줘|알려줘)(?:해줘)?[.!?]?$/.exec(s);
    const setting = /^알림\s*(켜줘|꺼줘|켜주세요|꺼주세요)$/.exec(s);
    const memorySetting = /^기억 사용\s*(켜줘|꺼줘|켜주세요|꺼주세요)$/.exec(s);
    if (!history && !revise && !memory && !add && !naturalAdd && !remove && !list && !setting && !memorySetting && !alias && !aliasDelete && !browser && !naturalBrowser && !modify) return null;
    if (pc.signal?.aborted) return '취소했습니다.';
    const approve = async (title, detail) => {
      if (!pc.approve || !await pc.approve(title, detail)) return false;
      return !pc.signal?.aborted;
    };
    return serial(async () => {
      try {
        const data = await read();
        if (history) {
          return data.events.filter(row=>Number.isFinite(row.lastDue)).sort((a,b)=>b.lastDue-a.lastDue)
            .map(row=>row.id+' · '+new Date(row.lastDue).toLocaleString('ko-KR')+' · '+row.text+' · 지난 일정 '+row.occurrences+'회').join('\n') || '지나간 일정이 없습니다.';
        }
        if (list) {
          if (list[1] === '설정') return '알림 ' + (data.notifications ? '켜짐' : '꺼짐') + '\n기억 사용 ' + (data.memoryEnabled ? '켜짐' : '꺼짐') + (data.browserSelected || /목록/.test(s) ? '\n기본 브라우저 ' + (data.browser || 'edge') : '');
          if (list[1] === '놓친 일정') return data.missed.length ? data.missed.map(row => row.id + ' · ' + new Date(row.time).toLocaleString('ko-KR') + ' · ' + row.text).join('\n') : '놓친 알림이 없습니다.';
          if (list[1] === '별칭') return Object.keys(data.aliases).length ? Object.entries(data.aliases).map(([k,v]) => k + ' = ' + v).join('\n') : '등록된 별칭이 없습니다.';
          const rows = list[1] === '기억' ? data.memories : data.events.filter(e => !e.done);
          return rows.length ? rows.map(row => list[1] === '기억' ? row.id + ' · ' + row.text :
            row.id + ' · ' + new Date(row.time).toLocaleString('ko-KR') + ' · ' + row.text + (row.period ? ' · 반복' : '')).join('\n') : '저장된 항목이 없습니다.';
        }
        if (alias || aliasDelete) {
          const name = (alias ? alias[2] : aliasDelete[1]).trim().toLocaleLowerCase('ko-KR');
          const value = alias?.[3].trim();
          if (['__proto__','constructor','prototype'].includes(name) || !/^[\p{L}\p{N}_ -]{1,40}$/u.test(name) || sensitive.test(name) || (value && (value.length > 240 || sensitive.test(value)))) return '별칭 형식이 올바르지 않거나 민감정보가 포함되어 있습니다.';
          if(alias?.[1]==='등록'&&Object.hasOwn(data.aliases,name))return '이미 등록된 별칭입니다. 수정 명령을 사용하세요.';
          if(alias?.[1]==='수정'&&!Object.hasOwn(data.aliases,name))return '해당 별칭이 없습니다.';
          if (aliasDelete && !Object.hasOwn(data.aliases, name)) return '해당 별칭이 없습니다.';
          if (alias && !Object.hasOwn(data.aliases, name) && Object.keys(data.aliases).length >= 100) return '별칭 저장 한도에 도달했습니다.';
          if (!await approve(alias ? 'Jarvis 별칭 설정' : 'Jarvis 별칭 삭제', alias ? name + ' = ' + value + '\n이 PC의 Jarvis 설정에 저장합니다.' : name + ' 별칭을 삭제합니다.')) return '취소했습니다.';
          if (alias) data.aliases[name] = value; else delete data.aliases[name];
          await save(data,pc.signal); return alias ? '별칭을 저장했습니다.' : '별칭을 삭제했습니다.';
        }
        if (browser || naturalBrowser) {
          const choice = (browser?.[1] || naturalBrowser[1]).toLowerCase();
          const value = ({ edge: 'edge', 엣지: 'edge', chrome: 'chrome', 크롬: 'chrome', firefox: 'firefox', 파이어폭스: 'firefox' })[choice];
          if (!await approve('Jarvis 기본 브라우저 설정', value + '를 Jarvis 내부 설정에 저장합니다. Windows 기본 앱 설정은 변경하지 않습니다.')) return '취소했습니다.';
          data.browser = value; data.browserSelected=true; await save(data,pc.signal); return 'Jarvis 기본 브라우저 설정을 변경했습니다.';
        }
        if (revise) {
          const item=data.memories.find(row=>row.id===revise[1]);
          if(!item)return '해당 항목이 없습니다.';
          const value=revise[2].trim();
          if(!value || sensitive.test(value) || value.length>500 || data.memories.some(m=>m.text===value))
            return '민감정보·중복·너무 긴 내용은 저장하지 않습니다.';
          if(!await approve('기억 수정',item.text+' → '+value))return '취소했습니다.';
          item.text=value;await save(data,pc.signal);
          return '기억을 수정했습니다.';
        }
        if (modify) {
          const event = data.events.find(e => e.id === modify[1] && !e.done);
          if (!event) return '수정할 일정이 없습니다.';
          const time = naturalTime(modify[2], new Date());
          if (!Number.isFinite(time) || time <= Date.now()) return '미래의 유효한 시간을 지정해 주세요.';
          if (sensitive.test(modify[3]) || modify[3].length > 500) return '민감정보 또는 너무 긴 내용은 저장하지 않습니다.';
          if (!await approve('일정 수정', event.text + ' → ' + modify[3] + '\n' + new Date(time).toLocaleString('ko-KR'))) return '취소했습니다.';
          delete event.lastDue;
          delete event.occurrences;
          data.missed=data.missed.filter(row=>row.id!==event.id);
          event.time = time; event.text = modify[3]; event.done = false; await save(data,pc.signal); return '일정을 수정했습니다.';
        }
        if (memory || add || naturalAdd) {
          const value = (memory ? memory[1] : naturalAdd ? naturalAdd[2] : add[3]).trim();
          if (!value || value.length > 500 || sensitive.test(value)) return '민감정보 또는 너무 긴 내용은 저장하지 않습니다.';
          if (data.memories.length + data.events.length >= 1000) return '저장 한도에 도달했습니다.';
          let event;
          if (add || naturalAdd) {
            const time = naturalAdd ? naturalTime(naturalAdd[1], new Date()) : add[1] ? Date.parse(add[1].replace(' ', 'T')) : naturalTime(add[2], new Date());
            const d=new Date(time);
            if (!Number.isFinite(time) || time <= Date.now() || (add?.[1] && new Date(time-d.getTimezoneOffset()*60000).toISOString().slice(0,16)!==add[1].replace(' ','T'))) return '미래의 유효한 날짜와 시간을 입력해 주세요.';
            event = { id: randomUUID(), text: value, time, period: ({ 매일: 'daily', 매주: 'weekly' })[add?.[4]] || null, done: false };
          }
          if (event ? data.events.some(e=>e.text===value&&e.time===event.time&&e.period===event.period)
                    : data.memories.some(m=>m.text===value))return '이미 저장된 항목입니다. 중복 저장하지 않았습니다.';
          if (!await approve(memory ? '장기 기억 저장' : '일정 저장', value + (event ? '\n' + new Date(event.time).toLocaleString('ko-KR') + (event.period ? ' · 반복' : '') : '') + '\n이 PC에 저장합니다.')) return '취소했습니다.';
          const id = event?.id || randomUUID();
          if (event) data.events.push(event);
          else data.memories.push({ id, text: value });
          await save(data,pc.signal);
          return (event ? '일정을 저장했습니다. ' : '기억을 저장했습니다. ') + id;
        }
        if (remove) {
          const rows = remove[1] === '기억' ? data.memories : data.events.concat(data.missed);
          const index = rows.findIndex(row => row.id === remove[3]);
          if (index < 0) return '해당 항목이 없습니다.';
          if (!await approve('저장 항목 삭제', rows[index].text + '\n' + rows[index].id)) return '취소했습니다.';
          if (remove[1] === '기억')data.memories.splice(index,1);
          else {
            data.events=data.events.filter(row=>row.id!==remove[3]);
            data.missed=data.missed.filter(row=>row.id!==remove[3]);
          }
          await save(data,pc.signal); return '항목을 삭제했습니다.';
        }
        if (setting || memorySetting) {
          const enabled = (setting || memorySetting)[1].startsWith('켜');
          const name = setting ? '알림' : '기억 사용';
          if (!await approve(name + ' 설정 변경', name + (enabled ? '을 켭니다.' : '을 끕니다.'))) return '취소했습니다.';
          if (setting) data.notifications = enabled; else data.memoryEnabled = enabled;
          await save(data,pc.signal); return name + ' 설정을 변경했습니다.';
        }
      } catch { return '조직자 저장소를 읽거나 변경하지 못했습니다.'; }
    });
  }
  const startedAt = Date.now();
  async function tick(notify) {
    return serial(async () => {
      const data = await read(), now = Date.now(), messages = [];
      let changed = false;
      for (const event of data.events) {
        if (!Number.isFinite(event.time) || event.time > now || event.done) continue;
        const next = advance(event.time, event.period, now);
        const interval = periods[event.period];
        event.lastDue = next === null ? event.time : next - interval;
        event.occurrences = (event.occurrences || 0) + (next === null ? 1 : (next-event.time)/interval);
        if (!data.notifications || event.time <= startedAt || now - event.time > 5000) {
          data.missed=data.missed.filter(row=>row.id!==event.id);
          data.missed.push({id:event.id,text:event.text,time:event.lastDue});
        }
        if (next === null) event.done = true;
        else event.time = next;
        if (data.notifications) messages.push('일정 알림 · ' + event.text);
        changed = true;
      }
      if (changed) await save(data);
      for (const message of messages) notify(message);
    });
  }
  async function context() {
    return serial(async () => {
      const data = await read();
      return data.memoryEnabled ? data.memories.slice(-20).map(row => row.text).filter(text => typeof text === 'string' && !sensitive.test(text)).join('\n') : '';
    });
  }
  return { handle, tick, context };
}

const instances = new Map();
async function readOrganizerState(stateDir) {
  const file = path.join(path.resolve(stateDir), 'organizer.json');
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1024 * 1024) return empty();
    const data = JSON.parse(await fs.readFile(file, 'utf8'));
    return data.version === 1 ? data : empty();
  } catch { return empty(); }
}
async function readPreferences(stateDir) {
  const data = await readOrganizerState(stateDir);
  return { notifications: data.notifications === true, memoryEnabled: data.memoryEnabled === true,
    browser: ['edge','chrome','firefox'].includes(data.browser) ? data.browser : 'edge',
    aliases: data.aliases && typeof data.aliases === 'object' && !Array.isArray(data.aliases) ? data.aliases : {} };
}
async function resolveAlias(stateDir, name) {
  if (typeof name !== 'string' || name.length > 80 || sensitive.test(name)) return null;
  const { aliases } = await readPreferences(stateDir);
  const value = aliases[name.trim().toLocaleLowerCase('ko-KR')];
  return typeof value === 'string' && value.length <= 240 && !sensitive.test(value) ? value : null;
}
function organizerFor(stateDir) {
  const key = path.resolve(stateDir);
  if (!instances.has(key)) instances.set(key, createOrganizer(key));
  return instances.get(key);
}
function handle(text, pc) { return organizerFor(pc.stateDir).handle(text, pc); }
function start(stateDir, notify) {
  const organizer = organizerFor(stateDir);
  let ticking = false;
  const run = async () => {
    if (ticking) return;
    ticking = true;
    try { await organizer.tick(notify); }
    catch { /* Retry at the next tick without exposing stored data. */ }
    finally { ticking = false; }
  };
  const timer = setInterval(run, 1000);
  timer.unref();
  run();
  return () => clearInterval(timer);
}
function context(stateDir) { return organizerFor(stateDir).context(); }
module.exports = { handle, start, context, createOrganizer, readPreferences, resolveAlias };

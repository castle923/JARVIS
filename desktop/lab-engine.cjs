'use strict';

const { randomBytes, randomInt } = require('node:crypto');

const samples = {
  login: {
    routine: [
      '평소 사용하던 기기에서 업무 계정에 로그인',
      '비밀번호 1회 오입력 후 기존 기기에서 로그인',
      '사내 기기에서 등록된 인증을 마치고 로그인',
      '휴식 시간 이후 기존 세션 재인증',
      '등록된 노트북에서 업무 포털에 로그인',
    ],
    unusual: [
      '2분 안에 로그인 실패가 18회 이어진 뒤 성공',
      '같은 계정이 1분 안에 서로 먼 두 도시에서 로그인',
      '새 기기에서 거절된 인증 요청이 10회 연속 발생',
      '비활성 계정이 처음 보는 기기에서 로그인',
      '사용자가 로그아웃을 완료한 직후 이전 세션이 재사용됨',
    ],
  },
  files: {
    routine: [
      '본인 업무 폴더의 문서 1개를 읽음',
      '공유 편집 폴더에서 담당 문서 2개를 수정',
      '정기 백업 일정에 따라 지정된 폴더를 복사',
      '승인받은 공유 문서를 팀 보관함으로 이동',
      '임시 폴더에서 사용이 끝난 파일 1개를 정리',
    ],
    unusual: [
      '신규 일반 계정이 1분 안에 제한 문서 600개를 읽음',
      '한 계정이 여러 팀의 보관함에서 파일 400개를 삭제',
      '승인 기록 없이 제한 문서 묶음을 공개 공유 폴더로 이동',
      '3분 동안 공유 문서 230개의 확장자가 일괄 변경됨',
      '권한 변경 기록 없이 제한 폴더 30개의 공유 범위가 넓어짐',
    ],
  },
};

function draftEvents(kind, count, minimum) {
  const unusualCount = randomInt(minimum, minimum + 3);
  return Array.from({ length: count }, (_, index) => {
    const unusual = index < unusualCount;
    const choices = unusual ? samples[kind].unusual : samples[kind].routine;
    return { unusual, activity: choices[randomInt(choices.length)] };
  });
}

function generate(kind) {
  if (kind !== 'login' && kind !== 'files' && kind !== 'mixed') throw new TypeError('Invalid lab kind');
  const rows = kind === 'mixed' ? [...draftEvents('login', 20, 4), ...draftEvents('files', 20, 4)]
    : draftEvents(kind, 40, 8);
  for (let index = rows.length - 1; index > 0; index--) {
    const other = randomInt(index + 1);
    [rows[index], rows[other]] = [rows[other], rows[index]];
  }

  const runId = randomBytes(16).toString('hex');
  const expected = [];
  let seconds = randomInt(0, 20 * 3600);
  const events = rows.map(({ unusual, activity }, index) => {
    const id = `E${String(index + 1).padStart(3, '0')}`;
    seconds += randomInt(5, 90);
    const time = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
      .map((part) => String(part).padStart(2, '0')).join(':');
    const actor = `user-${String(randomInt(1, 13)).padStart(2, '0')}`;
    if (unusual) expected.push(id);
    return { id, time, actor, activity };
  });
  return { packet: { format: 'jarvis-lab-v1', runId, kind, events },
    key: { runId, expected, ids: events.map(({ id }) => id) } };
}

function idSet(values) {
  if (!Array.isArray(values) || values.length > 40) throw new TypeError('Invalid event ID list');
  const ids = new Set();
  for (const value of values) {
    if (typeof value !== 'string' || value.length !== 4 || !/^E\d{3}$/.test(value) || ids.has(value)) {
      throw new TypeError('Invalid or duplicate event ID');
    }
    ids.add(value);
  }
  return ids;
}

function score(key, result) {
  if (!key || typeof key.runId !== 'string' || key.runId.length !== 32 || !/^[a-f0-9]{32}$/.test(key.runId)) {
    throw new TypeError('Invalid lab key');
  }
  if (!result || typeof result !== 'object' || Array.isArray(result) || Reflect.ownKeys(result).length !== 3 ||
      !Object.hasOwn(result, 'format') || !Object.hasOwn(result, 'runId') || !Object.hasOwn(result, 'flagged') ||
      result.format !== 'ultron-lab-v1' || result.runId !== key.runId) {
    throw new TypeError('Invalid lab result');
  }

  const ids = idSet(key.ids);
  const expected = idSet(key.expected);
  const flagged = idSet(result.flagged);
  for (const id of [...expected, ...flagged]) {
    if (!ids.has(id)) throw new TypeError('Unknown event ID');
  }

  const missed = [], falseAlarms = [];
  let tp = 0, tn = 0;
  for (const id of ids) {
    if (expected.has(id)) {
      if (flagged.has(id)) tp++;
      else missed.push(id);
    } else if (flagged.has(id)) {
      falseAlarms.push(id);
    } else {
      tn++;
    }
  }
  return { tp, fp: falseAlarms.length, fn: missed.length, tn, missed, falseAlarms };
}

module.exports = { generate, score };

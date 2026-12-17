'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'), path=require('node:path'), os=require('node:os');
const {execute}=require('../desktop/tasks.cjs');
test('작업 폴더 저장·재열기와 읽기 전용 별칭의 재승인',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-alias-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  let opened, allowed=true;
  const pc={stateDir:dir,signal:new AbortController().signal,approve:async()=>allowed,route(){},
    dialog:{showOpenDialog:async()=>({filePaths:[dir]})},shell:{openPath:async value=>{opened=value;return '';}}};
  const run=s=>execute(s,pc);
  assert.match(await run('앞으로 이 폴더를 작업 폴더라고 기억해줘.'),/저장했습니다/);
  allowed=false;
  assert.match(await run('지난번 작업하던 프로젝트를 열어줘.'),/취소/);
  assert.equal(opened,undefined);
  allowed=true;
  assert.match(await run('작업 폴더 열어줘'),/결과 미확인/);
  assert.equal(opened,dir);
  assert.match(await run('내가 사용하는 기본 브라우저를 Chrome으로 기억해줘'),/설정을 변경했습니다/);
  assert.match(await run('별칭 등록: 점검=설정 목록'),/저장/);
  assert.match(await run('별칭 실행: 점검'),/기본 브라우저 chrome/);
  assert.match(await run('별칭 수정: 점검=계산기 실행해줘'),/저장/);
  assert.match(await run('별칭 실행: 점검'),/실행하지 않았/);
});

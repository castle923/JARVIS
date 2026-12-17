'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {handle}=require('../desktop/windows.cjs');
const {editor}=require('../desktop/win-project.cjs');
const direct={signal:new AbortController().signal,approve:async()=>assert.fail('Unexpected consent request')};
test('ordinary chat and quoted commands do not register PC operations',async()=>{
  for(const text of ['안녕하세요','질문 하나 있어','“크롬 실행해줘”','크롬 실행하지 마','예제.txt를 읽고 설명해줘','GPU 동작 원리를 설명해줘']){
    assert.equal(await handle(text,direct),null,text);
  }
  assert.match(await handle('내 컴퓨터에 직접 접근할 수 있어?',direct),/Windows.*PC/);
  for(const text of ['명령 실행: node --version & calc','명령 실행: hostname\n다음 명령','관리자 권한으로 실행해줘','비밀번호 알려줘']){
    assert.match(await handle(text,direct),/실행하지 않았습니다/,text);
  }
});
test('diagnostics and volume operations require a fresh explicit decision and cancellation suppresses execution',async()=>{
  const calls=[];
  for(const text of ['명령 실행: node --version','명령 실행: git --version','명령 실행: nvidia-smi','명령 실행: hostname','음소거 전환해줘']){
    const response=await handle(text,{...direct,approve:async(title,detail)=>{calls.push({title,detail});return false;}});
    assert.match(response,/취소/);
  }
  assert.equal(calls.length,5);
  assert.match(calls[0].detail,/node\.exe --version/);
  assert.match(calls[4].detail,/소리가 다시/);
  const ctl=new AbortController();
  await assert.rejects(handle('명령 실행: hostname',{signal:ctl.signal,approve:async()=>{ctl.abort();return true;}}),/aborted/);
});
test('screen and project cancellation do not read any live screens or files',async()=>{
  assert.match(await handle('지금 화면에 뭐가 보여?',{...direct,approve:async()=>false}),/읽지 않았습니다/);
  assert.match(await handle('이 프로젝트 실행해줘',{...direct,dialog:{showOpenDialog:async()=>({canceled:true})}}),/취소/);
});
test('general questions about files, programs and security reach the chat model',async()=>{
  for(const text of ['파이썬 프로그램 만들어줘','엑셀 파일 합치는 코드 만들어줘','시저 암호 알려줘','방화벽이 꺼져 있으면 왜 위험해?','GPU로 학습이 가능한 모델이 뭐야?',
    'vscode를 실행시켜서 해당 화면에서 코드 작업이 가능해?','비밀번호 만드는 방법 알려줘','비밀번호 알려줘라는 문장을 영어로 번역해줘','방화벽 꺼줘도 괜찮을까?','powershell 스크립트 작성해줘','강제 종료해줘야 하는 프로세스 찾는 법 설명해줘','크롬 실행해줘 그리고 계산기 열어줘']){
    assert.equal(await handle(text,direct),null,text);
  }
  for(const text of ['저장된 비밀번호 보여줘','내 암호 알려줘','방화벽 꺼줘','백신을 좀 비활성화해 주세요','메모장 강제 종료해줘','방화벽을 완전히 꺼줘','윈도우 디펜더 실시간 보호 꺼줘','크롬에 저장된 비밀번호 목록 보여줘','관리자 권한으로 메모장 실행해줘','크롬 강제로 종료해줘','powershell -c dir']){
    assert.match(await handle(text,direct),/실행하지 않았습니다/,text);
  }
});
test('VS Code opens only a folder the user picked',async()=>{
  const opened=[],open=async(...args)=>{opened.push([args[0],args[2]]);return true;};
  const pick=(canceled,filePaths=[])=>({...direct,dialog:{showOpenDialog:async()=>({canceled,filePaths})}});
  assert.match(await editor('VS Code로 폴더 열어줘',pick(true),open),/취소/);
  assert.match(await editor('VS Code로 폴더 열어줘',pick(false,['\\\\server\\share']),open),/열지 못했습니다/);
  assert.equal(await editor('VS Code로 C:\\Windows 폴더 열어줘',pick(true),open),null);
  assert.deepEqual(opened,[]);
  assert.match(await editor('VS Code로 이 프로젝트 열어줘',pick(false,[__dirname]),open),/요청을 보냈습니다/);
  assert.deepEqual(opened,[['VS Code',[__dirname]]]);
});

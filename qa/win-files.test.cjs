'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {handle}=require('../desktop/win-files.cjs');

test('synthetic folder search, approval, denial, boundaries and changed files',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-files-test-'));
  const paths={desktop:dir,documents:dir,downloads:dir,home:dir};
  const ctx={paths,approve:async()=>false};
  try{
    await fs.writeFile(path.join(dir,'보고서.txt'),'synthetic');
    await fs.writeFile(path.join(dir,'photo.jpg'),'synthetic');
    await fs.writeFile(path.join(dir,'password.txt'),'synthetic');
    await fs.writeFile(path.join(dir,'launcher.exe'),'synthetic');
    await fs.writeFile(path.join(dir,'hidden.txt'),'synthetic');
    execFileSync('attrib',['+H',path.join(dir,'hidden.txt')],{windowsHide:true});
    assert.match(await handle('바탕화면에서 보고서 파일 찾아줘',ctx),/보고서\.txt/);
    assert.doesNotMatch(await handle('바탕화면에서 hidden 파일 찾아줘',ctx),/hidden\.txt/);
    assert.equal(await handle('바탕화면 파일 정리해줘 그리고 전부 삭제해줘',ctx),null);
    assert.equal(await handle('"바탕화면 파일 정리해줘"',ctx),null);
    let detail='';ctx.approve=async(_title,d)=>{detail=d;return false;};
    assert.match(await handle('바탕화면 파일 정리해줘',ctx),/취소/);
    assert.match(detail,/보고서\.txt/);assert.doesNotMatch(detail,/password\.txt|hidden\.txt|launcher\.exe/);
    assert.equal(await fs.readFile(path.join(dir,'보고서.txt'),'utf8'),'synthetic');
    ctx.approve=async()=>{await fs.writeFile(path.join(dir,'보고서.txt'),'changed');return true;};
    assert.match(await handle('바탕화면 파일 정리해줘',ctx),/바뀌어/);
    ctx.approve=async()=>true;
    assert.match(await handle('바탕화면 파일 정리해줘',ctx),/2개 파일/);
    assert.equal(await fs.readFile(path.join(dir,'Jarvis 정리 - 문서','보고서.txt'),'utf8'),'changed');
    assert.equal(await fs.readFile(path.join(dir,'hidden.txt'),'utf8'),'synthetic');
    assert.equal(await fs.readFile(path.join(dir,'password.txt'),'utf8'),'synthetic');
    await fs.writeFile(path.join(dir,'다른.txt'),'safe');
    assert.match(await handle('바탕화면 파일 정리해줘',ctx),/1개 파일/);
    assert.equal(await fs.readFile(path.join(dir,'Jarvis 정리 - 문서','다른.txt'),'utf8'),'safe');
    await fs.writeFile(path.join(dir,'보고서.txt'),'not overwritten');
    assert.match(await handle('바탕화면 파일 정리해줘',ctx),/같은 이름/);
    assert.equal(await fs.readFile(path.join(dir,'Jarvis 정리 - 문서','보고서.txt'),'utf8'),'changed');
    assert.match(await handle('바탕화면 보고서.txt 이름을 최종.txt로 변경해줘',ctx),/변경했습니다/);
    assert.equal(await fs.readFile(path.join(dir,'최종.txt'),'utf8'),'not overwritten');
    assert.match(await handle('바탕화면 최종.txt 이름을 CON.txt로 변경해줘',ctx),/안전한/);
    await fs.writeFile(path.join(dir,'other.txt'),'other');
    assert.match(await handle('바탕화면 최종.txt 이름을 other.txt로 변경해줘',ctx),/같은 이름/);
    assert.equal(await fs.readFile(path.join(dir,'other.txt'),'utf8'),'other');
    const link=path.join(dir,'junction');
    await fs.symlink(path.join(dir,'Jarvis 정리 - 문서'),link,'junction');
    assert.match(await handle('바탕화면 파일 정리해줘',{...ctx,paths:{...paths,desktop:link}}),/연결된 폴더/);
    const controller=new AbortController();controller.abort();
    assert.match(await handle('바탕화면 파일 정리해줘',{...ctx,signal:controller.signal}),/취소/);
    assert.match(await handle('바탕화면 파일 정리해줘',{...ctx,paths:{...paths,desktop:'\\\\example\\share'}}),/로컬 폴더/);
  } finally {
    try{execFileSync('attrib',['-H',path.join(dir,'hidden.txt')],{windowsHide:true});}catch{}
    await fs.rm(dir,{recursive:true,force:true});
  }
});

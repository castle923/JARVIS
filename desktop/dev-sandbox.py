import json, os, pathlib, shutil, subprocess, sys, tempfile, select, signal, time, resource, hashlib, base64, zipfile

def emit(**kw): print(json.dumps(kw), flush=True)
LIMIT_BYTES=0
def limits():
    # Linux counts threads of the real UID, including shared services outside this sandbox.
    tasks=0
    for proc in pathlib.Path('/proc').glob('[0-9]*'):
        try:
            if proc.stat().st_uid==os.getuid():tasks+=len(list((proc/'task').glob('*')))
        except OSError:pass
    ceiling=min(4096,tasks+96)
    resource.setrlimit(resource.RLIMIT_NPROC,(ceiling,ceiling))
    resource.setrlimit(resource.RLIMIT_CPU,(20,20)); resource.setrlimit(resource.RLIMIT_FSIZE,(LIMIT_BYTES,LIMIT_BYTES)); resource.setrlimit(resource.RLIMIT_NOFILE,(64,64)); resource.setrlimit(resource.RLIMIT_AS,(4294967296,4294967296))
def main():
    global LIMIT_BYTES
    spec=json.loads(sys.stdin.readline()); src=pathlib.Path(spec['source']).resolve(strict=True)
    st=os.statvfs(tempfile.gettempdir());free=st.f_bavail*st.f_frsize;memory=os.sysconf('SC_AVPHYS_PAGES')*os.sysconf('SC_PAGE_SIZE')
    budget=min(int(spec['budget']['bytes']),free//8,memory//4); file_budget=min(int(spec['budget']['files']),memory//65536); LIMIT_BYTES=max(1048576,budget)
    if budget<1048576 or file_budget<10:raise ValueError('격리 환경 자원 여유가 부족합니다')
    with tempfile.TemporaryDirectory(prefix='jarvis-dev-') as temp:
        dest=pathlib.Path(temp)/'project';dest.mkdir();count=0;size=0
        for base,dirs,files in os.walk(src,followlinks=False):
            dirs[:]=[d for d in dirs if d not in ['node_modules','.git','__pycache__','jarvis-package-parts'] and not d.startswith('.')]
            for name in files:
                p=pathlib.Path(base)/name
                if p.is_symlink() or name.startswith('.') or any(x in name.lower() for x in ['secret','token','credential','password']): continue
                if p.suffix.lower() not in ['.py','.js','.mjs','.cjs','.html','.css','.json','.ts','.tsx','.jsx']:continue
                count+=1;size+=p.stat().st_size
                if count>file_budget or size>budget: raise ValueError('프로젝트 크기 제한 초과')
                if select.select([sys.stdin],[],[],0)[0] and sys.stdin.read(1)=='':raise ValueError('취소')
                target=dest/p.relative_to(src);target.parent.mkdir(parents=True,exist_ok=True);digest=hashlib.sha256()
                with p.open('rb') as source,target.open('wb') as output:
                    for block in iter(lambda:source.read(65536),b''):digest.update(block);output.write(block)
                key=p.relative_to(src).as_posix()
                if spec.get('manifest',{}).get(key)!=digest.hexdigest():raise ValueError('승인된 파일과 복제본이 다릅니다')
        if count!=len(spec.get('manifest',{})):raise ValueError('승인된 파일 목록과 복제본이 다릅니다')
        entry=spec.get('entry',''); action=spec['action']; ext=pathlib.Path(entry).suffix.lower()
        if entry and (entry.startswith('/') or '..' in pathlib.PurePosixPath(entry).parts or not (dest/entry).is_file()):raise ValueError('허용된 실행 파일이 없습니다')
        if not entry and action in ('run','build'):
            candidates=[p.relative_to(dest).as_posix() for p in dest.iterdir() if p.is_file() and p.suffix.lower() in ('.py','.js','.mjs','.cjs','.ts','.tsx','.html','.css') and not p.name.startswith('test_')]
            if len(candidates)>1:
                mains=[p for p in candidates if p in ('main.py','main.js','index.js','main.ts','index.ts','index.html')]
                if len(mains)==1:candidates=mains
            if len(candidates)!=1:raise ValueError('대상 파일을 명확히 지정해 주세요')
            entry=candidates[0];ext=pathlib.Path(entry).suffix.lower()
        if action=='run' and ext=='.py':cmd=['/usr/bin/python3','-I','-B','-c','import sys,runpy,os; sys.argv.pop(0); sys.path.insert(0,os.path.dirname(os.path.abspath(sys.argv[0]))); runpy.run_path(sys.argv[0], run_name="__main__")',entry]
        elif action=='run' and ext in ['.js','.mjs','.cjs']:cmd=['/usr/bin/node',entry]
        elif action=='build' and ext=='.py':cmd=['/usr/bin/python3','-B','-m','py_compile',entry]
        elif action=='build' and ext in ['.js','.mjs','.cjs']:cmd=['/usr/bin/node','--check',entry]
        elif action=='build' and ext in ['.ts','.tsx']:cmd=['/usr/bin/node','/ts/tsc.js','--noEmit','--skipLibCheck','--jsx','react-jsx',entry]
        elif action=='build' and ext == '.html':
            check='import sys,html.parser; p=sys.argv[1]; s=open(p,encoding="utf-8").read(); html.parser.HTMLParser().feed(s) if p.endswith(".html") else None; print("정적 구문 검사 완료 (렌더링과 CSS 의미 검증 제외)")'
            cmd=['/usr/bin/python3','-I','-B','-c',check,entry]
        elif action=='build' and ext=='.css':
            check='import sys; s=open(sys.argv[1],encoding="utf-8").read(); assert s.count("{")==s.count("}"), "중괄호 불일치"; print("CSS 중괄호 개수 검사만 수행")'
            cmd=['/usr/bin/python3','-I','-B','-c',check,entry]
        elif action=='package':
            check='import zipfile,pathlib; z=zipfile.ZipFile("/out/package.zip","w",zipfile.ZIP_DEFLATED); [z.write(p,p.as_posix()) for p in pathlib.Path(".").rglob("*") if p.is_file()]; z.close()'
            cmd=['/usr/bin/python3','-I','-B','-c',check]
        elif action=='test' and ext=='.py' and pathlib.Path(entry).name.startswith('test_'):
            cmd=['/usr/bin/python3','-I','-B','-m','unittest','discover','-s',str(pathlib.Path(entry).parent),'-p',pathlib.Path(entry).name]
        elif action=='test' and ext in ['.js','.mjs','.cjs']:cmd=['/usr/bin/node','--test',entry]
        elif action=='test' and not entry:
            py=list(dest.rglob('test_*.py')); js=[p for p in dest.rglob('*') if p.name.endswith(('.test.js','.test.mjs','.test.cjs'))]
            if py and not js:cmd=['/usr/bin/python3','-I','-B','-m','unittest','discover','-p','test_*.py']
            elif js and not py:cmd=['/usr/bin/node','--test']
            else:raise ValueError('테스트 종류를 지정해 주세요')
        else:raise ValueError('해당 실행 유형은 지원하지 않습니다')
        sandbox=['/usr/bin/bwrap','--die-with-parent','--new-session','--unshare-all','--ro-bind','/usr','/usr','--ro-bind','/bin','/bin','--ro-bind','/lib','/lib','--ro-bind','/lib64','/lib64','--proc','/proc','--dev','/dev','--size','67108864','--tmpfs','/tmp','--bind',str(dest),'/work','--chdir','/work','--clearenv','--setenv','HOME','/tmp','--setenv','PATH','/usr/bin:/bin','--setenv','PYTHONDONTWRITEBYTECODE','1','--']+cmd
        if action=='package':
            package_dir=pathlib.Path(temp)/'package';package_dir.mkdir()
            sandbox[-len(cmd)-1:-len(cmd)-1]=['--bind',str(package_dir),'/out']
        if action=='build' and ext in ['.ts','.tsx']:
            ts=pathlib.Path(spec['typescript']).resolve(strict=True)
            if not (ts/'tsc.js').is_file():raise ValueError('TypeScript 도구가 없습니다')
            sandbox[-len(cmd)-1:-len(cmd)-1]=['--ro-bind',str(ts),'/ts']
        out=pathlib.Path(temp)/'out';err=pathlib.Path(temp)/'err'
        with out.open('wb') as stdout,err.open('wb') as stderr:
            proc=subprocess.Popen(sandbox,stdin=subprocess.DEVNULL,stdout=stdout,stderr=stderr,start_new_session=True,preexec_fn=limits)
            start=time.monotonic();reason=''
            try:
                while proc.poll() is None:
                    if select.select([sys.stdin],[],[],.1)[0] and sys.stdin.read(1)=='':reason='취소';break
                    if time.monotonic()-start>int(spec['timeout']):reason='시간 초과';break
                    if out.stat().st_size+err.stat().st_size>1048576:reason='출력 제한';break
            finally:
                if proc.poll() is None:os.killpg(proc.pid,signal.SIGKILL)
                proc.wait()
        result=dict(ok=proc.returncode==0 and not reason,exitCode=proc.returncode,stdout=out.read_text(errors='replace')[:32768],stderr=err.read_text(errors='replace')[:32768],artifacts=[],text=reason or ('격리 검증 완료' if proc.returncode==0 else '격리 실행 실패'))
        if action=='package' and result['ok']:
            archive_file=package_dir/'package.zip'
            with zipfile.ZipFile(archive_file) as z:
                if z.testzip() is not None:raise ValueError('ZIP 무결성 검사 실패')
                if set(z.namelist())!=set(spec['manifest']):raise ValueError('ZIP 파일 목록이 승인된 목록과 다릅니다')
                for name,expected in spec['manifest'].items():
                    digest=hashlib.sha256()
                    with z.open(name) as item:
                        for block in iter(lambda:item.read(65536),b''):digest.update(block)
                    if digest.hexdigest()!=expected:raise ValueError('ZIP 내용이 승인된 파일과 다릅니다')
            digest=hashlib.sha256();length=0
            with archive_file.open('rb') as stream:
                for block in iter(lambda:stream.read(32768),b''):
                    length+=len(block)
                    if length>budget:raise ValueError('ZIP 크기 제한 초과')
                    digest.update(block);emit(chunk=base64.b64encode(block).decode('ascii'))
            result['archiveHash']=digest.hexdigest();result['archiveSize']=length
        emit(**result)
try:main()
except Exception as exc:emit(ok=False,exitCode=None,stdout='',stderr='',artifacts=[],text='격리 실행 차단: '+str(exc))


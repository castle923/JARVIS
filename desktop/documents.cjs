'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
let previous = null, recentFile = null, recentStat = null;
function sameFile(before, after) {
    return before && after.isFile() && !after.isSymbolicLink() &&
        ['dev','ino','size','mtimeMs','ctimeMs'].every(key=>before[key] === after[key]);
}
async function snapshot(file) {
    await checkLocal(file);
    const stat=await fs.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw Error('일반 파일만 지원합니다.');
    return stat;
}
const sensitive = /(^\.|password|secret|credential|token|비밀|암호|인증)/i;
const extensions = new Set(['.txt', '.md', '.csv', '.docx', '.pptx', '.pdf', '.xlsx']);
const officeScript = `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; $file=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())); $zip=[IO.Compression.ZipFile]::OpenRead($file); try { if($zip.Entries.Count -gt 2000){throw 'too many entries'}; $ext=[IO.Path]::GetExtension($file).ToLowerInvariant(); $names=if($ext -eq '.docx'){@('word/document.xml')}elseif($ext -eq '.pptx'){@($zip.Entries | Where-Object { $_.FullName -match '^ppt/slides/slide[0-9]+[.]xml$' } | ForEach-Object FullName)}elseif($ext -eq '.xlsx'){@('xl/sharedStrings.xml')}else{@()}; $parts=New-Object System.Collections.Generic.List[string]; foreach($name in $names){$item=$zip.GetEntry($name); if(!$item -or $item.Length -gt 2097152 -or ($item.CompressedLength -gt 0 -and $item.Length / $item.CompressedLength -gt 100)){throw 'invalid document'}; $cfg=New-Object System.Xml.XmlReaderSettings; $cfg.DtdProcessing=[System.Xml.DtdProcessing]::Prohibit; $cfg.XmlResolver=$null; $cfg.MaxCharactersInDocument=2097152; $reader=[System.Xml.XmlReader]::Create($item.Open(),$cfg); try { while($reader.Read()){ if($reader.NodeType -eq [System.Xml.XmlNodeType]::Element -and $reader.LocalName -eq 't' -and ($reader.NamespaceURI -eq 'http://schemas.openxmlformats.org/wordprocessingml/2006/main' -or $reader.NamespaceURI -eq 'http://schemas.openxmlformats.org/drawingml/2006/main' -or $reader.NamespaceURI -eq 'http://schemas.openxmlformats.org/spreadsheetml/2006/main')){$parts.Add($reader.ReadElementContentAsString())} }; } finally {$reader.Dispose()} }; [Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(($parts -join ' ')))) } finally {$zip.Dispose()}`;
function readDocx(file, signal) {
    return new Promise((resolve, reject) => {
        const exe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
        const child = spawn(exe, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(officeScript, 'utf16le').toString('base64')], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
        let out = '', settled = false;
        const abort = () => child.kill();
        const timer = setTimeout(abort, 10000);
        signal.addEventListener('abort', abort, { once: true });
        child.stdout.on('data', d => {
            out += d.toString('ascii');
            if (out.length > 3000000)
                child.kill();
        });
        child.stderr.resume();
        child.stdin.on('error', () => { });
        child.on('error', () => {
            if (!settled) {
                settled = true;
                clearTimeout(timer);
                signal.removeEventListener('abort', abort);
                reject(Error('문서 추출기를 시작하지 못했습니다.'));
            }
        });
        child.on('close', code => {
            clearTimeout(timer);
            signal.removeEventListener('abort', abort);
            if (settled)
                return;
            settled = true;
            if (code !== 0 || signal.aborted)
                return reject(Error('문서 추출을 완료하지 못했습니다.'));
            resolve(Buffer.from(out, 'base64').toString('utf8'));
        });
        child.stdin.end(Buffer.from(file, 'utf8').toString('base64'));
    });
}
async function checkLocal(file) {
    if (!/^[a-z]:[\\/]/i.test(file) || /[:\x00-\x1f]/.test(file.slice(2)) || path.normalize(file) !== file)
        throw Error('로컬 경로만 허용합니다.');
    let parent = path.dirname(file);
    while (parent !== path.dirname(parent)) {
        const item = await fs.lstat(parent);
        if (!item.isDirectory() || item.isSymbolicLink())
            throw Error('연결된 폴더는 사용할 수 없습니다.');
        parent = path.dirname(parent);
    }
}
async function run(action, args = {}, ctx) {
    try {
        ctx.signal.throwIfAborted();
        if (action === 'recent') {
            let folder = typeof ctx.aliasFolder === 'string' ? ctx.aliasFolder : null;
            if (!folder) {
                const choice = await ctx.dialog.showOpenDialog(ctx.win, { title: '최근 파일을 찾을 폴더 선택', properties: ['openDirectory'] });
                if (choice.canceled || choice.filePaths.length !== 1)
                    return { ok: false, text: '취소했습니다.' };
                folder = choice.filePaths[0];
            }
            if (typeof folder !== 'string' || !path.win32.isAbsolute(folder) || folder.startsWith('\\\\'))
                throw Error('로컬 폴더를 선택해 주세요.');
            await checkLocal(folder);
            const folderStat = await fs.lstat(folder);
            if (!folderStat.isDirectory() || folderStat.isSymbolicLink())
                throw Error('일반 폴더만 지원합니다.');
            if (!await ctx.approve('최근 파일 조회', folder + '\n이 폴더의 파일 이름과 수정 시각을 확인합니다.'))
                return { ok: false, text: '취소했습니다.' };
            ctx.signal.throwIfAborted();
            await checkLocal(folder);
            const current = await fs.lstat(folder);
            if (!current.isDirectory() || current.isSymbolicLink() || current.ino !== folderStat.ino || current.dev !== folderStat.dev)
                throw Error('폴더가 변경됐습니다.');
            const entries = await fs.readdir(folder, { withFileTypes: true });
            const ext = typeof args.extension === 'string' ? '.' + args.extension.toLowerCase().replace(/^\./, '') : '';
            const files = [];
            for (const entry of entries) {
                ctx.signal.throwIfAborted();
                if (!extensions.has(path.extname(entry.name).toLowerCase()) || !entry.isFile() || sensitive.test(entry.name) || (ext && path.extname(entry.name).toLowerCase() !== ext))
                    continue;
                const file = path.join(folder, entry.name);
                const stat = await fs.lstat(file);
                if (stat.isFile() && !stat.isSymbolicLink())
                    files.push({ file, stat, time: stat.mtimeMs });
            }
            files.sort((a, b) => b.time - a.time);
            recentFile = files[0]?.file || null;
            recentStat = files[0]?.stat || null;
            return { ok: !!recentFile, text: recentFile ? '최근 파일: ' + recentFile : '조건에 맞는 파일이 없습니다.', ...(recentFile ? { file: recentFile } : {}) };
        }
        if (action === 'summarize') {
            const selected = args.file === recentFile && recentFile ? { filePaths: [recentFile] } : await ctx.dialog.showOpenDialog(ctx.win, { title: '요약할 로컬 문서 선택', properties: ['openFile'], filters: [{ name: '문서', extensions: ['txt', 'md', 'csv', 'docx', 'pptx', 'xlsx', 'pdf'] }] });
            if (selected.canceled || selected.filePaths.length !== 1)
                return { ok: false, text: '취소했습니다.' };
            const file = selected.filePaths[0];
            if (sensitive.test(path.basename(file)) || !extensions.has(path.extname(file).toLowerCase()) || file.startsWith('\\\\'))
                throw Error('지원되는 로컬 파일을 선택해 주세요.');
            const selectedStat = args.file === recentFile && recentFile ? recentStat : await snapshot(file);
            if (!await ctx.approve('문서 읽기 및 요약', file + '\n선택한 문서를 읽어 로컬 모델에 전달합니다.'))
                return { ok: false, text: '취소했습니다.' };
            ctx.signal.throwIfAborted();
            await checkLocal(file);
            const stat = await fs.lstat(file);
            if (!sameFile(selectedStat, stat)) throw Error('승인 중 문서가 변경됐습니다.');
            if (stat.size > (/\.(?:pdf|xlsx|docx|pptx)$/i.test(file) ? 8388608 : 262144))
                throw Error('텍스트 256 KiB, PDF·Office 8 MiB 이하 일반 파일만 지원합니다.');
            const text = /\.(?:pdf|xlsx)$/i.test(file) ? await require('./portable.cjs').extract(file, ctx.signal) : ['.docx', '.pptx'].includes(path.extname(file).toLowerCase()) ? await readDocx(file, ctx.signal) : await fs.readFile(file, 'utf8');
            ctx.signal.throwIfAborted();
            if (!text.trim())
                throw Error('문서 내용을 추출하지 못했습니다.');
            const verified = await fs.lstat(file);
            if (!sameFile(stat, verified))
                throw Error('문서가 변경됐습니다.');
            const summary = path.extname(file).toLowerCase() === '.csv' ? require('./sheet.cjs').summarize(text, ',') : await ctx.summarize(text);
            ctx.signal.throwIfAborted();
            previous = {file, stat};
            return { ok: true, text: String(summary) };
        }
        if (action === 'save') {
            if (typeof args.text !== 'string' || !args.text.trim() || args.text.length > 100000)
                throw Error('저장할 텍스트를 확인해 주세요.');
            const selected = await ctx.dialog.showSaveDialog(ctx.win, { title: '새 텍스트 문서 저장', defaultPath: '결과.txt', filters: [{ name: '텍스트', extensions: ['txt'] }] });
            if (selected.canceled || !selected.filePath)
                return { ok: false, text: '취소했습니다.' };
            const file = selected.filePath;
            if (file.startsWith('\\\\') || path.extname(file).toLowerCase() !== '.txt')
                throw Error('로컬 텍스트 파일을 선택해 주세요.');
            if (!await ctx.approve('새 문서 저장', file + '\n기존 파일은 덮어쓰지 않습니다.\n' + args.text.slice(0, 1000)))
                return { ok: false, text: '취소했습니다.' };
            ctx.signal.throwIfAborted();
            await checkLocal(file);
            ctx.signal.throwIfAborted();
            await fs.writeFile(file, args.text, { encoding: 'utf8', flag: 'wx' });
            if (await fs.readFile(file, 'utf8') !== args.text)
                throw Error('저장 결과 미확인');
            previous = {file,stat:await snapshot(file)};
            await ctx.onArtifact?.(file,args.text);
            ctx.onSavedDocument?.({name:path.basename(file),text:args.text});
            return { ok: true, text: '새 문서를 저장했습니다: ' + file };
        }
        if (action === 'reopen') {
            if (!previous)
                return { ok: false, text: '이전에 작업한 문서가 없습니다.' };
            if (!await ctx.approve('이전 문서 열기', previous.file + '\n기본 연결 프로그램으로 엽니다.'))
                return { ok: false, text: '취소했습니다.' };
            ctx.signal.throwIfAborted();
            const stat = await snapshot(previous.file);
            if (!sameFile(previous.stat, stat))
                throw Error('문서를 확인할 수 없습니다.');
            if (!ctx.shell?.openPath)
                throw Error('문서 열기 기능을 사용할 수 없습니다.');
            ctx.signal.throwIfAborted();
            const error = await ctx.shell.openPath(previous.file);
            if (error)
                throw Error('문서를 열 수 없습니다.');
            return { ok: false, text: '기본 앱에 열기 요청을 보냈습니다. 결과 미확인 · ' + previous.file };
        }
        return { ok: false, text: '지원하지 않는 문서 작업입니다.' };
    }
    catch (e) {
        if (ctx.signal.aborted)
            throw e;
        return { ok: false, text: '문서 작업 실패: ' + e.message };
    }
}
async function handle(text, ctx) {
    if (text === '선택한 문서 요약해줘')
        return (await run('summarize', {}, ctx)).text;
    if (text === '이전 문서 다시 열어줘')
        return (await run('reopen', {}, ctx)).text;
    return null;
}
module.exports = { handle, run, readDocx, checkLocal };

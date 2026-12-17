'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
// Read text only. No spreadsheet engine, formula evaluation or external links.
function summarize(text,separator){
  const rows=[]; let row=[],field='',quoted=false,end=false;
  for(let i=0;i<text.length;i++){
    const ch=text[i];
    if(quoted){
      if(ch!=='"')field+=ch;
      else if(text[i+1]==='"'){field+='"';i++;}
      else {quoted=false;end=true;}
    }else if(ch===separator||ch==='\n'||ch==='\r'){
      row.push(field);field='';end=false;
      if(row.length>200)throw Error('columns');
      if(ch!==separator){
        if(row.length>1||row[0])rows.push(row);
        row=[];
        if(ch==='\r'&&text[i+1]==='\n')i++;
      }
    }else if(end)throw Error('after quote');
    else if(ch==='"'&&!field)quoted=true;
    else field+=ch;
    if(rows.length>20000)throw Error('rows');
  }
  if(quoted)throw Error('quote');
  if(row.length||field||end)rows.push([...row,field]);
  const headers=rows.shift();
  if(!headers||headers.length>200||rows.some(r=>r.length!==headers.length))throw Error('shape');
  const lines=['데이터 '+rows.length+'행 · '+headers.length+'열'];
  for(let i=0;i<Math.min(20,headers.length);i++){
    let missing=0,numeric=0,sum=0;
    for(const r of rows){
      const v=r[i].trim();
      if(!v)missing++;
      else if(/^[+-]?\d+(?:\.\d+)?$/.test(v)){sum+=Number(v);numeric++;}
    }
    lines.push((i+1)+'열 · 빈칸 '+missing+(numeric&&numeric+missing===rows.length&&Number.isFinite(sum)?' · 합계 '+Number(sum.toPrecision(12)):''));
  }
  return lines.join('\n');
}
async function handle(text,pc){
  if(!/^(?:엑셀 |선택한 )?(?:csv|tsv|표)\s*(?:파일)?\s*(?:요약|분석)(?:해줘)?[.!]?$/i.test(text))return null;
  const chosen=await pc.dialog.showOpenDialog(pc.win,{title:'표 요약 · 로컬에서 숫자와 빈칸만 계산',properties:['openFile'],filters:[{name:'UTF-8',extensions:['csv','tsv']}]});
  const file=chosen.filePaths[0];
  if(chosen.canceled||!file)return '파일 선택을 취소했습니다.';
  if(!/\.(csv|tsv)$/i.test(file)||/^[/\\]{2}/.test(file))return '실행하지 않았습니다. 로컬 표 파일만 선택하세요.';
  pc.signal.throwIfAborted();
  const stat=await fs.lstat(file);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size>1024*1024)return '실행하지 않았습니다. 1MB 이하의 일반 파일만 지원합니다.';
  const data=await fs.readFile(file,{signal:pc.signal});
  if(data.length!==stat.size)throw Error('file changed');
  return summarize(new TextDecoder('utf-8',{fatal:true}).decode(data),path.extname(file).toLowerCase()==='.csv'?',':'\t');
}
module.exports={handle,summarize};

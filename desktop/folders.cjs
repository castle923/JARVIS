'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {randomBytes}=require('node:crypto');
const limit=12;

function createFolders({app,dialog,shell,win}){
  const file=path.join(app.getPath('userData'),'folders.json');
  let queue=Promise.resolve();
  async function load(){
    let items;
    try{items=JSON.parse(await fs.readFile(file,'utf8'));}
    catch(e){if(e.code==='ENOENT')return [];throw e;}
    if(!Array.isArray(items)||items.length>limit||!items.every(v=>v&&/^[a-f0-9]{32}$/.test(v.id)&&typeof v.name==='string'&&typeof v.path==='string'))
      throw Error('잘못된 폴더 목록입니다.');
    return items;
  }
  async function save(items){
    const tmp=file+'.'+randomBytes(8).toString('hex')+'.tmp';
    try{
      await fs.writeFile(tmp,JSON.stringify(items),'utf8');
      await fs.rename(tmp,file);
    }finally{await fs.unlink(tmp).catch(()=>{});}
  }
  async function local(p){
    const drive=/^[a-z]:\\/i;
    if(typeof p!=='string'||!drive.test(p))throw Error('로컬 폴더만 추가할 수 있습니다.');
    const real=await fs.realpath(p);
    if(!drive.test(real))throw Error('네트워크 경로는 사용할 수 없습니다.');
    if(!(await fs.stat(real)).isDirectory())throw Error('파일 대신 폴더를 선택해 주세요.');
    return real;
  }
  async function operation(action,value){
    const items=await load();
    try{
      if(action==='list')return {items};
      if(action==='pick'||action==='drop'){
        if(action==='pick'){
          const result=await dialog.showOpenDialog(win,{title:'바로가기에 추가할 폴더 선택',properties:['openDirectory']});
          if(result.canceled)return {items};
          value=result.filePaths[0];
        }
        const p=await local(value);
        if(items.some(x=>x.path.toLowerCase()===p.toLowerCase()))throw Error('이미 추가한 폴더입니다.');
        if(items.length>=limit)throw Error('폴더는 최대 12개까지 추가할 수 있습니다.');
        const next=[...items,{id:randomBytes(16).toString('hex'),name:path.basename(p)||p,path:p}];
        await save(next);return {items:next};
      }
      const item=items.find(x=>x.id===value);
      if(!item)throw Error('바로가기를 찾을 수 없습니다.');
      if(action==='remove'){
        const next=items.filter(x=>x!==item);
        await save(next);return {items:next};
      }
      if(action!=='open')throw Error('지원하지 않는 요청입니다.');
      const current=await local(item.path);
      if(current.toLowerCase()!==item.path.toLowerCase()||await shell.openPath(current))throw Error('폴더를 열지 못했습니다.');
      return {items};
    }catch(e){
      return {items,error:e.code?'폴더 위치와 접근 권한을 확인하세요.':e.message};
    }
  }
  return (action,value)=>{
    queue=queue.then(()=>operation(action,value)).catch(()=>({items:[],error:'폴더 목록을 읽지 못했습니다.'}));
    return queue;
  };
}
module.exports={createFolders};

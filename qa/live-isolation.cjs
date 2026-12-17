'use strict';
const assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const base=path.resolve(__dirname,'../evidence/mods6/staged-app');
const source=fs.readFileSync(path.join(base,'main.cjs'),'utf8');
const {sensitive,recentHistory,wantsImage}=require(path.join(base,'online.cjs'));
const {isLiveConversation}=require(path.join(base,'live-route.cjs'));
let calls=0;
const ctx={sensitive,recentHistory,wantsImage,isLiveConversation,api:require(path.join(base,'api.cjs')),
 office:{online:true,execute:async()=>({text:'subscription'})},win:{},app:{getPath:()=>''},dialog:{},BrowserWindow:{},session:{},screen:{},state:'',root:'',shell:{},clipboard:{},catalog:{},media:{},apps:{},documents:{},
 developer:{execute:async()=>null},tasks:{execute:async()=>null},work:{checkpoint:async()=>{},update(){}},current:new AbortController(),stopping:false,send(){},
 contextFor:kind=>{if(kind==='online')return [];assert.equal(kind,'live');return [{role:'user',content:'과거'},{role:'assistant',content:'이전'}];},
 live:{info:()=>({modelName:'Mock Claude'}),status:()=>true,chat:async(text,pc)=>{assert.equal(pc.history.length,2);calls++;return 'stream done';}}};
vm.runInNewContext(source.slice(source.indexOf('async function chat('),source.indexOf('function lost(')),ctx);
const send=(onlineMode,content,direct=true)=>ctx.chat({model:'qwen3:4b-instruct',online:ctx.office.online,onlineMode,direct,messages:[{role:'user',content}]},ctx.current.signal);
(async()=>{
 for(const mode of ['auto','fast','standard','deep','team'])assert.equal((await send(mode,'안녕')).text,'subscription');
 for(const task of ['내일 약속이 몇 개 있나요?','What is on my clipboard?','지금 클립보드에는 뭐가 있어?','What events are on my calendar?','Could you turn off Wi-Fi?','Could you mute the speakers?','볼륨을 0으로 낮출래?','파일 정리해줘','그림 그려줘','개발해줘','api_key=synthetic','바탕화면 열어줘'])assert.equal((await send('live',task)).trail[0][0],'blocked');
 await assert.rejects(send('live','안녕',false));assert.equal(calls,0);
 assert.equal((await send('live','안녕')).text,'stream done');assert.equal(calls,1);
 ctx.office.online=false;await assert.rejects(send('live','안녕'));assert.equal(calls,1);
 console.log('PASS staged routing, direct-only Live, scoped history, zero network');
})().catch(e=>{console.error(e.message);process.exitCode=1;});

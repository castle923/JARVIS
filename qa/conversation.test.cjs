'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {createConversation}=require('../desktop/conversation.cjs');
test('encrypted persistence, filtering and failure preserve original',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jarvis-conversation-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const key=crypto.randomBytes(32);let enabled=true,fail=false;
 const storage={
  isEncryptionAvailable:()=>enabled,
  encryptString:s=>{if(fail)throw Error('fail');const iv=crypto.randomBytes(12),c=crypto.createCipheriv('aes-256-gcm',key,iv);const b=Buffer.concat([c.update(s),c.final()]);return Buffer.concat([iv,c.getAuthTag(),b]);},
  decryptString:b=>{const c=crypto.createDecipheriv('aes-256-gcm',key,b.subarray(0,12));c.setAuthTag(b.subarray(12,28));return Buffer.concat([c.update(b.subarray(28)),c.final()]).toString();}
 };
 const c=createConversation(dir,storage);
 for(let i=0;i<15;i++)c.append({question:'질문'+i,text:'응답'+i,kind:'local',eligible:true});
 c.append({question:'제외',text:'제외',kind:'online',eligible:false});
 assert.equal(createConversation(dir,storage).list().length,16);
 assert.equal(c.history('local').length,24);assert.equal(c.history('online').length,0);
 const usage={input:12,output:25,costUsd:.00002,requests:2};
 c.append({question:'모의 질문',text:'부분 응답',kind:'live',eligible:false,usage,incomplete:'중단'});
 assert.deepEqual(createConversation(dir,storage).list().at(-1).usage,usage);
 assert.deepEqual(c.history('live'),[]);
 const file=path.join(dir,'conversation.enc'),before=fs.readFileSync(file);
 assert(!before.includes(Buffer.from('질문')));
 fail=true;assert.throws(()=>c.append({question:'x',text:'y',kind:'local',eligible:true}));assert.deepEqual(fs.readFileSync(file),before);
 enabled=false;assert.throws(()=>c.reset());assert.deepEqual(fs.readFileSync(file),before);
 enabled=true;fail=false;c.reset();assert.deepEqual(c.list(),[]);
});

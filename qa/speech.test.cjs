'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const speech=require('../desktop/speech.cjs');
test('speech dispatcher rejects invalid, incompatible and cancelled requests before launch',async()=>{
  const signal=new AbortController().signal;
  const input={text:'안녕하세요.',voice:'s3:F2',speed:1};
  for(const bad of [{voice:'s3:F6'},{voice:'s3:../M1'},{voice:'af_heart'},{voice:'s3:M1\n'},{voice:{}},
    {speed:NaN},{speed:'1'},{speed:.5},{speed:1.3},{text:' '},{text:null},{text:'a'.repeat(1201)}]){
    await assert.rejects(speech.speak({...input,...bad},signal),/Unknown|Invalid/);
  }
  await assert.rejects(speech.speak(input,AbortSignal.abort()),{name:'AbortError'});
});

'use strict';const test=require('node:test'),assert=require('node:assert/strict');const {generate}=require('../desktop/dev-model.cjs');
test('large single line patches preserve CRLF and unrelated content',async()=>{const original='가'.repeat(80000)+' uniqueMarker = 123 '+'나'.repeat(80000)+' otherMarker = 123\r\n';const old=global.fetch;let n=0;try{global.fetch=async()=>({ok:true,json:async()=>({done:true,model:'gemma4:12b',message:{content:JSON.stringify({patches:[{before:'uniqueMarker = 123',after:'uniqueMarker = 456'},{before:'otherMarker = 123',after:'otherMarker = 789'}]})}})});const ctx={model:'gemma4:12b',signal:new AbortController().signal,checkpoint:async()=>{},phase(){},largeFiles:['large.txt'],sourceFor:async()=>original};const result=await generate(JSON.stringify({request:'large.txt uniqueMarker otherMarker 수정'}),ctx);assert.equal(result.files[0].content,original.replace('uniqueMarker = 123','uniqueMarker = 456').replace('otherMarker = 123','otherMarker = 789'));}finally{global.fetch=old;}});
test('online oversized source accepts only localized patches',async()=>{
 const source='x'.repeat(240000)+'\nmark one\n';
 let content='partial only';
 const pc={phase(){},largeFiles:['a.txt'],sourceFor:async()=>source,office:{online:true,execute:async()=>({text:JSON.stringify({files:[{path:'a.txt',content}]})})}};
 await assert.rejects(generate('mark 수정',pc),/대형 원본/);
 content=JSON.stringify([{before:'mark one',after:'mark two'}]);
 assert.equal((await generate('mark 수정',pc)).files[0].content,source.replace('one','two'));
});

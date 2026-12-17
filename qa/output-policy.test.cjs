'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {outputLimit,usageSummary}=require('../desktop/live-models.cjs');
const {handle,prompt}=require('../desktop/ponytail-mcp.cjs');
test('reported model ceiling wins, previous model settings have known limits',()=>{
 assert.equal(outputLimit('claude-haiku-5-5'),128000);
 assert.equal(outputLimit('claude-haiku-4-5-20251001'),64000);
 assert.equal(outputLimit('claude-sonnet-4-6'),128000);
 assert.equal(outputLimit('future',45000),45000);
 assert.equal(outputLimit('future',-1),4096);
});
test('price is calculated per request, including Haiku long input, with no invented data',()=>{
 const result=usageSummary('claude-haiku-5-5',[{input_tokens:1000,output_tokens:200},{input_tokens:101000,output_tokens:1000}]);
 assert.equal(result.input,102000);assert.equal(result.output,1200);
 assert.ok(Math.abs(result.costUsd-.0532)<1e-9);
 assert.equal(usageSummary('unknown',[{input_tokens:10,output_tokens:20}]).costUsd,null);
 assert.equal(usageSummary('claude-sonnet-5-5',[{}]).costUsd,null);
 assert.equal(usageSummary('claude-opus-5-5',[{input_tokens:100,output_tokens:10,cache_read_input_tokens:1000}]).costUsd,.001);
});
test('MCP provider allowlist and no local tool execution',()=>{
 assert.equal(handle({id:1,method:'prompts/list'}).result.prompts[0].name,'ponytail-full');
 assert.equal(handle({id:2,method:'tools/call'}).error.code,-32601);
 assert.equal(prompt('../outside'),'');
 assert.equal(prompt('google'),'');
});

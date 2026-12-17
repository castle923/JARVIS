'use strict';
// Standard global rates per million tokens, https://platform.claude.com/docs/en/about-claude/pricing
// Models API max_tokens takes precedence over the offline catalog.
const catalog = new Map([
 ['fable-5-2',[128000,8,40]], ['fable-5-1',[128000,10,50]], ['fable-5',[128000,10,50]],
 ['opus-5-5',[128000,4,20]], ['opus-5',[128000,5,25]],
 ...['4-8','4-7','4-6'].map(v=>['opus-'+v,[128000,5,25]]),
 ['opus-4-5',[64000,5,25]],['opus-4-1',[32000,15,75]],['opus-4',[32000,15,75]],
 ['sonnet-5-5',[128000,2,10]],['sonnet-5',[128000,2,10]],
 ['sonnet-4-6',[128000,3,15]],['sonnet-4-5',[64000,3,15]],['sonnet-4',[64000,3,15]],
 ['haiku-5-5',[128000,.1,.5]],['haiku-4-5',[64000,1,5]]
]);
const key=id=>id.replace(/^claude-/,'').replace(/-\d{8}$/,'');
function outputLimit(id,reported){
 if(Number.isSafeInteger(reported)&&reported>0&&reported<=1000000)return reported;
 return catalog.get(key(id))?.[0]??4096;
}
function usageSummary(id,usages){
 let input=0,output=0,cost=0;
 const name=key(id),rates=catalog.get(name);
 const count=n=>Number.isSafeInteger(n)&&n>=0?n:NaN;
 for(const u of usages){
  const read=count(u.cache_read_input_tokens??0),write=count(u.cache_creation_input_tokens??0);
  const base=count(u.input_tokens),total=base+read+write,out=count(u.output_tokens);
  input+=total;output+=out;
  const [,a,b]=name==='haiku-5-5'&&total>100000?[0,.5,2.5]:rates||[];
  const hour=count(u.cache_creation?.ephemeral_1h_input_tokens??0);
  cost+=hour>write?NaN:((base+.1*read+1.25*(write-hour)+2*hour)*a+out*b)/1e6;
 }
 const known=n=>usages.length&&Number.isFinite(n)?n:null;
 return {input:known(input),output:known(output),costUsd:known(cost),requests:usages.length};
}
module.exports={outputLimit,usageSummary};

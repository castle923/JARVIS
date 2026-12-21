'use strict';
const {hint}=require('./win-tools.cjs');
const small='qwen3:4b-instruct',general='gemma4:12b',reasoning='qwen3:14b';
const installed=new Set([small,general,reasoning]);
const deep=/심층|다단계|근거.{0,12}검토|증명|반례|디버깅|오류 원인|코드(?:를| 작성| 검토| 수정)|알고리즘|아키텍처|기술 설계|\b(?:proof|debug|implement|refactor|diagnose|algorithm)\b/i;
const quick=/^\s*[\d().+×÷*%/\-]+\s*(?:=|은\?|는\?|\?)\s*$|숫자만|정답만|한\s*문장|한\s*줄|번역(?:만|해)|짧게\s*요약|간단히|\b(?:translate|one sentence|just the number)\b/i;
const structured=/(?:JSON\s*(?:객체|만|형식|object)|\bJSON only\b)/i;
function intent(text,purpose){
 if(['tool','vision','plan'].includes(purpose))return purpose;
 if(purpose==='development'||deep.test(text))return 'reasoning';
 if(text.length<=160&&!/[\r\n]/.test(text)&&quick.test(text))return 'quick';
 return 'general';
}
function selectLocalModel({text='',model='auto',available=[],warmModel,purpose='chat',usage={},ownedLocal=false}={}){
 const names=new Set(Array.isArray(available)?available.map(item=>typeof item==='string'?item:item?.name??item?.id).filter(id=>installed.has(id)):[]);
 const raw=typeof text==='string'?text:'';
 const kind=intent(raw,purpose);
 const result=(id,reason)=>({model:id,route:id&&id!==small&&ownedLocal&&purpose==='chat'&&!hint.test(raw)?'direct':'server',reason});
 if(model&&model!=='auto')return names.has(model)?result(model,'explicit'):result(null,'unavailable');
 if(kind==='vision')return names.has(general)?result(general,'vision'):result(null,'unavailable');
 const order=kind==='reasoning'?[reasoning,general,small]:kind==='quick'?[small,general,reasoning]:[general,reasoning,small];
 const pressure=Number.isFinite(usage?.vram)&&usage.vram>=90||Number.isFinite(usage?.ram)&&usage.ram>=93;
 if(pressure&&kind!=='reasoning'&&kind!=='tool'&&kind!=='plan'&&names.has(warmModel))return result(warmModel,'resident-under-load');
 const selected=order.find(name=>names.has(name));
 return selected?result(selected,selected===order[0]?kind:`${kind}-available`):result(null,'unavailable');
}
function directOptions(model,messages,limit){
 const last=messages.at(-1).content;
 const bytes=Buffer.byteLength(JSON.stringify(messages));
 const num_ctx=bytes<12000?16384:32768;
 const arithmetic=model===general&&(last.match(/\d+/g)||[]).length>=3&&/계산|남은|합계|차이|처음|모두|평균|total|remaining/i.test(last);
 const needsThinking=arithmetic||/분석|증명|추론|코드|설계|복잡|개발|수학|심층|reason|proof|code|analy[sz]|derive/i.test(last)||last.length>200;
 const format=model===general&&structured.test(last)&&!/(?:예시|설명|변환 방법|example|explain)/i.test(last)?'json':undefined;
 return {...(arithmetic?{think:true}:!needsThinking?{think:false}:{}),...(format?{format}:{}),
  options:{num_ctx,num_predict:Math.min(limit,num_ctx),...(!needsThinking?{temperature:0.2,repeat_penalty:1.08}:{})}};
}
module.exports={selectLocalModel,directOptions};

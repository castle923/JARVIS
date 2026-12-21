'use strict';
const {spawn}=require('node:child_process');
const ledger=require('./resource-ledger.cjs');
const {stat}=require('node:fs/promises');
const path=require('node:path');
const api=require('./api.cjs');
const {windowsVoices,windowsWav}=require('./voice.cjs');

const wsl=path.join(process.env.SystemRoot||'C:\\Windows','System32','wsl.exe');
const root='/home/user/openjarvis-local';
const python=root+'/src/.venv/bin/python';
const files='\\\\wsl.localhost\\Ubuntu-24.04'+root.replaceAll('/','\\');
const pack=path.join(files,'models','supertonic-3');
const styles=['M1','M2','M3','M4','M5','F1','F2','F3','F4','F5'];
const parts=['duration_predictor.onnx','text_encoder.onnx','vector_estimator.onnx','vocoder.onnx','tts.json','unicode_indexer.json'];
const kokoro=path.join(files,'cache/huggingface/hub/models--hexgrad--Kokoro-82M/snapshots/f3ff3571791e39611d31c381e3a41a3af07b4987/voices');
const exists=file=>stat(file).then(s=>s.isFile()&&s.size>0,()=>false);

async function voices(signal){
  const [windows,core,available,english]=await Promise.all([
    windowsVoices(signal).catch(()=>[]),
    Promise.all(parts.map(name=>exists(path.join(pack,'onnx',name)))),
    Promise.all(styles.map(id=>exists(path.join(pack,'voice_styles',id+'.json')))),
    Promise.all(['af_heart','bm_george'].map(id=>exists(path.join(kokoro,id+'.pt')))),
  ]);
  signal.throwIfAborted();
  const list=[...windows];
  if(english[0])list.push({id:'af_heart',lang:'en',label:'Heart · 미국 영어'});
  if(english[1])list.push({id:'bm_george',lang:'en',label:'George · 영국 영어'});
  if(core.every(Boolean))styles.forEach((style,i)=>{
    if(available[i])for(const lang of ['ko','en'])list.push({
      id:'s3:'+style,lang,label:'Supertonic · '+(style[0]==='M'?'남성 ':'여성 ')+style[1],
    });
  });
  return list;
}

function supertonic(request,signal,log){
  return new Promise((resolve,reject)=>{
    const child=spawn(wsl,['-d','Ubuntu-24.04','--cd',__dirname,'--exec',python,'-I','-B','./supertonic.py','--watch-stdin'],
      {windowsHide:true,cwd:__dirname,stdio:['pipe','pipe','pipe']});
    ledger.track(child,'speech-worker');
    const worker=child.pid;
    log('synthesis-start',{worker,path:wsl});
    let length=0,done=false,info='';
    const parts=[];
    const finish=(error,result)=>{
      if(done)return;
      done=true;
      clearTimeout(timer);
      signal.removeEventListener('abort',abort);
      child.stdin.end();
      if(error){
        child.stdout.destroy();
        reject(error);
      }else resolve(result);
    };
    const abort=()=>finish(Error('Speech synthesis cancelled'));
    const timer=setTimeout(abort,100000);
    signal.addEventListener('abort',abort,{once:true});
    child.stdin.on('error',()=>{});
    child.on('error',finish);
    child.stderr.setEncoding('utf8');
    child.stderr.on('data',chunk=>{
      if(info.length<2048)info+=chunk;
    });
    child.stdout.on('data',chunk=>{
      length+=chunk.length;
      if(length>32*1024*1024)return abort();
      parts.push(chunk);
    });
    child.once('close',code=>{
      const details={worker,code};
      for(const line of info.split('\n')){
        if(!line.startsWith('{'))continue;
        try{
          const item=JSON.parse(line);
          if(Number.isInteger(item.pid))Object.assign(details,{linuxPid:item.pid,linuxParent:item.ppid,linuxStart:item.started,interpreter:python});
        }catch{}
      }
      log('synthesis-exit',details);
      if(done)return;
      const wav=Buffer.concat(parts);
      if(code!==0||wav.length<=44||wav.toString('ascii',0,4)!=='RIFF'||wav.toString('ascii',8,12)!=='WAVE'){
        return finish(Error('Invalid Supertonic audio'));
      }
      finish(null,new Uint8Array(wav));
    });
    child.stdin.write(JSON.stringify(request)+'\n');
  });
}

async function speak(data,signal,log=()=>{}){
  signal.throwIfAborted();
  const {text,voice,speed}=data||{};
  if(typeof text!=='string'||!text.trim()||text.length>1200||typeof voice!=='string'
    ||![0.8,0.9,1,1.1,1.2].includes(speed))throw Error('Invalid speech request');
  const lang=/[가-힣ㄱ-ㅎㅏ-ㅣ\u1100-\u11ff]/.test(text)?'ko':'en';
  if(voice.startsWith('win:'))return windowsWav(text,signal,voice,lang,speed);
  if(lang==='en'&&['af_heart','bm_george'].includes(voice))return api.synthesize(text,signal,voice,speed);
  if(voice.startsWith('s3:')&&styles.includes(voice.slice(3))){
    return supertonic({voice:voice.slice(3),lang,text,speed},signal,log);
  }
  throw Error('Unknown or incompatible voice');
}
module.exports={speak,voices};

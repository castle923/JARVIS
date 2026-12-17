import {profile,matches} from './speaker.js';

// The local Korean recognizer also transcribes the synthetic call as 차비스.
export const isCall = text => /^(?:[자차]비스(?:야)?|jarvis)[.!?,。]*$/i.test(text.trim().replace(/\s/g,''));

// A listening session is explicitly armed once. A match only opens dictation.
export function createWake({bridge,notify,ready,activate}){
  const button=document.getElementById('wakeStop'),enroll=document.getElementById('enroll');
  let session,voice=null;
  function stop(){
    const old=session;
    session=null;button.hidden=true;
    if(!old)return;
    clearInterval(old.timer);
    if(old.waiting)bridge.action('cancel');
    if(old.recorder?.state==='recording')old.recorder.stop();
    old.stream?.getTracks().forEach(track=>track.stop());
    old.buffered?.getTracks().forEach(track=>track.stop());
    if(old.audio)void old.audio.close().catch(()=>{});
  }
  async function start(register){
    if(!ready())return;
    stop();
    const run=session={};
    button.hidden=false;button.textContent='마이크 준비 취소';
    const fail=message=>{if(run===session){stop();notify(message);}};
    try{
      const stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true},video:false});
      if(run!==session){stream.getTracks().forEach(t=>t.stop());return;}
      run.stream=stream;
      stream.getAudioTracks()[0].onended=()=>fail('마이크 연결이 해제됐습니다.');
      const audio=run.audio=new AudioContext();
      const analyser=audio.createAnalyser();
      // Keep the onset of the word that triggered the energy detector.
      const source=audio.createMediaStreamSource(stream);
      source.connect(analyser);
      const delay=audio.createDelay(1),buffered=audio.createMediaStreamDestination();
      delay.delayTime.value=.22;
      source.connect(delay).connect(buffered);
      run.buffered=buffered.stream;
      analyser.fftSize=1024;
      const samples=new Float32Array(analyser.fftSize);
      button.textContent=register?'화자 등록 취소':'호출 대기 중 · 끄기';
      notify(register?'지금 “자비스”라고 말하세요. 이 창을 닫으면 등록이 해제됩니다.':'“자비스”라고 부르면 한 번 받아씁니다.',true);
      let lastSound=0,started=0;
      const deadline=performance.now()+(register?15000:300000);
      run.timer=setInterval(()=>{
        if(run!==session||run.waiting)return;
        const now=performance.now();
        if(now>deadline)return fail('호출 대기 시간이 끝나 마이크를 껐습니다.');
        analyser.getFloatTimeDomainData(samples);
        let energy=0;for(const n of samples)energy+=n*n;
        const loud=energy/samples.length>.00018;
        if(loud)lastSound=now;
        if(run.recorder){
          if(now-lastSound>760||now-started>3900){
            run.waiting=true;run.recorder.stop();
          }
          return;
        }
        if(!loud)return;
        started=now;
        try{
          const recorder=run.recorder=new MediaRecorder(run.buffered,{mimeType:'audio/webm;codecs=opus'});
          recorder.onerror=()=>fail('호출 음성을 녹음하지 못했습니다.');
          recorder.ondataavailable=async({data})=>{
            if(session!==run)return;
            try{
              if(data.size<300)return;
              const raw=await data.arrayBuffer();
              if(session!==run)return;
              const text=await bridge.request('stt',new Uint8Array(raw));
              if(session!==run||!isCall(text))return;
              if(register||voice){
                const decoded=await audio.decodeAudioData(raw);
                if(session!==run)return;
                const sample=profile(decoded.getChannelData(0),decoded.sampleRate);
                if(register){
                  voice=sample;enroll.textContent='내 목소리 등록 해제';
                  run.waiting=false;stop();notify('이번 실행에 사용할 목소리를 등록했습니다.',true);return;
                }
                if(!matches(voice,sample)){notify('등록한 목소리와 다릅니다. 다시 불러 주세요.',true);return;}
              }
              run.waiting=false;stop();
              if(ready()){activate();notify('명령을 말한 뒤 마이크 버튼을 눌러 확인하세요.',true);}
            }catch{fail('호출 음성을 확인하지 못했습니다. 마이크와 로컬 음성 인식을 확인하세요.');}
            finally{run.waiting=false;run.recorder=null;}
          };
          recorder.start();
        }catch{fail('호출 대기를 시작하지 못했습니다.');}
      },35);
    }catch{fail('마이크를 사용할 수 없습니다. 호출 대기가 꺼졌습니다.');}
  }
  return {start,stop,get enrolled(){return !!voice;},forget(){stop();voice=null;enroll.textContent='내 목소리 등록';}};
}

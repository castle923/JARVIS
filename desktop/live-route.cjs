'use strict';
// Live is reserved for conversational questions; uncertain or actionable requests stay local.
function isLiveConversation(text){
 if(typeof text!=='string')return false;
 const value=text.trim();if(!value||value.length>2000||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value))return false;
 if(/(?:볼륨|음량|스피커|마이크|밝기|와이파이|블루투스|전원|소리|wi-?fi|bluetooth|volume|speaker|brightness|microphone)/i.test(value)&&/(?:켜|끄|꺼|줄여|줄일|낮|높|올려|내려|바꿔|조절|맞춰|음소거|연결|해제|차단|설정|%|으로|mute|turn|raise|lower|reduce|increase|decrease|disconnect|connect|enable|disable|set|toggle|switch)/i.test(value))return false;
 if(/\b(?:mute|unmute|restart|reboot|shutdown|turn\s+(?:on|off)|shut\s+down|log\s+out|enable|disable|toggle|deploy|commit|push)\b|종료해|정리해|개발해|구현해|실행해|제작해|꺼줄|켜줄|재시작|재부팅|삭제할|변경할|작업해|설치할|예약해|전송할|열어줄|그려줄/i.test(value))return false;
 const targets=/파일|폴더|문서|바탕화면|다운로드|프로그램|앱|브라우저|컴퓨터|모니터|화면|마우스|키보드|클립보드|코드|스크립트|명령|터미널|서버|저장소|깃허브|데이터베이스|이미지|사진|그림|영상|음악|일정|이메일|메일|메시지|file|folder|directory|document|desktop|download|program|app\b|browser|computer|screen|mouse|keyboard|clipboard|code|script|command|terminal|server|repository|github|database|image|picture|photo|video|music|calendar|email|message/i;
 // Only definitions of device or workspace concepts belong in conversation.
 if(/약속|예약|일정|스케줄|미팅|알람|회의|이벤트|할\s*일|시간표|기념일|할당량|잔액|내역|연락처|통화|수신함|할일|리마인더|마감|장바구니|배송|배달|계정|내\s*(?:일|기기|기록|데이터|정보)|\b(?:my|our|appointment|meeting|reminder|booking|schedule|agenda|alarm|reservation|deadline|todo|balance|account|orders?|inbox|messages?)\b/i.test(value))return false;
 if(targets.test(value)||/메모리|램\b|리소스|사용량|시스템|기기|장치|캘린더|알림|할 일|폴더|배터리|네트워크|창 목록|프로세스|와이파이|볼륨|날씨|시세|주가|https?:\/\/|[a-z]:\\|\b(?:pc|cpu|gpu|ram|vram|usage|status|network|system|battery|notification|device|weather|stock price|events|tasks|contacts|inbox)\b/i.test(value)){
  return /^(?:what (?:is|are) (?:an? )?[\w -]{1,36}|[\w가-힣]{1,20}(?:이란|란|의 뜻|이|가|은|는)\s*(?:뭐야|무엇인가요|무슨 뜻이야))\s*[?？]?$/i.test(value)&&!/\b(?:my|our|this|current|on|in|the|your)\b|지금|현재|나의|내가|내꺼|내컴|사용량|상태/i.test(value);
 }
 const action=/열어|닫아|실행|검색|찾아|찾아줘|만들|생성|그려|작성|수정|변경|지워|삭제|저장|복사|이동|보내|전송|업로드|다운로드|설치|설정|재생|중지|접속|조회해|확인해|요약해|분석해|open|close|run|execute|search|find|create|generate|draw|write|edit|change|delete|save|copy|move|send|upload|download|install|set|play|stop|browse|inspect|summari[sz]e|analy[sz]e/i;
 if(action.test(value)&&/(?:해주세요|주세요|줄래|할래|해줘|시켜|가능해|부탁|please|can you|could you|would you)/i.test(value))return false;
 if(/(?:내|현재|지금|이|my|current|this)\s*(?:파일|폴더|문서|화면|컴퓨터|프로그램|(?:file|folder|document|screen|computer|program)\b)/i.test(value))return false;
 if(/(?:실시간|최신|오늘 날씨|현재 날씨|인터넷에서|웹에서|online|on the web|latest news|current weather)/i.test(value))return false;
 if(/(?:해\s*줘|해주세요|해\s*주세요|부탁해|실행해|생성해|찾아|검색해|만들어|그려|작성해|수정해|변경해|저장해|보내|전송해|삭제해|열어|닫아|재생해|설치해)/i.test(value))return false;
 if(/^(?:please\s+)?(?:open|close|run|execute|search|find|create|generate|draw|write|edit|change|delete|save|copy|move|send|upload|download|install|set|play|stop|browse|inspect|summari[sz]e|analy[sz]e)\b/i.test(value))return false;
 if(/\b(?:can|could|would|will) you\s+(?:please\s+)?(?:open|close|run|execute|search|find|create|generate|draw|write|edit|change|delete|save|copy|move|send|upload|download|install|set|play|stop|browse|inspect|summari[sz]e|analy[sz]e)\b/i.test(value))return false;
 return /(?:어때|어떤|언제|어디|얼마|누구|몇\s|무슨|뭐|있나요|인가|일까|뜻이|안녕|고마워|감사|반가워|잘\s*지내|그래|그렇구나|알겠어|왜|어떻게|무엇|뭐야|뭔가요|인가요|일까요|맞아|설명|차이|뜻|의미|추천|생각|알려줘|말해줘|이야기해줘|계속|그럼|그리고|what|why|how|who|when|where|hello|hi\b|thanks|thank you|explain|meaning|difference|think|tell me|continue|and then)/i.test(value);
}
module.exports={isLiveConversation};

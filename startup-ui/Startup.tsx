import { renderToStaticMarkup } from 'react-dom/server';

export function StartupHeader() {
  return (<div className="btHead">
      <div className="btBrand min-w-0"><b>J.A.R.V.I.S. <i>//</i> <span id="btTitle">INITIAL STARTUP SEQUENCE</span></b><span id="bootSummary"></span></div>
      <div className="btKpi">SYSTEM POWER<strong id="btPower">NOMINAL</strong></div>
      <div className="btKpi">CORE SYNC<strong id="btSync">CALIBRATING</strong></div>
      <div className="btKpi" title="Electron isolation · sandbox · web security">SECURITY HANDSHAKE<strong id="btSecurity">PENDING</strong></div>
      <div className="btKpi">SYS TIME<strong id="btClock">00:00:00</strong></div>
      <button id="btExit" aria-label="Jarvis 종료">×</button>
    </div>);
}

export function SubsystemPanel() {
  return (<section className="btBox btLeft">
      <div className="btBar">SUBSYSTEM BOOT STATUS</div>
      <ol id="subsystems"></ol>
      <div className="btCluster">Boot Progress
        <div><div id="btCells"></div><button id="btDetails" type="button" aria-haspopup="dialog">상세 보기</button></div>
      </div>
      <div className="btMemory">Memory Buffer <strong id="btRam">—</strong><progress id="btMemory" max={100} value={0}></progress></div>
    </section>);
}

export function JarvisHolographicCore() {
  return (<section className="btCenter">
      <div className="relative min-h-0"><button id="sphere" disabled><canvas data-motion="on" id="bootCanvas" aria-label="J.A.R.V.I.S. cognitive core"></canvas>
      <TacticalRings />
      <span className="coreLabel absolute pointer-events-none select-none uppercase text-center"><b>J.A.R.V.I.S.</b><span>COGNITIVE CORE</span><small id="corePhase">INITIALIZING</small></span></button></div>
      <div id="signal"><span id="bootCaption"></span><span id="status" role="status"></span></div>
      <div id="btProgress"><b><span id="phaseLabel">SYSTEM INITIALIZATION</span></b><progress id="btMeter" max={100} value={0} aria-label="시동 진행률"></progress><strong id="bootPercent">0%</strong><span id="btPhase"></span></div>
    </section>);
}

export function TelemetryPanel() {
  return (<section className="btBox btRight">
      <div className="btBar">DIAGNOSTIC TELEMETRY &amp; NETWORK MAPPING</div>
      <div className="btNet"><div id="btNetwork"></div>LOCAL RUNTIME</div>
      <div id="btGauges"></div>
      <div className="btMetrics">
        <div>System Memory<strong id="btMemPct">—</strong><progress id="btMemBar" max={100} value={0}></progress></div>
        <div>Subsystems<strong id="btChecks">0 / 6</strong><progress id="btChecked" max={6} value={0}></progress></div>
        <div>Local Models<strong id="btCount">조회 대기</strong></div>
      </div>
    </section>);
}

export function BootLogStream() {
  const devices=[
    ['vram','VRAM','M3 6h18v12H3z M6 10h3v4H6z M12 10h5m-5 4h5'],
    ['gpu','GPU','M2 5h20v13H2z M5 18v2h10v-2 M11 11.5a3 3 0 1 1-6 0 3 3 0 1 1 6 0 M15 9h4m-4 3h4m-4 3h4'],
    ['cpu','CPU','M5 5h14v14H5z M9 9h6v6H9z M8 2v3m4-3v3m4-3v3M8 19v3m4-3v3m4-3v3M2 8h3m-3 4h3m-3 4h3M19 8h3m-3 4h3m-3 4h3'],
    ['ram','Memory','M2 6h20v11H2z M6 10v3m4-3v3m4-3v3m4-3v3M5 17v2m4-2v2m6-2v2m4-2v2']
  ];
  return (<><section className="btBox btLog">
      <div className="btBar"><span id="systemLabel">SYSTEM LOG</span> <span id="streamLabel">(BOOT_LOG_01)</span><button id="logSwitch" aria-expanded="true" aria-label="로그 접기 또는 펼치기">×</button></div>
      <div id="bootLines" role="log" tabIndex={0}></div>
    </section>
    <section id="hardwareStatus" className="btBox" aria-label="컴퓨터 사용률">
      <div className="btBar">시스템 상태<span>사용률</span></div>
      {devices.map(([key,label,icon])=><div data-meter={key} key={key}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d={icon}/></svg>
        <span>{label}</span><output aria-live="off">—</output>
        <meter aria-label={label+' 사용률'} min={0} max={100} value={0} aria-valuetext="측정 중"/>
      </div>)}
    </section></>);
}


function TacticalRings() {
  return <svg aria-hidden="true" className="tactical absolute pointer-events-none" viewBox="-110 -110 220 220" strokeWidth=".38" strokeLinecap="butt">
    <g className="rotor">
      <circle r="99" strokeDasharray=".35 1.22" />
      <circle r="95" strokeWidth="1" strokeDasharray="14 5 2 2 3 48.61" />
      {Array.from({length:8},(_,i)=><path key={i} transform={'rotate('+45*i+')'} d="M-3 -105L0 -102L3 -105 M0 -101V-98" />)}
    </g>
    <g className="rotor reverse">
      <circle r="64" strokeWidth=".65" strokeDasharray="16 2 3 29.265" />
      {Array.from({length:12},(_,i)=><path key={i} transform={'rotate('+30*i+')'} d="M-1.5 -74L0 -72L1.5 -74Z" fill="currentColor" />)}
    </g>
  </svg>;
}

export const fragments = {StartupHeader, SubsystemPanel, JarvisHolographicCore, TelemetryPanel, BootLogStream};
export function render(shell: string) {
  for (const [name, Component] of Object.entries(fragments))
    shell=shell.replace('<!-- '+name+' -->',()=>renderToStaticMarkup(<Component/>));
  return shell;
}

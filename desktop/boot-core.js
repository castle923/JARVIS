import {drawHologram} from './hologram.js';
const illumination = new WeakMap();

export function markCoreAbsorption(canvas) {
  const status = illumination.get(canvas);
  if (status) status.absorbed = canvas.ownerDocument.defaultView.performance.now();
}

function thoughtCharge(canvas, still) {
  const thinking = canvas.ownerDocument.body.dataset.state === 'thinking';
  const now = canvas.ownerDocument.defaultView.performance.now();
  let status = illumination.get(canvas);
  if (!status) {
    status = { thinking, changed: now, absorbed: -Infinity, peak: 0, light: 0 };
    illumination.set(canvas, status);
  } else if (status.thinking !== thinking) {
    status.thinking = thinking;
    status.changed = now;
    status.peak = status.light;
  }
  if (still) return thinking ? .88 : 0;
  const fade = Math.min(1, (now - status.changed) / (thinking ? 220 : 610));
  status.light = thinking ? .38 + fade * .51 : status.peak * (1 - fade) ** 2;
  return Math.min(1, status.light +
    .56 * Math.max(0, 1 - (now - status.absorbed) / 480) ** 2);
}

function corona(ctx, radius, time, charge) {
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.globalAlpha *= charge;
  const shimmer = .94 + .06 * Math.sin(time * 4.2);
  const reach = radius * 1.45;
  const light = ctx.createRadialGradient(0, 0, 0, 0, 0, reach);
  light.addColorStop(0, '#eeffffe0');
  light.addColorStop(.18, '#92f7ffe8');
  light.addColorStop(.42, '#39cff8a7');
  light.addColorStop(.61, '#319dff43');
  light.addColorStop(.81, '#3ebeff22');
  light.addColorStop(1, '#0b95ff00');
  ctx.fillStyle = light;
  ctx.fillRect(-reach, -reach, reach * 2, reach * 2);
  ctx.lineWidth = Math.max(.7, radius * .016);
  for (let i = 0; i < 3; i++) {
    ctx.beginPath();
    for (let angle = 0; angle <= TAU + .001; angle += TAU / 72) {
      const r = radius * (shimmer * (.61 + i * .16) + .052 * Math.sin(angle * 4 + time * 3 + i * 2) +
        .023 * Math.sin(angle * 11 - time * 4));
      const x = Math.cos(angle) * r, y = Math.sin(angle) * r;
      if (angle) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
    }
    ctx.strokeStyle = ['#a9faff90', '#66e8ff70', '#5ac5ff43'][i];
    ctx.stroke();
  }
  ctx.restore();
}
const TAU = 2 * Math.PI;
const innerRing = .625, miniRing = .865;
const rings = [
  [1.00, '#5edfff71', .75], [.977, '#266c93a6', .70], [.952, '#75ddf36b', .65],
  [.906, '#40a8cd78', .70], [miniRing, '#5edfff8c', .75], [.835, '#50a7c84e', .70],
  [.789, '#75def87a', .80], [.750, '#2d72959c', .70], [.654, '#31bada62', .70],
  [innerRing, '#95f6ffbb', 1.05],
];

function line(ctx, x, y, endX, endY) {
  ctx.moveTo(x, y);
  ctx.lineTo(endX, endY);
}

function orbit(ctx, radius, start = 0, end = TAU) {
  ctx.beginPath();
  ctx.arc(0, 0, radius, start, end);
  ctx.stroke();
}

function wave(ctx, width, radius, time, reaction) {
  ctx.lineWidth = .8;
  for (let shade = 0; shade < 3; shade++) {
    ctx.beginPath();
    ctx.strokeStyle = ['#2eaeef4d', '#4ecafa87', '#a1f0ffb3'][shade];
    ctx.shadowColor = '#18baff';
    ctx.shadowBlur = shade ? 4 : 0;
    for (const side of [-1, 1]) {
      for (let i = 0; i < 44; i++) {
        const phase = i / 43;
        const x = side * (radius * 1.008 + phase * (width * .481 - radius * 1.008));
        const drift = Math.sin(phase * 15 + time * 2.3) * Math.cos(phase * 27 - time * 1.85);
        const peak = Math.sin(i * 1.671 + time * 3.8);
        const echo = Math.sin(i * .49 - time * 2.5) * .7;
        const level = Math.abs(peak + echo + drift * .5) * (.64 + .36 * Math.cos(phase * Math.PI));
        if (Math.min(2, Math.floor(level * 2.0)) !== shade) continue;
        const h = radius * (.012 + level * (.060 + .04 * Math.sin(phase * Math.PI)) * (1 + reaction * .85));
        line(ctx, x, -h, x, h);
      }
    }
    ctx.stroke();
  }
  ctx.shadowBlur = 0;
}

function ticks(ctx, radius, time) {
  for (const [count, distance, twist] of [[120, .930, time * TAU / 45], [72, .710, -time * TAU / 33]]) {
    for (const long of [false, true]) {
      ctx.beginPath();
      ctx.lineWidth = long ? 1 : .65;
      ctx.strokeStyle = long ? '#9deeffbd' : '#71c3db60';
      for (let i = 0; i < count; i++) {
        if ((i % 6 === 0) !== long) continue;
        const angle = i * TAU / count + twist;
        const x = Math.cos(angle), y = Math.sin(angle);
        const a = radius * distance, b = a - radius * (long ? .032 : .013);
        line(ctx, x * a, y * a, x * b, y * b);
      }
      ctx.stroke();
    }
  }
}

function segments(ctx, radius, time, progress) {
  const arcSets = [[.882, 4.0, TAU/38, 4, '#63ddffbc'], [.775, -.8, -TAU/29, 3, '#a0f3ffd1'],
    [.669, .28, TAU/21, 5, '#49d9ffa5']];
  for (const [distance, offset, speed, count, ink] of arcSets) {
    for (let i = 0; i < count; i++) {
      const angle = offset + time * speed + i * TAU / count;
      const span = (i % 2 ? .34 : .52) * (1 + progress * .2);
      ctx.strokeStyle = '#15384d';
      ctx.lineWidth = Math.max(3, radius * .039);
      orbit(ctx, radius * distance, angle - .035, angle + span + .035);
      ctx.strokeStyle = '#8ee8ff67';
      ctx.lineWidth = .75;
      orbit(ctx, radius * (distance + .021), angle - .035, angle + span + .035);
      ctx.strokeStyle = ink;
      ctx.shadowColor = '#36c9ff';
      ctx.shadowBlur = i % 2 ? 5 : 10;
      ctx.lineWidth = Math.max(1.4, radius * (i % 2 ? .016 : .027));
      orbit(ctx, radius * distance, angle, angle + span);
    }
  }
  ctx.shadowBlur = 0;
}

function reticle(ctx, x, y, size) {
  ctx.beginPath();
  ctx.arc(x, y, size * .58, 0, TAU);
  line(ctx, x - size, y, x - size * .28, y);
  line(ctx, x + size * .28, y, x + size, y);
  line(ctx, x, y - size, x, y - size * .28);
  line(ctx, x, y + size * .28, x, y + size);
  ctx.stroke();
}

function energize(ctx,r,t,bound) {
  const charge=Math.min(1,t/1.72);
  const after=Math.max(0,t-1.72);
  ctx.save();
  ctx.globalCompositeOperation='lighter';
  ctx.lineCap='round';
  ctx.shadowColor='#00dbff';
  ctx.shadowBlur=9;
  for(let j=0;j<3;j++){
    const sweep=Math.max(0,Math.min(1,(t-j*.25)/.83));
    if(!sweep||sweep===1)continue;
    const a=(j%2?1:-1)*sweep*TAU-Math.PI/2;
    ctx.strokeStyle='#8cfbff';
    ctx.lineWidth=2.4;
    orbit(ctx,r*(.985-j*.175),a-.20,a+.20);
  }
  for(let i=0;i<8;i++){
    ctx.rotate(TAU/8);
    const f=Math.max(0,Math.min(1,(t-.47-i%3*.095)/1.03));
    if(!f||f===1)continue;
    ctx.beginPath();
    for(let k=0;k<=32;k++){
      const d=k/32;
      const noise=Math.sin(i*817+k*21.42+Math.floor(t*19)*17)*.019*Math.sin(Math.PI*d);
      ctx.lineTo(r*(.96-.93*f*d),r*noise);
    }
    ctx.strokeStyle='rgba(100,228,255,'+Math.sin(f*Math.PI)*.88+')';ctx.lineWidth=1.2;ctx.stroke();
    ctx.fillStyle='#eaffff';ctx.beginPath();ctx.arc(r*(.96-.93*f),0,2.1,0,TAU);ctx.fill();
  }
  // Keep the ignition bloom inside the matrix, separate from the radial HUD conductors.
  ctx.beginPath();ctx.arc(0,0,bound,0,TAU);ctx.clip();
  const intensity=Math.exp(-(((t-1.72)/.24)**2));
  ctx.globalAlpha=Math.min(1,charge*.48+intensity)*Math.max(0,1-after);
  const radius=r*(.045+.24*charge**4+intensity*.48);
  const g=ctx.createRadialGradient(0,0,0,0,0,radius);
  g.addColorStop(0,'white');g.addColorStop(.21,'#5defff');g.addColorStop(1,'#008aff00');
  ctx.fillStyle=g;ctx.fillRect(-radius,-radius,radius*2,radius*2);
  if(after>0){
    ctx.globalAlpha=Math.max(0,1-after*1.4);
    ctx.strokeStyle='#b4ffff';ctx.lineWidth=1.4;orbit(ctx,r*(.18+after*1.13));
  }
  ctx.restore();
}

export function paintCore(canvas, time, percent, label, ignition=3) {
  const { width, height } = canvas.getBoundingClientRect();
  if (width < 2 || height < 2) return;
  const dpr = Math.min(canvas.ownerDocument.defaultView.devicePixelRatio || 1, 2);
  const w = Math.round(width * dpr), h = Math.round(height * dpr);
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const mini = canvas.dataset.mini === 'true';
  const live = canvas.closest('#bootHud')?.classList.contains('live') ?? label === 'ACTIVE';
  const reaction = Math.max(0, Math.min(1, Number(canvas.dataset.level) || 0));
  const still = canvas.dataset.motion === 'off';
  if (still) { time = 0; ignition = 3; }
  const body = canvas.ownerDocument?.body;
  const working = body?.dataset.state === 'thinking' && body.dataset.waiting !== 'true';
  const beating = live && !still && (working || body?.dataset.playback === 'true');
  const cycle = ((time % 1.02) + 1.02) % 1.02 / 1.02;
  const bump = center => Math.exp(-(((cycle - center) / .065) ** 2));
  const beat = beating ? Math.min(1, bump(.12) + .75 * bump(.32)) : 0;
  const sphere = canvas.parentElement;
  if (sphere?.id === 'sphere' && (beating || sphere.style.getPropertyValue('--heartbeat') !== '0'))
    sphere.style.setProperty('--heartbeat', String(beat));
  const charge = live ? thoughtCharge(canvas, still) : 0;
  const radius = mini ? Math.min(width, height) * .448 : Math.min(width * .325, height * .455);
  const progress = Math.min(100, Math.max(0, Math.round(percent))) / 100;
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.translate(width / 2, height * (mini ? .5 : .53));
  const ramp=(a,b)=>Math.max(0,Math.min(1,(ignition-a)/(b-a)));
  ctx.globalAlpha=.08+.92*ramp(.05,1.75);
  ctx.lineCap = 'butt';

  const aura = ctx.createRadialGradient(0, 0, 0, 0, 0, radius * 1.14);
  aura.addColorStop(0, '#18365c2e');
  aura.addColorStop(.59, '#07152605');
  aura.addColorStop(.90, '#2e86bb29');
  aura.addColorStop(1, '#2e86bb00');
  ctx.fillStyle = aura;
  ctx.fillRect(-radius * 1.14, -radius * 1.14, radius * 2.28, radius * 2.28);
  if (!mini && ignition > 1.25) wave(ctx, width, radius, time, reaction + charge * .65 + (live ? 0 : .5 * (1-progress)));
  ctx.save();
  ctx.scale(1 + .03 * beat, 1 + .03 * beat);
  for (const [distance, ink, weight] of rings) {
    if (mini && distance < miniRing) continue;
    ctx.globalAlpha=.12+.88*ramp(1-distance,1.58-distance);
    ctx.strokeStyle = ink;
    ctx.lineWidth = weight;
    orbit(ctx, radius * distance);
  }
  ctx.globalAlpha=.1+.9*ramp(.25,1.6);
  if (!mini) {
    ctx.setLineDash([2, 4]);
    ctx.lineWidth = .75;
    ctx.strokeStyle = '#88dff497';
    orbit(ctx, radius * .813, time * TAU / 37, time * TAU / 37 + TAU);
    orbit(ctx, radius * .698, -time * TAU / 24, -time * TAU / 24 + TAU);
    ctx.setLineDash([]);
    ticks(ctx, radius, time);
    segments(ctx, radius, time, progress);
    ctx.save();
    ctx.strokeStyle='#73dfff80';
    ctx.lineWidth=.8;
    ctx.beginPath();
    for(let i=0;i<240;i++){
      ctx.rotate(TAU/240);ctx.moveTo(radius*.67,0);ctx.lineTo(radius*(i%5?.716:.741),0);
    }
    ctx.stroke();
    ctx.restore();

    ctx.strokeStyle = '#79daf1b3';
    ctx.lineWidth = .75;
    reticle(ctx, -radius * 1.13, -radius * .80, radius * .049);
    reticle(ctx, radius * 1.14, radius * .80, radius * .049);
  }
  ctx.restore();
  if (!mini && !live) {
    ctx.strokeStyle='#79daf1b3';ctx.lineWidth=.75;
    const pointX = radius * .61, pointY = -radius * .76;
    const jointX = radius * .83, jointY = -radius * .99;
    const endX = width * .467;
    ctx.beginPath();
    ctx.moveTo(pointX, pointY);
    ctx.lineTo(jointX, jointY);
    ctx.lineTo(endX, jointY);
    ctx.stroke();
    ctx.fillStyle = '#b8f4ff';
    ctx.fillRect(pointX - 1.4, pointY - 1.4, 2.8, 2.8);
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'right';
    ctx.font = `600 ${Math.max(7, radius * .058)}px monospace`;
    ctx.fillText(`CORE CALIBRATION: ${Math.round(progress * 100)}%`, endX, jointY - radius * .051);
  }

  ctx.globalAlpha=.04+.96*ramp(1.22,1.82);
  const coreRadius = radius * (mini ? miniRing : innerRing);
  if (charge > .002) corona(ctx, coreRadius, time, charge);
  drawHologram(ctx, coreRadius, time, progress, Math.min(1, reaction + charge * .7), mini);
  ctx.globalAlpha=1;
  if(ignition<2.75)energize(ctx,radius,ignition,radius*(mini?miniRing:innerRing)*.88);
  ctx.restore();
}



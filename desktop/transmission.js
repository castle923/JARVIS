import { markCoreAbsorption } from './boot-core.js';

let finishActive;

export function cancelTransmission() {
  finishActive?.();
}

export function transmit(text) {
  cancelTransmission();
  if (typeof text !== 'string' || !text.trim() || document.hidden) return;
  const hud = document.querySelector('#bootHud.live');
  const input = hud?.querySelector('#text');
  const core = hud?.querySelector('#bootCanvas');
  if (!input || !core || core.dataset.mini === 'true' || core.dataset.motion === 'off') return;
  const source = input.getBoundingClientRect();
  if (!source.width || !source.height) return;
  const characters = Array.from(text.trim().replace(/\s+/g, ' '));
  const excerpt = characters.slice(0, 26).join('') + (characters.length > 26 ? '…' : '');
  const overlay = document.createElement('canvas');
  overlay.className = 'transmission';
  overlay.setAttribute('aria-hidden', 'true');
  const ctx = overlay.getContext('2d');
  if (!ctx) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  overlay.width = Math.round(window.innerWidth * dpr);
  overlay.height = Math.round(window.innerHeight * dpr);
  hud.append(overlay);
  ctx.scale(dpr, dpr);

  const startX = source.left + source.width * .5;
  const startY = source.top + source.height * .5;
  const start = performance.now();
  const DURATION = 720;
  let frameId;

  function finish() {
    if (finishActive !== finish) return;
    finishActive = undefined;
    cancelAnimationFrame(frameId);
    document.removeEventListener('visibilitychange', finish);
    window.removeEventListener('pagehide', finish);
    window.removeEventListener('resize', finish);
    overlay.remove();
  }

  function frame(now) {
    if (!hud.classList.contains('live') || ['closing','error'].includes(document.body.dataset.state) ||
        core.dataset.motion === 'off' || core.dataset.mini === 'true' || document.hidden) {
      finish();
      return;
    }
    const target = core.getBoundingClientRect();
    if (!target.width || !target.height) { finish(); return; }
    const endX = target.left + target.width * .5;
    const endY = target.top + target.height * .53;
    const time = Math.max(0, (now - start) / DURATION);
    if (time >= 1) {
      markCoreAbsorption(core);
      finish();
      return;
    }
    const dx = endX - startX, dy = endY - startY;
    const bend = Math.min(86, Math.hypot(dx, dy) * .18);
    const curve = (travel) => Math.sin(Math.PI * travel) * bend;
    const travel = 1 - (1 - time) ** 2;
    ctx.clearRect(0, 0, overlay.width / dpr, overlay.height / dpr);
    ctx.globalCompositeOperation = 'lighter';
    for (let group = 0; group < 3; group++) {
      ctx.beginPath();
      ctx.strokeStyle = ['#55bfff', '#88f6ff', '#e6ffff'][group];
      ctx.lineWidth = .65 + group * .38;
      ctx.globalAlpha = Math.sin(Math.PI * time) * (.37 + group * .15);
      for (let i = group; i < 54; i += 3) {
        const at = Math.min(1, Math.max(0, travel - i / 54 * .59));
        const drift = Math.sin(i * 2.4 + time * 10) * (1 - at) * 26;
        const tail = Math.max(0, at - .015 - (i % 7) * .005);
        ctx.moveTo(startX + dx * tail, startY + dy * tail - curve(tail) + drift);
        ctx.lineTo(startX + dx * at, startY + dy * at - curve(at) + drift * .87);
      }
      ctx.stroke();
    }
    ctx.save();
    ctx.translate(startX + dx * travel, startY + dy * travel - curve(travel));
    const shrink = 1 - travel * .74;
    ctx.scale(shrink, shrink);
    ctx.font = '600 15px "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#e8fcff';
    ctx.shadowColor = '#2abeff';
    ctx.shadowBlur = 11;
    ctx.globalAlpha = (1 - time ** 3) * .9;
    ctx.fillText(excerpt, 0, 0, Math.max(100, Math.min(360, source.width)));
    ctx.restore();
    frameId = requestAnimationFrame(frame);
  }

  finishActive = finish;
  document.addEventListener('visibilitychange', finish);
  window.addEventListener('pagehide', finish);
  window.addEventListener('resize', finish);
  frameId = requestAnimationFrame(frame);
}

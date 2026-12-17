import tokens from './core-tokens.js';

const TAU = 2 * Math.PI;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const palette = tokens.corePalette;
if(!palette.containment.clipOverflow || palette.containment.blendMode!=='lighter' ||
  palette.distribution.blueWhite!==.8 || palette.distribution.emeraldGreen!==.1 || palette.distribution.warmGold!==.1)throw Error('Invalid core palette');
const particleCount=800;
const vertices = Array.from({ length: particleCount }, (_, index) => {
  const y = 1 - (index + .5) * 2 / particleCount;
  const angle = index * GOLDEN_ANGLE;
  const radial = Math.sqrt(1 - y * y) * (.77 + ((index * 47) % 79) / 350);
  return [Math.cos(angle) * radial, y * .94, Math.sin(angle) * radial];
});

function group(index) {
  const slot=(index*7+3)%10;
  const {blueWhite,emeraldGreen}=palette.distribution;
  return slot<blueWhite*10?0:slot<(blueWhite+emeraldGreen)*10?1:2;
}

const filaments = Array.from({ length: 30 }, (_, index) => {
  const start = index * TAU / 30;
  return Array.from({ length: 30 }, (_, step) => {
    const place = step / 29;
    const y = .87 * Math.cos(place * Math.PI + index * .27);
    const angle = start + place * 9.2 + Math.sin(place * 13 + index) * .24;
    const width = Math.sqrt(1 - y * y) * (.86 + .10 * Math.sin(place * 16 + start));
    const tilt=index*GOLDEN_ANGLE, x=Math.cos(angle)*width;
    return [x*Math.cos(tilt)-y*Math.sin(tilt),x*Math.sin(tilt)+y*Math.cos(tilt),Math.sin(angle)*width];
  });
});

const arcs = Array.from({ length: 20 }, (_, index) => {
  const tilt = (index * .84) % Math.PI;
  const radius = .93 + .045 * Math.cos(index * 2.4);
  const slope = .28 + (index % 5) * .26;
  const phase = index * GOLDEN_ANGLE;
  return Array.from({ length: 40 }, (_, step) => {
    const angle = phase + (step / 39) * (index % 3 === 0 ? 5.92 : 3.47);
    const x = Math.cos(angle) * radius;
    const y = Math.sin(angle) * radius * Math.cos(slope);
    return [x * Math.cos(tilt) - y * Math.sin(tilt), x * Math.sin(tilt) + y * Math.cos(tilt),
      Math.sin(angle) * radius * Math.sin(slope)];
  });
});

const colors = [palette.colors.blueWhite, palette.colors.emeraldGreen, palette.colors.warmGold];
const trail = new Float32Array(40 * 3);

export function drawHologram(ctx, innerRadius, time, progress, reaction, mini) {
  if (!(innerRadius > 0)) return;
  ctx.save();
  const ignition = ctx.globalAlpha;
  const radius = innerRadius * palette.containment.innerRingRadiusRatio;
  ctx.beginPath();
  ctx.arc(0, 0, radius, 0, TAU);
  ctx.clip();
  ctx.globalCompositeOperation = palette.containment.blendMode;
  ctx.scale(radius, radius);

  const yaw = time * .32, pitch = -.34 + .20 * Math.sin(time * .48);
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  const breathe = .967 + progress * .012 + reaction * .009;
  const project = ([x, y, z], coordinates, offset) => {
    const horizontal = x * cy - z * sy;
    const back = z * cy + x * sy;
    const depth = y * sp + back * cp;
    const perspective = breathe / (1 - depth * .17);
    coordinates[offset] = horizontal * perspective;
    coordinates[offset + 1] = (y * cp - back * sp) * perspective;
    coordinates[offset + 2] = depth;
  };
  const glow = ctx.createRadialGradient(-.15, -.18, 0, 0, 0, .97);
  glow.addColorStop(0, 'rgba(0, 229, 255, 0.35)');
  glow.addColorStop(.46, '#128ddd31');
  glow.addColorStop(.80, '#0394c722');
  glow.addColorStop(.944,'#00e5ff47');
  glow.addColorStop(1, '#00aaff00');
  ctx.globalAlpha = ignition * (.85 + reaction * .15);
  ctx.fillStyle = glow;
  ctx.fillRect(-1, -1, 2, 2);

  function traces(paths, filament) {
    for (let index = 0; index < paths.length; index++) {
      const path = paths[index];
      const accent=group(index)!==0;
      const ink = colors[group(index)];
      ctx.strokeStyle = ink[(filament ? Math.max(0, ink.length - 2) : ink.length - 1)];
      for (let i = 0; i < path.length; i++) project(path[i], trail, i * 3);
      for (const front of [false, true]) {
        ctx.beginPath();
        ctx.globalAlpha = ignition * (front ? (accent ? .94 : .59) : .2) * (.79 + .21 * Math.sin(time * 2.1 + index));
        ctx.lineWidth = (filament ? .0076 : .0055) * (accent ? 1.48 : 1) * (front ? 1 : .78) * (mini ? 1.28 : 1);
        let continuous = false;
        for (let i = 3; i < path.length * 3; i += 3) {
          if ((trail[i + 2] + trail[i - 1] >= 0) !== front) {
            continuous = false;
            continue;
          }
          if (!continuous) ctx.moveTo(trail[i - 3], trail[i - 2]);
          ctx.lineTo(trail[i], trail[i + 1]);
          continuous = true;
        }
        ctx.stroke();
      }
    }
  }
  traces(arcs, false);
  traces(filaments, true);

  for (let i = 0; i < vertices.length; i++) {
    project(vertices[i], trail, 0);
    const [x, y, depth] = trail;
    const tint = group(i);
    const flicker = .81 + .19 * Math.sin(time * 3.2 + i * GOLDEN_ANGLE);
    const size = (.0047 + Math.max(0, depth) * .009 + (tint ? .005 : 0)) * (i%13===0?1.65:1) * (mini ? 1.12 : 1);
    ctx.globalAlpha = ignition * (.39 + (depth + 1) * .30) * flicker;
    ctx.fillStyle = colors[tint][Math.floor(i/10)%2];
    ctx.beginPath();
    ctx.arc(x+.009*Math.sin(time*.76+i), y+.01*Math.cos(time*.83+i), size, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

// A coarse, local acoustic similarity filter for the same spoken wake word.
// This is not speaker authentication. Noise, replay and similar voices can pass.
const RATE = 16000, N = 512, FRAME = 400, HOP = 160, BANDS = 26, COEFF = 13;

function powerSpectrum(frame) {
  const re = new Float64Array(N), im = new Float64Array(N);
  for (let i = 0; i < FRAME; i++) re[i] = frame[i] * (0.54 - 0.46 * Math.cos(2 * Math.PI * i / (FRAME - 1)));
  for (let i = 1, j = 0; i < N; i++) {
    let bit = N >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) [re[i], re[j]] = [re[j], re[i]];
  }
  for (let len = 2; len <= N; len <<= 1) {
    const angle = -2 * Math.PI / len;
    for (let j = 0; j < len / 2; j++) {
      const c = Math.cos(angle * j), s = Math.sin(angle * j);
      for (let i = j; i < N; i += len) {
        const k = i + len / 2, r = re[k] * c - im[k] * s, v = re[k] * s + im[k] * c;
        re[k] = re[i] - r; im[k] = im[i] - v; re[i] += r; im[i] += v;
      }
    }
  }
  return re.slice(0, N / 2 + 1).map((r, i) => r * r + im[i] * im[i]);
}
const mel = hz => 2595 * Math.log10(1 + hz / 700);
const hz = m => 700 * (10 ** (m / 2595) - 1);
const bins = Array.from({ length: BANDS + 2 }, (_, i) => Math.floor((N + 1) * hz(mel(80) + i * (mel(7600) - mel(80)) / (BANDS + 1)) / RATE));

export function profile(pcm, sampleRate) {
  if (!(pcm instanceof Float32Array) || !Number.isFinite(sampleRate) || sampleRate < 8000 || sampleRate > 96000 ||
      pcm.length / sampleRate < .3 || pcm.length / sampleRate > 5) throw new Error('Invalid voice sample');
  const count = Math.floor(pcm.length * RATE / sampleRate), signal = new Float64Array(count);
  let energy = 0;
  for (let i = 0; i < count; i++) {
    const p = i * sampleRate / RATE, j = Math.floor(p), f = p - j;
    const v = pcm[j] * (1 - f) + (pcm[Math.min(j + 1, pcm.length - 1)] || 0) * f;
    if (!Number.isFinite(v)) throw new Error('Invalid voice sample');
    signal[i] = v; energy += v * v;
  }
  if (Math.sqrt(energy / count) < .008) throw new Error('Voice sample too quiet');
  const frames = [];
  let peak = 0;
  for (let start = 0; start + FRAME <= count; start += HOP) {
    let e = 0;
    for (let i = 0; i < FRAME; i++) e += signal[start + i] ** 2;
    peak = Math.max(peak, e);
    frames.push({ start, e });
  }
  const vectors = [];
  for (const { start, e } of frames) {
    if (e < peak * .08) continue;
    const frame = Float64Array.from({ length: FRAME }, (_, i) => signal[start + i] - .97 * (signal[start + i - 1] || 0));
    const power = powerSpectrum(frame);
    const logs = Array.from({ length: BANDS }, (_, m) => {
      const [a, b, c] = bins.slice(m, m + 3);
      let sum = 0;
      for (let k = a; k < b; k++) sum += power[k] * (k - a) / (b - a);
      for (let k = b; k <= c; k++) sum += power[k] * (c - k) / (c - b);
      return Math.log(Math.max(1e-9, sum));
    });
    vectors.push(Array.from({ length: COEFF }, (_, k) =>
      logs.reduce((sum, v, i) => sum + v * Math.cos(Math.PI * (k + 1) * (i + .5) / BANDS), 0) / BANDS));
  }
  if (vectors.length < 15) throw new Error('Voice sample too short');
  const mean = Array.from({ length: COEFF }, (_, k) => vectors.reduce((s, v) => s + v[k], 0) / vectors.length);
  return mean.map(v => Math.round(v * 10000) / 10000);
}

export function matches(enrolled, candidate) {
  const valid = v => Array.isArray(v) && v.length === COEFF && v.every(Number.isFinite);
  if (!valid(enrolled) || !valid(candidate)) return false;
  const distance = Math.sqrt(enrolled.reduce((sum, v, i) => sum + (v - candidate[i]) ** 2, 0) / COEFF);
  return distance < .75;
}

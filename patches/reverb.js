// Reverb: a plain everyday room / plate / hall. 8-line FDN with a Hadamard feedback matrix, four input
// allpasses for diffusion, one-pole damping and a two-band decay in each line, and a light chorus on the
// line lengths. The simple counterpart to Ambient. Ports to DaisySP as DelayLine + one-pole filters.
//
// Knobs  Decay (Room 0.3–2.5 s, Plate 0.5–6 s, Hall 1–10 s) · Mix · Tone dark .. bright · Pre-delay 0–150 ms · Size · Mod 0 = static
// T1     Room / Plate / Hall
// T2     Low end in the tail: Cut / Tight / Full
// T3     Cut (bypass stops the tail) / Trails / Wet only
// FS1    bypass · FS2 Long: the tail runs 3x longer and a little louder, for leads
// LED1   engaged · LED2 Long

const TAU = 6.283185307179586;
const N = 8;
const coef = (fc) => 1 - Math.exp(-TAU * fc / sr);          // one-pole LPF coef
const pow2 = (n) => { let p = 1; while (p < n) p <<= 1; return p; };

// --- modes: line lengths (ms at Size noon), diffusion, decay range, brightness, wet trim
const MODES = [
  { ms: [11.3, 13.1, 15.7, 17.9, 20.3, 23.1, 25.9, 29.3], diff: 0.62, rt: [0.3, 2.5], bright: 0.8, trim: 1.05 },   // Room
  { ms: [19.7, 22.9, 26.3, 29.9, 33.1, 37.3, 41.9, 46.7], diff: 0.72, rt: [0.5, 6], bright: 1.25, trim: 1.33 },    // Plate
  { ms: [37.1, 43.3, 49.9, 56.3, 63.7, 71.3, 79.1, 88.7], diff: 0.66, rt: [1, 10], bright: 1.0, trim: 1.5 },     // Hall
];
const SIZE_MAX = 1.6;
const MOD_MAX = Math.ceil(sr * 0.0015);
const lines = [], lmask = new Int32Array(N);
for (let i = 0; i < N; i++) {
  const sz = pow2(Math.ceil(88.7 * SIZE_MAX * sr / 1000) + MOD_MAX + 4);
  lines.push(new Float32Array(sz)); lmask[i] = sz - 1;
}
const lenNow = new Float32Array(N), lenT = new Float32Array(N);
for (let i = 0; i < N; i++) lenT[i] = lenNow[i] = MODES[1].ms[i] * sr / 1000;
const lenC = coef(0.7);                                      // slow glide on Size / mode changes
const OUT = [1, -1, 1, -1, -1, 1, -1, 1];
const o = new Float32Array(N);
const dampLp = new Float32Array(N), xoLp = new Float32Array(N);
const dA = new Float32Array(N), dB = new Float32Array(N), lowX = new Float32Array(N);   // per-line damping, low-band trim
let w = 0;

// --- an allpass inside each line: more echo density per pass, so the tail stays smooth instead of ringing
const LAP_MS = [2.31, 3.07, 3.83, 4.49, 5.21, 5.87, 6.61, 7.43];
const lapBuf = [], lapLen = new Int32Array(N), lapIdx = new Int32Array(N);
for (let i = 0; i < N; i++) { lapLen[i] = Math.round(LAP_MS[i] * sr / 1000); lapBuf.push(new Float32Array(lapLen[i])); }
const LAP_G = 0.5;

// --- light chorus: one slow sine per line, spread rates
const mPh = new Float32Array(N);
const M_RATE = [0.31, 0.43, 0.57, 0.71, 0.37, 0.53, 0.67, 0.79];
for (let i = 0; i < N; i++) mPh[i] = i / N;
let modD = 0, modDT = 0, modInc = 0;

// --- pre-delay
const PD_SZ = pow2(Math.ceil(sr * 0.15) + 4), PD_M = PD_SZ - 1;
const pdBuf = new Float32Array(PD_SZ);
let pdTime = 0, pdTarget = 0;
const pdC = coef(3);

// --- input diffusion: four Schroeder allpasses (fixed lengths, so mode changes don't click)
const AP_MS = [1.73, 2.69, 4.13, 6.37];
const apBuf = [], apLen = new Int32Array(4), apIdx = new Int32Array(4);
for (let s = 0; s < 4; s++) { apLen[s] = Math.round(AP_MS[s] * sr / 1000); apBuf.push(new Float32Array(apLen[s])); }
let gDiff = 0.7, gDiffT = 0.7;

// --- filters and gains
let inLpC = 1, inLp = 0, xoC = coef(220), hpR = 1 - TAU * 60 / sr, hpX = 0, hpY = 0;
const dcR = 1 - TAU * 15 / sr;
let dcX = 0, dcY = 0;
let inG = 1, inT = 1, dryG = 1, dryT = 1, wetG = 0.3, wetT = 0.3;
const sC = coef(30);

// --- footswitches
let first = true, engaged = true, long = false, p1 = false, p2 = false;

return {
  labels: {
    name: 'Reverb',
    defaults: { k: [0.5, 0.35, 0.55, 0.15, 0.5, 0.3], t: [1, 1, 1] },   // medium plate, ~1.7 s
    knobs: ['Decay', 'Mix', 'Tone', 'Pre-delay', 'Size', 'Mod'],
    toggles: [['Room', 'Plate', 'Hall'], ['Cut', 'Tight', 'Full'], ['Cut', 'Trails', 'Wet only']],
    fs: ['Bypass', 'Long'],
  },

  block(k, t, fs, down) {
    if (first) { engaged = !!fs[0]; long = !!fs[1]; first = false; }   // start in the host's saved state
    const d1 = down ? down[0] : fs[0], d2 = down ? down[1] : fs[1];
    if (down) { if (d1 && !p1) engaged = !engaged; if (d2 && !p2) long = !long; }
    else { engaged = fs[0]; long = fs[1]; }
    p1 = d1; p2 = d2;

    const M = MODES[t[0]];
    // Decay: exponential across the mode's range; Long triples it (capped at 20 s).
    let rt = M.rt[0] * Math.pow(M.rt[1] / M.rt[0], k[0]);
    if (long) rt = Math.min(20, rt * 3);
    const size = 0.5 + k[4];                                  // 0.5 .. 1.5, noon = 1
    const lowMul = [0.3, 0.6, 1][t[1]];                       // lows decay at this fraction of the main time
    // Tone: how fast the highs die, as a fraction of Decay (0.04 .. 0.8). Each line gets its own one-pole
    // (DC gain from Decay, Nyquist gain from the high RT), so short and long lines lose highs at the same rate
    // per second and no line rings on in the top end.
    const hfRt = rt * Math.min(0.85, (0.04 + 0.76 * k[2] * k[2]) * M.bright);
    for (let i = 0; i < N; i++) {
      lenT[i] = M.ms[i] * size * sr / 1000;
      const L = lenT[i] + lapLen[i];
      const gdc = Math.pow(10, -3 * L / (rt * sr)), gny = Math.pow(10, -3 * L / (hfRt * sr));
      dA[i] = (gdc - gny) / (gdc + gny); dB[i] = gdc * (1 - dA[i]);
      lowX[i] = Math.min(0.9995, Math.pow(10, -3 * L / (rt * lowMul * sr))) / gdc - 1;
    }
    hpR = 1 - TAU * [160, 90, 45][t[1]] / sr;
    gDiffT = M.diff;

    inLpC = coef(Math.min(sr * 0.45, 2000 * Math.pow(8, k[2]) * M.bright));   // early sound: 2 .. 16 kHz

    // Mix: dry at unity to noon, then down to 0. Wet rises to noon (-4.4 dB under the dry), then to full.
    // The wet trim levels by decay length: longer tails pile up more energy, so they sit lower.
    const m = k[1];
    const trails = t[2];
    const wetMix = m <= 0.5 ? 1.2 * m : 0.6 + 0.8 * (m - 0.5);
    const lvl = M.trim * Math.pow(rt, -0.27) * (long ? 1.26 : 1);
    inT = engaged ? 1 : 0;
    dryT = engaged ? (trails === 2 ? 0 : m <= 0.5 ? 1 : 2 * (1 - m)) : 1;
    wetT = engaged || trails !== 0 ? wetMix * lvl : 0;

    pdTarget = k[3] * k[3] * sr * 0.15;                       // 0 .. 150 ms
    modDT = k[5] * k[5] * 0.0012 * sr;                        // 0 .. 1.2 ms excursion
    modInc = (0.4 + 0.8 * k[5]) / sr;
    return [engaged ? 1 : 0, long ? 1 : 0];
  },

  process(x) {
    inG += sC * (inT - inG);
    dryG += sC * (dryT - dryG);
    wetG += sC * (wetT - wetG);
    gDiff += sC * (gDiffT - gDiff);
    modD += sC * (modDT - modD);

    // tank input: low cut (T2), tone LP, pre-delay, diffusion
    const hp = x - hpX + hpR * hpY; hpX = x; hpY = hp;
    inLp += inLpC * (hp - inLp);
    pdBuf[w & PD_M] = inLp * inG;
    pdTime += pdC * (pdTarget - pdTime);
    const pr = w - pdTime, pi = Math.floor(pr), pf = pr - pi;
    let d = pdBuf[pi & PD_M] * (1 - pf) + pdBuf[(pi + 1) & PD_M] * pf;
    for (let s = 0; s < 4; s++) {
      const b = apBuf[s], j = apIdx[s], z = b[j];
      const u = d - gDiff * z;
      d = z + gDiff * u;
      b[j] = u;
      apIdx[s] = j + 1 >= apLen[s] ? 0 : j + 1;
    }

    // read lines (lightly chorused), damp, two-band decay
    let wet = 0;
    for (let i = 0; i < N; i++) {
      lenNow[i] += lenC * (lenT[i] - lenNow[i]);
      let ph = mPh[i] + modInc * M_RATE[i]; if (ph >= 1) ph -= 1; mPh[i] = ph;
      const q = 2 * ph - 1, sn = 4 * q * (1 - (q < 0 ? -q : q));   // parabolic sine, -1..1
      const rp = w - (lenNow[i] + modD * (1 + sn) + 1);
      const ri = Math.floor(rp), rf = rp - ri, buf = lines[i], mk = lmask[i];
      const y = buf[ri & mk] * (1 - rf) + buf[(ri + 1) & mk] * rf;
      wet += OUT[i] * y;
      const lb = lapBuf[i], lj = lapIdx[i], lz = lb[lj];
      const lu = y - LAP_G * lz;
      lb[lj] = lu; lapIdx[i] = lj + 1 >= lapLen[i] ? 0 : lj + 1;
      const ya = lz + LAP_G * lu;
      const f = dampLp[i] = dB[i] * ya + dA[i] * dampLp[i];
      const lo = xoLp[i] += xoC * (f - xoLp[i]);
      o[i] = f + lo * lowX[i];
    }
    // Hadamard 8x8 (fast butterflies), scaled 1/sqrt(8)
    for (let h = 1; h < N; h <<= 1)
      for (let i = 0; i < N; i += h << 1)
        for (let j = i; j < i + h; j++) { const a = o[j], b = o[j + h]; o[j] = a + b; o[j + h] = a - b; }
    for (let i = 0; i < N; i++) lines[i][w & lmask[i]] = o[i] * 0.35355339 + d * (i & 1 ? -0.5 : 0.5);
    w = (w + 1) & 0x3fffffff;

    // wet: DC block, level
    wet *= 0.35355339;
    const dc = wet - dcX + dcR * dcY; dcX = wet; dcY = dc;
    return x * dryG + dc * wetG;
  },
};

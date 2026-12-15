// Ambient reverb: 8-line FDN, Hadamard feedback, slow random modulation per line,
// an allpass inside each line (smears the tail into a wash), long input diffusion (bloom),
// in-loop damping (Tone) and two-band decay (Low end), input diffusion, Freeze/Infinite.
// Knob 6 (Ensemble) and T3 (voicing) are reserved for the ensemble pad (not built yet).
//
// FS1  tap: bypass with trails.
// FS2  tap: Freeze on/off (tank holds, input muted).
//      hold: Infinite while held (tank holds, input keeps layering in). Release returns.
// LED1 engaged. LED2 solid = Freeze, blinking = Infinite.

const TAU = 6.283185307179586;
const N = 8;
const coef = (fc) => 1 - Math.exp(-TAU * fc / sr);          // one-pole LPF coef
const pow2 = (n) => { let p = 1; while (p < n) p <<= 1; return p; };
const nextPrime = (n) => {
  n |= 1;
  for (;;) {
    let ok = true;
    for (let d = 3; d * d <= n; d += 2) if (n % d === 0) { ok = false; break; }
    if (ok) return n;
    n += 2;
  }
};

// --- FDN lines (power-of-2 buffers, one shared write counter) -------------
const LINE_MS = [47.1, 53.3, 61.9, 70.7, 79.3, 89.9, 101.3, 113.7];
const MOD_MAX = Math.ceil(sr * 0.003);                       // 3 ms max excursion
const len = new Float32Array(N);
const lmask = new Int32Array(N);
const lines = [];
for (let i = 0; i < N; i++) {
  len[i] = nextPrime(Math.round(LINE_MS[i] * sr / 1000));
  const sz = pow2(len[i] + MOD_MAX + 4);
  lines.push(new Float32Array(sz)); lmask[i] = sz - 1;
}
const INJ = [1, -1, 1, -1, 1, -1, 1, -1];
const OUT = [1, 1, -1, -1, 1, -1, -1, 1];
const o = new Float32Array(N);                               // line outputs
const v = new Float32Array(N);                               // feedback vector
const dampLp = new Float32Array(N), xoLp = new Float32Array(N);
const gH = new Float32Array(N), gL = new Float32Array(N);
let w = 0;

// --- per-line smooth random modulation ---------------------------------
const mPh = new Float32Array(N), mA = new Float32Array(N), mB = new Float32Array(N);
const M_RATE = [0.83, 1.0, 0.71, 1.13, 0.91, 0.77, 1.21, 0.67];
let rng = 0x9e3779b9 | 0;
const rand = () => {                                         // xorshift32, -1..1
  rng ^= rng << 13; rng ^= rng >>> 17; rng ^= rng << 5;
  return (rng | 0) * 4.656612873077393e-10;
};
for (let i = 0; i < N; i++) { mPh[i] = i / N; mA[i] = rand(); mB[i] = rand(); }

// --- pre-delay -----------------------------------------------------------
const PD_SZ = pow2(Math.ceil(sr * 0.5) + 4), PD_M = PD_SZ - 1;
const pdBuf = new Float32Array(PD_SZ);
let pdTime = 0, pdTarget = 0;
const pdC = coef(2);                                         // ~80 ms glide

// --- input diffusion (Schroeder allpasses, all run, tap after stage n) ---
// Later stages are long, so "Diff hi" blooms in rather than starting with a click.
const AP_MS = [4.71, 6.31, 9.13, 13.71, 21.33, 31.87];
const NAP = AP_MS.length;
const apBuf = [], apLen = new Int32Array(NAP), apIdx = new Int32Array(NAP);
for (let s = 0; s < NAP; s++) { apLen[s] = nextPrime(Math.round(AP_MS[s] * sr / 1000)); apBuf.push(new Float32Array(apLen[s])); }
const DIFF_N = [2, 4, 6], DIFF_G = [0.55, 0.65, 0.72];
let nDiff = 4, gDiff = 0.65;

// --- in-loop allpass per line (lossless; adds density every pass) ------
const LAP_MS = [3.11, 4.37, 5.93, 7.31, 8.87, 10.33, 11.93, 13.71];
const lapBuf = [], lapLen = new Int32Array(N), lapIdx = new Int32Array(N);
for (let i = 0; i < N; i++) { lapLen[i] = nextPrime(Math.round(LAP_MS[i] * sr / 1000)); lapBuf.push(new Float32Array(lapLen[i])); }
const LAP_G = [0.35, 0.5, 0.6];
let gLap = 0.5;

// --- params / smoothed gains --------------------------------------------
let dampC = 1, xoC = coef(250), outC = 1, modDepth = 0, modInc = 0;
let inG = 1, inT = 1, dryG = 1, dryT = 1, wetG = 0.5, wetT = 0.5;
const sC = coef(30);                                         // gain smoothing
let hpX = 0, hpY = 0, whX = 0, whY = 0;
const whR = 1 - TAU * 90 / sr;                               // 90 Hz low cut on the wet signal
const hpR = 1 - TAU * 30 / sr;                               // 30 Hz DC/rumble block
let outLp = 0;

// --- footswitch state ----------------------------------------------------
let engaged = true, freeze = false, infinite = false;
let p1 = false, p2 = false, p2Held = 0, blk = 0, blink = 0;
const HOLD = Math.round(sr * 0.4);                           // tap vs hold

const sat = (x) => {                                         // soft limit, ±3 -> ±1
  x = x > 3 ? 3 : x < -3 ? -3 : x;
  return x * (27 + x * x) / (27 + 9 * x * x);
};

return {
  labels: {
    name: 'Ambient',
    defaults: { k: [0.65, 0.5, 0.15, 0.55, 0.5, 0], t: [1, 1, 0] }, // ~12 s decay, noon mix
    knobs: ['Decay', 'Mix', 'Pre-delay', 'Tone', 'Mod', 'Ensemble'],
    toggles: [['Diff lo', 'Diff mid', 'Diff hi'], ['Low cut', 'Flat', 'Low boost'], ['Unison', '+Oct', 'Oct+5th']],
    fs: ['Bypass', 'Freeze'],
  },

  block(k, t, fs, down) {
    // footswitches: use physical press state if the host gives it, else latch edges
    const d1 = down ? down[0] : fs[0], d2 = down ? down[1] : fs[1];
    if (down) { if (d1 && !p1) engaged = !engaged; }
    else engaged = fs[0];
    if (d2) {
      p2Held += blk;
      if (!down && !p2) freeze = !freeze;                    // latched host: edge = tap
      if (down && p2Held >= HOLD) infinite = true;
    } else if (p2) {
      if (infinite) infinite = false;
      else if (down) freeze = !freeze;
      p2Held = 0;
    }
    p1 = d1; p2 = d2; blk = 0;
    const hold = freeze || infinite;

    // Decay: RT60 0.6 s .. 60 s. Low end: two-band decay, crossover 250 Hz.
    const rt = 0.6 * Math.pow(100, k[0]);
    const lowMul = [0.35, 1, 1.8][t[1]];
    for (let i = 0; i < N; i++) {
      const L = len[i] + lapLen[i];                            // loop length includes the allpass
      gH[i] = hold ? 1 : Math.pow(10, -3 * L / (rt * sr));
      gL[i] = hold ? 1 : Math.min(0.99995, Math.pow(10, -3 * L / (rt * lowMul * sr)));
    }

    // Tone: in-loop damping 600 Hz .. 14 kHz; output LP an octave above.
    const toneHz = 600 * Math.pow(23.3, k[3]);
    dampC = hold ? 1 : coef(toneHz);
    outC = coef(Math.min(toneHz * 2, sr * 0.45));

    // Mix: dry full until noon, wet full from noon.
    const m = k[1];
    dryT = engaged ? Math.min(1, 2 - 2 * m) : 1;
    wetT = Math.min(1, 2 * m);
    inT = engaged && (!freeze || infinite) ? 1 : 0;

    pdTarget = k[2] * k[2] * sr * 0.5;                       // 0 .. 500 ms
    modDepth = (0.1 + k[4] * k[4] * 2.9) * sr / 1000;       // 0.1 .. 3 ms
    modInc = (0.12 + 0.8 * k[4]) / sr;                       // ~0.1 .. 1 Hz targets

    nDiff = DIFF_N[t[0]]; gDiff = DIFF_G[t[0]]; gLap = LAP_G[t[0]];
    // k[5] Ensemble, t[2] voicing: reserved.

    blink = (blink + 1) % 64;
    return [engaged ? 1 : 0, infinite ? (blink < 32 ? 1 : 0) : freeze ? 1 : 0];
  },

  process(x) {
    blk++;
    inG += sC * (inT - inG);
    dryG += sC * (dryT - dryG);
    wetG += sC * (wetT - wetG);

    // tank input: DC block, pre-delay, diffusion
    const hp = x - hpX + hpR * hpY; hpX = x; hpY = hp;
    pdBuf[w & PD_M] = hp * inG;
    pdTime += pdC * (pdTarget - pdTime);
    const pr = w - pdTime, pi = Math.floor(pr), pf = pr - pi;
    let d = pdBuf[pi & PD_M] * (1 - pf) + pdBuf[(pi + 1) & PD_M] * pf;
    let dOut = d;
    for (let s = 0; s < NAP; s++) {
      const b = apBuf[s], j = apIdx[s], z = b[j];
      const u = d - gDiff * z;
      d = z + gDiff * u;
      b[j] = u;
      apIdx[s] = j + 1 >= apLen[s] ? 0 : j + 1;
      if (s === nDiff - 1) dOut = d;
    }

    // read lines (modulated), damp, two-band decay
    let wet = 0;
    for (let i = 0; i < N; i++) {
      let ph = mPh[i] + modInc * M_RATE[i];
      if (ph >= 1) { ph -= 1; mA[i] = mB[i]; mB[i] = rand(); }
      mPh[i] = ph;
      const sm = ph * ph * (3 - 2 * ph);
      const md = mA[i] + (mB[i] - mA[i]) * sm;              // -1..1, smooth
      const rp = w - (len[i] + modDepth * (1 + md));
      const ri = Math.floor(rp), rf = rp - ri, buf = lines[i], mk = lmask[i];
      const y = buf[ri & mk] * (1 - rf) + buf[(ri + 1) & mk] * rf;
      o[i] = y;
      wet += OUT[i] * y;
      const f = dampLp[i] += dampC * (y - dampLp[i]);
      const lo = xoLp[i] += xoC * (f - xoLp[i]);
      v[i] = lo * gL[i] + (f - lo) * gH[i];
    }

    // 8x8 Hadamard (fast Walsh-Hadamard), scaled 1/sqrt(8)
    for (let h = 1; h < N; h <<= 1) {
      for (let i = 0; i < N; i += h << 1) {
        for (let j = i; j < i + h; j++) {
          const a = v[j], b = v[j + h];
          v[j] = a + b; v[j + h] = a - b;
        }
      }
    }
    const inj = dOut * 0.35;
    for (let i = 0; i < N; i++) {
      const a = v[i] * 0.35355339 + INJ[i] * inj;
      const b = lapBuf[i], j = lapIdx[i], z = b[j];
      const u = a - gLap * z;
      b[j] = u;
      lapIdx[i] = j + 1 >= lapLen[i] ? 0 : j + 1;
      lines[i][w & lmask[i]] = sat(z + gLap * u);            // limit last: Infinite stays bounded
    }
    w = (w + 1) & 0x3fffffff;

    const wh = wet - whX + whR * whY; whX = wet; whY = wh;
    outLp += outC * (wh * 0.7 - outLp);
    return x * dryG + outLp * wetG;
  },
};

// Ambient reverb: 8-line FDN, Hadamard feedback, slow random modulation per line,
// an allpass inside each line (smears the tail into a wash), long input diffusion (bloom),
// in-loop damping (Tone) and two-band decay (Low end), input diffusion, Freeze/Infinite.
// Ensemble pad: tracks the note you play (YIN, locked to the semitone, glided) and voices it
// at an interval (T1: −1 oct / unison / +5th)
// as strings / vox / glass (T3), ported from petal's presets. Its level follows your picking;
// it feeds the tank, so Freeze captures it. Knob 6 sets the amount (0 = off, no CPU).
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

// --- Ensemble pad ---------------------------------------------------------
// pitch tracking: YIN on a 2x-decimated buffer every 512 decimated samples
const SR2 = sr / 2, YW = 384, YT = Math.min(512, Math.floor(SR2 / 70)), YN = YW + YT;
const ySz = pow2(YN + 8), yM = ySz - 1;
const yBuf = new Float32Array(ySz), yLin = new Float32Array(YN), yD = new Float32Array(YT + 1);
let yw = 0, yDec = 0, yHop = 0, ya1 = 0, ya2 = 0;
const yaC = coef(1000);
let eNote = -1, eCand = -1, eCandN = 0, eQuiet = 0;
let eF = 220, eFT = 220;                                     // glided / target frequency
const glC = coef(8);                                         // ~20 ms glide
let eShift = 0;                                              // T1: pad interval in semitones
let eEnv = 0, eAmp = 0, eLvl = 0, eVoice = 0, eAtt = 0, eRel = 0, vibAmt = 0, vibPh = 0, vibInc = 0, vibDep = 0;
const eEA = coef(80), eER = coef(3);
const oPh = new Float64Array(4);
const cents = (c) => Math.pow(2, c / 1200);
// voices (petal presets): strings, vox (choir), glass. [attack s, release s, vib Hz, vib cents, vib bloom s, norm]
const VOX = [[0.45, 1.5, 5.4, 9, 0.7, 0.55], [0.4, 1.2, 4.9, 9, 0.6, 0.9], [0.25, 1.6, 0, 0, 1, 0.75]];
const STR_DT = [cents(-12), cents(-4), cents(5), cents(13)];
const VOX_DT = [cents(-7), cents(7)];
const GL_DT = [cents(3), cents(-3)];
// TPT state-variable filter (Simper). Lowpass returned, band left in svB. g = tan(pi f / sr), k = 1/Q.
const sv = new Float32Array(32);
let svB = 0;
function svf(i, x, g, k) {
  const a1 = 1 / (1 + g * (g + k)), a2 = g * a1, a3 = g * a2;
  const ic1 = sv[i], ic2 = sv[i + 1];
  const v3 = x - ic2, v1 = a1 * ic1 + a2 * v3, v2 = ic2 + a2 * ic1 + a3 * v3;
  sv[i] = 2 * v1 - ic1; sv[i + 1] = 2 * v2 - ic2;
  svB = v1; return v2;
}
const tanW = (f) => Math.tan(Math.PI * Math.min(f, sr * 0.45) / sr);
const bell = (f, q, db) => { const A = Math.pow(10, db / 40), k = 1 / (q * A); return [tanW(f), k, k * (A * A - 1)]; };
const STR_BODY = [bell(450, 1.2, 3), bell(1300, 1.2, 2), bell(3200, 1.5, -5)];
const STR_LP = tanW(2300), VOX_F = [[600, 4, 1], [1000, 5, 0.45], [2400, 6, 0.16], [2900, 7, 0.1]].map(([f, q, g]) => [tanW(f), 1 / q, g]);
const VOX_BR = tanW(1200), GL_LP = tanW(7000), EHP = 1 - TAU * 90 / sr;
let gBow = tanW(1320), gBody = tanW(660), ehX = 0, ehY = 0;
function blep(t, dt) {                                       // PolyBLEP residual for a saw
  if (t < dt) { t /= dt; return t + t - t * t - 1; }
  if (t > 1 - dt) { t = (t - 1) / dt; return t * t + t + t + 1; }
  return 0;
}
function saw(j, f) { const dt = f / sr; let p = oPh[j] + dt; p -= Math.floor(p); oPh[j] = p; return 2 * p - 1 - blep(p, dt); }
function tri(j, f) { let p = oPh[j] + f / sr; p -= Math.floor(p); oPh[j] = p; return p < 0.5 ? 4 * p - 1 : 3 - 4 * p; }
function sine(j, f) { let p = oPh[j] + f / sr; p -= Math.floor(p); oPh[j] = p; return Math.sin(TAU * p); }
function detect() {                                          // YIN: picks the note
  for (let i = 0, r = (yw - YN) & yM; i < YN; i++, r = (r + 1) & yM) yLin[i] = yBuf[r];
  let run = 0, best = -1;
  yD[0] = 1;
  for (let tau = 1; tau <= YT; tau++) {
    let acc = 0;
    for (let j = 0; j < YW; j++) { const v = yLin[j] - yLin[j + tau]; acc += v * v; }
    run += acc; yD[tau] = run > 0 ? acc * tau / run : 1;
  }
  const TMIN = Math.max(2, Math.floor(SR2 / 1400));
  for (let tau = TMIN; tau < YT; tau++) {
    if (yD[tau] < 0.15) { while (tau + 1 < YT && yD[tau + 1] < yD[tau]) tau++; best = tau; break; }
  }
  if (best < 0) return;
  if (2 * best + 1 < YT && yD[2 * best] < 0.5 * yD[best]) best = 2 * best;   // a strong 2nd harmonic: take the true period, not an octave up
  const a = yD[best - 1], b = yD[best], c = yD[best + 1], den = a - 2 * b + c;
  const f = SR2 / (best + (den ? 0.5 * (a - c) / den : 0));
  const n = Math.round(69 + 12 * Math.log2(f / 440));
  if (eNote < 0) eNote = n;
  else if (n !== eNote) { if (n === eCand) { if (++eCandN >= 2) { eNote = n; eCandN = 0; } } else { eCand = n; eCandN = 1; } }
  else eCandN = 0;
  eFT = 440 * Math.pow(2, (eNote - 69 + eShift) / 12);
}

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
    defaults: { k: [0.65, 0.5, 0.15, 0.55, 0.5, 0.4], t: [1, 1, 0] }, // ~12 s decay, noon mix, some pad
    knobs: ['Decay', 'Mix', 'Pre-delay', 'Tone', 'Mod', 'Ensemble'],
    toggles: [['−1 oct', 'Unison', '+5th'], ['Low cut', 'Flat', 'Low boost'], ['Strings', 'Vox', 'Glass']],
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

    nDiff = DIFF_N[1]; gDiff = DIFF_G[1]; gLap = LAP_G[1];   // diffusion fixed at medium; T1 sets the pad interval
    const sh = [-12, 0, 7][t[0]];
    if (sh !== eShift) { eShift = sh; if (eNote >= 0) eFT = 440 * Math.pow(2, (eNote - 69 + eShift) / 12); }
    eLvl = k[5] * 0.3; eVoice = t[2];                      // full = a few dB over the reverb
    const V = VOX[eVoice];
    eAtt = 1 - Math.exp(-1 / (V[0] * 0.4 * sr)); eRel = 1 - Math.exp(-1 / (V[1] * 0.35 * sr));
    vibInc = V[2] / sr; vibDep = Math.pow(2, V[3] / 1200) - 1;
    gBow = tanW(Math.min(12000, eF * 6)); gBody = tanW(Math.min(1000, eF * 3));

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
    // Ensemble pad
    let pad = 0;
    if (eLvl > 0.0005) {
      const ah = hp < 0 ? -hp : hp;
      eEnv += (ah > eEnv ? eEA : eER) * (ah - eEnv);
      ya1 += yaC * (hp - ya1); ya2 += yaC * (ya1 - ya2);
      if ((yDec ^= 1)) { yBuf[yw & yM] = ya2; yw++; if (++yHop >= 512) { yHop = 0; if (eEnv > 0.004) { detect(); eQuiet = 0; } else if (++eQuiet > 60) eNote = -1; } }
      const tgt = eNote >= 0 ? Math.min(1, Math.sqrt(eEnv * 5)) : 0;
      eAmp += (tgt > eAmp ? eAtt : eRel) * (tgt - eAmp);
      if (eAmp > 1e-4) {
        eF += glC * (eFT - eF);
        vibAmt += (tgt > 0.05 ? 1 : -1) / (VOX[eVoice][4] * sr); vibAmt = vibAmt < 0 ? 0 : vibAmt > 1 ? 1 : vibAmt;
        vibPh += vibInc; if (vibPh >= 1) vibPh -= 1;
        const f = eF * (1 + vibDep * vibAmt * Math.sin(TAU * vibPh));
        let y = 0;
        if (eVoice === 0) {                                  // strings: section of saws, bow noise, body
          for (let j = 0; j < 4; j++) y += saw(j, f * STR_DT[j]) * 0.35;
          svf(20, rand(), gBow, 1); y += svB * 0.03;
          y = svf(0, y, STR_LP, 2);
          for (let b = 0; b < 3; b++) { const B = STR_BODY[b]; svf(2 + b * 2, y, B[0], B[1]); y += B[2] * svB; }
          const h = y - ehX + EHP * ehY; ehX = y; ehY = h; y = h;
        } else if (eVoice === 1) {                           // vox: "oh" formants + warm body + breath
          let bus = saw(0, f * VOX_DT[0]) + saw(1, f * VOX_DT[1]) + 0.6 * tri(2, f);
          svf(22, rand(), VOX_BR, 1.25); bus += 1.25 * svB * 0.05;
          for (let b = 0; b < 4; b++) { const F = VOX_F[b]; svf(8 + b * 2, bus, F[0], F[1]); y += F[1] * svB * F[2]; }
          y += svf(16, bus, gBody, 2) * 0.35;
        } else {                                             // glass: sine stack
          y = sine(0, f) + 0.3 * sine(1, 2 * f * GL_DT[0]) + 0.06 * tri(2, 3 * f * GL_DT[1]);
          y = svf(18, y, GL_LP, 2);
        }
        pad = y * VOX[eVoice][5] * eAmp * eLvl;
      }
    }
    pdBuf[w & PD_M] = (hp + pad) * inG;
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

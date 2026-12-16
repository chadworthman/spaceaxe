// Ambient reverb: 8-line FDN, Hadamard feedback, slow random modulation per line,
// an allpass inside each line (smears the tail into a wash), long input diffusion (bloom),
// in-loop damping (Tone) and two-band decay (Low end), input diffusion, Freeze/Infinite.
// Ensemble: 48 bands from 70 Hz to 6 kHz; each band's upper partials are rebuilt from its own phase,
// bloom in and sustain, pass through a string-ensemble chorus, and feed the tank, so Freeze captures them.
// No pitch tracking, so chords stay intact. Tone colours the partials from dark to bright;
// knob 6 sets the amount (0 = off, no CPU).
//
// T1   Ensemble partials: Octave / Octave + fifth / Full
// T2   Low end in the tail: Low cut / Tight / Full
// T3   Ensemble bloom: Fast / Bloom / Slow
// (The engine constant above also selects the earlier lab engines; see drafts/ensemble/.)
//
// FS1  tap: bypass with trails.
// FS2  tap: Freeze on/off (tank holds, input muted).
//      hold: Infinite while held (tank holds, input keeps layering in). Release returns.
// LED1 engaged. LED2 solid = Freeze, blinking = Infinite.

const ENGINE = 'bandsens';   // Ensemble engine: 'tracked' | 'grain' | 'strings' | 'grainstrings' | 'bands' | 'bandsens'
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
let size = 1, sizeT = 1;                                     // room size: scales the line lengths
const sizeC = coef(0.5);                                     // slow glide, so turning Decay doesn't zip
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
const whR = 1 - TAU * 220 / sr;                              // 220 Hz, 2-pole low cut on the wet signal
let wh2X = 0, wh2Y = 0;
const hpR = 1 - TAU * 120 / sr;                              // 120 Hz: keep bass out of the tank
let outLp = 0;

// --- Ensemble pad ---------------------------------------------------------
// pitch tracking: YIN on a 2x-decimated buffer every 512 decimated samples
const SR2 = sr / 2, YW = 384, YT = Math.min(512, Math.floor(SR2 / 70)), YN = YW + YT;
const ySz = pow2(YN + 8), yM = ySz - 1;
const yBuf = new Float32Array(ySz), yLin = new Float32Array(YN), yD = new Float32Array(YT + 1);
let yw = 0, yDec = 0, yHop = 0, ya1 = 0, ya2 = 0;
const yaC = coef(1000);
let eNote = -1, eCand = -1, eCandN = 0, eQuiet = 0, eOnset = 0, eSlow = 0;
const eSA = coef(2);                                          // slow envelope, for spotting pick attacks
let eF = 220, eFT = 220;                                     // glided / target frequency
const glC = coef(60);                                        // ~3 ms: no audible glide, just no click
let eShift = 0;                                              // semitone offset of the tracked note (fixed; chords set intervals)
let eEnv = 0, eAmp = 0, eLvl = 0, eVoice = 0, eAtt = 0, eRel = 0, vibAmt = 0, vibPh = 0, vibInc = 0, vibDep = 0;
const eEA = coef(80), eER = coef(3);
const oPh = new Float64Array(12);                            // 3 chord notes x up to 4 oscillators
const CHORDS = [[[1, 1]], [[1, 1], [1.4983071, 0.7], [2, 0.5]], [[0.5, 0.8], [1, 1], [1.4983071, 0.7]]];   // [ratio, level]
let chord = CHORDS[0], chNorm = 1;
const cents = (c) => Math.pow(2, c / 1200);
// voices (petal presets): strings, vox (choir), glass. [attack s, release s, vib Hz, vib cents, vib bloom s, norm]
const VOX = [[0.45, 1.5, 5.4, 9, 0.7, 0.55], [0.4, 1.2, 4.9, 9, 0.6, 0.75], [0.25, 1.6, 0, 0, 1, 0.75]];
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
const VOX_BR = tanW(1200), VOX_SOFT = tanW(2200), GL_LP = tanW(7000), EHP = 1 - TAU * 90 / sr;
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
  if (best < 0) {                                            // a strummed chord has no clean dip: take the
    let mv = 0.4;                                            // strongest period (usually the bass note)
    for (let tau = Math.max(2, Math.floor(SR2 / 700)); tau < YT; tau++) if (yD[tau] < mv && yD[tau] <= yD[tau - 1] && yD[tau] <= yD[tau + 1]) { mv = yD[tau]; best = tau; }
    if (best < 0) return;
  }
  if (2 * best + 1 < YT && yD[2 * best] < 0.5 * yD[best]) best = 2 * best;   // a strong 2nd harmonic: take the true period, not an octave up
  const a = yD[best - 1], b = yD[best], c = yD[best + 1], den = a - 2 * b + c;
  const f = SR2 / (best + (den ? 0.5 * (a - c) / den : 0));
  const n = Math.round(69 + 12 * Math.log2(f / 440));
  // the note only changes right after a pick attack: re-reading a decaying note made the pad blip
  if (eNote < 0) eNote = n;
  else if (n !== eNote && eOnset > 0) { if (n === eCand) { if (++eCandN >= 2) { eNote = n; eCandN = 0; } } else { eCand = n; eCandN = 1; } }
  else eCandN = 0;
  eFT = 440 * Math.pow(2, (eNote - 69 + eShift) / 12);
}

// B: grain ensemble. Two-tap granular pitch shifters (Hann crossfade): -8 c, +8 c, and an octave down.
const GSZ = pow2(Math.ceil(sr * 0.3)), GM = GSZ - 1, gBuf = new Float32Array(GSZ);
let gw = 0;
const GR = [cents(-8), cents(8), 0.5], GWIN = [0.07 * sr, 0.07 * sr, 0.11 * sr];
const gPh = new Float64Array([0, 0.33, 0.6]);
let gLev = [0.5, 0.5, 0.45];
function gread(d) { const p = gw - d, i = Math.floor(p), f = p - i; return gBuf[i & GM] * (1 - f) + gBuf[(i + 1) & GM] * f; }
function grainShift(j) {
  const W = GWIN[j];
  let p = gPh[j] + (1 - GR[j]) / W; p -= Math.floor(p); gPh[j] = p;
  const q = p + 0.5 - Math.floor(p + 0.5);
  const a = Math.sin(Math.PI * p), b = Math.sin(Math.PI * q);
  return gread(2 + p * W) * a * a + gread(2 + q * W) * b * b;
}
// C: string machine. Three delays swept by a slow and a fast LFO, 120 degrees apart (string-ensemble chorus).
const CSZ = pow2(Math.ceil(sr * 0.05)), CM = CSZ - 1, cBuf = new Float32Array(CSZ);
let cw = 0, cSlow = 0, cFast = 0, cDepth = 1;
function cread(d) { const p = cw - d, i = Math.floor(p), f = p - i; return cBuf[i & CM] * (1 - f) + cBuf[(i + 1) & CM] * f; }
function stringChorus(x) {
  cBuf[cw & CM] = x;
  cSlow += 0.63 / sr; if (cSlow >= 1) cSlow -= 1;
  cFast += 6.3 / sr; if (cFast >= 1) cFast -= 1;
  let y = 0;
  for (let v = 0; v < 3; v++) {
    const o = v / 3;
    const d = (9 + cDepth * 2.5 * Math.sin(TAU * (cSlow + o)) + cDepth * 0.35 * Math.sin(TAU * (cFast + o))) * sr / 1000;
    y += cread(d);
  }
  cw++;
  return y / 3;
}
// E: band harmonics. 48 complex one-pole resonators, log-spaced 70 Hz .. 6 kHz, give each band's
// phase and level. Each band's partials (n = 1..4) are rebuilt from that phase (z^n / |z|^(n-1)),
// with the band level smoothed slowly so the layer blooms and sustains like a pad. No pitch tracking.
const NB = 48, BLO = 70, BHI = 6000;
const bCr = new Float32Array(NB), bCi = new Float32Array(NB), bG = new Float32Array(NB);
const bRe = new Float32Array(NB), bIm = new Float32Array(NB), bLev = new Float32Array(NB);
for (let k = 0; k < NB; k++) {
  const f = BLO * Math.pow(BHI / BLO, k / (NB - 1)), bw = f * (Math.pow(BHI / BLO, 1 / (NB - 1)) - 1) * 0.9;
  const r = Math.exp(-Math.PI * bw / sr), w = TAU * f / sr;
  bCr[k] = r * Math.cos(w); bCi[k] = r * Math.sin(w); bG[k] = 1 - r;      // unity-ish gain at centre
}
let eTilt = 0.5, hW = [0.25, 1, 0.35, 0.1], hBase = [0.25, 1, 0.35, 0.1], bAtt = coef(1 / 0.35), bRel = coef(1 / 2.5);
function bandHarm(x) {
  let y = 0;
  for (let k = 0; k < NB; k++) {
    const zr = bCr[k] * bRe[k] - bCi[k] * bIm[k] + bG[k] * x, zi = bCr[k] * bIm[k] + bCi[k] * bRe[k];
    bRe[k] = zr; bIm[k] = zi;
    const a = Math.sqrt(zr * zr + zi * zi) + 1e-9;
    bLev[k] += (a > bLev[k] ? bAtt : bRel) * (a - bLev[k]);
    const cr = zr / a, ci = zi / a;                           // unit phasor of the band
    const c2r = cr * cr - ci * ci, c2i = 2 * cr * ci;         // 2nd partial (octave)
    const c3r = c2r * cr - c2i * ci, c3i = c2r * ci + c2i * cr;   // 3rd (octave + fifth)
    const c4r = c2r * c2r - c2i * c2i;                         // 4th (two octaves)
    y += bLev[k] * (hW[0] * cr + hW[1] * c2r + hW[2] * c3r + hW[3] * c4r);
  }
  return y;
}

// shared by B/C/D: darken, low cut, and a swell that rises under each attack
let eSwell = 1, oLp = 0, oLpC = coef(3800), oHX = 0, oHY = 0, eSwA = coef(1 / 0.45);
const oHR = 1 - TAU * 150 / sr;
const ENG_GAIN = { grain: 9.5, strings: 13.5, grainstrings: 11.8, bands: 8.5, bandsens: 12.2 };   // level-matched   // level-matched to the tracked pad
function otherPad(x) {
  let y = 0;
  if (ENGINE === 'grain' || ENGINE === 'grainstrings') {
    gBuf[gw & GM] = x;
    for (let j = 0; j < 3; j++) y += grainShift(j) * gLev[j];
    gw++;
  }
  if (ENGINE === 'strings') y = stringChorus(x);
  else if (ENGINE === 'grainstrings') y = 0.6 * y + 0.8 * stringChorus(y);
  else if (ENGINE === 'bands') { y = bandHarm(x); eSwell = 1; }
  else if (ENGINE === 'bandsens') { const b = bandHarm(x); y = 0.55 * b + 0.75 * stringChorus(b); eSwell = 1; }
  oLp += oLpC * (y - oLp);
  const h = oLp - oHX + oHR * oHY; oHX = oLp; oHY = h;
  eSwell += eSwA * (1 - eSwell);
  return h * eSwell * ENG_GAIN[ENGINE];
}

// --- footswitch state ----------------------------------------------------
let first = true, engaged = true, freeze = false, infinite = false;
let p1 = false, p2 = false, p2Held = 0, blk = 0, blink = 0;
const HOLD = Math.round(sr * 0.4);                           // tap vs hold

const sat = (x) => {                                         // soft limit, ±3 -> ±1
  x = x > 3 ? 3 : x < -3 ? -3 : x;
  return x * (27 + x * x) / (27 + 9 * x * x);
};

return {
  labels: {
    name: 'Ambient',
    defaults: { k: [0.72, 0.5, 0.2, 0.5, 0.4, 0.45], t: [1, 1, 1] },  // ~20 s cloud, dry over the wash, moderate Ensemble
    knobs: ['Decay', 'Mix', 'Pre-delay', 'Tone', 'Mod', 'Ensemble'],
    toggles: [['Octave', 'Oct + 5th', 'Full'], ['Low cut', 'Tight', 'Full'], ['Fast', 'Bloom', 'Slow']],
    fs: ['Bypass', 'Freeze'],
  },

  block(k, t, fs, down) {
    if (first) { engaged = !!fs[0]; first = false; }        // start in the host's saved on/off state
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

    // Decay: RT60 0.8 s .. 100 s. Low end: lows decay at 0.15x / 0.35x / 0.7x the main time (crossover 250 Hz);
    // the in-loop Tone damping already shortens the highs, so 1x lets bass build up.
    const rt = 0.3 * Math.pow(50 / 0.3, k[0]);              // 0.3 s .. 50 s; noon ~3.9 s (rooms below, clouds above)
    sizeT = 0.35 + 0.65 * Math.min(1, k[0] * 1.4);           // room size grows with Decay, full from ~70%
    const lowMul = [0.15, 0.35, 0.7][t[1]];
    for (let i = 0; i < N; i++) {
      const L = len[i] * size + lapLen[i];                     // loop length includes the allpass
      gH[i] = hold ? 1 : Math.pow(10, -3 * L / (rt * sr));
      gL[i] = hold ? 1 : Math.min(0.99995, Math.pow(10, -3 * L / (rt * lowMul * sr)));
    }

    // Tone: in-loop damping 600 Hz .. 14 kHz; output LP an octave above.
    const toneHz = 600 * Math.pow(23.3, k[3]);
    eTilt = k[3];                                            // Ensemble colour: cello-dark .. brassy-bright
    dampC = hold ? 1 : coef(toneHz);
    outC = coef(Math.min(toneHz * 2, sr * 0.45));

    // Mix: dry full until noon, wet full from noon.
    const m = k[1];
    dryT = engaged ? (m <= 0.75 ? 1 : (1 - m) / 0.25) : 1;   // even split at 3 o'clock, all wet at full
    wetT = Math.min(1, m / 0.75);
    inT = engaged && (!freeze || infinite) ? 1 : 0;

    pdTarget = k[2] * k[2] * sr * 0.5;                       // 0 .. 500 ms
    modDepth = (0.05 + k[4] * k[4] * 1.2) * sr / 1000;      // 0.05 .. 1.25 ms (deeper sweeps held notes like a wah)
    modInc = (0.08 + 0.5 * k[4]) / sr;                       // slow random drift, ~0.1 .. 0.6 Hz

    nDiff = DIFF_N[1]; gDiff = DIFF_G[1]; gLap = LAP_G[1];   // diffusion fixed at medium; T1 sets the pad interval
    chord = CHORDS[t[0]];
    let wsum = 0; for (let c = 0; c < chord.length; c++) wsum += chord[c][1];
    chNorm = 1.4 / (wsum + 0.4);                             // chords about as loud as a single note
    eLvl = k[5] * 0.3; eVoice = t[2];                      // full = a few dB over the reverb
    if (ENGINE !== 'tracked') {                               // T1: octave content / chorus depth, T3: tone
      gLev = [[0.6, 0.6, 0], [0.5, 0.5, 0.45], [0.35, 0.35, 0.7]][t[0]];
      hBase = [[0.3, 1, 0, 0], [0.25, 1, 0.35, 0.1], [0.4, 1, 0.6, 0.3]][t[0]];   // E/F: Octave / Oct + 5th / Full
      const dk = 1 - eTilt;
      hW = [hBase[0] * (0.6 + 0.8 * dk), hBase[1], hBase[2] * (0.4 + 1.2 * eTilt), hBase[3] * (0.2 + 1.6 * eTilt)];
      bAtt = coef(1 / [0.12, 0.35, 0.8][t[2]]); bRel = coef(1 / [1.2, 2.5, 4][t[2]]);
      cDepth = [0.5, 1, 1.6][t[0]];
      oLpC = coef([2400, 3800, 6500][t[2]]);
    }
    const V = VOX[eVoice];
    eAtt = 1 - Math.exp(-1 / (V[0] * 0.4 * sr)); eRel = 1 - Math.exp(-1 / (V[1] * 0.35 * sr));
    vibInc = V[2] / sr; vibDep = Math.pow(2, V[3] / 1200) - 1;
    gBow = tanW(Math.min(12000, eF * 6)); gBody = tanW(Math.min(1000, eF * 3));

    blink = (blink + 1) % 64;
    return [engaged ? 1 : 0, infinite ? (blink < 32 ? 1 : 0) : freeze ? 1 : 0];
  },

  process(x) {
    blk++;
    size += sizeC * (sizeT - size);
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
      eSlow += eSA * (eEnv - eSlow);
      if (eEnv > 0.006 && eEnv > eSlow * 2.2) { if (eOnset <= 0) eSwell = 0; eOnset = Math.round(sr * 0.3); }   // a pick attack opens a 300 ms window
      else if (eOnset > 0) eOnset--;
    }
    if (eLvl > 0.0005 && ENGINE !== 'tracked') {
      pad = otherPad(hp) * eLvl;
    } else if (eLvl > 0.0005) {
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
          for (let c = 0; c < chord.length; c++) { const fc = f * chord[c][0], wc = chord[c][1] * 0.35 * chNorm; for (let j = 0; j < 4; j++) y += saw(4 * c + j, fc * STR_DT[j]) * wc; }
          svf(20, rand(), gBow, 1); y += svB * 0.03;
          y = svf(0, y, STR_LP, 2);
          for (let b = 0; b < 3; b++) { const B = STR_BODY[b]; svf(2 + b * 2, y, B[0], B[1]); y += B[2] * svB; }
          const h = y - ehX + EHP * ehY; ehX = y; ehY = h; y = h;
        } else if (eVoice === 1) {                           // vox: "oh" formants + warm body + breath
          let bus = 0;
          for (let c = 0; c < chord.length; c++) { const fc = f * chord[c][0]; bus += chord[c][1] * chNorm * (saw(4 * c, fc * VOX_DT[0]) + saw(4 * c + 1, fc * VOX_DT[1]) + 0.6 * tri(4 * c + 2, fc)); }
          bus = svf(24, bus, VOX_SOFT, 1.4);                 // soften the saws first: raw saws through formants sound gritty
          svf(22, rand(), VOX_BR, 1.25); bus += 1.25 * svB * 0.025;
          for (let b = 0; b < 4; b++) { const F = VOX_F[b]; svf(8 + b * 2, bus, F[0], F[1]); y += F[1] * svB * F[2]; }
          y += svf(16, bus, gBody, 2) * 0.35;
        } else {                                             // glass: sine stack
          for (let c = 0; c < chord.length; c++) { const fc = f * chord[c][0]; y += chord[c][1] * chNorm * (sine(4 * c, fc) + 0.3 * sine(4 * c + 1, 2 * fc * GL_DT[0]) + 0.06 * tri(4 * c + 2, 3 * fc * GL_DT[1])); }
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
      const rp = w - (len[i] * size + modDepth * (1 + md));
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

    const wh1 = wet - whX + whR * whY; whX = wet; whY = wh1;
    const wh = wh1 - wh2X + whR * wh2Y; wh2X = wh1; wh2Y = wh;
    outLp += outC * (wh * 0.7 - outLp);
    return x * dryG + outLp * wetG;
  },
};

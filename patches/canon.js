// Canon: a harmony voice that plays your earlier notes against the one you're playing now.
// YIN tracks the note; each new note goes into a short history. Each voice is a grain pitch shifter
// on your live signal, retuned so it sounds the note you played Lag notes ago. Play a line and
// it trails behind you as counterpoint; with 3 voices an arpeggio stacks into a chord.
// Ports to DaisySP as DelayLine + one-poles; YIN as in ambient-reverb.js.
//
// Knobs  Lag 1..4 notes · Glide 0..400 ms · Delay 0..600 ms · Tone · Mix · Level
// T1     voices 1 / 2 / 3 (lags L, L+1, L+2)
// T2     octave down / unison / octave up
// T3     voice attack: Instant / Swell / Slow swell (re-starts on each pick)
// FS1    bypass · FS2 Lock: the history stops updating, so the voices keep the notes they have
// LED1   engaged · LED2 flashes on each new note, solid while Locked

const TAU = 6.283185307179586;
const coef = (fc) => 1 - Math.exp(-TAU * fc / sr);
const pow2 = (n) => { let p = 1; while (p < n) p <<= 1; return p; };

// --- pitch tracking: YIN on a 2x-decimated buffer, every 256 decimated samples (~10 ms) ---
const SR2 = sr / 2, YW = 384, YT = Math.min(512, Math.floor(SR2 / 70)), YN = YW + YT;
const ySz = pow2(YN + 8), yM = ySz - 1;
const yBuf = new Float32Array(ySz), yLin = new Float32Array(YN), yD = new Float32Array(YT + 1);
let yw = 0, yDec = 0, yHop = 0, ya1 = 0, ya2 = 0;
const yaC = coef(1000);
let env = 0, slow = 0, onset = 0, quiet = 0;
const envA = coef(80), envR = coef(3), slowC = coef(2);
let cur = -1, cand = -1, candN = 0;                          // current note (MIDI), candidate
const HN = 8, hist = new Int32Array(HN);                     // hist[0] = previous note, [1] = before that…
let hCount = 0, locked = false, flash = 0, pickN = 0;

function detect() {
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
  if (best < 0) return;                                      // no clean single note: keep what we have
  if (2 * best + 1 < YT && yD[2 * best] < 0.5 * yD[best]) best = 2 * best;
  const a = yD[best - 1], b = yD[best], c = yD[best + 1], den = a - 2 * b + c;
  const f = SR2 / (best + (den ? 0.5 * (a - c) / den : 0));
  const n = Math.round(69 + 12 * Math.log2(f / 440));
  if (n === cur) { candN = 0; return; }
  // a new note needs two agreeing reads; one is enough right after a pick
  if (n === cand) candN++; else { cand = n; candN = 1; }
  if (candN >= (onset > 0 ? 1 : 3)) {
    if (cur >= 0 && !locked) {
      for (let i = HN - 1; i > 0; i--) hist[i] = hist[i - 1];
      hist[0] = cur; if (hCount < HN) hCount++;
    }
    cur = n; candN = 0; flash = Math.round(sr * 0.06);
  }
}

// --- voices: two-tap grain pitch shifters (Hann crossfade) reading a shared buffer ---
const MAXD = 0.6;                                            // Delay knob range, s
const GW = Math.round(0.035 * sr);                           // grain length
const BSZ = pow2(Math.ceil(sr * MAXD) + GW * 2 + 8), BM = BSZ - 1, buf = new Float32Array(BSZ);
let w = 0;
const NV = 3, gPh = new Float64Array([0, 0.31, 0.62]);
const rT = new Float64Array(NV), rS = new Float64Array([1, 1, 1]);   // ratio target / glided
const gT = new Float32Array(NV), gS = new Float32Array(NV);         // voice gain target / smoothed
let nV = 1, lag = 1, oct = 0, glC = 1, atkC = 1, swell = 1, dlyT = 0, dly = 0;
const dlC = coef(3);
let tlp = 0, tC = 1, hpX = 0, hpY = 0;
const hpR = 1 - TAU * 80 / sr;
const sC = coef(30);
let wetG = 0, dryG = 1, wetT = 0, dryT = 1, level = 1;
let first = true, engaged = true, p1 = false, p2 = false;

function rd(d) { const p = w - d, i = Math.floor(p), f = p - i; return buf[i & BM] * (1 - f) + buf[(i + 1) & BM] * f; }

return {
  labels: {
    name: 'Canon',
    defaults: { k: [0, 0.25, 0, 0.6, 0.5, 0.5], t: [0, 1, 0] },
    knobs: ['Lag', 'Glide', 'Delay', 'Tone', 'Mix', 'Level'],
    toggles: [['1 voice', '2 voices', '3 voices'], ['Oct down', 'Unison', 'Oct up'], ['Instant', 'Swell', 'Slow']],
    fs: ['Bypass', 'Lock'],
  },

  block(k, t, fs, down) {
    if (first) { engaged = !!fs[0]; locked = !!fs[1]; first = false; }
    const d1 = down ? down[0] : fs[0], d2 = down ? down[1] : fs[1];
    if (down) { if (d1 && !p1) engaged = !engaged; if (d2 && !p2) locked = !locked; }
    else { engaged = fs[0]; locked = fs[1]; }
    p1 = d1; p2 = d2;

    lag = 1 + Math.min(3, Math.floor(k[0] * 4));
    const gs = 0.4 * k[1] * k[1];                            // glide 0..400 ms
    glC = gs < 0.002 ? coef(200) : coef(1 / (TAU * gs / 3));
    dlyT = MAXD * k[2] * k[2] * sr;
    tC = coef(1500 * Math.pow(10, k[3]));
    nV = t[0] + 1; oct = (t[1] - 1) * 12;
    atkC = coef([200, 3, 0.8][t[2]]);
    level = k[5] * 2;
    const mix = k[4];
    dryT = engaged ? 1 - 0.5 * mix : 1; wetT = engaged ? mix * 1.4 : 0;

    for (let v = 0; v < NV; v++) {
      const h = lag - 1 + v;                                 // 0 = the note before this one
      if (v < nV && cur >= 0 && h < hCount && env > 0.002) {
        let semi = hist[h] - cur + oct;
        while (semi > 24) semi -= 12;                        // keep the shift where grains sound good
        while (semi < -24) semi += 12;
        rT[v] = Math.pow(2, semi / 12); gT[v] = 1;
      } else gT[v] = 0;
    }
    return [engaged ? 1 : 0, locked ? 1 : flash > 0 ? 1 : 0];
  },

  process(x) {
    // tracking
    const ax = x < 0 ? -x : x;
    env += (ax > env ? envA : envR) * (ax - env);
    slow += slowC * (env - slow);
    if (env > 0.006 && env > slow * 2.2) { if (onset <= 0) pickN++, swell = 0; onset = Math.round(sr * 0.15); }
    else if (onset > 0) onset--;
    if (flash > 0) flash--;
    ya1 += yaC * (x - ya1); ya2 += yaC * (ya1 - ya2);
    if ((yDec ^= 1)) {
      yBuf[yw & yM] = ya2; yw++;
      if (++yHop >= 256) { yHop = 0; if (env > 0.004) { detect(); quiet = 0; } else if (++quiet > 80) cur = -1; }
    }

    // voices
    buf[w & BM] = x;
    dly += dlC * (dlyT - dly);
    swell += atkC * (1 - swell);
    let wet = 0;
    for (let v = 0; v < NV; v++) {
      gS[v] += sC * (gT[v] - gS[v]);
      if (gS[v] < 1e-4 && gT[v] === 0) continue;
      rS[v] += glC * (rT[v] - rS[v]);
      let p = gPh[v] + (1 - rS[v]) / GW; p -= Math.floor(p); gPh[v] = p;
      const q = p + 0.5 - Math.floor(p + 0.5);
      const a = Math.sin(Math.PI * p), b = Math.sin(Math.PI * q);
      wet += (rd(2 + dly + p * GW) * a * a + rd(2 + dly + q * GW) * b * b) * gS[v];
    }
    w = (w + 1) & 0x3fffffff;
    wet *= swell * (nV === 1 ? 1 : nV === 2 ? 0.75 : 0.6);
    tlp += tC * (wet - tlp);
    hpY = hpR * (hpY + tlp - hpX); hpX = tlp;                // 80 Hz low cut on the voices
    dryG += sC * (dryT - dryG); wetG += sC * (wetT - wetG);
    return (x * dryG + hpY * wetG) * (engaged ? level : 1);
  },
};

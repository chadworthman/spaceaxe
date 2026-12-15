// Chorus / vibrato / flanger: modulated delay with up to three voices spread around the LFO.
// Ports to DaisySP as DelayLine + Oscillator (or the stock Chorus/Flanger for comparison).
//
// Knobs  Rate 0.1..6 Hz · Depth · Delay 1..25 ms · Tone · Mix · Level
// T1     voices 1 / 2 / 3
// T2     Chorus / Vibrato (wet only) / Flange (short delay, feedback)
// T3     LFO sine / triangle / random (smoothed)
// FS1    bypass · FS2 tap tempo
// LED1   engaged · LED2 LFO

const TAU = 6.283185307179586;
const coef = (fc) => 1 - Math.exp(-TAU * fc / sr);
const SZ = 4096 > sr * 0.06 ? 4096 : 8192, M = SZ - 1;      // >= 60 ms
const buf = new Float32Array(SZ);
let w = 0, ph = 0, inc = 0, shape = 0, rA = 0, rB = 0, rC = 0;
let nV = 2, mode = 0, depthS = 0, baseS = 0, baseNow = 0, fbk = 0, mix = 0.5, level = 1;
let lp = 0, lpC = 1, fbS = 0;
let wetG = 0.5, dryG = 1, wetT = 0.5, dryT = 1;
const sC = coef(30), bC = coef(3);                          // gain smoothing, delay-time glide
let rng = 0x6d2b79f5 | 0;
const rand = () => { rng ^= rng << 13; rng ^= rng >>> 17; rng ^= rng << 5; return (rng | 0) * 4.656612873077393e-10; };
const OFF = [0, 1 / 3, 2 / 3];

let first = true, engaged = true, p1 = false, p2 = false, smp = 0, lastTap = -1, tapHz = 0, tapK = -1;

const lfoAt = (p) => {
  p -= Math.floor(p);
  if (shape === 0) return Math.sin(TAU * p);
  if (shape === 1) return p < 0.5 ? 4 * p - 1 : 3 - 4 * p;
  const s = p * p * (3 - 2 * p);
  return rA + (rB - rA) * s;
};

return {
  labels: {
    name: 'Chorus',
    defaults: { k: [0.35, 0.45, 0.35, 0.65, 0.5, 0.5], t: [1, 0, 0] },
    knobs: ['Rate', 'Depth', 'Delay', 'Tone', 'Mix', 'Level'],
    toggles: [['1 voice', '2 voices', '3 voices'], ['Chorus', 'Vibrato', 'Flange'], ['Sine', 'Triangle', 'Random']],
    fs: ['Bypass', 'Tap'],
  },

  block(k, t, fs, down) {
    if (first) { engaged = !!fs[0]; first = false; }        // start in the host's saved on/off state
    const d1 = down ? down[0] : fs[0], d2 = down ? down[1] : false;
    if (down) { if (d1 && !p1) engaged = !engaged; } else engaged = fs[0];
    if (d2 && !p2) {
      const dt = lastTap < 0 ? 0 : (smp - lastTap) / sr;
      if (dt > 0.08 && dt < 4) { tapHz = 1 / dt; tapK = k[0]; }
      lastTap = smp;
    }
    p1 = d1; p2 = d2;
    if (tapK >= 0 && Math.abs(k[0] - tapK) > 0.02) tapHz = 0, tapK = -1;

    inc = (tapHz || 0.1 * Math.pow(60, k[0])) / sr;         // 0.1 .. 6 Hz
    nV = t[0] + 1; mode = t[1]; shape = t[2];
    if (mode === 2) {                                        // flange: 0.3..6 ms, feedback
      baseS = (0.3 + 5.7 * k[2] * k[2]) * sr / 1000;
      depthS = baseS * 0.9 * k[1];
      fbk = 0.7;
    } else {                                                 // chorus / vibrato: 5..25 ms
      baseS = (5 + 20 * k[2]) * sr / 1000;
      depthS = (0.2 + 5.8 * k[1] * k[1]) * sr / 1000 * (mode === 1 ? 0.5 : 1);
      fbk = 0;
    }
    lpC = coef(1500 * Math.pow(10, k[3]));                  // 1.5 .. 15 kHz
    mix = k[4]; level = k[5] * 2;
    if (mode === 1) { dryT = engaged ? 0 : 1; wetT = engaged ? 1 : 0; }
    else { dryT = engaged ? 1 - 0.5 * mix : 1; wetT = engaged ? mix : 0; }
    return [engaged ? 1 : 0, engaged && lfoAt(ph) > 0 ? 1 : 0];
  },

  process(x) {
    smp++;
    ph += inc; if (ph >= 1) { ph -= 1; rA = rB; rB = rand(); }
    baseNow += bC * (baseS - baseNow);
    buf[w & M] = x + fbk * fbS;
    let wet = 0, v0 = 0;
    for (let v = 0; v < nV; v++) {
      const d = baseNow + depthS * 0.5 * (1 + lfoAt(ph + OFF[v]));
      const rp = w - (d < 1 ? 1 : d), i0 = Math.floor(rp), f = rp - i0;
      const tap = buf[i0 & M] * (1 - f) + buf[(i0 + 1) & M] * f;
      if (v === 0) v0 = tap;
      wet += tap;
    }
    wet /= nV === 1 ? 1 : nV === 2 ? 1.4 : 1.7;
    fbS = v0 / (1 + (v0 < 0 ? -v0 : v0) * 0.5);              // one voice feeds back, soft-limited: stays stable
    w = (w + 1) & 0x3fffffff;
    lp += lpC * (wet - lp);
    dryG += sC * (dryT - dryG); wetG += sC * (wetT - wetG);
    return (x * dryG + lp * wetG) * (engaged ? level : 1);
  },
};

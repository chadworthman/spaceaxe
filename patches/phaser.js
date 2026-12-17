// Phaser: up to 12 first-order allpass stages swept by an LFO and/or the pick envelope,
// with feedback. Ports to DaisySP as Phaser-style allpasses + Oscillator + an envelope follower.
//
// Knobs  Rate 0.05..8 Hz · Depth · Feedback · Center 150 Hz..2.4 kHz · Mix · Level
// T1     stages 4 / 8 / 12
// T2     LFO sine / triangle / random (smoothed)
// T3     sweep: LFO / LFO + envelope / envelope only (auto-phase)
// FS1    bypass · FS2 tap tempo (two taps set the rate; turn Rate to go back to the knob)
// LED1   engaged · LED2 LFO

const TAU = 6.283185307179586, MAXST = 12;
const coef = (fc) => 1 - Math.exp(-TAU * fc / sr);
const ap = new Float32Array(MAXST);                         // allpass states (x[n-1] - a*y[n-1] form)
let nSt = 8, fbS = 0, last = 0;
let ph = 0, inc = 0, shape = 0, rTarget = 0, rNow = 0, rA = 0, rB = 0;
let depth = 0.6, fb = 0.3, center = 600, mix = 0.5, level = 1, sweep = 0;
let env = 0;
const envA = coef(60), envR = coef(4);
let wetG = 1, dryG = 1, wetT = 1, dryT = 1;
const sC = coef(30);
let rng = 0x2545f491 | 0;
const rand = () => { rng ^= rng << 13; rng ^= rng >>> 17; rng ^= rng << 5; return (rng | 0) * 4.656612873077393e-10; };

// footswitches: FS1 bypass, FS2 tap tempo
let first = true, engaged = true, p1 = false, p2 = false, smp = 0, lastTap = -1, tapHz = 0, tapK = -1;

return {
  labels: {
    name: 'Phaser',
    defaults: { k: [0.35, 0.6, 0.45, 0.45, 0.5, 0.5], t: [1, 0, 0] },
    knobs: ['Rate', 'Depth', 'Feedback', 'Center', 'Mix', 'Level'],
    toggles: [['4 stage', '8 stage', '12 stage'], ['Sine', 'Triangle', 'Random'], ['LFO', 'LFO + env', 'Envelope']],
    fs: ['Bypass', 'Tap'],
  },

  block(k, t, fs, down) {
    if (first) { engaged = !!fs[0]; first = false; }        // start in the host's saved on/off state
    const d1 = down ? down[0] : fs[0], d2 = down ? down[1] : false;
    if (down) { if (d1 && !p1) engaged = !engaged; } else engaged = fs[0];
    if (d2 && !p2) {                                         // tap tempo
      const dt = lastTap < 0 ? 0 : (smp - lastTap) / sr;
      if (dt > 0.08 && dt < 4) { tapHz = 1 / dt; tapK = k[0]; }
      lastTap = smp;
    }
    p1 = d1; p2 = d2;
    if (tapK >= 0 && Math.abs(k[0] - tapK) > 0.02) tapHz = 0, tapK = -1;   // knob moved: back to the knob

    const hz = tapHz || 0.05 * Math.pow(160, k[0]);        // 0.05 .. 8 Hz
    inc = hz / sr;
    depth = k[1];
    fb = k[2] * 0.9;
    center = 150 * Math.pow(16, k[3]);                       // 150 Hz .. 2.4 kHz
    mix = k[4]; level = k[5] * 2;
    nSt = [4, 8, 12][t[0]]; shape = t[1]; sweep = t[2];
    dryT = engaged ? 1 - mix : 1; wetT = engaged ? mix : 0;
    return [engaged ? 1 : 0, engaged && (shape === 2 ? rNow > 0 : ph < 0.5) ? 1 : 0];
  },

  process(x) {
    smp++;
    // LFO, -1..1
    ph += inc; if (ph >= 1) { ph -= 1; rA = rB; rB = rand(); }
    let lfo;
    if (shape === 0) lfo = Math.sin(TAU * ph);
    else if (shape === 1) lfo = ph < 0.5 ? 4 * ph - 1 : 3 - 4 * ph;
    else { const s = ph * ph * (3 - 2 * ph); lfo = rA + (rB - rA) * s; }
    rNow = lfo;
    // pick envelope, 0..1
    const ax = x < 0 ? -x : x;
    env += (ax > env ? envA : envR) * (ax - env);
    const e = Math.min(1, env * 6);
    const mod = sweep === 0 ? lfo : sweep === 1 ? 0.6 * lfo + 1.2 * e - 0.4 : 2 * e - 1;

    // sweep in octaves: ±2.5 at full depth
    let f = center * Math.pow(2, 2.5 * depth * mod);
    f = f < 40 ? 40 : f > 7000 ? 7000 : f;
    const w = Math.PI * f / sr, tn = w * (1 + w * w * 0.3333333);   // tan(w), good to ~7 kHz
    const a = (tn - 1) / (tn + 1);

    let y = x + fb * last / (1 + (last < 0 ? -last : last) * 0.6);   // soft-limited feedback
    for (let i = 0; i < nSt; i++) {                          // y = a*x + s; s = x - a*y
      const o = a * y + ap[i];
      ap[i] = y - a * o;
      y = o;
    }
    last = y;

    dryG += sC * (dryT - dryG); wetG += sC * (wetT - wetG);
    const mk = 1 / Math.max(0.85, Math.sqrt(dryG * dryG + wetG * wetG));   // fills the notch dip, at most +1.4 dB (1/max(dry, wet) was up to +4.4 dB, and in-phase peaks went to full scale)
    return (x * dryG + y * wetG) * (engaged ? level * mk : 1);
  },
};

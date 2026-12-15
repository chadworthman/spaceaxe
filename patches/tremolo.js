// Tremolo: amplitude, harmonic (low and high bands pulse in opposition) or opto-style
// (slow-attack, slower-release cell). Ports to DaisySP as Oscillator + Svf + gain.
//
// Knobs  Rate 0.5..15 Hz · Depth · Shape (sine -> square) · Bias (long/short pulse) · Tone · Level
// T1     Amplitude / Harmonic / Opto
// T2     note value for tap tempo: 1/4 / 1/8 / 1/8 triplet
// T3     feel: straight / swing / random (each pulse a random depth)
// FS1    bypass · FS2 tap tempo
// LED1   engaged · LED2 pulses with the tremolo

const TAU = 6.283185307179586;
const coef = (fc) => 1 - Math.exp(-TAU * fc / sr);
let ph = 0, inc = 0, depth = 0.6, shp = 0, bias = 0.5, level = 1, mode = 0, feel = 0;
let gNow = 1, cell = 1, rDepth = 1, beatOdd = false;
let lpS = 0, toneLp = 0, toneC = 1;
const xoC = coef(700), oA = coef(40), oR = coef(8);         // harmonic crossover; opto cell
let dryG = 1, dryT = 1;
const sC = coef(30);
let rng = 0x1b873593 | 0;
const rand01 = () => { rng ^= rng << 13; rng ^= rng >>> 17; rng ^= rng << 5; return (rng >>> 0) / 4294967296; };

let first = true, engaged = true, p1 = false, p2 = false, smp = 0, lastTap = -1, tapHz = 0, tapK = -1;

// LFO 0..1 (1 = full volume). Shape morphs sine -> square; bias moves the duty cycle.
const wave = (p) => {
  const q = p < bias ? 0.5 * p / bias : 0.5 + 0.5 * (p - bias) / (1 - bias);   // duty warp
  const s = 0.5 + 0.5 * Math.cos(TAU * q);
  const k = 1 + shp * 12;                                    // soft-clip toward a square
  const c = Math.tanh(k * (s - 0.5)) / Math.tanh(k * 0.5);
  return 0.5 + 0.5 * c;
};

return {
  labels: {
    name: 'Tremolo',
    defaults: { k: [0.45, 0.6, 0.2, 0.5, 0.8, 0.5], t: [0, 0, 0] },
    knobs: ['Rate', 'Depth', 'Shape', 'Bias', 'Tone', 'Level'],
    toggles: [['Amplitude', 'Harmonic', 'Opto'], ['1/4', '1/8', '1/8T'], ['Straight', 'Swing', 'Random']],
    fs: ['Bypass', 'Tap'],
  },

  block(k, t, fs, down) {
    if (first) { engaged = !!fs[0]; first = false; }        // start in the host's saved on/off state
    const d1 = down ? down[0] : fs[0], d2 = down ? down[1] : false;
    if (down) { if (d1 && !p1) engaged = !engaged; } else engaged = fs[0];
    if (d2 && !p2) {
      const dt = lastTap < 0 ? 0 : (smp - lastTap) / sr;
      if (dt > 0.15 && dt < 3) { tapHz = 1 / dt; tapK = k[0]; }
      lastTap = smp;
    }
    p1 = d1; p2 = d2;
    if (tapK >= 0 && Math.abs(k[0] - tapK) > 0.02) tapHz = 0, tapK = -1;

    const hz = tapHz ? tapHz * [1, 2, 3][t[1]] : 0.5 * Math.pow(30, k[0]);   // 0.5 .. 15 Hz
    inc = hz / sr;
    depth = k[1]; shp = k[2]; bias = 0.2 + 0.6 * k[3];
    toneC = coef(1000 * Math.pow(16, k[4]));                 // 1 .. 16 kHz
    level = k[5] * 2; mode = t[0]; feel = t[2];
    dryT = engaged ? 0 : 1;
    return [engaged ? 1 : 0, engaged && gNow > 0.6 ? 1 : 0];
  },

  process(x) {
    smp++;
    // swing: alternate pulses 2/3 and 1/3 long
    const step = feel === 1 ? inc * (beatOdd ? 1.5 : 0.75) : inc;
    ph += step;
    if (ph >= 1) { ph -= 1; beatOdd = !beatOdd; rDepth = feel === 2 ? 0.3 + 0.7 * rand01() : 1; }
    const lfo = wave(ph);                                   // 0..1
    const d = depth * rDepth;
    let g = 1 - d * (1 - lfo);
    if (mode === 2) { cell += (g < cell ? oA : oR) * (g - cell); g = cell; }   // opto lag
    gNow = g;

    let y;
    if (mode === 1) {                                        // harmonic: bands in opposition
      lpS += xoC * (x - lpS);
      const lo = lpS, hi = x - lpS, g2 = 1 - d * lfo;
      y = lo * g + hi * g2;
    } else y = x * g;
    toneLp += toneC * (y - toneLp);
    dryG += sC * (dryT - dryG);
    return x * dryG + toneLp * (1 - dryG) * level;
  },
};

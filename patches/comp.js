// Compressor: opto, VCA or FET character, knee, sidechain low cut, parallel blend, FS2 limit.
// Feed-forward design: level detector -> gain computer (dB, soft knee) -> attack/release smoothing.
// Ports to DaisySP as daisysp::Compressor (or this detector, line for line).
//
// Knobs  Sustain (threshold + ratio) · Attack 0.3..60 ms · Release 40 ms..1.2 s · Tone · Level · Blend (dry)
// T1     Opto (slow, program-dependent) / VCA (clean, precise) / FET (fast, bright, a little grit)
// T2     knee: Soft / Medium / Hard
// T3     sidechain low cut: Off / 100 Hz / 250 Hz (keeps the low strings from pumping)
// FS1    bypass · FS2 limit (ratio to 20:1)
// LED1   engaged · LED2 lit while compressing more than 3 dB

const TAU = 6.283185307179586;
const coef = (fc) => 1 - Math.exp(-TAU * fc / sr);
const tc = (ms) => 1 - Math.exp(-1 / (ms * 0.001 * sr));
let thr = -20, ratio = 4, knee = 6, atkC = tc(5), relC = tc(200), level = 1, blend = 0, mode = 1, scHp = 0;
let scX = 0, scY = 0, scR = 1;
let det = 0, grDb = 0, opto = 0, toneLp = 0, toneC = 1, tilt = 0;
let first = true, engaged = true, limit = false, p1 = false, p2 = false;

return {
  labels: {
    name: 'Comp',
    defaults: { k: [0.5, 0.35, 0.45, 0.5, 0.5, 0], t: [0, 0, 1] },
    knobs: ['Sustain', 'Attack', 'Release', 'Tone', 'Level', 'Blend'],
    toggles: [['Opto', 'VCA', 'FET'], ['Soft knee', 'Medium', 'Hard knee'], ['SC full', 'SC 100', 'SC 250']],
    fs: ['Bypass', 'Limit'],
  },

  block(k, t, fs, down) {
    if (first) { engaged = !!fs[0]; first = false; }        // start in the host's saved on/off state
    const d1 = down ? down[0] : fs[0], d2 = down ? down[1] : false;
    if (down) { if (d1 && !p1) engaged = !engaged; if (d2 && !p2) limit = !limit; }
    else { engaged = fs[0]; limit = !fs[1]; }
    p1 = d1; p2 = d2;
    mode = t[0];
    thr = -6 - 40 * k[0];                                     // -6 .. -46 dB
    ratio = limit ? 20 : 2 + 8 * k[0];                        // more sustain = more squash
    knee = [12, 6, 0.5][t[1]];
    const aMs = 0.3 * Math.pow(200, k[1]) * [3, 1, 0.4][mode];
    const rMs = 40 * Math.pow(30, k[2]) * [1.6, 1, 0.7][mode];
    atkC = tc(aMs); relC = tc(rMs);
    scR = 1 - TAU * [10, 100, 250][t[2]] / sr;
    tilt = (k[3] - 0.5) * 2;                                  // dark .. bright
    toneC = coef(2500);
    // make-up gain: what the gain computer takes off a typical playing level (detector at -16 dBFS), so Level is
    // ~unity at noon. (Matching a 0 dBFS signal instead made it +15 dB too hot and pushed transients to full scale.)
    const makeup = Math.pow(10, Math.max(0, -16 - thr) * (1 - 1 / ratio) / 20);
    level = k[4] * 2 * makeup;
    blend = k[5];
    return [engaged ? 1 : 0, engaged && grDb < -3 ? 1 : 0];
  },

  process(x) {
    if (!engaged) return x;
    // sidechain: low-cut copy of the input, peak/RMS-ish detector
    const s = x - scX + scR * scY; scX = x; scY = s;
    const a = s < 0 ? -s : s;
    det += (a > det ? 0.2 : 0.0005) * (a - det);
    const lv = 20 * Math.log10(det + 1e-9);
    // gain computer with a soft knee
    const over = lv - thr;
    let tgt = 0;
    if (2 * over > knee) tgt = (thr + over / ratio) - lv;
    else if (2 * over > -knee) { const q = over + knee / 2; tgt = (1 / ratio - 1) * q * q / (2 * knee); }
    // smoothing: attack when gain must drop, release when it recovers; opto release slows as it recovers
    if (tgt < grDb) grDb += atkC * (tgt - grDb);
    else { const r = mode === 0 ? relC * (0.35 + 0.65 * Math.min(1, -grDb / 6)) : relC; grDb += r * (tgt - grDb); }
    let y = x * Math.pow(10, grDb / 20);
    if (mode === 2) y = y / (1 + 0.08 * Math.abs(y * 4));     // FET: a touch of grit
    // tone: tilt around 2.5 kHz
    toneLp += toneC * (y - toneLp);
    y = toneLp + (y - toneLp) * (1 + tilt);
    y = y * level * (1 - blend) + x * blend;
    // transients that beat the attack: a soft knee from -3 dBFS, so they round off instead of hitting the clamp
    const m = y < 0 ? -y : y;
    return m > 0.7 ? (y < 0 ? -1 : 1) * (0.7 + 0.3 * Math.tanh((m - 0.7) / 0.3)) : y;
  },
};

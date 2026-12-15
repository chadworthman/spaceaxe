// Rotary speaker: a valve-style preamp, then a crossover into a spinning horn (doppler +
// amplitude) and a spinning drum (mostly amplitude), each with its own inertia.
// Ports to DaisySP as Svf crossover + DelayLine + phase accumulators.
//
// Knobs  Slow 0.3..1.5 Hz · Fast 4..8 Hz · Accel (ramp time) · Balance horn/drum · Drive · Level
// T1     mic: close / mid / far (less doppler, more room blur)
// T2     tone: dark / normal / bright
// T3     slow position: chorale (slow) / brake (stops) / chorale with a fast horn
// FS1    bypass · FS2 slow / fast (ramps like the real thing)
// LED1   engaged · LED2 flashes with the horn

const TAU = 6.283185307179586;
const coef = (fc) => 1 - Math.exp(-TAU * fc / sr);
const SZ = 2048, M = SZ - 1;                                 // ~40 ms at 48 kHz
const hBuf = new Float32Array(SZ), dBuf = new Float32Array(SZ);
let w = 0;
let hPh = 0, dPh = 0.37, hHz = 0.8, dHz = 0.7;              // horn/drum phase and speed
let fast = false, slowHz = 0.8, fastHz = 6.5, accel = 1, bal = 0.5, drive = 1, level = 1;
let mic = 1, tone = 1, rest = 0;
let lo1 = 0, lo2 = 0, toneLp = 0, toneC = 1;
const xoC = coef(800);
let dryG = 1, dryT = 1;
const sC = coef(30);

let first = true, engaged = true, p1 = false, p2 = false;
const rd = (b, d) => { const p = w - d, i = Math.floor(p), f = p - i; return b[i & M] * (1 - f) + b[(i + 1) & M] * f; };   // fractional read

return {
  labels: {
    name: 'Rotary',
    defaults: { k: [0.4, 0.55, 0.4, 0.5, 0.25, 0.5], t: [1, 1, 0] },
    knobs: ['Slow', 'Fast', 'Accel', 'Balance', 'Drive', 'Level'],
    toggles: [['Mic close', 'Mic mid', 'Mic far'], ['Dark', 'Normal', 'Bright'], ['Chorale', 'Brake', 'Horn fast']],
    fs: ['Bypass', 'Slow/Fast'],
  },

  block(k, t, fs, down) {
    if (first) { engaged = !!fs[0]; first = false; }        // start in the host's saved on/off state
    const d1 = down ? down[0] : fs[0], d2 = down ? down[1] : fs[1];
    if (down) { if (d1 && !p1) engaged = !engaged; if (d2 && !p2) fast = !fast; }
    else { engaged = fs[0]; fast = !fs[1]; }
    p1 = d1; p2 = d2;
    slowHz = 0.3 + 1.2 * k[0];
    fastHz = 4 + 4 * k[1];
    accel = 0.2 + 3.8 * k[2] * k[2];                         // seconds to reach the new speed
    bal = k[3]; drive = 1 + 12 * k[4] * k[4]; level = k[5] * 2;
    mic = t[0]; rest = t[2];
    toneC = coef([3500, 7000, 14000][t[1]]);
    dryT = engaged ? 0 : 1;
    return [engaged ? 1 : 0, engaged && hPh < 0.15 ? 1 : 0];
  },

  process(x) {
    // speeds ramp toward target; the drum is heavier (about 2.5x slower to change)
    const hT = fast || rest === 2 ? (rest === 2 && !fast ? fastHz * 0.8 : fastHz) : rest === 1 ? 0 : slowHz;
    const dT = fast ? fastHz * 0.88 : rest === 1 ? 0 : slowHz * 0.85;
    const r = 1 / (accel * sr);
    hHz += (hT - hHz) * r * 3; dHz += (dT - dHz) * r * 1.2;
    hPh += hHz / sr; if (hPh >= 1) hPh -= 1;
    dPh += dHz / sr; if (dPh >= 1) dPh -= 1;

    // preamp: soft valve-ish clip, level-compensated
    const pre = Math.tanh(x * drive) / Math.sqrt(drive);

    // crossover (2-pole low/high)
    lo1 += xoC * (pre - lo1); lo2 += xoC * (lo1 - lo2);
    const lo = lo2, hi = pre - lo2;

    const sH = Math.sin(TAU * hPh), cH = Math.cos(TAU * hPh);
    const sD = Math.sin(TAU * dPh);
    const dopp = [0.55, 0.4, 0.25][mic] * sr / 1000;         // horn doppler excursion
    const amH = [0.55, 0.4, 0.3][mic], amD = [0.35, 0.28, 0.2][mic];

    hBuf[w & M] = hi; dBuf[w & M] = lo;
    // horn: direct tap with doppler + a reflection tap 180 degrees round
    const base = 2 + dopp;
    const h1 = rd(hBuf, base + dopp * sH) * (1 + amH * cH);
    const h2 = rd(hBuf, base + 6 + dopp * -sH) * (1 - amH * cH) * 0.35;
    const dr = rd(dBuf, 3 + 0.08 * dopp * sD) * (1 + amD * sD);
    w = (w + 1) & 0x3fffffff;

    let y = (h1 + h2) * (0.5 + bal) * 0.8 + dr * (1.5 - bal) * 0.8;
    toneLp += toneC * (y - toneLp);
    dryG += sC * (dryT - dryG);
    return x * dryG + toneLp * (1 - dryG) * level;
  },
};

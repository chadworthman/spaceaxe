// Pegasus: a transparent, clean-blend overdrive. A clean path runs beside a mid-humped drive path with
// soft diodes; one Gain knob turns drive up while easing the clean down (ganged, so it never vanishes).
// Active treble, lots of output, and an 18 V-style headroom ceiling. Our own implementation.
// Ports to DaisySP as one-pole filters + soft clippers; let -> class member, process -> Process(float).
//
// Knobs  Gain · Treble · Output · Bass · Clean (trims the clean blend) · Mid (hump)
// T1     clipping: Germanium / Silicon / Op-amp (no diodes: a clean boost)
// T2     treble: Smooth / Stock / Bright
// T3     headroom: 9 V / 18 V / 24 V
// FS1    bypass · FS2 boost (+6 dB)
// LED1   engaged · LED2 boost

const TAU = 6.283185307179586;
const coef = (fc) => 1 - Math.exp(-TAU * fc / sr);
const aaC = 1 - Math.exp(-TAU * 9000 / (2 * sr));           // anti-alias around the 2x clipper
let drive = 1, cleanG = 1, out = 1, trebG = 1, bassG = 1, hump = 0, clip = 0, head = 1, boostT = 1, boostG = 1;
let dcX = 0, dcY = 0;
const dcR = 1 - TAU * 20 / sr;
let dHp = 0, dHpC = coef(600), dLp = 0, dLpC = coef(3800);  // drive path: lows out, top softened (the hump)
let aa1 = 0, aa2 = 0, xPrev = 0;
let trLp = 0, trC = coef(1600), bsLp = 0, bsC = coef(140), m1 = 0, m2 = 0;
const m1C = coef(450), m2C = coef(1900), sC = coef(30);
let first = true, engaged = true, boostOn = false, p1 = false, p2 = false;

function diode(v) {
  if (clip === 0) return v / Math.pow(1 + Math.pow(Math.abs(v), 2.2), 1 / 2.2) * 0.42;   // germanium: soft, low knee
  if (clip === 1) return Math.tanh(v * 1.4) * 0.62;                                     // silicon: firmer, higher
  return v > 2.5 ? 2.5 : v < -2.5 ? -2.5 : v;                                          // op-amp: no diodes
}
function stage(x) {                                             // one 2x-rate sample of the drive path
  aa1 += aaC * (x - aa1);
  const v = diode(aa1 * drive);
  aa2 += aaC * (v - aa2);
  return aa2;
}

return {
  labels: {
    name: 'Pegasus',
    defaults: { k: [0.35, 0.5, 0.5, 0.5, 0.5, 0.5], t: [0, 1, 1] },
    knobs: ['Gain', 'Treble', 'Output', 'Bass', 'Clean', 'Mid'],
    toggles: [['Germanium', 'Silicon', 'Op-amp'], ['Smooth', 'Stock', 'Bright'], ['9 V', '18 V', '24 V']],
    fs: ['Bypass', 'Boost'],
  },

  block(k, t, fs, down) {
    if (first) { engaged = !!fs[0]; first = false; }        // start in the host's saved on/off state
    const d1 = down ? down[0] : fs[0], d2 = down ? down[1] : false;
    if (down) { if (d1 && !p1) engaged = !engaged; if (d2 && !p2) boostOn = !boostOn; }
    else engaged = fs[0];
    p1 = d1; p2 = d2;
    const g = k[0];
    drive = 1 + 90 * g * g;                                   // ganged: drive up ...
    cleanG = (1 - 0.75 * g) * 2 * k[4];                       // ... clean down, never to zero
    trebG = Math.pow(10, (k[1] - 0.5) * 20 / 20);             // ±10 dB active treble
    trC = coef([1100, 1600, 2400][t[1]]);
    bassG = Math.pow(10, (k[3] - 0.5) * 18 / 20);             // ±9 dB
    hump = k[5] * 1.6;
    clip = t[0];
    head = [0.55, 1, 1.35][t[2]];                             // supply rail, as a soft ceiling
    out = k[2] * k[2] * 2;                                    // about unity at noon, up to +6 dB (+12 with boost)
    boostT = boostOn ? 2 : 1;
    return [engaged ? 1 : 0, engaged && boostOn ? 1 : 0];
  },

  process(x) {
    if (!engaged) return x;
    boostG += sC * (boostT - boostG);
    // drive path: lows cut before the diodes, then a softened top
    dHp += dHpC * (x - dHp);
    const into = x - dHp;
    const y0 = stage(0.5 * (xPrev + into)), y1 = stage(into);
    xPrev = into;
    dLp += dLpC * (0.5 * (y0 + y1) - dLp);
    // sum with the clean path, then the mid hump, bass and active treble
    let y = x * cleanG + dLp * 0.75;                          // drive path: about +3 dB over bypass at the defaults
    m1 += m1C * (y - m1); m2 += m2C * (y - m2);
    y += (m2 - m1) * hump;
    bsLp += bsC * (y - bsLp); y += bsLp * (bassG - 1);
    trLp += trC * (y - trLp); y = trLp + (y - trLp) * trebG;
    // output stage: level, boost, and the headroom ceiling
    y *= out * boostG;
    y = head * Math.tanh(y / head);
    const d = y - dcX + dcR * dcY; dcX = y; dcY = d;
    return d;
  },
};

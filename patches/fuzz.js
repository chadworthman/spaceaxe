// Fuzz: silicon, germanium or two-stage "pile" fuzz, a scooped tone stack, bias for sputter,
// and an octave-up blend. The clipping runs at 2x oversampling to keep the top end smooth.
// Ports to DaisySP as one-pole filters + soft clippers (or daisysp::Overdrive for the stages).
//
// Knobs  Fuzz · Tone (dark .. bright, through a mid scoop) · Level · Bias (sputter) · Octave · Blend (dry)
// T1     Silicon / Germanium / Pile (two cascaded stages, the big sustaining fuzz)
// T2     mids: Scoop / Flat / Push
// T3     low end: Tight / Full / Huge
// FS1    bypass · FS2 octave on/off
// LED1   engaged · LED2 octave

const TAU = 6.283185307179586;
const coef = (fc) => 1 - Math.exp(-TAU * fc / sr);
const coef2 = (fc) => 1 - Math.exp(-TAU * fc / (2 * sr));   // for the 2x-rate stages
let gain = 50, level = 0.5, bias = 0, octMix = 0, blend = 0, type = 0, mids = 0, low = 1;
let hpX = 0, hpY = 0, hpR = 0.99;                            // input coupling (low end)
let s1 = 0, s2 = 0, ic = 0, icC = coef2(1000);             // interstage low-pass (pile)
let aa1 = 0, aa2 = 0, aaC = coef2(9000);                   // anti-alias around the clipper
let xPrev = 0, dcX = 0, dcY = 0, dcR = 1 - TAU * 15 / sr;
let tLp = 0, tHp = 0, tLpC = coef(450), tHpC = coef(1100), tone = 0.5;
let oHX = 0, oHY = 0, octHp = 1 - TAU * 200 / sr;
let env = 0, gateG = 1;
const envC = coef(30), gC = coef(80);
let first = true, engaged = true, octOn = true, p1 = false, p2 = false;

// soft clippers: silicon = harder, symmetric; germanium = softer, asymmetric with bias
const clipSi = (v) => v / Math.pow(1 + Math.pow(Math.abs(v), 2.5), 0.4);
const clipGe = (v) => (v > 0 ? Math.tanh(v) : -0.75 * Math.tanh(-v * 1.3));

function stage(v) {
  if (type === 1) return clipGe(v + bias * 0.6) - clipGe(bias * 0.6);
  return clipSi(v + bias * 0.3) - clipSi(bias * 0.3);
}
function nonlin(x) {                                          // one 2x-rate sample
  aa1 += aaC * (x - aa1);
  let v = stage(aa1 * gain);
  if (type === 2) { ic += icC * (v - ic); v = stage((v - 0.35 * ic) * 8); }   // second stage, mid-heavy coupling
  aa2 += aaC * (v - aa2);
  return aa2;
}

return {
  labels: {
    name: 'Fuzz',
    defaults: { k: [0.65, 0.5, 0.5, 0.15, 0, 0], t: [2, 0, 1] },
    knobs: ['Fuzz', 'Tone', 'Level', 'Bias', 'Octave', 'Blend'],
    toggles: [['Silicon', 'Germanium', 'Pile'], ['Scoop', 'Flat', 'Push'], ['Tight', 'Full', 'Huge']],
    fs: ['Bypass', 'Octave'],
  },

  block(k, t, fs, down) {
    if (first) { engaged = !!fs[0]; first = false; }        // start in the host's saved on/off state
    const d1 = down ? down[0] : fs[0], d2 = down ? down[1] : fs[1];
    if (down) { if (d1 && !p1) engaged = !engaged; if (d2 && !p2) octOn = !octOn; }
    else { engaged = fs[0]; octOn = fs[1]; }
    p1 = d1; p2 = d2;
    gain = 2 + 300 * k[0] * k[0];
    tone = k[1];
    level = k[2] * k[2] * 4;                                 // about unity at noon
    bias = k[3];
    octMix = k[4];
    blend = k[5];
    type = t[0]; mids = t[1];
    hpR = 1 - TAU * [260, 110, 45][t[2]] / sr;
    return [engaged ? 1 : 0, engaged && octOn && octMix > 0.02 ? 1 : 0];
  },

  process(x) {
    if (!engaged) return x;
    // input coupling sets how much low end reaches the clipper
    const h = x - hpX + hpR * hpY; hpX = x; hpY = h;
    // 2x oversampled clipper: linear-interpolated midpoint, then the current sample
    const y0 = nonlin(0.5 * (xPrev + h)), y1 = nonlin(h);
    xPrev = h;
    let y = 0.5 * (y0 + y1);
    // octave up: full-wave rectified, high-passed (the classic ring above the note)
    if (octOn && octMix > 0) {
      const r = (y < 0 ? -y : y) * 2 - 0.6;
      const o = r - oHX + octHp * oHY; oHX = r; oHY = o;
      y = y * (1 - 0.5 * octMix) + o * octMix * 0.8;
    }
    // bias starves the circuit: notes sputter and gate as they decay
    const a = x < 0 ? -x : x;
    env += envC * (a - env);
    const thr = bias * bias * 0.02;
    gateG += gC * ((env > thr ? 1 : (thr > 0 ? env / thr : 1) ** 3) - gateG);
    y *= gateG;
    // tone: low-pass and high-pass paths crossfaded; the mids switch fills or deepens the scoop
    tLp += tLpC * (y - tLp); tHp += tHpC * (y - tHp);
    const hi = y - tHp;
    let out = tLp * (1 - tone) + hi * tone;
    out += [0, 0.35, 0.8][mids] * (tHp - tLp);                 // the band between the two corners
    const d = out - dcX + dcR * dcY; dcX = out; dcY = d;
    return d * level * 0.28 + x * blend;                       // saturated, so the level is ~fixed: about -20 dBFS RMS at noon
  },
};

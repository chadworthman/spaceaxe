// Herzog: our take on the 1960s Winnipeg tube-preamp distortion (two 12AX7 stages, Gar Gillies and
// Randy Bachman's raspy "woman tone"). Not a transistor fuzz: each stage is a triode model (soft into
// cutoff, hard into grid conduction, so it's asymmetric and rich in even harmonics), with a coupling
// cap between stages whose bias shift makes the note sag and bloom when you dig in. Our own design.
// Ports to DaisySP as one-pole filters + soft clippers; the clipping runs at 2x.
//
// Knobs  Drive · Tone · Level · Body (low end into stage 2) · Rasp (blocking: the note sputters and gates as it decays) · Blend (dry)
// T1     stages: One (gritty preamp) / Two (the classic) / Hot (two, cranked into each other)
// T2     voice: Dark / Normal / Bright (cathode bypass treble)
// T3     sag: Off / Some / Lots (supply sag: softer attack, compressed sustain)
// FS1    bypass · FS2 boost (+8 dB into the first stage)
// LED1   engaged · LED2 boost

const TAU = 6.283185307179586;
const coef = (fc) => 1 - Math.exp(-TAU * fc / sr);
const coef2 = (fc) => 1 - Math.exp(-TAU * fc / (2 * sr));   // for the 2x-rate stages
let drive = 20, level = 0.5, body = 0.5, rasp = 0, blend = 0, stages = 1, bright = 1, sagAmt = 0, boost = 1;
let hpX = 0, hpY = 0, hpR = 1 - TAU * 90 / sr;              // input coupling
let bX = 0, bY = 0, bR = 1 - TAU * 160 / sr;                // cathode bypass shelf (Bright)
let cX = 0, cY = 0, cR = 1 - TAU * 120 / sr;                // interstage coupling cap (Body)
let shift = 0, block = 0.35;                                 // the coupling cap's bias shift (blocking)
const shC = coef2(400), shRel = coef2(3);                     // grid conduction charges it fast; it bleeds off slowly
let aa1 = 0, aa2 = 0, aaC = coef2(10000);
let xPrev = 0, dcX = 0, dcY = 0, dcR = 1 - TAU * 12 / sr;
let tLp = 0, tLpC = coef(3000), tLp2 = 0;
let sag = 1, sEnv = 0;
const sEnvC = coef(8), sagA = coef(30), sagR = coef(4);
let first = true, engaged = true, boostOn = false, p1 = false, p2 = false;

// a 12AX7 stage, inverting. Positive input = grid conduction: hard knee. Negative = toward cutoff: soft, later.
function triode(v) {
  return v > 0 ? -(v / Math.pow(1 + Math.pow(v * 1.6, 3), 1 / 3)) / 1.6 * 1.25 : -Math.tanh(v * 0.7) / 0.7 * 0.9;
}
function nonlin(x) {                                          // one 2x-rate sample
  aa1 += aaC * (x - aa1);
  let v = triode(aa1 * drive * boost * sag);
  if (stages > 0) {
    const c = v - cX + cR * cY; cX = v; cY = c;              // coupling cap: Body sets how much low end passes
    const vv = c * (1 + body) + (v - c) * body * 0.6;
    // grid conduction: positive peaks charge the cap and push stage 2 toward cutoff. As the note decays the
    // bias outlasts it, so only the peaks get through: the sputter. Rasp sets how far it pushes.
    shift += (vv > shift ? shC : shRel) * ((vv > 0 ? vv : 0) - shift);
    const g2 = stages === 2 ? 18 : 6, bias = rasp * 0.45;
    v = triode((vv - shift * block - bias) * g2) - triode(-bias * g2);
  }
  aa2 += aaC * (v - aa2);
  return aa2;
}

return {
  labels: {
    name: 'Herzog',
    defaults: { k: [0.55, 0.55, 0.5, 0.5, 0.15, 0], t: [1, 1, 1] },
    knobs: ['Drive', 'Tone', 'Level', 'Body', 'Rasp', 'Blend'],
    toggles: [['One', 'Two', 'Hot'], ['Dark', 'Normal', 'Bright'], ['No sag', 'Sag', 'Lots']],
    fs: ['Bypass', 'Boost'],
  },

  block(k, t, fs, down) {
    if (first) { engaged = !!fs[0]; boostOn = !!fs[1]; first = false; }
    const d1 = down ? down[0] : fs[0], d2 = down ? down[1] : fs[1];
    if (down) { if (d1 && !p1) engaged = !engaged; if (d2 && !p2) boostOn = !boostOn; }
    else { engaged = fs[0]; boostOn = fs[1]; }
    p1 = d1; p2 = d2;
    drive = 0.6 + 40 * k[0] * k[0];
    tLpC = coef(1200 * Math.pow(8, k[1]));                   // 1.2 .. 9.6 kHz
    level = k[2] * k[2] * 4;
    body = k[3]; rasp = k[4] * k[4]; blend = k[5]; block = 0.25 + 0.3 * k[4];
    stages = t[0]; bright = [0, 0.6, 1.6][t[1]]; sagAmt = [0, 0.35, 0.7][t[2]];
    boost = boostOn ? 2.5 : 1;
    return [engaged ? 1 : 0, engaged && boostOn ? 1 : 0];
  },

  process(x) {
    if (!engaged) return x;
    let h = x - hpX + hpR * hpY; hpX = x; hpY = h;
    const hb = h - bX + bR * bY; bX = h; bY = hb;            // highs above ~160 Hz get the cathode lift
    h += hb * bright;
    // supply sag: a hard hit pulls the gain down a little, and it recovers slowly
    const a = x < 0 ? -x : x;
    sEnv += sEnvC * (a - sEnv);
    const want = 1 / (1 + sagAmt * 12 * sEnv);
    sag += (want < sag ? sagA : sagR) * (want - sag);
    const y0 = nonlin(0.5 * (xPrev + h)), y1 = nonlin(h);
    xPrev = h;
    let y = 0.5 * (y0 + y1);
    tLp += tLpC * (y - tLp); tLp2 += tLpC * (tLp - tLp2);    // two poles: the plate load and the cable
    const d = tLp2 - dcX + dcR * dcY; dcX = tLp2; dcY = d;
    return d * level * (stages ? 0.1 : 0.35) + x * blend;     // about unity at noon
  },
};

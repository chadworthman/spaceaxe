// Drive: boost, overdrive or distortion, with a footswitchable boost on FS2.
// Hothouse patch: function body, called once with `sr`. Returns { labels, block(k, t, fs, down), process(x) }.
//   k[0..5] knobs 0..1 · t[0..2] toggles 0/1/2 · fs[0..1] latched state · down[0..1] held now
// Ports to DaisySP as one-pole/biquad filters + soft clippers; let -> class member, process -> Process(float).
//
// Knobs  Drive · Tone · Level (unity at noon) · Bass · Mid · Boost (FS2 boost amount, up to +15 dB)
// T1     Boost (clean gain) / Overdrive (mid-hump, soft clipping) / Distortion (high gain, hard clipping)
// T2     clipping: Soft / Hard / Asym
// T3     FS2 boost voice: Clean / Treble / Mid
// FS1    bypass · FS2 boost on/off
// LED1   engaged · LED2 boost

const TAU = 6.283185307179586;
const coef = (fc) => 1 - Math.exp(-TAU * fc / sr);
let type = 1, clip = 0, bVoice = 0, gain = 1, level = 1, boostDb = 0, bassG = 1, midG = 1;
let hpX = 0, hpY = 0, hpR = 1 - TAU * 720 / sr;            // overdrive: lows bypass the clipper
let pre1 = 0, preC = coef(5000), xPrev = 0, aa1 = 0, aa2 = 0;
const aaC = 1 - Math.exp(-TAU * 9000 / (2 * sr));
let tLp = 0, toneC = coef(3000), bLp = 0, bC = coef(150), mLp1 = 0, mLp2 = 0, m1C = coef(400), m2C = coef(1600);
let dcX = 0, dcY = 0;
const dcR = 1 - TAU * 15 / sr;
let bsLp = 0, bsC = coef(1000), boostG = 1, boostT = 1;
const sC = coef(30);
let first = true, engaged = true, boostOn = false, p1 = false, p2 = false;

function clipper(v) {
  if (clip === 0) return Math.tanh(v);
  if (clip === 1) return v > 1 ? 1 : v < -1 ? -1 : v - (v * v * v) / 27 * 0.0;   // hard knee
  return v > 0 ? Math.tanh(v) : -0.6 * Math.tanh(-v * 1.8);  // asymmetric
}
function stage(x) {                                           // one 2x-rate sample
  aa1 += aaC * (x - aa1);
  let v = aa1 * gain;
  v = type === 0 ? v / (1 + 0.15 * Math.abs(v)) : clipper(v); // boost only rounds off at the extremes
  aa2 += aaC * (v - aa2);
  return aa2;
}

return {
  labels: {
    name: 'Drive',
    defaults: { k: [0.4, 0.55, 0.5, 0.5, 0.5, 0.5], t: [1, 0, 0] },
    knobs: ['Drive', 'Tone', 'Level', 'Bass', 'Mid', 'Boost'],
    toggles: [['Boost', 'Overdrive', 'Distortion'], ['Soft', 'Hard', 'Asym'], ['Clean', 'Treble', 'Mid']],
    fs: ['Bypass', 'Boost'],
  },

  block(k, t, fs, down) {
    if (first) { engaged = !!fs[0]; first = false; }        // start in the host's saved on/off state
    const d1 = down ? down[0] : fs[0], d2 = down ? down[1] : false;
    if (down) { if (d1 && !p1) engaged = !engaged; if (d2 && !p2) boostOn = !boostOn; }
    else { engaged = fs[0]; boostOn = !fs[1]; }
    p1 = d1; p2 = d2;
    type = t[0]; clip = t[1]; bVoice = t[2];
    // Drive range per type; Level is unity at noon and compensates for the gain
    gain = type === 0 ? 1 + 5 * k[0] : type === 1 ? 1 + 40 * k[0] * k[0] : 4 + 300 * k[0] * k[0];
    level = k[2] * 2 / (type === 0 ? 1 : Math.sqrt(gain) * (type === 2 ? 0.55 : 0.8));
    hpR = 1 - TAU * (type === 1 ? 720 : 30) / sr;
    toneC = coef(type === 2 ? 900 * Math.pow(10, k[1]) : 1200 * Math.pow(10, k[1]));
    bassG = Math.pow(10, (k[3] - 0.5) * 18 / 20);           // ±9 dB
    midG = Math.pow(10, (k[4] - 0.5) * 18 / 20);
    boostDb = k[5] * 15;
    bsC = coef(bVoice === 1 ? 1500 : 800);
    boostT = boostOn ? Math.pow(10, boostDb / 20) : 1;
    return [engaged ? 1 : 0, engaged && boostOn ? 1 : 0];
  },

  process(x) {
    if (!engaged) return x;
    boostG += sC * (boostT - boostG);
    // FS2 boost, before the drive: clean, treble (lows held back) or mid (a hump around 800 Hz)
    let b = x;
    if (boostG > 1.001) {
      bsLp += bsC * (x - bsLp);
      const extra = boostG - 1;
      b = bVoice === 0 ? x * boostG : bVoice === 1 ? x + (x - bsLp) * extra * 1.5 + bsLp * extra * 0.2 : x + (bsLp - pre1) * extra * 2 + x * extra * 0.3;
    }
    pre1 += preC * (b - pre1);
    // overdrive sends only the mids and highs into the clipper and adds the clean lows back
    const h = b - hpX + hpR * hpY; hpX = b; hpY = h;
    const into = type === 1 ? h : b;
    const y0 = stage(0.5 * (xPrev + into)), y1 = stage(into);
    xPrev = into;
    let y = 0.5 * (y0 + y1);
    if (type === 1) y += (b - h) * 0.5;
    // tone and EQ
    tLp += toneC * (y - tLp);
    y = tLp;
    bLp += bC * (y - bLp);
    mLp1 += m1C * (y - mLp1); mLp2 += m2C * (y - mLp2);
    const mid = mLp2 - mLp1;
    y = y + bLp * (bassG - 1) + mid * (midG - 1);
    const d = y - dcX + dcR * dcY; dcX = y; dcY = d;
    return d * level;
  },
};

// Kawaii: your guitar sings. A bright synthetic voice follows your notes (one at a time) and sings a
// short lyric, a syllable per pick. Our own vocal synth, in the spirit of singing-synth pedals: no character,
// voicebank or samples. YIN tracks the note; a band-limited sawtooth (the voice) runs through four
// formant filters set by the vowel; consonants are short shaped noise bursts and formant glides.
// Ports to DaisySP as Svf x4 + a PolyBLEP saw; YIN as in canon.js. About 3% of realtime in JS.
//
// Knobs  Lyric: nine syllable sets · Voice level · Dry level · Glide (portamento between notes) · Vibrato (delayed, like a singer) · Character (formant size: mature to cute)
// T1     range: Octave down / Normal / Octave up (the voice usually sits an octave above a guitar)
// T2     pitch: Free (follows bends) / Snap (to the nearest semitone, smoothly) / Hard snap (instant, robotic)
// T3     syllables: Every pick / Legato (a new syllable only after a gap) / Vowels only
// FS1    bypass · FS2 Hold (the voice holds its note and syllable until you press again)
// LED1   engaged · LED2 lit while singing, solid on Hold

const TAU = 6.283185307179586;
const coef = (fc) => 1 - Math.exp(-TAU * fc / sr);
const pow2 = (n) => { let p = 1; while (p < n) p <<= 1; return p; };

// vowels: formants F1..F3 (Hz) for a high, light voice; F4 is fixed
const VW = { a: [800, 1200, 2900], i: [320, 2750, 3300], u: [350, 1250, 2650], e: [500, 2300, 3000], o: [450, 850, 2850] };
// consonants: [noise centre Hz, noise ms, noise level, F1 locus, F2 locus, voicing dip (0..1), transition ms]
const CN = {
  '': [0, 0, 0, 0, 0, 0, 30], l: [0, 0, 0, 350, 1300, 0.4, 45], r: [0, 0, 0, 350, 1150, 0.5, 30], n: [0, 0, 0, 260, 1500, 0.7, 50],
  m: [0, 0, 0, 260, 1000, 0.75, 55], d: [3500, 6, 0.5, 300, 1700, 0.85, 35], t: [4200, 12, 0.8, 350, 1800, 1, 35],
  k: [2200, 14, 0.8, 350, 1700, 1, 40], s: [6200, 70, 0.55, 400, 1600, 1, 40], h: [1600, 45, 0.35, 0, 0, 1, 30],
  w: [0, 0, 0, 300, 700, 0.4, 70], y: [0, 0, 0, 300, 2300, 0.4, 60],
};
const syl = (s) => { const v = s[s.length - 1]; return [CN[s.slice(0, -1)] || CN[''], VW[v]]; };
const LYRICS = [
  ['La', 'la'], ['A i u e o', 'a i u e o'], ['Do re mi', 'do re mi'], ['Na na', 'na na na'], ['Sa ku ra', 'sa ku ra'],
  ['Hi ka ri', 'hi ka ri'], ['Ru ru', 'ru ru ru'], ['Oo wa', 'u wa'], ['Ah', 'a'],
].map(([n, s]) => [n, s.split(' ').map(syl)]);

// --- pitch: YIN on a 2x-decimated buffer every 128 decimated samples (~5 ms) ---
const SR2 = sr / 2, YW = 256, YT = Math.min(400, Math.floor(SR2 / 75)), YN = YW + YT;
const ySz = pow2(YN + 8), yM = ySz - 1;
const yBuf = new Float32Array(ySz), yLin = new Float32Array(YN), yD = new Float32Array(YT + 1);
let yw = 0, yDec = 0, yHop = 0, ya1 = 0, ya2 = 0, fDet = 0;
const yaC = coef(1100);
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
  if (best < 0) return;
  if (2 * best + 1 < YT && yD[2 * best] < 0.5 * yD[best]) best = 2 * best;
  const a = yD[best - 1], b = yD[best], c = yD[best + 1], den = a - 2 * b + c;
  fDet = SR2 / (best + (den ? 0.5 * (a - c) / den : 0));
}

// --- voice state ---
let lyric = 0, si = 0, fNow = 220, fTgt = 220, glC = coef(30), vib = 0, vibPh = 0, vibAge = 0, fmt = 1, oct = 1, snap = 1, sylMode = 0;
let ph = 0, src = 0, tilt = 0;
const tiltC = coef(2400);
const F = Float32Array.from(VW.a), FT = Float32Array.from(VW.a);   // start on "a": a 0 Hz formant would divide by zero
let fC = coef(30), cons = CN[''], noiseN = 0, noiseLen = 1, dip = 0, gap = 1;
let env = 0, slow = 0, onset = 0, amp = 0, voiced = 0, held = false;
const envA = coef(300), envR = coef(5), slowC = coef(3), ampA = coef(60), ampR = coef(8);
let rng = 0x4f1bbcdd | 0;
const rand = () => { rng ^= rng << 13; rng ^= rng >>> 17; rng ^= rng << 5; return (rng | 0) * 4.656612873077393e-10; };
let nb1 = 0, nb2 = 0;
// formant filters: TPT state-variable band-passes
const sv = new Float32Array(10);
let svB = 0;
function svf(i, x, g, k) {
  const a1 = 1 / (1 + g * (g + k)), a2 = g * a1, a3 = g * a2;
  const ic1 = sv[i], ic2 = sv[i + 1];
  const v3 = x - ic2, v1 = a1 * ic1 + a2 * v3, v2 = ic2 + a2 * ic1 + a3 * v3;
  sv[i] = 2 * v1 - ic1; sv[i + 1] = 2 * v2 - ic2;
  svB = v1; return v2;
}
const tanW = (f) => Math.tan(Math.PI * Math.min(f, sr * 0.45) / sr);
const BW = [90, 110, 170, 250], FG = [1, 0.7, 0.35, 0.22];
let wet = 1, dry = 0, first = true, engaged = true, p1 = false, p2 = false;

function nextSyllable() {
  const L = LYRICS[lyric][1];
  const [c, v] = L[si % L.length]; si++;
  cons = sylMode === 2 ? CN[''] : c;
  FT[0] = v[0]; FT[1] = v[1]; FT[2] = v[2];
  if (cons[3]) { F[0] = cons[3]; F[1] = cons[4]; }           // start at the consonant's locus, glide to the vowel
  fC = coef(1000 / (TAU * cons[6]) * 3);
  noiseN = noiseLen = Math.round(cons[1] * sr / 1000);
  dip = cons[5];
}

return {
  labels: {
    name: 'Kawaii',
    defaults: { k: [0, 0.65, 0.2, 0.3, 0.4, 0.6], t: [2, 1, 0] },
    knobs: ['Lyric', 'Voice', 'Dry', 'Glide', 'Vibrato', 'Character'],
    steps: { 0: LYRICS.map((l) => l[0]) },
    toggles: [['Oct down', 'Normal', 'Oct up'], ['Free', 'Snap', 'Hard snap'], ['Every pick', 'Legato', 'Vowels']],
    fs: ['Bypass', 'Hold'],
  },

  block(k, t, fs, down) {
    if (first) { engaged = !!fs[0]; first = false; }
    const d1 = down ? down[0] : fs[0], d2 = down ? down[1] : false;
    if (down) { if (d1 && !p1) engaged = !engaged; if (d2 && !p2) held = !held; } else engaged = fs[0];
    p1 = d1; p2 = d2;
    const nl = Math.min(LYRICS.length - 1, Math.floor(k[0] * LYRICS.length));
    if (nl !== lyric) { lyric = nl; si = 0; }
    wet = k[1] * k[1] * 1.6; dry = k[2] * k[2] * 2;
    const gs = 0.005 + 0.25 * k[3] * k[3];                    // 5 .. 255 ms glide
    glC = coef(1 / (TAU * gs / 3));
    vib = k[4] * 0.035;                                       // up to ±60 cents
    fmt = 0.85 + 0.4 * k[5];                                  // formants x0.85 .. x1.25
    oct = [0.5, 1, 2][t[0]]; snap = t[1]; sylMode = t[2];
    return [engaged ? 1 : 0, held ? 1 : amp > 0.05 ? 1 : 0];
  },

  process(x) {
    if (!engaged) return x;
    // envelope, picks, pitch
    const ax = x < 0 ? -x : x;
    env += (ax > env ? envA : envR) * (ax - env);
    slow += slowC * (env - slow);
    const sounding = env > 0.003;
    if (!held) {
      if (env > 0.005 && env > slow * 2) {
        if (onset <= 0 && (sylMode !== 1 || gap > sr * 0.15)) { nextSyllable(); vibAge = 0; }
        onset = Math.round(sr * 0.08);
      } else if (onset > 0) onset--;
      gap = sounding ? 0 : gap + 1;
      ya1 += yaC * (x - ya1); ya2 += yaC * (ya1 - ya2);
      if ((yDec ^= 1)) {
        yBuf[yw & yM] = ya2; yw++;
        if (++yHop >= 128) { yHop = 0; if (sounding) detect(); }
      }
      if (fDet > 0) {
        let f = fDet * oct;
        if (snap) f = 440 * Math.pow(2, Math.round(12 * Math.log2(f / 440)) / 12);
        fTgt = f;
      }
      voiced = sounding ? 1 : 0;
    }
    // pitch: glide (Hard snap jumps), then a singer's vibrato that grows in after ~0.3 s
    if (snap === 2) fNow = fTgt; else fNow += glC * (fTgt - fNow);
    vibAge++;
    const vAmt = vib * Math.min(1, Math.max(0, (vibAge / sr - 0.3) * 2.5));
    vibPh += 5.6 / sr; if (vibPh >= 1) vibPh -= 1;
    const f0 = fNow * (1 + vAmt * Math.sin(TAU * vibPh));

    // source: PolyBLEP sawtooth, softened like a glottal pulse, plus a little breath
    const dt = f0 / sr;
    ph += dt; if (ph >= 1) ph -= 1;
    let s = 2 * ph - 1;
    if (ph < dt) { const q = ph / dt; s -= q + q - q * q - 1; } else if (ph > 1 - dt) { const q = (ph - 1) / dt; s -= q * q + q + q + 1; }
    tilt += tiltC * (s - tilt);
    const breath = rand() * 0.06;
    src = tilt + breath;

    // amplitude: follows your playing (or holds), with the consonant's voicing dip at the start of a syllable
    const aT = held ? 1 : voiced * Math.min(1, env * 30);
    amp += (aT > amp ? ampA : ampR) * (aT - amp);
    let vg = 1;
    if (noiseN > 0) { noiseN--; vg = 1 - dip * (noiseN / noiseLen); }
    else if (dip) dip *= 0.995;

    // formants glide toward the vowel; Character scales them
    for (let j = 0; j < 3; j++) F[j] += fC * (FT[j] - F[j]);
    let y = 0;
    for (let j = 0; j < 4; j++) {
      const fj = Math.max(120, (j < 3 ? F[j] : 3900) * fmt);
      svf(j * 2, src * vg, tanW(fj), BW[j] * fmt / fj);
      y += svB * FG[j];
    }
    // consonant noise: a band-passed burst
    if (noiseN > 0 && cons[2]) {
      const n = rand() * cons[2] * (noiseN / noiseLen);
      const g = tanW(cons[0]), kq = 0.9;
      const a1 = 1 / (1 + g * (g + kq)), a2 = g * a1, a3 = g * a2, v3 = n - nb2, v1 = a1 * nb1 + a2 * v3, v2 = nb2 + a2 * nb1 + a3 * v3;
      nb1 = 2 * v1 - nb1; nb2 = 2 * v2 - nb2;
      y += v1 * 0.8;
    }
    if (!(y === y) || y > 1e3 || y < -1e3) { sv.fill(0); nb1 = nb2 = 0; y = 0; }   // never let a bad value stick in the filters
    if (!(fNow > 20 && fNow < 5000)) fNow = fTgt = 220;
    return x * dry + y * amp * wet * 0.07;                   // Voice at 0.65 sits about level with the guitar
  },
};

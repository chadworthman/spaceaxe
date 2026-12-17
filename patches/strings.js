// Orchestrion: your guitar, bowed and played by a string section. In the spirit of the EHX STRING9, but it
// doesn't synthesize anything: it reshapes the guitar itself, so chords stay exactly what you played.
//  - Bow: each pick fades in (no pluck), and a leveller holds the note up as the string decays.
//  - Section: grain pitch shifters add an octave down (cellos) and an octave up (violins).
//  - Body: a string-body EQ and a soft top; Choir swaps it for "ah" formants.
//  - Ensemble: the classic three-delay string-machine chorus (0.63 Hz + 6.3 Hz, 120 degrees apart),
//    spread left / centre / right in stereo (pedal on Both).
//  - Freeze: loops the last half second with a crossfade, so you can play over it.
// Ports to DaisySP as one-poles, Svf x3, three DelayLines and two grain shifters. About 2% of realtime in JS.
//
// Knobs  Voice: nine string voicings · Strings level · Dry level · Attack (bow speed; noon is the voice's own) · Ensemble (chorus depth) · Tone
// T1     section: Octave down / Normal / Octave up (shifts the layers)
// T2     sustain: Natural (fades with the string) / Bowed (held up) / Endless (held up hard)
// T3     vibrato: Off / Light / Deep
// FS1    bypass (the strings release naturally) · FS2 Freeze: holds what's sounding; play over it
// LED1   engaged · LED2 Freeze

const TAU = 6.283185307179586;
const coef = (fc) => 1 - Math.exp(-TAU * fc / sr);
const pow2 = (n) => { let p = 1; while (p < n) p <<= 1; return p; };

// voices: layers [octave down, played, octave up], bow attack s, Tone ceiling (0..1), body or choir,
// ensemble depth scale, pizz (keeps the pluck: no bow swell, no sustain), gain (level trim)
const VOICES = [
  { n: 'Machine', mix: [0, 1, 0.45], att: 0.12, dark: 0.7, ens: 1.2, gain: 1 },
  { n: 'Orchestra', mix: [0.35, 1, 0.2], att: 0.25, dark: 0.6, body: 1, ens: 0.6, gain: 0.75 },
  { n: 'Cellos', mix: [1, 0.5, 0], att: 0.2, dark: 0.45, body: 1, ens: 0.5, gain: 0.62 },
  { n: 'Violins', mix: [0, 0.6, 1], att: 0.18, dark: 0.75, body: 1, ens: 0.6, gain: 0.9 },
  { n: 'Pizzicato', mix: [0.3, 1, 0.2], att: 0, dark: 0.55, body: 1, ens: 0.4, pizz: 1, gain: 1.4 },
  { n: 'Synth strings', mix: [0.5, 1, 0.35], att: 0.1, dark: 0.8, ens: 1.4, gain: 0.9 },
  { n: 'Choir', mix: [0.3, 1, 0], att: 0.3, dark: 0.6, vox: 1, ens: 0.8, gain: 0.33 },
  { n: 'Slow swell', mix: [0.4, 1, 0.4], att: 1.1, dark: 0.65, ens: 1, gain: 1 },
  { n: 'Octave shimmer', mix: [0, 0.6, 0.9], att: 0.35, dark: 0.8, ens: 0.6, gain: 1.15 },   // ens 1.2 warbled: the pitch wobble on the octave up was too much
];

// --- bow: a swell on each pick, and a leveller ---
let env = 0, slow = 0, onset = 0, bow = 1, bowC = 1, lev = 0, levG = 1, sus = 1;
const envA = coef(300), envR = coef(5), slowC = coef(3), levA = coef(40), levR = coef(2), gC = coef(6);
let inHX = 0, inHY = 0;
const inHR = 1 - TAU * 90 / sr;

// --- section: four-tap grain shifters on one buffer (Hann windows a quarter apart), octave down and up ---
// Two taps let the crossfading grains partly cancel at the grain rate (20 Hz on the octave up): it sounded like
// clipping, with junk between the harmonics at -12 dB (+1 dB on Octave shimmer). Four taps average that out: -24..-44 dB.
const GSZ = pow2(Math.ceil(sr * 0.25)), GM = GSZ - 1, gBuf = new Float32Array(GSZ);
let gw = 0;
const GW = [0.08 * sr, 0.05 * sr], gPh = new Float64Array([0, 0.37]);
let gR = [0.5, 2];
function gread(d) { const p = gw - d, i = Math.floor(p), f = p - i; return gBuf[i & GM] * (1 - f) + gBuf[(i + 1) & GM] * f; }
function shift(j) {
  const W = GW[j];
  let p = gPh[j] + (1 - gR[j]) / W; p -= Math.floor(p); gPh[j] = p;
  let y = 0;
  for (let t = 0; t < 4; t++) { let r = p + t * 0.25; r -= Math.floor(r); const w = Math.sin(Math.PI * r); y += gread(2 + r * W) * w * w; }
  return y * 0.5;                                              // four sin² windows a quarter apart sum to 2
}

// --- body EQ and choir formants: TPT state-variable filters ---
const sv = new Float32Array(16);
let svB = 0;
function svf(i, x, g, k) {
  const a1 = 1 / (1 + g * (g + k)), a2 = g * a1, a3 = g * a2;
  const ic1 = sv[i], ic2 = sv[i + 1];
  const v3 = x - ic2, v1 = a1 * ic1 + a2 * v3, v2 = ic2 + a2 * ic1 + a3 * v3;
  sv[i] = 2 * v1 - ic1; sv[i + 1] = 2 * v2 - ic2;
  svB = v1; return v2;
}
const tanW = (f) => Math.tan(Math.PI * Math.min(f, sr * 0.45) / sr);
const BODY = [[tanW(420), 1 / 1.2, 0.7], [tanW(1250), 1 / 1.4, 0.4], [tanW(3200), 1 / 1.5, -0.5]];   // [g, k, band gain]
const VOX = [[tanW(700), 1 / 5, 1], [tanW(1100), 1 / 6, 0.55], [tanW(2700), 1 / 8, 0.25]];            // "ah"
let tLp = 0, tLp2 = 0, tLpC = coef(4000);

// --- freeze: a two-head loop over the last 0.5 s, crossfaded ---
const FL = Math.round(sr * 0.5), FX = Math.round(sr * 0.12), FSZ = pow2(FL + FX + 8), FM = FSZ - 1, fBuf = new Float32Array(FSZ);
let fw = 0, fp = 0, fGain = 0, fBase = 0;

// --- vibrato and ensemble ---
const VSZ = pow2(Math.ceil(sr * 0.01)), VM = VSZ - 1, vBuf = new Float32Array(VSZ);
let vw = 0, vPh = 0, vibD = 0;
const CSZ = pow2(Math.ceil(sr * 0.05)), CM = CSZ - 1, cBuf = new Float32Array(CSZ);
let cw = 0, cSlow = 0, cFast = 0, ens = 1, rate = 1;          // rate: an optional 7th knob value scales the LFOs (Nimbus's Mod)
const ch = new Float32Array(3);
function cread(d) { const p = cw - d, i = Math.floor(p), f = p - i; return cBuf[i & CM] * (1 - f) + cBuf[(i + 1) & CM] * f; }

let V = VOICES[0], wet = 1, dry = 0, oct = 0;
let first = true, engaged = true, freeze = false, wasFrozen = false, p1 = false, p2 = false;

function voiceSample(x) {
  // the input, low-cut, for the strings only (the dry path stays untouched)
  const h = x - inHX + inHR * inHY; inHX = x; inHY = h;
  const ax = h < 0 ? -h : h;
  env += (ax > env ? envA : envR) * (ax - env);
  slow += slowC * (env - slow);
  // a pick: the bow starts again from silence (Pizzicato keeps the pluck)
  if (env > 0.004 && env > slow * 2 && onset <= 0 && !V.pizz) bow = 0;
  onset = env > slow * 2 ? Math.round(sr * 0.05) : onset > 0 ? onset - 1 : 0;
  bow += bowC * (1 - bow);
  // leveller: pulls a decaying note back up toward the level it started at (Natural barely, Endless hard)
  lev += (env > lev ? levA : levR * 0.05) * (env - lev);
  const want = V.pizz || env < 0.002 ? 1 : Math.min(sus, Math.max(1, lev / (env + 1e-5)));
  levG += gC * (want - levG);
  const s = engaged ? h * bow * bow * levG : 0;

  // section layers
  gBuf[gw & GM] = s;
  const lo = shift(0), hi = shift(1);
  gw = (gw + 1) & 0x3fffffff;
  let y = s * V.mix[1] + lo * V.mix[0] * 1.2 + hi * V.mix[2] * 0.8;

  // freeze: record until frozen, then loop the last 0.5 s with a crossfade at the seam
  if (freeze && !wasFrozen) { fBase = fw - FL - FX; fp = 0; }
  wasFrozen = freeze;
  if (!freeze) { fBuf[fw & FM] = y; fw = (fw + 1) & 0x3fffffff; }
  fGain += 0.0005 * ((freeze ? 1 : 0) - fGain);
  if (fGain > 0.001) {
    fp++; if (fp >= FL) fp -= FL - FX;
    let lp = fBuf[(fBase + fp) & FM];
    if (fp > FL - FX) { const t = (fp - (FL - FX)) / FX; lp = lp * Math.cos(t * 1.5707963) + fBuf[(fBase + fp - (FL - FX)) & FM] * Math.sin(t * 1.5707963); }
    y = y * (1 - fGain * 0.5) + lp * fGain;
  }

  // body (or choir), then a soft top
  if (V.body) { let b = 0; for (let j = 0; j < 3; j++) { svf(j * 2, y, BODY[j][0], BODY[j][1]); b += svB * BODY[j][2]; } y += b; }
  else if (V.vox) { let b = 0; for (let j = 0; j < 3; j++) { svf(6 + j * 2, y, VOX[j][0], VOX[j][1]); b += svB * VOX[j][2]; } y = b * 1.6; }
  tLp += tLpC * (y - tLp); tLp2 += tLpC * (tLp - tLp2);
  y = tLp2 * V.gain;

  // vibrato: 5.2 Hz, a few cents
  if (vibD) {
    vBuf[vw & VM] = y; vPh += 5.2 * rate / sr; if (vPh >= 1) vPh -= 1;
    const d = 2 + vibD * sr * (0.5 + 0.5 * Math.sin(TAU * vPh)), p = vw - d, i = Math.floor(p), fr = p - i;
    y = vBuf[i & VM] * (1 - fr) + vBuf[(i + 1) & VM] * fr; vw++;
  }
  // ensemble
  cBuf[cw & CM] = y;
  cSlow += 0.63 * rate / sr; if (cSlow >= 1) cSlow -= 1;
  cFast += 6.3 * rate / sr; if (cFast >= 1) cFast -= 1;
  for (let v = 0; v < 3; v++) {
    const o = v / 3, dep = ens * V.ens;
    ch[v] = cread((9 + dep * 2.8 * Math.sin(TAU * (cSlow + o)) + dep * 0.4 * Math.sin(TAU * (cFast + o))) * sr / 1000);
  }
  cw++;
}

return {
  labels: {
    name: 'Orchestrion',
    defaults: { k: [0, 0.65, 0, 0.5, 0.65, 0.45], t: [1, 1, 1] },
    knobs: ['Voice', 'Strings', 'Dry', 'Attack', 'Ensemble', 'Tone'],
    steps: { 0: VOICES.map((v) => v.n) },
    toggles: [['Oct down', 'Normal', 'Oct up'], ['Natural', 'Bowed', 'Endless'], ['No vibrato', 'Light', 'Deep']],
    fs: ['Bypass', 'Freeze'],
  },

  block(k, t, fs, down) {
    if (first) { engaged = !!fs[0]; first = false; }
    const d1 = down ? down[0] : fs[0], d2 = down ? down[1] : false;
    if (down) { if (d1 && !p1) engaged = !engaged; if (d2 && !p2) freeze = !freeze; } else engaged = fs[0];
    p1 = d1; p2 = d2;
    V = VOICES[Math.min(VOICES.length - 1, Math.floor(k[0] * VOICES.length))];
    wet = k[1] * k[1] * 1.4; dry = k[2] * k[2] * 2;          // Strings at 0.65 sits about level with the dry guitar
    const att = V.att * Math.pow(4, (k[3] - 0.5) * 2);       // 1/4x .. 4x the voice's bow speed
    bowC = att > 0.001 ? coef(1 / (TAU * att / 3)) : 1;
    ens = k[4] * 1.6;
    tLpC = coef(1500 * Math.pow(6, k[5] * V.dark));           // 1.5 .. 9 kHz
    oct = t[0] - 1;
    gR = oct < 0 ? [0.25, 1] : oct > 0 ? [1, 4] : [0.5, 2];   // the layers move with the section switch
    sus = [1.5, 6, 20][t[1]];                                 // how far the leveller may lift a fading note
    rate = k.length > 6 ? k[6] : 1;
    vibD = t[2] <= 1 ? 0.00035 * t[2] : 0.00035 + 0.00075 * (t[2] - 1);   // Off / Light / Deep; in-between values glide (Nimbus's Mod)
    return [engaged ? 1 : 0, freeze ? 1 : 0];
  },

  process(x) {
    voiceSample(x);
    return x * (engaged ? dry : 1) + (ch[0] + ch[1] + ch[2]) * 0.4 * wet;
  },

  stereo(l, r, o) {
    const x = (l + r) * 0.5;
    voiceSample(x);
    const g = 0.4 * wet, d = engaged ? dry : 1;
    o[0] = l * d + (ch[0] * 1.2 + ch[1] * 0.6 + ch[2] * 0.2) * g;
    o[1] = r * d + (ch[2] * 1.2 + ch[1] * 0.6 + ch[0] * 0.2) * g;
  },
};

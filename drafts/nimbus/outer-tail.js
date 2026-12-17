const amb = makeAmbient(sr), ambR = makeAmbientR(sr), s1 = makeStrings(sr), s1R = makeStrings(sr), sb = makeStrings(sr);
const VOICES_N = ['Machine', 'Orchestra', 'Cellos', 'Violins', 'Pizzicato', 'Synth strings', 'Choir', 'Slow swell', 'Octave shimmer'];   // as in strings.js
const BASS = [2, 5, 6];                                        // T2: the bass pad as Cellos, Synth strings or Choir
const ENS = [[0, 0], [0.62, 0], [0.75, 0.65]];                 // T1 Ensemble off / mp / forte: [synth pad, bass pad] (Strings-knob values)
const TAU = 6.283185307179586;
const kA = [0.87, 0.5, 0.3, 0.5, 0.4, 0], tA = [1, 1, 1];      // Ambient: its own Ensemble off, Tight low end
const kR = [0.87, 0.5, 0.33, 0.5, 0.4, 0];                     // the right tank (Wide): a little more pre-delay, so the two don't line up
const kS = [0, 0.65, 0, 0.5, 0.65, 0.5, 1], tS = [1, 1, 1];    // synth pad: no dry (the plain cloud is added here), Bowed; [6] = LFO rate
const kB = [0, 0, 0, 0.65, 0.65, 0.2, 1], tB = [1, 1, 1];      // bass pad: an octave down + the played note, dark, swells in behind
const fsS = [true, false], dn = [false, false];
let width = 1, engaged = true, first = true, p1 = false, padOn = false;
const ob = [0, 0], oc = [0, 0], od = [0, 0];
// Mix is ours: the reverb runs all wet, so its cloud can go through the rotary (Mod) before it meets the dry
let dryT = 1, wetT = 0.6, dryG = 1, wetG = 0.6;
const PAD_CLOUD = 0.67;                                         // how much cloud the pads hear with your playing
const CSZ = (() => { let n = 1; while (n < sr * 0.06) n <<= 1; return n; })(), CM = CSZ - 1;
const cbL = new Float32Array(CSZ), cbR = new Float32Array(CSZ);
let cw = 0, rMix = 0, hHz = 0.7, dHz = 0.6, hT = 0.7, hPh = 0, dPh = 0.37;
function cread(b, d) { const p = cw - d, i = Math.floor(p), f = p - i; return b[i & CM] * (1 - f) + b[(i + 1) & CM] * f; }
// The cloud through a rotary speaker (Mod): a crossover at 800 Hz, a horn on top (doppler + amplitude) and a drum
// below (amplitude), heard by two mics a quarter turn apart (L, R). Mod sets the speed, chorale to tremolo, and the
// rotors glide to it with inertia, the drum heavier than the horn.
const xC = 1 - Math.exp(-TAU * 800 / sr), xo = new Float32Array(2);
function rotor(b, x, side) {
  xo[side] += xC * (x - xo[side]);
  const lo = xo[side], hi = x - lo, q = side * 0.25;
  b[cw & CM] = hi;
  const ha = TAU * (hPh + q), da = TAU * (dPh + q);
  const horn = cread(b, (1.2 + 0.9 * Math.sin(ha)) * sr * 0.001) * (1 + 0.45 * Math.cos(ha));   // ±0.9 ms: the horn's doppler
  const drum = lo * (1 + 0.3 * Math.sin(da));
  return x * (1 - rMix) + (horn + drum) * rMix;
}
// a long tail keeps building while you play: a soft knee from -3 dBFS keeps it off the clamp
const knee = (y) => { const m = y < 0 ? -y : y; return m > 0.7 ? (y < 0 ? -1 : 1) * (0.7 + 0.3 * Math.tanh((m - 0.7) / 0.3)) : y; };

// Hold: when you let go, the pads freeze (the Orchestrion's own crossfaded loop) and fade over the Decay time;
// a new pick hands back to live bowing. Read from the dry input.
let env = 0, slow = 0, peak = 0, held = false, holdG = 1, holdT = 1, holdK = 1, toggle = false, playing = 0, wasPick = false;
const envA = 1 - Math.exp(-1 / (0.002 * sr)), envR = 1 - Math.exp(-1 / (0.03 * sr)), slowC = 1 - Math.exp(-1 / (0.4 * sr));
// the bass pad hears only the low end (two poles at 240 Hz), so it bows the bass strings, not the whole chord
const bC = 1 - Math.exp(-TAU * 240 / sr);
let bl1 = 0, bl2 = 0, br1 = 0, br2 = 0;
const lowL = (v) => { bl1 += bC * (v - bl1); bl2 += bC * (bl1 - bl2); return bl2; };
const lowR = (v) => { br1 += bC * (v - br1); br2 += bC * (br1 - br2); return br2; };
// and its output is kept to the bass too (two poles at 350 Hz; the cello body and played-note layer add top), with
// make-up for what the filters take off the low end
const oC = 1 - Math.exp(-TAU * 350 / sr), BMK = 1.9;
let ol1 = 0, ol2 = 0, or1 = 0, or2 = 0;
const outL = (v) => { ol1 += oC * (v - ol1); ol2 += oC * (ol1 - ol2); return ol2 * BMK; };
const outR = (v) => { or1 += oC * (v - or1); or2 += oC * (or1 - or2); return or2 * BMK; };
// per sample: smoothing, the chorus clock
function tick() {
  holdG += 0.002 * (holdT - holdG); dryG += 0.002 * (dryT - dryG); wetG += 0.002 * (wetT - wetG);
  hHz += (hT - hHz) * 2.5 / sr; dHz += (hT * 0.88 - dHz) * 0.9 / sr;   // horn ~0.4 s to a new speed, the drum ~1.1 s
  hPh += hHz / sr; if (hPh >= 1) hPh -= 1;
  dPh += dHz / sr; if (dPh >= 1) dPh -= 1;
}
// bypassed, the reverb passes the dry with its trails and the Orchestrion passes its input with its tail: keep only the tails
function mono(x) {
  sense(x); tick();
  const w = amb.process(x);
  let y, pin;
  // the plain signal and its cloud, as Mix sets them; the pads always bow your playing plus some cloud (whatever Mix
  // is), as the Orchestrion did after an Ambient at Mix 5. Bowing the cloud alone, at Mix 10, lost the picks.
  if (engaged) { y = x * dryG + rotor(cbL, w, 0) * wetG; pin = x + PAD_CLOUD * w; cw++; } else { y = w; pin = w; }
  if (!padOn) return knee(y);
  const yb = lowL(pin);
  const p = s1.process(pin) - (engaged ? 0 : pin) + outL(sb.process(yb) - (engaged ? 0 : yb));
  return knee(y + p * holdG);
}
const sense = (x) => { const a = x < 0 ? -x : x; env += (a > env ? envA : envR) * (a - env); slow += slowC * (env - slow); if (env > peak) peak = env; };

return {
  labels: {
    name: 'Nimbus',
    defaults: { k: [0.85, 0.45, 0.3, 0.5, 0.5, 0.72], t: [2, 0, 2] },   // Choir over cellos, ~11 s, Wide
    knobs: ['Decay', 'Mix', 'Pre-delay', 'Tone', 'Mod', 'Voice'],
    steps: { 5: VOICES_N },
    units: { 0: ['exp', 0.3, 20, 's'], 2: ['sq', 0, 500, 'ms'] },   // Decay as rt; Pre-delay is the Ambient's k² × 500 ms
    tnames: ['Ensemble', 'Bass', 'Stereo'],
    toggles: [['Off', 'mp', 'forte'], ['Cellos', 'Synth', 'Choir'], ['Mono', 'Stereo', 'Wide']],
    fs: ['Bypass', 'Freeze'],
  },

  block(k, t, fs, down) {
    if (first) { engaged = !!fs[0]; first = false; }
    const d1 = down ? down[0] : fs[0];
    if (down) { if (d1 && !p1) engaged = !engaged; } else engaged = fs[0];
    p1 = d1;
    // Decay: small rooms (0.3 s) to 20 s. The Ambient's Decay is rt = 0.3 * (50 / 0.3)^k; hand it the k for our time,
    // rt = 0.3 * (20 / 0.3)^k. Its room size grows with it.
    const rt = 0.3 * Math.pow(20 / 0.3, k[0]);
    kA[0] = k[0] * Math.log(20 / 0.3) / Math.log(50 / 0.3); kA[1] = 1;   // all wet: we mix
    const mx = k[1];
    dryT = mx <= 0.75 ? 1 : (1 - mx) / 0.25; wetT = Math.min(1, mx / 0.75);   // as the Ambient's Mix: dry full to 3 o'clock
    kA[2] = k[2]; kR[2] = Math.min(1, k[2] + 0.03);              // Pre-delay 0 .. 500 ms; the right tank a touch later
    const tone = k[3], m = k[4];
    kA[3] = 0.25 + 0.5 * tone;
    const mc = Math.pow(m, 1.3);                                // Mod's curve: about as before to noon, much stronger to full
    kA[4] = 0.15 + 0.85 * mc;                                   // Mod moves the cloud too: the tank's drift (depth and speed)
    for (const i of [0, 1, 3, 4]) kR[i] = kA[i];
    // the cloud's rotary: chorale (0.7 Hz) to tremolo (6.7 Hz), and more of the cloud through it as Mod goes up
    hT = 0.7 + 6 * Math.pow(m, 1.5); rMix = Math.min(1, 0.25 + 0.9 * mc);
    // the reverb keeps its own bypass-with-trails and Freeze / Infinite logic: hand it the switches as they are
    const led = amb.block(kA, tA, fs, down); ambR.block(kR, tA, fs, down);

    // Ensemble, as on the Cloudburst: off is the plain cloud, mp adds the synth pad, forte the bass pad under it
    const [sPad, bPad] = ENS[t[0]];
    padOn = sPad > 0;
    kS[0] = k[5]; kS[1] = sPad; kS[5] = 0.15 + 0.7 * tone;
    kB[0] = (BASS[t[1]] + 0.5) / 9; kB[1] = bPad; kB[5] = 0.05 + 0.3 * tone;
    // Mod: the voices' movement, depth and speed together: chorus depth, vibrato from off through Light to Deep,
    // and the LFOs from half to 2x speed. The bass pad moves about half as much.
    kS[4] = 0.2 + 1.3 * mc; tS[2] = 2.6 * mc; kS[6] = 0.5 + 1.5 * Math.pow(m, 1.5);   // full: chorus 2.4x, vibrato past Deep, LFOs 2x
    kB[4] = 0.15 + 0.75 * mc; tB[2] = 1.3 * mc; kB[6] = 0.5 + 0.75 * Math.pow(m, 1.5);

    // Hold. A pick (a jump over the recent level) releases it; letting go (the note falls 9 dB under its peak, or
    // the strings are muted) engages it. Held, the pads fade 60 dB over the Decay time.
    const pick = env > 0.004 && env > slow * 2;
    if (pick && !wasPick) { peak = env; playing = 0; if (held) { held = false; toggle = true; } }   // a new note
    wasPick = pick;
    if (!held && env > 0.004) playing += 128;
    if (!held && padOn && playing > sr * 0.15 && env < peak * 0.35) { held = true; toggle = true; playing = 0; }
    holdK = Math.exp(-6.9 * 128 / (rt * sr));
    holdT = held ? holdT * holdK : 1;
    // the Orchestrion's Freeze is a tap on its FS2: one block down, then up
    dn[1] = toggle; toggle = false;
    fsS[0] = engaged;
    s1.block(kS, tS, fsS, dn); s1R.block(kS, tS, fsS, dn); sb.block(kB, tB, fsS, dn);
    width = t[2];
    return [engaged ? 1 : 0, led ? led[1] : 0];
  },

  process(x) { return mono(x); },

  stereo(l, r, o) {
    const x = (l + r) * 0.5;
    if (width === 0) { const y = mono(x); o[0] = y; o[1] = y; return; }
    sense(x); tick();
    const wl = amb.process(x), wr = width === 2 ? ambR.process(x) : wl;   // Wide: a tank per side
    let yl, yr, pl, pr;
    if (engaged) { yl = x * dryG + rotor(cbL, wl, 0) * wetG; yr = x * dryG + rotor(cbR, wr, 1) * wetG; pl = x + PAD_CLOUD * wl; pr = x + PAD_CLOUD * wr; cw++; }
    else { yl = wl; yr = wr; pl = wl; pr = wr; }
    if (!padOn) { o[0] = knee(yl); o[1] = knee(yr); return; }
    const by = engaged ? 0 : 1;                                   // bypassed: drop the Orchestrions' pass-through
    if (width === 1) {                                           // Stereo: the pads spread L, C, R
      const bl = lowL(pl), br = lowR(pr);
      s1.stereo(pl, pr, oc); sb.stereo(bl, br, ob);
      o[0] = knee(yl + (oc[0] - by * pl + outL(ob[0] - by * bl)) * holdG); o[1] = knee(yr + (oc[1] - by * pr + outR(ob[1] - by * br)) * holdG);
      return;
    }
    const bl = lowL(pl), br = lowR(pr);
    s1.stereo(pl, pl, oc); s1R.stereo(pr, pr, od); sb.stereo(bl, br, ob);   // Wide: each side bowed on its own
    o[0] = knee(yl + (oc[0] - by * pl + outL(ob[0] - by * bl)) * holdG); o[1] = knee(yr + (od[1] - by * pr + outR(ob[1] - by * br)) * holdG);
  },
};

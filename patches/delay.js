// Delay: seven types on the Type knob (digital, analog, tape, mod, lo-fi, multi-tap, reverse),
// tap tempo, ducking, and hold-to-oscillate. Ports to DaisySP as DelayLine + one-pole filters + a
// soft clipper in the feedback path.
//
// Knobs  Time 40 ms .. 1.25 s · Repeats · Mix · Tone · Mod · Type
// T1     note value for tap and knob: 1/4 / dotted 1/8 / 1/8
// T2     ducking (repeats dip while you play): Off / Light / Heavy
// T3     Cut (bypass stops the repeats) / Trails / Wet only
// Reverse plays each chunk of the delay time backwards; longer Time gives longer backwards swells.
// FS1    bypass · FS2 tap tempo; hold to make the repeats run away until released
// LED1   engaged · LED2 blinks in time

const TAU = 6.283185307179586;
const coef = (fc) => 1 - Math.exp(-TAU * fc / sr);
const pow2 = (n) => { let p = 1; while (p < n) p <<= 1; return p; };
const TYPES = ['Digital', 'Analog', 'Tape', 'Mod', 'Lo-fi', 'Multi-tap', 'Reverse'];
const SZ = pow2(Math.ceil(sr * 2.6)), M = SZ - 1;
const buf = new Float32Array(SZ);
let w = 0, dT = sr * 0.4, dNow = sr * 0.4, fb = 0.35, mix = 0.35, type = 0, duck = 0, trails = 1;
let fbLp = 0, fbLp2 = 0, fbC = coef(6000), fbHp = 0, hpC = coef(80);
let ph1 = 0, ph2 = 0, modAmt = 0, env = 0, duckG = 1, rp = 0;
const envC = coef(12), dkC = coef(6);
let inG = 1, inT = 1, dryG = 1, dryT = 1, wetG = 1, wetT = 1, beat = 0;
const sC = coef(30);
let first = true, engaged = true, p1 = false, p2 = false, smp = 0, lastTap = -1, tapS = 0, tapK = -1, held = 0, runaway = false;
const HOLD = Math.round(sr * 0.5);
const XF = Math.round(sr * 0.015);                           // reverse seam crossfade, 15 ms
let rng = 0x3c6ef372 | 0;
const rand = () => { rng ^= rng << 13; rng ^= rng >>> 17; rng ^= rng << 5; return (rng | 0) * 4.656612873077393e-10; };

function tap(d) { const p = w - d, i = Math.floor(p), f = p - i; return buf[i & M] * (1 - f) + buf[(i + 1) & M] * f; }
function shape(v) {                                           // what the feedback path does to each repeat
  if (type === 0 || type === 3 || type === 5) return v > 1.5 ? 1.5 : v < -1.5 ? -1.5 : v;
  if (type === 1) return v / (1 + 0.6 * Math.abs(v));       // analog: soft BBD-style compander
  if (type === 2) return Math.tanh(v * 1.2) / 1.1;           // tape: saturation
  if (type === 4) return Math.round(Math.tanh(v * 1.6) * 24) / 24;   // lo-fi: dirty and coarse
  return Math.tanh(v);
}

return {
  labels: {
    name: 'Delay',
    defaults: { k: [0.55, 0.35, 0.35, 0.55, 0.25, 0.3], t: [0, 0, 1] },
    knobs: ['Time', 'Repeats', 'Mix', 'Tone', 'Mod', 'Type'],
    steps: { 5: TYPES },
    toggles: [['1/4', 'Dot 1/8', '1/8'], ['No duck', 'Duck', 'Duck more'], ['Cut', 'Trails', 'Wet only']],
    fs: ['Bypass', 'Tap · hold'],
  },

  block(k, t, fs, down) {
    if (first) { engaged = !!fs[0]; first = false; }        // start in the host's saved on/off state
    const d1 = down ? down[0] : fs[0], d2 = down ? down[1] : false;
    if (down) { if (d1 && !p1) engaged = !engaged; } else engaged = fs[0];
    if (d2 && !p2) {                                          // tap tempo
      const dt = lastTap < 0 ? 0 : smp - lastTap;
      if (dt > sr * 0.06 && dt < sr * 1.25) { tapS = dt; tapK = k[0]; }
      lastTap = smp; held = 0;
    }
    if (d2) { held += 128; runaway = held > HOLD; } else { held = 0; runaway = false; }
    p1 = d1; p2 = d2;
    if (tapK >= 0 && Math.abs(k[0] - tapK) > 0.02) { tapS = 0; tapK = -1; }
    type = Math.min(TYPES.length - 1, Math.floor(k[5] * TYPES.length));
    const base = tapS || (0.04 + 1.21 * k[0] * k[0]) * sr;   // the knob is a quarter note
    dT = Math.min(sr * 1.25, Math.max(64, base * [1, 0.75, 0.5][t[0]]));
    fb = k[1] * 0.97;
    mix = k[2];
    const darkness = [1, 0.35, 0.5, 0.9, 0.25, 1, 0.8][type];
    fbC = coef(Math.min(sr * 0.45, 500 * Math.pow(30, k[3]) * darkness));
    hpC = coef(type === 2 || type === 4 ? 150 : 60);
    modAmt = k[4];
    duck = [0, 0.5, 1.5][t[1]];
    trails = t[2];
    inT = engaged ? 1 : 0;
    dryT = engaged && trails === 2 ? 0 : 1;
    wetT = engaged || trails !== 0 ? 1 : 0;
    beat = (beat + 128) % Math.max(1, dT);
    return [engaged ? 1 : 0, engaged && beat < dT * 0.2 ? 1 : 0];
  },

  process(x) {
    smp++;
    inG += sC * (inT - inG); dryG += sC * (dryT - dryG); wetG += sC * (wetT - wetG);
    dNow += 0.0004 * (dT - dNow);                             // glide on time changes
    // modulation: analog = slow chorus, tape = wow + flutter, mod = deep chorus, lo-fi = wobble
    ph1 += [0, 0.4, 0.55, 1.4, 0.9, 0, 0][type] / sr; if (ph1 >= 1) ph1 -= 1;
    ph2 += 7.3 / sr; if (ph2 >= 1) ph2 -= 1;
    const depth = modAmt * [0.0002, 0.0012, 0.0022, 0.0035, 0.004, 0.0002, 0][type] * sr;
    const md = depth * (Math.sin(TAU * ph1) + (type === 2 ? 0.25 * Math.sin(TAU * ph2) : 0));

    let d;
    if (type === 6) {
      // reverse: each chunk of length L (the delay time) plays back backwards, once. The read head walks
      // back through the chunk just recorded (delay 2..2L); the next chunk starts XF early so the seam
      // is a short equal-power crossfade, not a gap or a doubled smear.
      const L = Math.max(dNow, 4 * XF), edge = L - XF;
      rp += 1; if (rp >= L) rp -= edge;                       // wrap onto the incoming head's position
      if (rp < edge) d = tap(2 + 2 * rp);
      else {
        const f = (rp - edge) / XF, a = Math.cos(f * 1.5707963), b = Math.sin(f * 1.5707963);
        d = tap(2 + 2 * rp) * a + tap(2 + 2 * (rp - edge)) * b;
      }
    } else if (type === 5) {
      // multi-tap: three rhythmic taps inside the main time
      d = tap(dNow) + 0.55 * tap(dNow * 0.5) + 0.35 * tap(dNow * 0.75);
    } else d = tap(dNow + md + depth);
    // feedback path: tone (two poles on analog and lo-fi), low cut, character
    fbLp += fbC * (d - fbLp);
    fbLp2 += fbC * (fbLp - fbLp2);
    let r = type === 1 || type === 4 ? fbLp2 : fbLp;
    fbHp += hpC * (r - fbHp);
    r -= fbHp;
    if (type === 1) r += rand() * 0.0006;                     // a little BBD hiss
    const g = runaway ? 1.08 : fb * (type === 5 ? 0.7 : 1);
    buf[w & M] = shape(x * inG + r * g);
    w = (w + 1) & 0x3fffffff;
    // ducking: repeats dip while you play, swell back in the gaps
    const ax = x < 0 ? -x : x;
    env += envC * (ax - env);
    duckG += dkC * (1 / (1 + duck * 40 * env) - duckG);
    return x * dryG + (type === 1 || type === 4 ? fbLp2 : fbLp) * mix * duckG * wetG * 1.2;
  },
};

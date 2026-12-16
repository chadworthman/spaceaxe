// Stereo delay: two delay lines. Needs the rig in Stereo with this pedal on Both; anywhere else
// it runs as a plain mono delay on the left line.
//
// Knobs  Time 40 ms .. 1.25 s · Repeats · Mix · Tone · Spread · Mod
// T1     note value for tap and knob: 1/4 / dotted 1/8 / 1/8
// T2     Ping-pong: repeats alternate L and R; Spread = how far apart they pan
//        Dual: the right line runs longer, Spread = 1x .. 1.5x (1.5x = dotted against straight)
//        Wide: same time both sides, modulated in opposite phase; Spread = 0..20 ms offset on the right
// T3     Cut (bypass stops the repeats) / Trails / Wet only
// FS1    bypass · FS2 tap tempo; hold to make the repeats run away until released
// LED1   engaged · LED2 blinks in time
// Ports to DaisySP as two DelayLines + one-poles; on hardware it needs a stereo-out board.

const TAU = 6.283185307179586;
const coef = (fc) => 1 - Math.exp(-TAU * fc / sr);
const pow2 = (n) => { let p = 1; while (p < n) p <<= 1; return p; };
const SZ = pow2(Math.ceil(sr * 1.25 * 1.5 + sr * 0.05)), M = SZ - 1;
const bA = new Float32Array(SZ), bB = new Float32Array(SZ);
let w = 0, dT = sr * 0.4, dA = sr * 0.4, dB = sr * 0.4, fb = 0.35, mix = 0.35, mode = 0, spread = 0.5, modAmt = 0;
let lpA = 0, lpB = 0, hpA = 0, hpB = 0, lpC = coef(5000);
const hpC = coef(80), sC = coef(30);
let ph = 0, beat = 0, oA = 0, oB = 0;
let inG = 1, inT = 1, dryG = 1, dryT = 1, wetG = 1, wetT = 1, trails = 1;
let first = true, engaged = true, p1 = false, p2 = false, smp = 0, lastTap = -1, tapS = 0, tapK = -1, held = 0, runaway = false;
const HOLD = Math.round(sr * 0.5);

function rd(b, d) { const p = w - d, i = Math.floor(p), f = p - i; return b[i & M] * (1 - f) + b[(i + 1) & M] * f; }
const sat = (v) => v / (1 + 0.3 * (v < 0 ? -v : v));       // gentle limit in the loop: runaway stays musical

// one sample of both lines; leaves the filtered line outputs in oA / oB
function step(l, r, stereo) {
  smp++;
  inG += sC * (inT - inG); dryG += sC * (dryT - dryG); wetG += sC * (wetT - wetG);
  ph += 0.6 / sr; if (ph >= 1) ph -= 1;
  const md = modAmt * 0.003 * sr * Math.sin(TAU * ph);       // up to ±3 ms
  const tA = dT, tB = !stereo ? dT : mode === 1 ? dT * (1 + 0.5 * spread) : mode === 2 ? dT + spread * 0.02 * sr : dT;
  dA += 0.0004 * (tA - dA); dB += 0.0004 * (tB - dB);
  const mB = stereo && mode === 2 ? -md : md;                // Wide: opposite phase
  const xA = rd(bA, dA + md + 0.003 * sr), xB = rd(bB, dB + mB + 0.003 * sr);
  lpA += lpC * (xA - lpA); hpA += hpC * (lpA - hpA); oA = lpA - hpA;
  lpB += lpC * (xB - lpB); hpB += hpC * (lpB - hpB); oB = lpB - hpB;
  const g = runaway ? 1.05 : fb;
  if (!stereo) bA[w & M] = sat((l + r) * 0.5 * inG + oA * g);
  else if (mode === 0) {                                     // ping-pong: A -> B -> A
    bA[w & M] = sat((l + r) * 0.5 * inG + oB * g);
    bB[w & M] = sat(oA * g);
  } else {                                                   // dual / wide: independent sides
    bA[w & M] = sat(l * inG + oA * g);
    bB[w & M] = sat(r * inG + oB * g);
  }
  w = (w + 1) & 0x3fffffff;
}

return {
  labels: {
    name: 'Stereo Delay',
    defaults: { k: [0.55, 0.4, 0.35, 0.55, 0.8, 0.2], t: [0, 0, 1] },
    knobs: ['Time', 'Repeats', 'Mix', 'Tone', 'Spread', 'Mod'],
    toggles: [['1/4', 'Dot 1/8', '1/8'], ['Ping-pong', 'Dual', 'Wide'], ['Cut', 'Trails', 'Wet only']],
    fs: ['Bypass', 'Tap · hold'],
  },

  block(k, t, fs, down) {
    if (first) { engaged = !!fs[0]; first = false; }
    const d1 = down ? down[0] : fs[0], d2 = down ? down[1] : false;
    if (down) { if (d1 && !p1) engaged = !engaged; } else engaged = fs[0];
    if (d2 && !p2) {
      const dt = lastTap < 0 ? 0 : smp - lastTap;
      if (dt > sr * 0.06 && dt < sr * 1.25) { tapS = dt; tapK = k[0]; }
      lastTap = smp; held = 0;
    }
    if (d2) { held += 128; runaway = held > HOLD; } else { held = 0; runaway = false; }
    p1 = d1; p2 = d2;
    if (tapK >= 0 && Math.abs(k[0] - tapK) > 0.02) { tapS = 0; tapK = -1; }
    const base = tapS || (0.04 + 1.21 * k[0] * k[0]) * sr;
    dT = Math.min(sr * 1.25, Math.max(64, base * [1, 0.75, 0.5][t[0]]));
    fb = k[1] * 0.95; mix = k[2];
    lpC = coef(Math.min(sr * 0.45, 600 * Math.pow(25, k[3])));
    spread = k[4]; modAmt = k[5];
    mode = t[1]; trails = t[2];
    inT = engaged ? 1 : 0;
    dryT = engaged && trails === 2 ? 0 : 1;
    wetT = engaged || trails !== 0 ? 1 : 0;
    beat = (beat + 128) % Math.max(1, dT);
    return [engaged ? 1 : 0, engaged && beat < dT * 0.2 ? 1 : 0];
  },

  process(x) {                                               // mono: one line
    step(x, x, false);
    return x * dryG + oA * mix * wetG * 1.2;
  },

  stereo(l, r, o) {
    step(l, r, true);
    let wl = oA, wr = oB;
    if (mode === 0) { const s = 0.5 + 0.5 * spread; wl = oA * s + oB * (1 - s); wr = oB * s + oA * (1 - s); }   // pan width
    const gw = mix * wetG * 1.2;
    o[0] = l * dryG + wl * gw; o[1] = r * dryG + wr * gw;
  },
};

// Vinyl: puts your guitar on a record. Crackle, hiss and rumble, a scratch that comes round every revolution,
// worn bandwidth and turntable wow, with the surface noise tied to how you play.
// Crackle is a random stream of tiny pops (heavy-tailed sizes: mostly ticks, now and then a pop), each a few
// samples of decaying, band-passed noise. Ports to DaisySP as one-poles, a DelayLine and a noise source.
//
// Knobs  Crackle (amount and density) · Noise (hiss and rumble) · Dynamics: left, the surface ducks under your playing; noon, steady; right, crackle rises with your attack · Wear (bandwidth and grit on the guitar) · Wow (pitch drift at the record's speed) · Mix (worn guitar vs clean)
// T1     record: Shellac 78 (narrow, loud surface) / LP (warm) / Dusty 45 (bright, gritty)
// T2     scratch: None / One (a tick every revolution) / Scratched (a few)
// T3     speed: 33 / 45 / 78 rpm (wow and scratch timing)
// FS1    bypass · FS2 needle up/down (the surface noise fades out and back in; the guitar stays)
// LED1   engaged · LED2 blinks once per revolution

const TAU = 6.283185307179586;
const coef = (fc) => 1 - Math.exp(-TAU * fc / sr);
const pow2 = (n) => { let p = 1; while (p < n) p <<= 1; return p; };
let rng = 0x1f123bb5 | 0;
const rand = () => { rng ^= rng << 13; rng ^= rng >>> 17; rng ^= rng << 5; return (rng | 0) * 4.656612873077393e-10; };
const urand = () => 0.5 + 0.5 * rand();

// records: [guitar HP Hz, guitar LP Hz, crackle tone LP Hz, hiss level, base crackle rate /s]
const ERA = [[300, 3600, 3500, 1.4, 22], [60, 9000, 6000, 0.6, 9], [120, 6500, 8000, 1, 16]];
let era = ERA[1], crackle = 0.4, noise = 0.3, dyn = 0, wear = 0.4, wowAmt = 0.3, mix = 1;
let rpm = 33.333, scratch = 0, rev = 0, revInc = 0, scr = [0.13, 0.41, 0.77], beat = 0;

// guitar path: band limit, grit, wow
let gHpX = 0, gHpY = 0, gHpR = 0.99, gLp1 = 0, gLp2 = 0, gLpC = coef(9000);
const WSZ = pow2(Math.ceil(sr * 0.03)), WM = WSZ - 1, wBuf = new Float32Array(WSZ);
let ww = 0, flPh = 0;
function wread(d) { const p = ww - d, i = Math.floor(p), f = p - i; return wBuf[i & WM] * (1 - f) + wBuf[(i + 1) & WM] * f; }

// surface: crackle pops, hiss, rumble
let popN = 0, popA = 0, popD = 0, popV = 0, cLp = 0, cHp = 0, cLpC = coef(6000);
const cHpC = coef(700);
let hiss = 0, hLp = 0, hLpC = coef(7000), rLp = 0, rLp2 = 0;
const rC = coef(28);
let env = 0, envS = 0, needle = 1, needleT = 1;
const envA = coef(200), envR = coef(6), envSC = coef(1.5), nC = coef(1.2);
let first = true, engaged = true, p1 = false, p2 = false;

return {
  labels: {
    name: 'Vinyl',
    defaults: { k: [0.45, 0.3, 0.75, 0.4, 0.3, 1], t: [1, 1, 0] },
    knobs: ['Crackle', 'Noise', 'Dynamics', 'Wear', 'Wow', 'Mix'],
    toggles: [['Shellac 78', 'LP', 'Dusty 45'], ['No scratch', 'One', 'Scratched'], ['33', '45', '78']],
    fs: ['Bypass', 'Needle'],
  },

  block(k, t, fs, down) {
    if (first) { engaged = !!fs[0]; first = false; }
    const d1 = down ? down[0] : fs[0], d2 = down ? down[1] : false;
    if (down) { if (d1 && !p1) engaged = !engaged; if (d2 && !p2) needleT = needleT ? 0 : 1; } else engaged = fs[0];
    p1 = d1; p2 = d2;
    era = ERA[t[0]];
    crackle = k[0]; noise = k[1] * k[1]; dyn = (k[2] - 0.5) * 2; wear = k[3]; wowAmt = k[4]; mix = k[5];
    gHpR = 1 - TAU * (era[0] * (0.4 + wear)) / sr;
    gLpC = coef(Math.max(1500, era[1] * (1.3 - 0.8 * wear)));
    cLpC = coef(era[2]); hLpC = coef(era[2] * 0.6);                 // surface hiss is dark: 2-5 kHz
    scratch = t[1]; rpm = [33.333, 45, 78][t[2]]; revInc = rpm / 60 / sr;
    beat += 128 * revInc; if (beat >= 1) beat -= 1;
    return [engaged ? 1 : 0, engaged && beat < 0.08 ? 1 : 0];
  },

  process(x) {
    if (!engaged) return x;
    // the guitar's dynamics: a fast envelope and its slow average, for "how hard am I playing right now"
    const ax = x < 0 ? -x : x;
    env += (ax > env ? envA : envR) * (ax - env);
    envS += envSC * (env - envS);
    const attack = Math.min(1, Math.max(0, (env - envS * 1.2) * 30));   // jumps on picks
    const playing = Math.min(1, env * 25);
    // dyn < 0: the surface ducks while you play; dyn > 0: crackle bursts on your attacks
    const dk = dyn < 0 ? 1 + dyn * playing * 0.85 : 1;
    const burst = dyn > 0 ? 1 + dyn * attack * 6 : 1;
    needle += nC * (needleT - needle);

    // guitar: wow (rotation + a little flutter), band limit, grit
    rev += revInc; if (rev >= 1) rev -= 1;
    flPh += 9.3 / sr; if (flPh >= 1) flPh -= 1;
    wBuf[ww & WM] = x;
    const d = 0.006 * sr + wowAmt * (0.0035 * sr * Math.sin(TAU * rev) + 0.00025 * sr * Math.sin(TAU * flPh));
    let g = wread(d); ww = (ww + 1) & 0x3fffffff;
    const h = g - gHpX + gHpR * gHpY; gHpX = g; gHpY = h;
    gLp1 += gLpC * (h - gLp1); gLp2 += gLpC * (gLp1 - gLp2);
    g = gLp2;
    if (wear > 0) g = g + wear * 0.6 * (Math.tanh(g * 3) / 3 - g);   // a little groove distortion

    // crackle: Poisson pops, sizes cubed (mostly ticks, the odd pop); denser with Crackle and with attacks
    const rate = era[4] * (0.2 + 2.5 * crackle * crackle) * burst;
    if (popN <= 0 && urand() < rate / sr) {
      const u = urand();
      popA = (0.02 + 0.5 * u * u * u) * (rand() < 0 ? -1 : 1); popN = 2 + Math.floor(urand() * sr * 0.0012); popD = Math.exp(-1 / (sr * 0.0004 * (1 + 2 * urand())));
    }
    let c = 0;
    if (popN > 0) { popN--; popV = popA * (0.6 + 0.4 * rand()); popA *= popD; c = popV; }
    // the scratch: a louder tick at fixed points of each revolution
    if (scratch) {
      for (let j = 0; j < (scratch === 1 ? 1 : 3); j++) {
        const ph = rev - scr[j];
        if (ph >= 0 && ph < revInc) { popA = 0.45 * (j ? 0.6 : 1); popN = Math.round(sr * 0.0015); popD = Math.exp(-1 / (sr * 0.0006)); }
      }
    }
    cLp += cLpC * (c - cLp); cHp += cHpC * (cLp - cHp);
    const crk = (cLp - cHp) * crackle * 1.6 * (dyn > 0 ? 1 + dyn * playing * 1.5 : 1);   // and bigger the harder you play
    // hiss and rumble
    hiss = rand(); hLp += hLpC * (hiss - hLp);
    rLp += rC * (rand() - rLp); rLp2 += rC * (rLp - rLp2);
    const surf = (hLp * 0.007 * era[3] + rLp2 * 0.5 + 0.004 * Math.sin(TAU * rev)) * noise;

    const surface = (crk + surf) * dk * needle;
    return g * mix + x * (1 - mix) + surface;
  },
};

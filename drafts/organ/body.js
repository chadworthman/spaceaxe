const TAU = 6.283185307179586;
const coef = (fc) => 1 - Math.exp(-TAU * fc / sr);
const pow2 = (n) => { let p = 1; while (p < n) p <<= 1; return p; };

// voices come from the build (drafts/organ/build.mjs): { n, bars: [16', 5 1/3', 8', 4', 2 2/3', 2'] 0..8,
//   perc: 0 | 3 (2 2/3') | 4 (2'), xbars: extra bars the Click knob brings in (then no click), drive, breath, wow,
//   odd (square-ish 8'), shim (an octave up through a chorus), mono, att (attack, s), dark (Tone ceiling, 0..1),
//   gain (level trim, so the voices sit level) }
const VOICES = /*VOICES*/;

// --- resonator bank ---
const NB = 48, BLO = 60, BHI = 5000;
const bCr = new Float32Array(NB), bCi = new Float32Array(NB), bG = new Float32Array(NB);
const bRe = new Float32Array(NB), bIm = new Float32Array(NB), bLev = new Float32Array(NB);
const sRe = new Float32Array(NB).fill(1), sIm = new Float32Array(NB);   // sub-octave phasor per band
const act = new Uint8Array(NB);                              // band was in use last sample
const aG = new Float32Array(NB).fill(1);                    // per-note attack (slow-attack voices)
const idle = new Uint32Array(NB);                            // samples since the band last played
const IDLE = Math.round(sr * 0.03);
const pkG = new Float32Array(NB);                            // peak gate: only the strongest band of a note plays it
const pkC = coef(150);
for (let k = 0; k < NB; k++) {
  const f = BLO * Math.pow(BHI / BLO, k / (NB - 1)), bw = f * (Math.pow(BHI / BLO, 1 / (NB - 1)) - 1) * 0.9;
  const r = Math.exp(-Math.PI * bw / sr), w = TAU * f / sr;
  bCr[k] = r * Math.cos(w); bCi[k] = r * Math.sin(w); bG[k] = 1 - r;
}
const levA = coef(200), levR = coef(25);                    // band level: 1 ms in, 6 ms out
const dw = new Float32Array(6), xw = new Float32Array(6);
let perc = 0, percDecay = Math.exp(-1 / (0.25 * sr)), percOn = 0, hasX = false;
let vGain = 1, drive = 0, breath = 0, wow = 0, odd = 0, shim = 0, mono = false, monoK = 0, dark = 1;
let maxLev = 1e-4;
const maxDecay = Math.exp(-1 / (0.15 * sr));

// --- envelope, onsets, click ---
let env = 0, slow = 0, gateG = 0, swell = 0, onset = 0, clickN = 0, click = 0, rng = 0x2545f491 | 0;
const envA = coef(300), envR = coef(4), slowC = coef(3), gA = coef(400), gR = coef(12);
let swC = coef(1.2), vAtt = 0, attC = 1;
const rand = () => { rng ^= rng << 13; rng ^= rng >>> 17; rng ^= rng << 5; return (rng | 0) * 4.656612873077393e-10; };
let cHp = 0, bLp = 0, bHp = 0;
const cHpC = coef(2500), bLpC = coef(3000), bHpC = coef(900);

// --- shimmer chorus (octave-up layer), tape wow, mod (vibrato-chorus or rotary) ---
const SSZ = pow2(Math.ceil(sr * 0.04)), SM = SSZ - 1, sBuf = new Float32Array(SSZ);
let sw = 0, shPh = 0, wPh = 0, fPh = 0;
function sread(d) { const p = sw - d, i = Math.floor(p), f = p - i; return sBuf[i & SM] * (1 - f) + sBuf[(i + 1) & SM] * f; }
const WSZ = pow2(Math.ceil(sr * 0.03)), WM = WSZ - 1, wBuf = new Float32Array(WSZ);
let ww = 0;
function wread(d) { const p = ww - d, i = Math.floor(p), f = p - i; return wBuf[i & WM] * (1 - f) + wBuf[(i + 1) & WM] * f; }
const MSZ = pow2(Math.ceil(sr * 0.02)), MM = MSZ - 1, mBuf = new Float32Array(MSZ);
let mw = 0, vPh = 0, hPh = 0, dPh = 0, hRate = 0.8, dRate = 0.7, xLp = 0;
const xC = coef(800);
function mread(d) { const p = mw - d, i = Math.floor(p), f = p - i; return mBuf[i & MM] * (1 - f) + mBuf[(i + 1) & MM] * f; }

let voice = 0, organ = 1, dry = 0, depth = 0.5, clickAmt = 0.3, mode = 1, envMode = 0, oct = 0;
let tLp = 0, tLpC = coef(4000), tLp2 = 0, oHX = 0, oHY = 0;
const oHR = 1 - TAU * 50 / sr;
let first = true, engaged = true, fast = false, p1 = false, p2 = false;

return {
  labels: /*LABELS*/,

  block(k, t, fs, down) {
    if (first) { engaged = !!fs[0]; fast = !!fs[1]; first = false; }
    const d1 = down ? down[0] : fs[0], d2 = down ? down[1] : fs[1];
    if (down) { if (d1 && !p1) engaged = !engaged; if (d2 && !p2) fast = !fast; }
    else { engaged = fs[0]; fast = fs[1]; }
    p1 = d1; p2 = d2;
    voice = Math.min(VOICES.length - 1, Math.floor(k[0] * VOICES.length));
    const V = VOICES[voice];
    for (let i = 0; i < 6; i++) { dw[i] = V.bars[i] / 8; xw[i] = V.xbars ? V.xbars[i] / 8 * k[4] : 0; }
    hasX = !!V.xbars; percOn = V.perc || 0;
    vGain = V.gain || 1; drive = V.drive || 0; breath = V.breath || 0; wow = V.wow || 0; odd = V.odd || 0; shim = V.shim || 0; mono = !!V.mono;
    vAtt = V.att || 0; attC = vAtt ? coef(1 / (TAU * vAtt / 3)) : 1;
    dark = V.dark == null ? 1 : V.dark;
    organ = k[1] * k[1] * 0.5; dry = k[2] * k[2] * 2;          // Organ at 0.7 sits about level with the dry guitar
    depth = k[3]; clickAmt = hasX ? 0 : k[4];
    tLpC = coef(1200 * Math.pow(8, k[5] * dark));             // 1.2 .. 9.6 kHz (lower ceiling on dark voices)
    mode = t[0]; envMode = t[1]; oct = t[2] - 1;
    return [engaged ? 1 : 0, engaged && fast && mode > 0 ? 1 : 0];
  },

  process(x) {
    if (!engaged) return x;
    // onsets and the guitar's envelope
    const ax = x < 0 ? -x : x;
    env += (ax > env ? envA : envR) * (ax - env);
    slow += slowC * (env - slow);
    if (env > 0.004 && env > slow * 2) { if (onset <= 0) { clickN = Math.round(sr * 0.004); perc = 1; swell = 0; } onset = Math.round(sr * 0.08); }
    else if (onset > 0) onset--;
    const gateT = env > 0.0025 ? 1 : 0;
    gateG += (gateT > gateG ? gA : gR) * (gateT - gateG);
    swell += swC * (1 - swell);
    perc *= percDecay;

    // bands -> pipes
    let y = 0, ys = 0, mx = 0, kmx = 0;
    maxLev *= maxDecay;
    for (let k = 0; k < NB; k++) {
      const zr = bCr[k] * bRe[k] - bCi[k] * bIm[k] + bG[k] * x, zi = bCr[k] * bIm[k] + bCi[k] * bRe[k];
      bRe[k] = zr; bIm[k] = zi;
      const a = Math.sqrt(zr * zr + zi * zi) + 1e-12;
      bLev[k] += (a > bLev[k] ? levA : levR) * (a - bLev[k]);
      const L = bLev[k];
      if (L > mx) { mx = L; kmx = k; }
      // a band plays only if it's a local peak (its neighbours on the same note would partly cancel the upper pipes);
      // mono voices play only the strongest band
      const isPk = mono ? (k === monoK ? 1 : 0) : L >= (k ? bLev[k - 1] : 0) && L >= (k < NB - 1 ? bLev[k + 1] : 0) ? 1 : 0;
      pkG[k] += pkC * (isPk - pkG[k]);
      const w = L / maxLev * pkG[k]; if (w < 0.08) { act[k] = 0; idle[k]++; continue; }   // weak bands: leakage and fret noise
      const cr = zr / a, ci = zi / a;
      // sub-octave: a square root of the phasor. Which root is arbitrary, so a band keeps the one closest to its
      // last sample, and a band that just came in matches its lower neighbour: neighbours on the same note add up.
      let hr = Math.sqrt(Math.max(0, (1 + cr) * 0.5)), hi = Math.sqrt(Math.max(0, (1 - cr) * 0.5));
      if (ci < 0) hi = -hi;
      const rr = act[k] || !k || !act[k - 1] ? sRe[k] : sRe[k - 1], ri = act[k] || !k || !act[k - 1] ? sIm[k] : sIm[k - 1];
      if (hr * rr + hi * ri < 0) { hr = -hr; hi = -hi; }
      if (idle[k] > IDLE && vAtt) aG[k] = 0;                 // a new note (after a real gap) fades in; sounding ones don't
      idle[k] = 0;
      act[k] = 1;
      sRe[k] = hr; sIm[k] = hi;
      if (aG[k] < 1) aG[k] += attC * (1 - aG[k]);
      const c2r = cr * cr - ci * ci, c2i = 2 * cr * ci;
      const c3r = c2r * cr - c2i * ci, c3i = c2r * ci + c2i * cr;
      const c4r = c2r * c2r - c2i * c2i, c4i = 2 * c2r * c2i;
      const s3r = hr * (hr * hr - 3 * hi * hi);                // (sub)^3 = 5 1/3'
      // pipes in octave order; T3 slides the whole registration an octave (16' can't go lower: it folds)
      let p16 = hr, p53 = s3r, p8 = cr, p4 = c2r, p23 = c3r, p2 = c4r;
      if (oct > 0) { p16 = cr; p53 = c3r; p8 = c2r; p4 = c4r; p23 = c3r * c3r - c3i * c3i; p2 = c4r * c4r - c4i * c4i; }
      else if (oct < 0) { p8 = hr; p4 = cr; p23 = s3r; p2 = c2r; }
      if (odd) p8 += odd * (c3r / 3 + (c4r * cr - c4i * ci) / 5);   // odd harmonics: a hollow, reedy 8'
      const pc = percOn === 3 ? p23 : percOn === 4 ? p2 : 0;
      const g = w * w * L * aG[k] * aG[k];
      y += g * ((dw[0] + xw[0]) * p16 + (dw[1] + xw[1]) * p53 + (dw[2] + xw[2]) * p8 + (dw[3] + xw[3]) * p4 +
        (dw[4] + xw[4]) * p23 + (dw[5] + xw[5]) * p2 + pc * perc * clickAmt * 2.5);
      if (shim) ys += g * c2r;
    }
    if (mx > maxLev) maxLev = mx;
    monoK = kmx;

    // envelope: Organ holds level while the note sounds (normalized), Follow keeps the string's decay
    let lvl;
    if (envMode === 1) lvl = 1 / (maxLev * 0.5 + 0.02);
    else lvl = gateG / (maxLev + 1e-4) * (envMode === 2 ? swell * swell : 1);
    lvl *= vGain;
    y *= lvl * 0.12; ys *= lvl * 0.12;

    // shimmer: the octave-up layer through a slow two-voice chorus
    if (shim) {
      sBuf[sw & SM] = ys;
      shPh += 0.35 / sr; if (shPh >= 1) shPh -= 1;
      const m = 0.006 * sr, d = 0.0035 * sr;
      y += shim * 0.6 * (sread(m + d * Math.sin(TAU * shPh)) + sread(m + d * Math.sin(TAU * (shPh + 0.5))));
      sw = (sw + 1) & 0x3fffffff;
    }
    // breath: noise that follows the organ's level, for flutes
    if (breath) {
      const n = rand() * lvl * mx * 0.08;
      bLp += bLpC * (n - bLp); bHp += bHpC * (bLp - bHp);
      y += (bLp - bHp) * breath;
    }
    // key click: a few ms of bright noise at each onset
    if (clickN > 0) { clickN--; click = rand() * clickAmt; } else click *= 0.9;
    cHp += cHpC * (click - cHp);
    y += (click - cHp) * 0.25 * gateG;

    // tone and low cut
    tLp += tLpC * (y - tLp); tLp2 += tLpC * (tLp - tLp2);
    const o = tLp2 - oHX + oHR * oHY; oHX = tLp2; oHY = o;
    y = o;
    // drive: an overdriven leslie preamp
    if (drive) y = Math.tanh(y * (1 + drive * 8)) / (1 + drive * 2.5);
    // tape wow and flutter, for tape-replay voices
    if (wow) {
      wBuf[ww & WM] = y;
      wPh += 0.55 / sr; if (wPh >= 1) wPh -= 1; fPh += 7.5 / sr; if (fPh >= 1) fPh -= 1;
      y = wread(0.004 * sr + wow * (0.0016 * sr * Math.sin(TAU * wPh) + 0.00005 * sr * Math.sin(TAU * fPh)));   // wow ±5 cents, flutter ±3
      ww = (ww + 1) & 0x3fffffff;
    }

    // mod
    if (mode > 0) {
      mBuf[mw & MM] = y;
      if (mode === 1) {                                        // vibrato-chorus: 6.9 Hz scanner, half wet
        vPh += 6.9 / sr; if (vPh >= 1) vPh -= 1;
        const d = 1 + (0.4 + 2.6 * depth) * 0.001 * sr * (0.5 + 0.5 * Math.sin(TAU * vPh));
        y = fast || depth > 0 ? 0.5 * y + 0.5 * mread(d) : y;
      } else {                                                 // rotary: horn (doppler + level) over a drum
        const hT = fast ? 6.7 : 0.8, dT = fast ? 5.8 : 0.67;
        hRate += (hT - hRate) * (hT > hRate ? 1.5 : 0.8) / sr; dRate += (dT - dRate) * (dT > dRate ? 0.35 : 0.25) / sr;
        hPh += hRate / sr; if (hPh >= 1) hPh -= 1; dPh += dRate / sr; if (dPh >= 1) dPh -= 1;
        xLp += xC * (y - xLp);                                 // 800 Hz crossover
        const hs = Math.sin(TAU * hPh), ds = Math.sin(TAU * dPh);
        const hornHi = mread(1 + (0.5 + 0.5 * hs) * 0.0012 * sr * (0.3 + depth)) - xLp;   // doppler on the highs
        y = xLp * (1 - 0.35 * depth * (0.5 + 0.5 * ds)) + hornHi * (1 - 0.5 * depth * (0.5 - 0.5 * hs));
      }
      mw = (mw + 1) & 0x3fffffff;
    }
    return y * organ + x * dry;
  },
};

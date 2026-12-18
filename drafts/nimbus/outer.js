// Nimbus is the chain that got closest to the Cloudburst: the Orchestrion (strings only, Dry 0) into the Ambient
// reverb. At Ensemble forte with Mod and Tone at noon, both engines get exactly the settings of that chain (only the
// strings' level is 4.5 dB up): Orchestrion Strings 6.5, Dry 0, Attack 5, Ensemble 6.5, Tone 4.5, Bowed, Light vibrato; Ambient Mix 5, Tone 5,
// Mod 4. On top: a Voice knob, a bass pad, hold on release, Wide, and Decay from rooms to 20 s.
// (The earlier Tail version, the reverb first and then bowed, is drafts/nimbus/outer-tail.js.)
const amb = makeAmbient(sr), ambR = makeAmbientR(sr), s1 = makeStrings(sr), sb = makeStrings(sr);
const VOICES_N = ['Machine', 'Orchestra', 'Cellos', 'Violins', 'Pizzicato', 'Synth strings', 'Choir', 'Slow swell', 'Octave shimmer'];   // as in strings.js
const BASS = [2, 5, 6];                                         // T2: the bass pad as Cellos, Synth strings or Choir
// T1 Ensemble: [your playing into the reverb, strings level (Orchestrion knob), bass pad level]
//   off: the plain reverb · mp: the strings under your playing · forte: strings only (the chain), and the bass pad
const ENS = [[1, 0, 0], [1, 0.62, 0], [1, 0.84, 0.65]];        // your playing always goes into the reverb: noodle over the pad and you get reverb, not more pad        // forte's strings sit 4.5 dB over the chain's 6.5 (a pure level change: the strings swell in, so they read quieter than your playing)
const TAU = 6.283185307179586;
const kA = [0.87, 0.5, 0.3, 0.5, 0.4, 0], tA = [1, 1, 0];      // Ambient, as in the chain (its own Ensemble off)
const kR = [0.87, 0.5, 0.33, 0.5, 0.4, 0];                      // the right tank (Wide): a little more pre-delay
const kS = [0, 0.65, 0, 0.5, 0.65, 0.45, 1], tS = [1, 1, 1];    // Orchestrion, as in the chain; Dry 0 (we add your playing); [6] = LFO rate
const kB = [0, 0, 0, 0.65, 0.65, 0.2, 1], tB = [1, 1, 1];       // bass pad: an octave down + the played note, dark
const fsS = [true, false], dn = [false, false];
let subOn = null;                                               // the Orchestrions' own on/off, which only a press changes
let width = 2, engaged = true, first = true, p1 = false, dryIn = 0, strOn = true, bassOn = true;
const oc = [0, 0], ob = [0, 0];
// A short chorus on the whole cloud, above noon on Mod: two voices per side on a 5 ms delay swept by ±1.5 ms (too short
// to hear as an echo), blended with the cloud; left and right a quarter cycle apart.
const CZ = 1024, CK = CZ - 1, chL = new Float32Array(CZ), chR = new Float32Array(CZ);
let chW = 0, chPh = 0, chInc = 0, chA = 0, chG = 0;
function chRead(b, d) { const p = chW - d, i = Math.floor(p), f = p - i; return b[i & CK] * (1 - f) + b[(i + 1) & CK] * f; }
function chorus(b, y, q) {
  b[chW & CK] = y;
  if (chG < 1e-4) return y;
  const base = 0.005 * sr, dep = 0.0015 * sr;
  const v1 = chRead(b, base + dep * Math.sin(TAU * (chPh + q))), v2 = chRead(b, base + dep * Math.sin(TAU * (chPh + q + 0.5)));
  return y * (1 - 0.35 * chG) + (v1 + v2) * 0.42 * chG;      // the voices partly cancel: this keeps the level
}
function chTick() { chG += 0.001 * (chA - chG); chPh += chInc; if (chPh >= 1) chPh -= 1; chW++; }
// a long tail keeps building while you play: a soft knee from -3 dBFS keeps it off the clamp
const knee = (y) => { const m = y < 0 ? -y : y; return m > 0.7 ? (y < 0 ? -1 : 1) * (0.7 + 0.3 * Math.tanh((m - 0.7) / 0.3)) : y; };

// the bass pad hears only the low end (two poles at 240 Hz), so it bows the bass strings, and its output is kept
// to the bass (two poles at 350 Hz; the cello body adds top), with make-up for what the filters take off
// (240 Hz in, 350 out heard only your low strings, and the pad was mostly an octave below them, which a guitar cab
// barely plays: Tone right of noon did nothing; left jumped +8 dB on chords and lost notes above the open G)
const BIN = 400, BOUT = 500;
const bC = 1 - Math.exp(-TAU * BIN / sr), oC = 1 - Math.exp(-TAU * BOUT / sr), BMK = 1.9;
let bi1 = 0, bi2 = 0, bo1 = 0, bo2 = 0, bp1 = 0, bp2 = 0;
const lowIn = (v) => { bi1 += bC * (v - bi1); bi2 += bC * (bi1 - bi2); return bi2; };
const lowOutL = (v) => { bo1 += oC * (v - bo1); bo2 += oC * (bo1 - bo2); return bo2 * BMK; };
const lowOutR = (v) => { bp1 += oC * (v - bp1); bp2 += oC * (bp1 - bp2); return bp2 * BMK; };

// Hold: when you let go, the strings freeze (the Orchestrion's own crossfaded loop) and fade over the Decay time;
// a new pick hands back to live bowing. Read from the dry input.
let env = 0, slow = 0, peak = 0, held = false, holdG = 1, holdT = 1, toggle = false, playing = 0, wasPick = false;
const envA = 1 - Math.exp(-1 / (0.002 * sr)), envR = 1 - Math.exp(-1 / (0.03 * sr)), slowC = 1 - Math.exp(-1 / (0.4 * sr));
// a pick's click: highs over 2 kHz jumping over their recent level, even when the level overall barely moves (legato
// runs, where the last note still rings)
const hpC = 1 - Math.exp(-TAU * 2000 / sr), hA = 1 - Math.exp(-1 / (0.001 * sr)), hR = 1 - Math.exp(-1 / (0.02 * sr)), hS = 1 - Math.exp(-1 / (0.15 * sr));
let hLp = 0, hEnv = 0, hSlow = 0, click = false;
const sense = (x) => {
  const a = x < 0 ? -x : x; env += (a > env ? envA : envR) * (a - env); slow += slowC * (env - slow); if (env > peak) peak = env;
  hLp += hpC * (x - hLp); const h = x - hLp, ha = h < 0 ? -h : h;
  hEnv += (ha > hEnv ? hA : hR) * (ha - hEnv); hSlow += hS * (hEnv - hSlow);
  if (hEnv > 0.003 && hEnv > hSlow * 3) click = true;
  gG += (gT > gG ? gUp : gDn) * (gT - gG);
  bloom += (bloom < bloomT ? 0.00002 : 0.0003) * (bloomT - bloom);   // grows slowly; settles back in ~80 ms on a new note
};

// what goes into the reverb: your playing (per Ensemble), the strings, the bass pad. Bypassed, the Orchestrions pass
// their input with their tails: keep only the tails (the reverb then passes the dry with its trails).
// xg is what the strings bowed (your playing through the note-length gate); bypassed, they pass it with their tails
function feed(x, xg, strings, bass) {
  const s = strOn ? strings - (engaged ? 0 : xg) : 0, b = bassOn ? bass : 0;
  return (engaged ? x * dryIn : x) + (s * balS + b * balB) * holdG * bloom;
}
// Only longer notes reach the pads: the strings bow a note once it has lasted half a second (fully by 0.75 s), and a
// new pick shuts the gate in ~10 ms. Quicker notes leave the held pad alone; a note past 0.6 s takes over.
const GATE_S = 0.5;
let age = 0, gT = 0, gG = 0;
// the strings hear your playing 20 ms late, so the gate has shut before a pick's attack reaches them (detecting the
// pick, then closing, let every quick note's attack through)
const LA = Math.round(0.02 * sr), laBuf = new Float32Array(LA);
let laW = 0;
function late(x) { const y = laBuf[laW]; laBuf[laW] = x; laW = laW + 1 === LA ? 0 : laW + 1; return y; }
// and lifted back toward the note's pick level (up to +12 dB): by the time the gate opens, a plucked note has fallen
// ~10 dB, and the strings would build a weak pad from it
let lift = 1;
function lifted(v) { const want = Math.min(4, Math.max(1, (peak * 0.5) / (env + 1e-5))); lift += 0.0005 * (want - lift); return v * lift; }
const gUp = 1 - Math.exp(-1 / (0.05 * sr)), gDn = 1 - Math.exp(-1 / (0.01 * sr));
// Bloom: the longer you hold a note, the more the strings swell: up to +6 dB over about 5 s. A new note starts it again.
const BLOOM = 1, BLOOM_S = 2.5, SUSTAIN = 3;
let bloom = 1, bloomT = 1, noteT = 0;
let balS = 1, balB = 1;                                          // Tone: the strings against the bass pad
// Mix is your dry guitar against the effect: the pads (strings, bass) plus their cloud, the cloud at the level the
// chain's Ambient (Mix 5) gave it. The reverb runs all wet. At Mix full it is the chain: strings and cloud, no dry.
// The dry stays full to 0.8 and the effect comes in gently (a third at noon, full at 0.8); then the dry falls away.
const CLOUD = 0.5 / 0.75;
let dryT = 1, wetT = 0.4, dryG = 1, wetG = 0.4;
function effect(f, pads, cloud) { return pads + CLOUD * cloud; }
function out(x, e) { return x * dryG + e * wetG; }
function mono(x) {
  sense(x);
  holdG += 0.002 * (holdT - holdG); dryG += 0.002 * (dryT - dryG); wetG += 0.002 * (wetT - wetG);
  const xg = lifted(late(x)) * gG, xb = lowIn(xg);
  const str = strOn ? s1.process(xg) : 0;
  const bas = bassOn ? lowOutL(sb.process(xb) - (engaged ? 0 : xb)) : 0;
  const f = feed(x, xg, str, bas), c = amb.process(f);
  // bypassed, the reverb passes the dry with its trails (and the pads' tails ride in its input)
  const y = engaged ? out(x, chorus(chL, effect(f, f - x * dryIn, c), 0)) : c;
  chTick();
  return knee(y);
}

return {
  labels: {
    name: 'Nimbus',
    defaults: { k: [0.9, 0.5, 0.3, 0.5, 0.5, 0.72], t: [2, 0, 2] },   // Choir, forte, ~13 s, Wide; the synth behind your playing (about -8 dB)
    knobs: ['Decay', 'Mix', 'Pre-delay', 'Tone', 'Mod', 'Voice'],
    steps: { 5: VOICES_N },
    units: { 0: ['exp', 0.3, 20, 's'], 2: ['sq', 0, 500, 'ms'] },     // Decay as rt; Pre-delay is the Ambient's k² × 500 ms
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
    // rt = 0.3 * (20 / 0.3)^k.
    const rt = 0.3 * Math.pow(20 / 0.3, k[0]);
    kA[0] = k[0] * Math.log(20 / 0.3) / Math.log(50 / 0.3); kA[1] = 1; kA[2] = k[2];   // all wet: we mix
    const mx = k[1];
    dryT = mx <= 0.8 ? 1 : (1 - mx) / 0.2; wetT = Math.min(1, (mx / 0.8) * (mx / 0.8));
    kR[2] = Math.min(1, k[2] + 0.03);
    // Tone and Mod: noon is the chain's own settings; Mod goes stronger above it (depth and speed together)
    const tone = k[3], m = k[4];
    // Tone balances the strings against the bass pad: both present at noon (the pad at 2x, +6 dB). Left, the strings fade
    // and the bass pad comes up another 6 dB; right, the bass pad fades out and the strings stay.
    // Brightness stays at the chain's.
    balS = tone < 0.5 ? 2 * tone : 1;
    balB = 2 * (tone > 0.5 ? 2 * (1 - tone) : 1 + (1 - 2 * tone));
    kA[3] = 0.5; kS[5] = 0.45; kB[5] = 0.2;
    kA[4] = 0.8 * m;                                             // the tank's drift
    // strings: ensemble chorus, vibrato (Light at noon), LFO speed. Above noon the chorus deepens only a little (its
    // delays swept far apart sounded like echoes) and speed does more: 2x at full.
    // Above noon only speed grows (chorus is pitch movement, depth x speed; more depth spreads the voices in time and
    // reads as echoes), and a short chorus joins on the cloud.
    const up = Math.max(0, m - 0.5);
    kS[4] = m <= 0.5 ? 1.3 * m : 0.65; tS[2] = 2 * m; kS[6] = m <= 0.5 ? 0.5 + m : 1 + 3 * up;
    chA = engaged ? 2 * up : 0; chInc = (0.6 + 2.4 * up) / sr;                 // the cloud's chorus: none at noon, full at the top
    kB[4] = m <= 0.5 ? 0.9 * m : 0.45 + 0.3 * up; tB[2] = m; kB[6] = 0.5 + 0.5 * m;   // the bass pad moves about half as much
    for (const i of [0, 1, 3, 4]) kR[i] = kA[i];
    // the reverb keeps its own bypass-with-trails and Freeze / Infinite logic: hand it the switches as they are
    const led = amb.block(kA, tA, fs, down); ambR.block(kR, tA, fs, down);

    const [d, sl, bl] = ENS[t[0]];
    dryIn = d; kS[1] = sl; kB[1] = bl; strOn = sl > 0; bassOn = bl > 0;
    kS[0] = k[5]; kB[0] = (BASS[t[1]] + 0.5) / 9;

    // Hold. A pick (a jump over the recent level) releases it; letting go engages it. Held, the strings fade 60 dB
    // over 3x the Decay time: every note gets that layer of sustain under the next.
    const pick = (env > 0.004 && env > slow * 2) || click; click = false;
    if (pick && !wasPick) {                                     // a new note: a padded one before it holds under it
      if (!held && strOn && age > GATE_S * sr) { held = true; toggle = true; }
      peak = env; playing = 0; noteT = 0; age = 0;              // (a quick note doesn't release a held pad)
    }
    else if (env > 0.004) age += 128;
    gT = Math.min(1, Math.max(0, (age - GATE_S * sr) / (0.25 * sr)));
    if (held && age > (GATE_S + 0.1) * sr) { held = false; toggle = true; }     // a longer note takes over
    if (!held && env > 0.004) noteT += 128;                    // held strings keep the bloom they reached
    bloomT = 1 + BLOOM * (1 - Math.exp(-noteT / (BLOOM_S * sr)));
    wasPick = pick;
    if (!held && env > 0.004) playing += 128;
    // letting go: a sudden drop (muting: under 40% of the recent level), or the note 20 dB down from its pick. (9 dB
    // under the peak, as before, caught a pick's own attack: it held, and faded, while you were still playing.)
    if (!held && strOn && age > GATE_S * sr && (env < slow * 0.4 || env < peak * 0.1)) { held = true; toggle = true; playing = 0; }   // only a padded note holds
    holdT = held ? holdT * Math.exp(-6.9 * 128 / (SUSTAIN * rt * sr)) : 1;   // a base layer of sustain: 60 dB over 3x the Decay time
    dn[1] = toggle; toggle = false;                              // the Orchestrion's Freeze is a tap on its FS2
    // The Orchestrions switch on and off only on a press of their FS1 (they read the press state we hand them), so
    // press it whenever Nimbus turns on or off. Without this, a Nimbus that started bypassed (the host starts every
    // pedal off) never turned its strings on: it played as a plain reverb.
    if (subOn === null) subOn = engaged;
    dn[0] = engaged !== subOn; if (dn[0]) subOn = engaged;
    fsS[0] = engaged;
    s1.block(kS, tS, fsS, dn); sb.block(kB, tB, fsS, dn);
    width = t[2];
    return [engaged ? 1 : 0, led ? led[1] : 0];
  },

  process(x) { return mono(x); },

  stereo(l, r, o) {
    const x = (l + r) * 0.5;
    if (width === 0) { const y = mono(x); o[0] = y; o[1] = y; return; }
    sense(x);
    holdG += 0.002 * (holdT - holdG);
    const xg = lifted(late(x)) * gG, xb = lowIn(xg);
    if (strOn) s1.stereo(xg, xg, oc); else { oc[0] = 0; oc[1] = 0; }   // the strings spread L, C, R
    if (bassOn) { sb.stereo(xb, xb, ob); ob[0] = lowOutL(ob[0] - (engaged ? 0 : xb)); ob[1] = lowOutR(ob[1] - (engaged ? 0 : xb)); } else { ob[0] = 0; ob[1] = 0; }
    dryG += 0.002 * (dryT - dryG); wetG += 0.002 * (wetT - wetG);
    const fl = feed(x, xg, oc[0], ob[0]), fr = feed(x, xg, oc[1], ob[1]);
    let cl, cr;
    if (width === 2) { cl = amb.process(fl); cr = ambR.process(fr); }      // Wide: a tank per side
    else { cl = amb.process(0.5 * (fl + fr)); cr = cl; }                   // Stereo: one tank; the pads keep their spread
    if (!engaged) { chTick(); o[0] = knee(cl); o[1] = knee(cr); return; }  // bypassed: the dry with the trails
    const a = chorus(chL, effect(fl, fl - x * dryIn, cl), 0), b = chorus(chR, effect(fr, fr - x * dryIn, cr), 0.25); chTick();
    o[0] = knee(out(x, a)); o[1] = knee(out(x, b));
  },
};

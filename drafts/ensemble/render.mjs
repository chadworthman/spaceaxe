// Builds the Ensemble lab: variant patches (patches/lab/), WAV renders of one DI phrase through
// each, and data for the comparison board. Run from the repo root: node drafts/ensemble/render.mjs
import fs from 'fs';
const sr = 48000;
const base = fs.readFileSync('patches/ambient-reverb.js', 'utf8');
const V = [
  { id: 'ref', name: 'Reverb only', engine: 'tracked', ens: 0, desc: 'The same reverb with the Ensemble at zero. The reference.' },
  { id: 'a', name: 'A · Tracked synth, locked', engine: 'tracked', desc: 'Strings synth on the note you play. The note only changes on a new pick attack, with no glide.',
    t1: null, t3: null },
  { id: 'b', name: 'B · Grain ensemble', engine: 'grain', desc: 'Your own signal, granular-shifted −8¢, +8¢ and an octave down, swelling in under each attack. No pitch tracking.',
    t1: ['Detune', 'Oct down', 'More oct'], t3: ['Dark', 'Warm', 'Bright'] },
  { id: 'c', name: 'C · String machine', engine: 'strings', desc: 'A 1970s string-ensemble chorus (three swept delays) on your signal, darkened, with a slow swell.',
    t1: ['Subtle', 'Classic', 'Deep'], t3: ['Dark', 'Warm', 'Bright'] },
  { id: 'd', name: 'D · Grain + strings', engine: 'grainstrings', desc: 'B’s detune and octave down, through C’s string-ensemble chorus.',
    t1: ['Detune', 'Oct down', 'More oct'], t3: ['Dark', 'Warm', 'Bright'] },
  { id: 'e', name: 'E · Band harmonics', engine: 'bands', desc: '48 bands; each band’s octave and octave-plus-fifth rebuilt from its own phase, with a slow bloom and sustain. No pitch tracking; chords stay intact.',
    t1: ['Octave', 'Oct + 5th', 'Full'], t3: ['Fast', 'Bloom', 'Slow'] },
  { id: 'f', name: 'F · Band harmonics + string machine', engine: 'bandsens', desc: 'E’s harmonic layer through the string-ensemble chorus, for a more Solina-like width.',
    t1: ['Octave', 'Oct + 5th', 'Full'], t3: ['Fast', 'Bloom', 'Slow'] },
];
const q = (a) => JSON.stringify(a).replace(/"/g, "'").replace(/,/g, ', ');
function variantSrc(v) {
  const t1 = v.t1 || ['Single', 'Chord', 'Low chord'], t3 = v.t3 || ['Strings', 'Vox', 'Glass'];
  return base.replace(/const ENGINE = '[a-z]+';/, `const ENGINE = '${v.engine}';`)
    .replace("name: 'Ambient',", `name: 'Ambient ${v.id.toUpperCase()}',`)
    .replace(/toggles: \[\[[^\]]*\], (\[[^\]]*\]), \[[^\]]*\]\],/, `toggles: [${q(t1)}, $1, ${q(t3)}],`);
}
// DI phrase: Karplus-Strong plucks. 4 single notes, a held E minor strum, a quick riff, then tails.
const N = sr * 16, di = new Float32Array(N);
function pluck(f, t0, dur, amp) {
  const L = Math.round(sr / f), ring = new Float32Array(L), at = Math.round(t0 * sr), end = Math.min(N, at + Math.round(dur * sr));
  let seed = Math.round(f * 1000) | 1; const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x3fffffff) - 1;
  for (let k = 0; k < L; k++) ring[k] = rnd();
  for (let k = at, j = 0; k < end; k++, j = (j + 1) % L) {
    const fade = k > end - 480 ? (end - k) / 480 : 1;
    di[k] += ring[j] * amp * fade; ring[j] = 0.4975 * (ring[j] + ring[(j + 1) % L]);
  }
}
[220, 261.63, 329.63, 392].forEach((f, i) => pluck(f, i, 1.05, 0.22));
[82.41, 123.47, 164.81, 196, 246.94, 329.63].forEach((f, i) => pluck(f, 4 + i * 0.022, 4, 0.13));
[329.63, 392, 440, 392, 329.63, 293.66, 329.63, 246.94].forEach((f, i) => pluck(f, 8.2 + i * 0.22, 0.26, 0.2));
const g = (a, f) => { const w = 2 * Math.PI * f / sr, c = 2 * Math.cos(w); let s1 = 0, s2 = 0; for (const x of a) { const s = x + c * s1 - s2; s2 = s1; s1 = s; } return Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - c * s1 * s2)) / a.length; };
const rms = (a) => Math.sqrt(a.reduce((s, v) => s + v * v, 0) / a.length);
function render(src, ens) {
  const p = new Function('sr', src)(sr), D = p.labels.defaults;
  const K = D.k.slice(); K[5] = ens; K[1] = 0.5; const T = D.t.slice();
  const out = new Float32Array(N); const t0 = performance.now();
  for (let n = 0; n < N; n += 128) { p.block(K, T, [true, true], [false, false]); for (let i = 0; i < 128 && n + i < N; i++) out[n + i] = p.process(di[n + i]); }
  return { out, cpu: (performance.now() - t0) / 1000 / 16 };
}
function wav(path, a, gain) {
  const b = Buffer.alloc(44 + a.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + a.length * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(a.length * 2, 40);
  for (let i = 0; i < a.length; i++) b.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(a[i] * gain * 32767))), 44 + i * 2);
  fs.writeFileSync(path, b);
}
const ENS = 0.7, results = [];
const ref = render(base, 0);   // Ensemble at zero: the engine doesn't matter
for (const v of V) {
  const src = variantSrc(v);
  if (v.id !== 'ref') fs.writeFileSync(`patches/lab/ensemble-${v.id}.js`, src);
  const r = v.id === 'ref' ? ref : render(src, v.ens ?? ENS);
  const pad = r.out.map((x, i) => x - ref.out[i]);
  const peak = r.out.reduce((m, x) => Math.max(m, Math.abs(x)), 0);
  results.push({ ...v, cpu: r.cpu, padDb: v.id === 'ref' ? null : 20 * Math.log10(rms(pad) + 1e-12), rms: rms(r.out), peak, out: r.out });
}
const target = Math.min(...results.map((r) => 0.25 / r.peak));        // one gain for all: levels stay honest, nothing clips
const meta = results.map(({ out, ...r }) => { wav(`drafts/ensemble/${r.id}.wav`, out, target); return { ...r, file: `${r.id}.wav`, loudDb: 20 * Math.log10(r.rms * target) }; });
fs.writeFileSync('drafts/ensemble/variants.json', JSON.stringify({ ensemble: ENS, sampleRate: sr, seconds: 16, variants: meta }, null, 2));
wav('drafts/ensemble/di.wav', di, 1);
for (const m of meta) console.log(m.name.padEnd(28), 'pad', m.padDb == null ? '   —  ' : m.padDb.toFixed(1).padStart(6), 'dB | mix', m.loudDb.toFixed(1), 'dB | CPU', (m.cpu * 100).toFixed(2) + '% (JS, this Mac)');

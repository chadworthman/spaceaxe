# guitar-fx: notes for Claude

Custom guitar/bass effects. Prototype in the browser, then port the good ones to a Daisy Seed pedal.

## Goals, in order

1. **Ambient reverb pedal**: an original, more customizable take on the Strymon Cloudburst idea (modulated ambient reverb + "ensemble" pad). Current focus.
2. **Browser pedalboard**: chain stock effects (gate, comp, drive, amp, cab, chorus, delay, reverb) plus custom pedals, for guitar and bass.
3. **Hardware**: take proven effects to a physical pedal (Daisy Seed3).

## What's here

- `app/index.html` (**spaceaxe**, formerly the Hothouse emulator; the landing page is `index.html`): a browser guitar rig. Up to three virtual Hothouse pedals (6 knobs, 3 three-way toggles, 2 footswitches, 2 LEDs each), NAM amps and cabs, a tuner and a gate, all with live guitar input. The patch editor is on the page, and ⌘↵ hot-reloads the patch. The default patch is drive → delay. One file, no build step.
  - Run it: `python3 -m http.server 8792 --bind 127.0.0.1`, then open http://127.0.0.1:8792/app/ in Chrome (the landing page is at /). The browser needs localhost for mic/interface access. Port 8791 belongs to petal and 8765 to another project.
  - Guitar goes into input 1 of the audio interface. Only channel 1 is processed. Use headphones.
  - **Load DI file…** loops a WAV for testing without a guitar.
  - Bundled patches live in `patches/` and load from the patch picker: `ambient-reverb.js` (FDN reverb), `phaser.js`, `chorus.js` (chorus/vibrato/flange), `tremolo.js` (amplitude/harmonic/opto) and `rotary.js`. The mod pedals use FS2 for tap tempo; the rotary uses it for slow/fast. `labels.defaults` sets each patch's starting knobs.
  - **Rigs:** the Rigs… menu has player presets plus My rigs (saved to IndexedDB). Save, Export and Import a whole-rig JSON snapshot (`app: 'spaceaxe'`, `version: 1`); bundled amps and cabs are saved by name, your own files are embedded (a model as text, an IR as base64).
  - **Chain:** up to 4 pedals in series, each with its own patch, controls and CPU meter (share of real time in the browser, not yet scaled to the Daisy). Click a pedal to edit its patch. One worklet runs the chain pedal by pedal per block.
  - **Board view** (B): stylised PCB with the Seed3, silkscreen designators and traces routed to the real control positions. It is not the actual Hothouse layout.
  - **Strobe tuner** (T): runs on the chain input. YIN picks the note, then quadrature mixers at 1×/2×/4× the note drive the strobe bands. It mutes the output by default.
  - **Layout:** a rack of 1U Input + Tuner, 2U Amp, and 1U Dynamics (gate, bus comp + limiter, meters). Below it, four 280 px pedal slots and the patch editor; below 1660 px the editor drops under the pedals.
  - **Amp knobs:** Gain (pre-model drive), then Bass / Middle / Treble / Presence as a tone stack after the model and before the cab, then Master. Noon is flat/unity.
  - **Noise gate:** in the worklet on the chain input, after the tuner tap and before pedal 1. Threshold −90..−20 dB, Release 10 ms..1 s, 6 dB hysteresis, 40 ms hold. Its card sits between Amp and Tuner.
  - **Stereo amps:** the Mono/Stereo button adds Amp 1 (left) and Amp 2 (right), each with its own model, cab and knobs, plus a Width knob. In stereo every pedal gets an L / Both / R selector. The worklet runs two paths: a pedal on Both gets a second instance for the right side; on L or R it processes that side only. The chain's left output feeds Amp 1 and its right output feeds Amp 2.
  - **Amp CPU and auto Master:** NAM runs in TONE3000's own worklet, so each model is rendered offline for 1 s when it loads. The render time gives its CPU share, and its loudness on a Karplus-Strong strum at −18 dBFS RMS sets Master so the model lands at −20 dB RMS. This applies only right after a load. Preset `knobs` in `presets/index.json` set Gain and EQ.
  - **Out L / Out R meters** come from a master bus (`A.out`) before the destination.
  - **Debug handle:** `window.__hh` exposes `{ ctx, AMPS, A }` for headless tests.
  - **Amp model gain:** distortion at a 196 Hz tone, −30 dBFS in: JC-120 0.1% (the only truly clean capture), Ampeg 3%, bass rig 1%, Dumble 6%, and the rest 13–25%. The TONE3000 Deluxe is an edge-of-breakup capture (both its A1 and A2 files), so its preset starts with Gain at about −16 dB.
  - **Amp presets:** `presets/index.json` lists the bundled models and IRs. Each model names its default `cab`, which loads with it. All are MIT; see `presets/CREDITS.md`. Ask TONE3000 to confirm that MIT covers their `library/` before a public launch.
  - **Headless tests:** always launch Chrome with `--mute-audio`, or the test audio plays through the speakers.
  - **Amp · Cab:** after the chain. `.nam` models run through vendored `neural-amp-modeler-wasm` 4.1.0 (TONE3000, MIT) in `vendor/nam/`, and cab IRs through its `IrNode`. The model and IR persist in IndexedDB. The AudioContext runs at the device's native rate, because forcing a rate makes Chrome resample and adds latency. NAM models are trained at 48 kHz and the library doesn't resample, so set the interface to 48 kHz.

## Publishing

- GitHub: https://github.com/chadworthman/spaceaxe (public, `main`). Commit as chadworthman <chadworthman@gmail.com>; push only when asked. The repo has no LICENSE yet.
- Space: **spaceaxe** (`spc_a2c84335f9a44568a8ecb23eb8b0dcb2`, Chad's Team), public, at https://spaceaxe.space.fast/.
- **Pushing to `main` deploys.** The repo is connected to the Space with production auto-deploy on and no root directory, so the repo root is the site exactly as laid out: the landing page at `/` (`index.html`) and the rig at `/app/` (`app/index.html`, with `<base href="/">`). Assets sit at the root: `patches/`, `presets/`, `vendor/nam/`, `icons/`, `img/`, `favicon.svg`, `manifest.webmanifest` (start_url `/app/`), `og.png`. `drafts/`, `CLAUDE.md` and `README.md` are served too, which is fine for now.
- After a push, check the build (`listSpaceBuilds`) and the live URLs. Roll back by promoting an earlier version (`promoteSpaceVersion`).
- Locally, `python3 -m http.server 8792 --bind 127.0.0.1` at the repo root matches production.
- The NAM worklet is loaded from a blob URL (`namAttach`). A direct `addModule('/vendor/nam/nam-worklet.js')` was refused with a 403 in a signed-in browser session.
- `.gitignore` excludes `*.wav` except `presets/irs/*.wav`, which are the cab IRs.

## Patch API (emulator)

The patch is a JS function body called once with `sr`. It returns `{ labels, block(k, t, fs), process(x) }`:

- `k[0..5]`: knobs, 0..1.
- `t[0..2]`: toggles, 0 = up, 1 = middle, 2 = down.
- `fs[0..1]`: footswitches, true = engaged (latched by the host on each press).
- `down[0..1]` (optional 4th `block` arg): physical press state, true while held. Use it for tap/hold logic, as momentary Hothouse switches need.
- `block()`: runs once per 128-sample block (read controls here, like a Daisy AudioCallback). It can return `[led1, led2]`.
- `process(x)`: per sample, mono in, mono out. The host clamps output to ±1 (like the hardware) and zeroes NaN/Inf.
- Write patches so they port line for line to DaisySP C++:
  - `let` state becomes class members.
  - Preallocate buffers (`Float32Array`, sized from `sr`).
  - No allocation or closures created per sample.

## Ambient reverb plan (Cloudburst-style, own algorithm)

Don't copy Strymon's algorithm, name or branding. The control map below is the Cloudburst's, opened up:

- **Knobs:** Decay, Mix, Pre-delay, Tone, Mod, Ensemble amount (continuous; on the Cloudburst it's a 3-position switch).
- **T1:** Ensemble partials: Octave / Oct + 5th / Full. (Diffusion is fixed at medium.)
- **T2:** Low end cut / flat / boost. Also fixed on the Cloudburst.
- **T3:** Ensemble bloom: Fast / Bloom / Slow.
- **FS1:** bypass with trails.
- **FS2:** tap = Freeze, hold = Infinite. Hothouse footswitches are momentary, so this is pure firmware.

DSP:

- **Reverb core:** stereo 8-line FDN (Householder or Hadamard feedback matrix), slow random modulation per line, one-pole damping in the loop (Tone), and a low shelf or HPF in the loop (Low end). Diffusion means input allpass stages. Dattorro plate is the cheaper fallback.
- **Ensemble (chosen: engine F, `bandsens`):** follows Strymon's public description: 48 bands, generating upper harmonic partials of what's in each band, blended into the reverb. Our version uses 48 complex one-pole resonators (70 Hz to 6 kHz). Each band's partials (n = 1..4) are rebuilt from its phase (z^n/|z|^(n-1)) with a slow-attack, slow-release level, sent through a string-ensemble chorus (three delays swept by 0.63 Hz and 6.3 Hz LFOs), and fed into the tank. There's no pitch tracking. Tone tilts the partial weights; T1 picks partials; T3 sets the bloom. It costs about 3% of realtime in JS. The other engines (tracked synth, grain, string machine) remain behind the `ENGINE` constant for the lab; `drafts/ensemble/render.mjs` regenerates `patches/lab/` and the comparison board (`drafts/ensemble/board.html`).
- **Freeze:** feedback 1.0, input muted into the tank, modulation keeps running.
- Mind the Daisy CPU budget (480 MHz M7). An FDN plus pitch shifters fits. Keep an eye on the FFT pad.

Build order: reverb + knobs + Freeze first. Tune by ear in the emulator, then add the Ensemble pad.

## Hardware decisions

- **Brain:** Daisy Seed3 (Daisy Audio, formerly Electrosmith). 480 MHz Cortex-M7, 65 MB RAM, 8 MB flash, USB-C, new codec (32-bit/192 kHz). It drops into Seed-based pedal PCBs and runs the same firmware.
- **Board options** (same 6 knobs / 3 toggles / 2 footswitches, so one control map works on both):
  - **Seed3 Pedal Dev Kit** ($199.99, includes a Seed3 and a 9V PSU). Adds 2 tactile buttons, an RGB LED and an **expression input**. Bare board, no enclosure.
  - **Cleveland Music Co. Hothouse** kit + Seed3 (~$155). 125B powder-coated enclosure, momentary footswitches. No expression or MIDI. Holding FS1 for 2 s enters the bootloader.
  - Possible path: develop on the Dev Kit, then flash the same firmware to a Hothouse for the pedalboard. Only the pin/hardware class differs.
- **FunBox** (GuitarML) is the DIY option if expression + MIDI are needed in a 125B.
- Electrosmith's Daisy Petal is discontinued. libDaisy's `daisy_petal` class lives on in the community boards.

## Toolchain (not set up yet)

- Arm GCC toolchain + libDaisy + DaisySP. Check the current Daisy docs (docs.daisy.audio) for the macOS install steps before installing anything.
- Hothouse: Cleveland Music Co.'s companion repo supplies `hothouse.h`.
- Flash with the Daisy web programmer in Chrome (DFU over USB), or `make program-dfu`.
- Faust is the planned portable source language: one `.dsp` file compiles to WAM2 (browser pedalboard), LV2 (MOD Dwarf) and C++ (Daisy). It isn't used yet.

## Browser pedalboard notes (later)

- Host on the **WAM 2.0** plugin standard so stock pedals, Faust exports and third-party WAMs all chain the same way.
- Amps: `neural-amp-modeler-wasm` (TONE3000's NAM core build). Cabs: ConvolverNode with user-loaded IRs.
- Show a per-pedal CPU meter scaled to the Daisy budget, so it's clear what will fit on hardware.
- Bass: a dry-low-end blend (crossover around 100 Hz) on drive and fuzz pedals.
- Target Chromium. Expect 10–25 ms round-trip latency on a Mac with a decent interface.
- Prior art: Axion (browser rig with NAM), the WAM pedalboard (Université Côte d'Azur).

## Conventions

- Chad wants terse, technical answers and direct commands.
- Commit and push only when asked.

# guitar-fx: notes for Claude

Custom guitar/bass effects. Prototype in the browser, then port the good ones to a Daisy Seed pedal.

## Goals, in order

1. **Ambient reverb pedal**: an original, more customizable take on the Strymon Cloudburst idea (modulated ambient reverb + "ensemble" pad). Current focus.
2. **Browser pedalboard**: chain stock effects (gate, comp, drive, amp, cab, chorus, delay, reverb) plus custom pedals, for guitar and bass.
3. **Hardware**: take proven effects to a physical pedal (Daisy Seed3).

## What's here

- `hothouse-emulator.html`: a virtual Hothouse pedal (6 knobs, 3 three-way toggles, 2 footswitches, 2 LEDs) with live guitar input. The patch editor is on the page, and ⌘↵ hot-reloads the patch. The default patch is drive → delay. One file, no build step.
  - Run it: `python3 -m http.server 8792 --bind 127.0.0.1`, then open http://127.0.0.1:8792/hothouse-emulator.html in Chrome. The browser needs localhost for mic/interface access. Port 8791 belongs to petal and 8765 to another project.
  - Guitar goes into input 1 of the audio interface. Only channel 1 is processed. Use headphones.
  - **Load DI file…** loops a WAV for testing without a guitar.
  - Bundled patches live in `patches/` and load from the patch picker: `ambient-reverb.js` (FDN reverb), `phaser.js`, `chorus.js` (chorus/vibrato/flange), `tremolo.js` (amplitude/harmonic/opto) and `rotary.js`. The mod pedals use FS2 for tap tempo; the rotary uses it for slow/fast. `labels.defaults` sets each patch's starting knobs.
  - **Chain:** up to 3 pedals in series, each with its own patch, controls and CPU meter (share of real time in the browser, not yet scaled to the Daisy). Click a pedal to edit its patch. One worklet runs the chain pedal by pedal per block.
  - **Board view** (B): stylised PCB with the Seed3, silkscreen designators and traces routed to the real control positions. It is not the actual Hothouse layout.
  - **Strobe tuner** (T): runs on the chain input. YIN picks the note, then quadrature mixers at 1×/2×/4× the note drive the strobe bands. It mutes the output by default.
  - **Layout:** Input, Amp · Cab and Tuner are compact cards across the top. The second row holds three pedal slots and the patch editor; below 1380 px the editor drops under the pedals.
  - **Amp knobs:** Gain (pre-model drive), then Bass / Middle / Treble / Presence as a tone stack after the model and before the cab, then Master. Noon is flat/unity.
  - **Noise gate:** in the worklet on the chain input, after the tuner tap and before pedal 1. Threshold −90..−20 dB, Release 10 ms..1 s, 6 dB hysteresis, 40 ms hold. Its card sits between Amp and Tuner.
  - **Stereo amps:** the Mono/Stereo button adds Amp 1 (left) and Amp 2 (right), each with its own model, cab and knobs, plus a Width knob. In stereo every pedal gets an L / Both / R selector. The worklet runs two paths: a pedal on Both gets a second instance for the right side; on L or R it processes that side only. The chain's left output feeds Amp 1 and its right output feeds Amp 2.
  - **Amp CPU and auto Master:** NAM runs in TONE3000's own worklet, so each model is rendered offline for 1 s when it loads. The render time gives its CPU share, and its loudness on a Karplus-Strong strum at −18 dBFS RMS sets Master so the model lands at −20 dB RMS. This applies only right after a load. Preset `knobs` in `presets/index.json` set Gain and EQ.
  - **Out L / Out R meters** come from a master bus (`A.out`) before the destination.
  - **Debug handle:** `window.__hh` exposes `{ ctx, AMPS, A }` for headless tests.
  - **Amp presets:** `presets/index.json` lists the bundled models and IRs. Each model names its default `cab`, which loads with it. All are MIT; see `presets/CREDITS.md`. Ask TONE3000 to confirm that MIT covers their `library/` before a public launch.
  - **Headless tests:** always launch Chrome with `--mute-audio`, or the test audio plays through the speakers.
  - **Amp · Cab:** after the chain. `.nam` models run through vendored `neural-amp-modeler-wasm` 4.1.0 (TONE3000, MIT) in `vendor/nam/`, and cab IRs through its `IrNode`. The model and IR persist in IndexedDB. The AudioContext runs at the device's native rate, because forcing a rate makes Chrome resample and adds latency. NAM models are trained at 48 kHz and the library doesn't resample, so set the interface to 48 kHz.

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
- **T1:** Ensemble interval: −1 oct / unison / +5th. It replaced diffusion, which is now fixed at medium. +1 oct was left out because it sounds like shimmer.
- **T2:** Low end cut / flat / boost. Also fixed on the Cloudburst.
- **T3:** Ensemble voice: Strings / Vox / Glass, ported from petal's `strings`, `choir` and `glass` presets (`~/claude-projects/petal/site/app/index.html`, `PRESETS`) as per-sample DSP: PolyBLEP saws, TPT SVF filters, one-pole envelopes. These map to DaisySP `Oscillator`/`Svf`. This replaced the earlier voicing idea (unison / +oct / oct+5th).
- **FS1:** bypass with trails.
- **FS2:** tap = Freeze, hold = Infinite. Hothouse footswitches are momentary, so this is pure firmware.

DSP:

- **Reverb core:** stereo 8-line FDN (Householder or Hadamard feedback matrix), slow random modulation per line, one-pole damping in the loop (Tone), and a low shelf or HPF in the loop (Low end). Diffusion means input allpass stages. Dattorro plate is the cheaper fallback.
- **Ensemble pad v1 (built):** single-note tracking. YIN runs on a 2x-decimated buffer every ~21 ms, the note is locked with hysteresis, snapped to the semitone and glided. A synth voice follows it, its level follows the pick envelope, and it feeds the tank, so Freeze captures it. Cost is about 2.7% of realtime in total. **v2 options:** chord tracking (FFT peak picking, up to 4 voices) or an FFT spectral pad.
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

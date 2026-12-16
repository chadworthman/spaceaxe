# spaceaxe

A guitar rig that runs in the browser, and a bench for building pedals for the [Daisy Seed3](https://daisy.audio/products/seed3).

**Live:** https://spaceaxe.space.fast/ (the rig itself is at [/app/](https://spaceaxe.space.fast/app/))

![The spaceaxe rack: input and strobe tuner, a neural amp head with tone knobs, and dynamics with gate, compressor, limiter and meters](img/rack.png)

![Four pedals in the chain: Fuzz, Delay, Rotary and Ambient, each with six knobs, three toggles, two footswitches and a CPU meter](img/pedals.png)

Write an effect as a short JavaScript patch, or have an AI assistant write it. Play it through your guitar straight away. Then port it line for line to DaisySP C++ and flash it to a [Hothouse](https://clevelandmusicco.com/products/hothouse-digital-signal-processing-platform-kit) or the [Seed3 Pedal Dev Kit](https://daisy.audio/products/seed3-development-kit-pedal).

- [Quick start](#quick-start)
- [What's in it](#whats-in-it)
- [Writing a patch](#writing-a-patch)
- [Writing patches with AI](#writing-patches-with-ai)
- [Porting a patch to the Daisy](#porting-a-patch-to-the-daisy)
- [Rigs: save, export, import](#rigs-save-export-import)
- [Project layout](#project-layout)
- [Credits](#credits)

## Quick start

**Online:** open https://spaceaxe.space.fast/app/ in Chrome on a laptop or desktop, press **Start audio**, and allow microphone access. Plug your guitar into input 1 of an audio interface and use headphones. No interface? Press **Recording…** and loop a WAV of dry guitar (a DI track).

**Locally:**

```sh
git clone https://github.com/chadworthman/spaceaxe.git
cd spaceaxe
python3 -m http.server 8792 --bind 127.0.0.1
```

Then open http://127.0.0.1:8792/app/ for the rig, or http://127.0.0.1:8792/ for the landing page: the same layout as the live site. Browsers only allow audio input on localhost or https. It's plain HTML and JavaScript, with no build step and no dependencies to install.

Latency depends on your interface and Chrome's audio path; expect roughly 10 to 25 ms round trip on a Mac. Set your interface to 48 kHz: the neural amp models are trained at that rate.

## What's in it

### Pedals

Up to four in a chain. Each pedal has six knobs, three three-way toggles, two footswitches, two LEDs and its own CPU meter, and can be sent to the left amp, the right amp or both.

| Pedal | What it does | FS2 |
|---|---|---|
| **Drive** | Boost, overdrive or distortion; bass, mid and tone; soft, hard or asymmetric clipping | Boost (clean, treble or mid) |
| **Pegasus** | Transparent clean-blend overdrive: ganged gain and clean blend, active treble, 9/18/24 V headroom | +6 dB boost |
| **Fuzz** | Silicon, germanium or pile; mid scoop; bias for sputter; octave up | Octave on/off |
| **Comp** | Opto, VCA or FET; knee; sidechain low cut; parallel blend | Limit |
| **Delay** | Digital, analog, tape, mod, lo-fi, multi-tap, reverse; ducking; trails | Tap tempo; hold to self-oscillate |
| **Phaser** | 4, 8 or 12 stages; LFO or pick-driven sweep | Tap tempo |
| **Chorus** | Chorus, vibrato or flanger; 1 to 3 voices | Tap tempo |
| **Tremolo** | Amplitude, harmonic or opto; shape and bias; swing | Tap tempo |
| **Rotary** | Horn and drum with separate inertia; drive; mic distance | Slow/fast |
| **Ambient** | Rooms to 50-second clouds; a 48-band harmonic Ensemble that blooms under your playing | Tap: Freeze. Hold: Infinite |
| **Herzog** | Two-stage tube preamp distortion after the 1960s Winnipeg original; body, rasp, sag | +8 dB boost |
| **Stereo Delay** | Ping-pong, dual-time or wide repeats across both amps (Stereo, pedal on Both) | Tap tempo; hold to self-oscillate |
| **Drawbar** | Polyphonic guitar-to-organ (our own take on the B9 idea): nine registrations, click, vibrato or rotary | Rotary slow/fast |
| **Console** | More organs and keys (our take on the C9 idea): tonewheel, prog, combo, shimmer, tape flutes, Clavioline | Rotary slow/fast |
| **Strings** | Polyphonic string machine and orchestra (our take on the STRING9 idea); stereo ensemble chorus | Freeze |
| **Kawaii** | Your guitar sings: a synthetic voice follows your notes and sings a syllable per pick | Hold |
| **Vinyl** | Crackle, hiss, rumble and wow; the surface ducks under or follows your playing | Needle up/down |
| **Canon** | A second voice that plays the note you played before, under the one you play now | Lock the notes |

### The rack

- **Input:** device, trim, or a looped recording.
- **Strobe tuner:** three bands at 1×, 2× and 4× the note, accurate to a fraction of a cent; mutes while tuning.
- **Amp:** [Neural Amp Modeler](https://www.neuralampmodeler.com/) captures (clean to high gain, bass), four built-in amps of our own, or your own `.nam` file. A tone stack (gain, bass, middle, treble, presence, master), a cab IR, and a CPU meter. Each model loads with its own settings and is level-matched automatically.
- **Stereo:** two different amps, panned with a width control.
- **Dynamics:** noise gate, bus compressor (threshold, ratio, attack, release, makeup) and limiter (ceiling, release), with gain-reduction meters and In / Pedals / Out L / Out R meters.
- **Board view:** each pedal drawn on Hothouse-style hardware, with the Seed3 and traces to every pot, switch and LED.

![The same four pedals in Board view, on Hothouse-style PCBs with a Seed3](img/board.png)

## Writing a patch

A patch is the body of a function. It's called once with the sample rate `sr` and returns `{ labels, block(k, t, fs, down), process(x) }`. Paste it into the editor and press ⌘↵ (Ctrl+Enter) to hear it while you play.

| Control | In the patch | On the Hothouse |
|---|---|---|
| 6 knobs | `k[0..5]`, 0 to 1 | POT1 to POT6 (`hw.knobs[0..5]`) |
| 3 toggles | `t[0..2]`: 0 up, 1 middle, 2 down | SW1 to SW3 (`GetToggleswitchPosition`) |
| 2 footswitches | `fs[0..1]` latched state; `down[0..1]` held right now | FS1, FS2 (momentary) |
| 2 LEDs | `block()` returns `[led1, led2]` | LED1, LED2 |
| Audio | `process(x)`: one sample in, one out, mono, clamped to ±1 | Seed3 codec, 48 kHz |
| Stereo (optional) | `stereo(l, r, o)`: used in Stereo when the pedal is on Both; write `o[0]` and `o[1]` | Seed3 stereo codec (the Hothouse is mono out) |

`block()` runs once per 128-sample block, like the Daisy `AudioCallback`: read controls there. `process(x)` runs per sample. A small but complete example, a soft-clipping drive with a tone control:

```js
// Soft drive. Knobs: Drive, Tone, Level. FS1 bypass. LED1 on when engaged.
const TAU = 2 * Math.PI;
const coef = (fc) => 1 - Math.exp(-TAU * fc / sr);   // one-pole low-pass coefficient
let drive = 1, toneC = 0.5, level = 1, lp = 0;
let first = true, engaged = true, p1 = false;

return {
  labels: {
    name: 'Soft Drive',
    knobs: ['Drive', 'Tone', 'Level', '', '', ''],
    toggles: [['Up', 'Mid', 'Down'], ['Up', 'Mid', 'Down'], ['Up', 'Mid', 'Down']],
    fs: ['Bypass', ''],
    defaults: { k: [0.4, 0.5, 0.5, 0, 0, 0], t: [0, 0, 0] },
  },
  block(k, t, fs, down) {
    if (first) { engaged = !!fs[0]; first = false; }   // start in the rig's saved state
    if (down[0] && !p1) engaged = !engaged;            // footswitches are momentary: toggle on press
    p1 = down[0];
    drive = 1 + 40 * k[0] * k[0];
    toneC = coef(600 * Math.pow(20, k[1]));            // 600 Hz .. 12 kHz
    level = k[2] * 2 / Math.sqrt(drive);               // about unity at noon
    return [engaged ? 1 : 0, 0];
  },
  process(x) {
    if (!engaged) return x;
    lp += toneC * (Math.tanh(x * drive) - lp);
    return lp * level;
  },
};
```

Rules that keep a patch portable:

- Keep state in `let` variables: they become class members (or globals) in C++.
- Preallocate buffers once, sized from `sr` (`new Float32Array(...)`), never inside `process()`.
- Create no objects, arrays or closures per sample.
- Footswitches on the Hothouse are momentary, so tap, hold and tap tempo are your code. Use `down[]` to see presses and releases.

Optional `labels` extras: `name` titles the pedal; `defaults` sets its starting knobs and toggles; `steps: { 5: ['A', 'B', 'C'] }` makes a knob show named positions; `color: '#3a7'` colours the enclosure.

Watch the pedal's CPU meter as you go. It shows the share of real time the patch takes in the browser. That isn't the Seed3's budget, but a patch that's cheap here is a good sign for the 480 MHz Cortex-M7.

## Writing patches with AI

Patches are short, self-contained and documented, which makes them easy for an AI assistant to write. A prompt that works well:

> Write a spaceaxe pedal patch. Here's an example of the format: *(paste a patch from `patches/`)*. I want a dark tape echo: knob 1 time, knob 2 repeats, knob 3 mix, knob 5 wow depth; T1 picks quarter, dotted eighth or eighth; FS2 is tap tempo. Follow the portability rules: no allocation per sample, buffers sized from `sr`.

Paste the answer into the editor and press ⌘↵. If something's off, paste the error from under the editor back to the assistant.

## Porting a patch to the Daisy

The patch structure maps onto a Hothouse program: `block()` becomes the top of the audio callback, `process(x)` the per-sample loop, and `let` state becomes globals. Here's the soft drive above as a Hothouse sketch, using Cleveland Music Co.'s [`hothouse.h`](https://github.com/clevelandmusicco/HothouseExamples). It hasn't been compiled here; treat it as a starting point.

```cpp
#include "daisysp.h"
#include "hothouse.h"
#include <cmath>

using clevelandmusicco::Hothouse;
using daisy::AudioHandle;
using daisy::Led;
using daisy::SaiHandle;

Hothouse hw;
Led led1;
float sr, drive = 1, toneC = 0.5f, level = 1, lp = 0;   // the patch's `let` state
bool engaged = true;

float coef(float fc) { return 1.f - expf(-2.f * float(M_PI) * fc / sr); }

void AudioCallback(AudioHandle::InputBuffer in, AudioHandle::OutputBuffer out, size_t size) {
  // block(): read the controls once per callback
  hw.ProcessAllControls();
  if (hw.switches[Hothouse::FOOTSWITCH_1].RisingEdge()) engaged = !engaged;
  float k0 = hw.knobs[0].Process(), k1 = hw.knobs[1].Process(), k2 = hw.knobs[2].Process();
  drive = 1 + 40 * k0 * k0;
  toneC = coef(600.f * powf(20.f, k1));
  level = k2 * 2 / sqrtf(drive);

  // process(x): once per sample
  for (size_t i = 0; i < size; i++) {
    float x = in[0][i], y = x;
    if (engaged) { lp += toneC * (tanhf(x * drive) - lp); y = lp * level; }
    out[0][i] = out[1][i] = y;
  }
}

int main() {
  hw.Init();
  hw.SetAudioBlockSize(48);
  hw.SetAudioSampleRate(SaiHandle::Config::SampleRate::SAI_48KHZ);
  sr = hw.AudioSampleRate();
  led1.Init(hw.seed.GetPin(Hothouse::LED_1), false);
  hw.StartAdc();
  hw.StartAudio(AudioCallback);
  while (true) {
    hw.DelayMs(6);
    led1.Set(engaged ? 1.f : 0.f);   // what block() returned as [led1, led2]
    led1.Update();
    hw.CheckResetToBootloader();     // hold FS1 for 2 seconds to enter the bootloader
  }
}
```

To build and flash: install the Arm GCC toolchain, [libDaisy and DaisySP](https://docs.daisy.audio/), and take `hothouse.h` from the [Hothouse examples](https://github.com/clevelandmusicco/HothouseExamples). Then flash over USB with the Daisy web programmer in Chrome, or `make program-dfu`. The [Seed3 Pedal Dev Kit](https://daisy.audio/products/seed3-development-kit-pedal) has the same six knobs, three toggles and two footswitches, so the control map carries over; only the hardware class changes.

Porting is by hand today: the JavaScript and C++ line up closely, as above. Generating C++ from a patch, or writing patches in [Faust](https://faust.grame.fr/) to target both, is on the list.

## Rigs: save, export, import

The **Rigs…** menu holds genre presets (whole rigs for blues, classic rock, metal, country, funk, surf, ambient, shoegaze and bass) and your saved rigs. **Save** stores the current rig in the browser; **Export** downloads it as JSON; **Import** loads one back.

A rig file holds every pedal's code and settings, both amps (model, cab and knobs), stereo and width, the gate, compressor, limiter and tuner reference. Bundled models and cabs are saved by name. Your own `.nam` models and IRs are embedded, so a rig file works on another machine.

```json
{
  "app": "spaceaxe", "version": 1, "name": "My rig",
  "chain": [{ "code": "…", "k": [0.4, 0.5, 0.5, 0, 0, 0], "t": [1, 0, 0], "fs": [true, true], "route": 0 }],
  "amp": { "on": true, "stereo": false, "width": 0.8, "amps": [{ "kn": { "gain": 0.5 }, "model": { "name": "Clean · Roland JC-120" }, "ir": { "name": "Celestion" } }] },
  "gate": { "on": true, "thr": 0.45, "rel": 0.4 },
  "bus": { "on": false, "lim": true },
  "tuner": { "ref": 440 }
}
```

## Project layout

| Path | What |
|---|---|
| `index.html` | The landing page |
| `app/index.html` | The rig: UI, the AudioWorklet host that runs the pedal chain, tuner, gate, amps and dynamics |
| `patches/` | Bundled pedal patches; `patches/lab/` holds the Ensemble engine variations (not in the pedal picker) |
| `presets/` | Amp models (`.nam`), cab IRs (`.wav`), `index.json` (names, default cabs and settings) and credits |
| `vendor/nam/` | TONE3000's Neural Amp Modeler WebAssembly engine |
| `icons/`, `img/` | Logo, app icons and screenshots |
| `drafts/` | Design mockups and the Ensemble comparison board (`drafts/ensemble/board.html`, rendered by `render.mjs`) |
| `CLAUDE.md` | Working notes: decisions, measurements, publishing steps |

Patches can be tested outside the browser: each one is plain JavaScript, so Node can run it with `new Function('sr', code)(48000)` and feed it test signals.

## Credits

- **Neural Amp Modeler** by [Steven Atkinson](https://www.neuralampmodeler.com/) ([NeuralAmpModelerCore](https://github.com/sdatkinson/NeuralAmpModelerCore), MIT), running on TONE3000's [neural-amp-modeler-wasm](https://github.com/tone-3000/neural-amp-modeler-wasm) (MIT).
- **Amp models and cab IRs:** TONE3000, Steven Atkinson, Joel A. Jaffe and Thad Brown, all MIT. See [presets/CREDITS.md](presets/CREDITS.md). The amps marked as spaceaxe's own are original designs, not captures.
- **Hardware:** [Daisy Seed3](https://daisy.audio/products/seed3) and the [Seed3 Pedal Dev Kit](https://daisy.audio/products/seed3-development-kit-pedal) by Daisy Audio; the [Hothouse](https://clevelandmusicco.com/products/hothouse-digital-signal-processing-platform-kit) by Cleveland Music Co.
- Gear names describe what each capture is; there's no affiliation with the makers.

Made by [chadworthman.com](https://chadworthman.com).

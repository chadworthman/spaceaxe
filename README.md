# spaceaxe

A guitar rig that runs in the browser, and a bench for building pedals for the [Daisy Seed3](https://daisy.audio/products/seed3).

**Live:** https://spaceaxe.space.fast/ (the rig is at [/app/](https://spaceaxe.space.fast/app/))

![The spaceaxe rack: input and strobe tuner, a neural amp head with tone knobs, and dynamics with gate, compressor, limiter and meters](img/rack.png)

![Four pedals in the chain: Fuzz, Delay, Rotary and Ambient, each with six knobs, three toggles, two footswitches and a CPU meter](img/pedals.png)

Write an effect as a short JavaScript patch, or have an AI assistant write it. Play it through your guitar straight away, then port it line for line to DaisySP C++ for a [Hothouse](https://clevelandmusicco.com/products/hothouse-digital-signal-processing-platform-kit) or the [Seed3 Pedal Dev Kit](https://daisy.audio/products/seed3-development-kit-pedal).

## What's in it

- **Pedals:** Drive, Pegasus (clean-blend overdrive), Fuzz, Comp, Delay (7 types incl. reverse), Phaser, Chorus, Tremolo, Rotary, Ambient (long reverb with a 48-band harmonic Ensemble and Freeze). Up to four in a chain, each with a CPU meter and a board view of Hothouse-style hardware.
- **Amps:** [Neural Amp Modeler](https://www.neuralampmodeler.com/) models via TONE3000's [WebAssembly engine](https://github.com/tone-3000/neural-amp-modeler-wasm), built-in amps, cab IRs, stereo with two amps.
- **Rack:** strobe tuner, gate, bus compressor and limiter, meters.
- **Rigs:** player presets, saved rigs, JSON export and import.

## Run it locally

```sh
python3 -m http.server 8792 --bind 127.0.0.1
```

Open http://127.0.0.1:8792/ in Chrome for the rig (`index.html`), or http://127.0.0.1:8792/landing.html for the landing page. The browser needs localhost or https for audio input. Plain HTML and JavaScript, no build step.

## Writing a patch

A patch is a function body, called once with the sample rate `sr`, that returns `{ labels, block(k, t, fs, down), process(x) }`:

| Control | In the patch | On the Hothouse |
|---|---|---|
| 6 knobs | `k[0..5]`, 0 to 1 | POT1 to POT6 |
| 3 toggles | `t[0..2]`, 0 / 1 / 2 | SW1 to SW3 |
| 2 footswitches | `fs[0..1]` latched, `down[0..1]` held | FS1, FS2 |
| 2 LEDs | `block()` returns `[led1, led2]` | LED1, LED2 |

`block()` runs once per 128-sample block, like a Daisy `AudioCallback`; `process(x)` runs per sample, mono in and out. Keep state in `let` variables (class members in C++), preallocate buffers, and allocate nothing per sample. See `patches/` for examples.

## Credits

- Amp models and cab IRs: see [presets/CREDITS.md](presets/CREDITS.md) (all MIT).
- NAM engine: [neural-amp-modeler-wasm](https://github.com/tone-3000/neural-amp-modeler-wasm) by TONE3000 (MIT), built on [NeuralAmpModelerCore](https://github.com/sdatkinson/NeuralAmpModelerCore) by Steven Atkinson.

Made by [chadworthman.com](https://chadworthman.com).

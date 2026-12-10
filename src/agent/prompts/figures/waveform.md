# Figure guide: `waveform`

Use `waveform` for sinusoidal AC signals plotted against time in milliseconds. Crux draws up to four waves (each to its own vertical scale with its first peak marked), computes rms values and periods, brackets the phase shift between the first two signals when they share a frequency, and gives a phase slider.

## Fields and units

- `"kind": "waveform"` (required)
- `"signals"` (1–4 entries, required): `[{"label":"v","peak":325,"freq":50,"phase":0,"unit":"V"}, ...]`
  - `"label"`: unique signal name (default `"s1"`, `"s2"`, ...)
  - `"peak"`: peak amplitude (`> 0`)
  - `"freq"`: frequency in **Hz** (`> 0`)
  - `"phase"`: phase angle in **degrees** (default `0`)
  - `"unit"`: optional unit string (e.g. `"V"`, `"A"`)
- `"cycles"`: periods of the first signal shown on the time axis (`0.25` to `20`, default `2`)

## Sign conventions

- Each signal is $s(t) = A_{\text{peak}} \sin(2\pi f t + \phi)$.
- A positive `phase` shifts the waveform earlier (left, leading); a negative `phase` shifts it later (right, lagging).
- For two or more signals, `phase_deg = signals[1].phase - signals[0].phase`: positive means the second signal **leads** the first; negative means it **lags**.
- Period `<label>_T` is reported in **seconds** ($1/f$), even though the horizontal axis is drawn in ms; rms is $\text{peak}/\sqrt{2}$.

## Values for `claimed`

Add `"claimed": {...}` using each signal's `"label"`: `<label>_rms`, `<label>_T` (s), `<label>_f` (Hz), `<label>_peak`, plus `phase_deg` (degrees, when 2+ signals are present), e.g. `v_rms`, `i_rms`, `phase_deg`.

## Examples

Voltage and lagging current on a 50 Hz AC supply:
```fbd
{"kind":"waveform","signals":[{"label":"v","peak":325,"freq":50,"phase":0,"unit":"V"},{"label":"i","peak":14.1,"freq":50,"phase":-30,"unit":"A"}],"cycles":2}
```

Three-phase balanced currents over 1.5 cycles:
```fbd
{"kind":"waveform","signals":[{"label":"Ia","peak":10,"freq":50,"phase":0,"unit":"A"},{"label":"Ib","peak":10,"freq":50,"phase":-120,"unit":"A"},{"label":"Ic","peak":10,"freq":50,"phase":120,"unit":"A"}],"cycles":1.5}
```

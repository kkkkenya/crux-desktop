# Figure guide: `bode`

Use `bode` for magnitude (dB) and phase (degrees) Bode plots of transfer functions with real left-half-plane poles and zeros. Crux plots both straight-line asymptotes (dashed) and exact curves (solid) on a shared log-frequency axis, marks every corner, and numerically finds the $-3\text{ dB}$ point.

## Fields and units

- `"kind": "bode"` (required)
- `"gain"`: positive linear low-frequency (DC) gain $K$ (`> 0`, required)
- `"poles"`: list of up to 6 positive corner frequencies (optional, default `[]`)
- `"zeros"`: list of up to 6 positive corner frequencies (optional, default `[]`)
- `"unit"`: frequency unit string (default `"rad/s"`; e.g. `"Hz"`)

## Transfer function and sign conventions

- Represents $H(s) = K \dfrac{\prod (1 + s/z_i)}{\prod (1 + s/p_j)}$ with real, positive corner values $z_i, p_j > 0$ (left-half-plane poles and zeros).
- Magnitude is $20\log_{10}|H(j\omega)|$ in dB; DC gain is `dc_db` $= 20\log_{10} K$.
- Above its corner, each **pole** adds $-20\text{ dB/decade}$ and $-90^\circ$ phase; each **zero** adds $+20\text{ dB/decade}$ and $+90^\circ$ phase. High-frequency slope is `slope_db_dec` $= 20(n_z - n_p)$.
- `f3db` is the first frequency where exact magnitude falls to half power ($3.01\text{ dB}$ below `dc_db`), with phase `phase_f3db` in degrees (omitted with a warning if magnitude never falls 3 dB below DC).

## Values for `claimed`

Add `"claimed": {...}` with any numbers your text states: `dc_db`, `slope_db_dec`, `f3db`, `phase_f3db`.

## Examples

Single-pole low-pass response in rad/s:
```fbd
{"kind":"bode","gain":10,"poles":[100],"zeros":[],"unit":"rad/s"}
```

Lead-lag / two-pole network with frequency in Hz:
```fbd
{"kind":"bode","gain":5,"zeros":[20],"poles":[200,2000],"unit":"Hz"}
```

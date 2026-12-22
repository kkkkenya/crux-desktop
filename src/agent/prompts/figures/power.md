# Figure guide: `power`

Use `power` for the AC power triangle ($P$, $Q$, $S$, power factor, phase angle $\varphi$) and power-factor correction. Supply any two of `P`, `Q`, `S`, and `pf`; Crux solves the rest, draws the triangle, and optionally overlays the capacitor-corrected triangle dashed.

## Fields and units

- `"kind": "power"` (required)
- `"unit"`: real-power unit `"W"`, `"kW"` (default), or `"MW"`. `Q` and `S` automatically follow (`VAr`/`VA`, `kVAr`/`kVA`, `MVAr`/`MVA`).
- Give **any two** consistent values from:
  - `"P"`: real power (`>= 0`)
  - `"Q"`: reactive power (negative value automatically sets `"leading": true`)
  - `"S"`: apparent power (`> 0`)
  - `"pf"`: power factor (`0` to `1`)
- `"leading"`: boolean (default `false` = lagging/inductive; set `true` for leading/capacitive)
- `"correct_to"`: target lagging power factor (`0 < correct_to <= 1`, optional) to compute the shunt capacitor's reactive power `Qc` and draw the corrected triangle dashed

## Sign conventions

- Lagging (inductive) power factor is positive: `Q > 0`, `angle_deg > 0` (triangle points upward).
- Leading (capacitive) power factor (`"leading": true` or negative `Q`) is negative: `Q < 0`, `angle_deg < 0` (triangle points downward).
- `Qc = P(\tan\varphi_1 - \tan\varphi_2)` is positive when a capacitor is needed to raise a lagging pf to `correct_to` (in the same reactive unit as `Q`, e.g. kVAr).

## Values for `claimed`

Add `"claimed": {...}` with any numbers your text states: `P`, `Q`, `S`, `pf`, `angle_deg`, and (with `correct_to`) `Qc`, `Q_new`, `S_new`.

## Examples

Lagging load given by real and reactive power:
```fbd
{"kind":"power","P":8,"Q":6,"unit":"kW"}
```

Power-factor correction from 0.75 lagging to 0.95 lagging:
```fbd
{"kind":"power","P":40,"pf":0.75,"unit":"kW","correct_to":0.95}
```

# Figure guide: `shaft`

Use `shaft` for a circular solid or hollow shaft in torsion, fixed at $x = 0$, with one or more applied torques. Crux draws the shaft and its internal torque diagram, solves $J$, maximum shear stress $\tau_{\max} = Tr/J$, and angle of twist $\theta = \sum TL/(GJ)$, and gives a torque-scale slider.

## Fields and units

- `"kind": "shaft"` (required)
- `"length"`: shaft length (`> 0`), `"unit"`: `"m"` (default), `"cm"`, or `"mm"`
- `"d"`: outer diameter in **mm** (`> 0`)
- `"d_i"`: inner diameter in **mm** (`>= 0`, `< d`, default `0` for a solid shaft)
- `"torque_unit"`: `"N·m"` (default) or `"kN·m"`
- Applied torques (wall fixed at `x = 0`; reaction `T_R` is solved automatically):
  - single free-end torque: `"T": 1200`
  - multiple torques (up to 6, all at `0 < x <= length`): `"torques": [{"x": 0.5, "T": 800, "label": "T1"}, ...]`
- `"G"`: shear modulus in **GPa** (`> 0`, optional; required to compute angle of twist)
- Breaking point (optional): `"material": {"yield": 140}` (MPa; `"ultimate"` also works). For a shaft the material strength is the **shear strength**; Crux reports $\tau_{\max}$, factor of safety, and the torques at FoS = 1.

## Sign conventions

- Torques follow the right-hand rule along $+x$ (thumb pointing from the fixed wall at $x = 0$ toward the free end is positive).
- The wall reaction `T_R` is $-\sum T_i$. Internal torque in each segment is the sum of applied torques to its right.
- `J` is in mm⁴, `tau` in MPa, `phi` in radians, `phi_deg` in degrees (signed at the free end).

## Values for `claimed`

Add `"claimed": {...}` with any numbers your text states: `J`, `tau`, `Tmax`, `T_R`, `phi`, `phi_deg`, `fos`, `breakingScale`.

## Examples

Solid shaft with a single end torque:
```fbd
{"kind":"shaft","length":1.5,"unit":"m","d":50,"d_i":0,"T":1200,"G":80}
```

Hollow stepped-torque shaft with shear yield check:
```fbd
{"kind":"shaft","length":2,"unit":"m","d":60,"d_i":40,"torque_unit":"kN·m","torques":[{"x":0.8,"T":1.5,"label":"T1"},{"x":2,"T":-0.9,"label":"T2"}],"G":80,"material":{"yield":140}}
```

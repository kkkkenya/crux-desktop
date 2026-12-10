# Figure guide: `phasor`

Use `phasor` for AC phasor diagrams on polar axes — three-phase sets, voltage/current phase relationships, and KCL/KVL vector sums. Crux plots each phasor from the origin (using separate radial scales per unit group when e.g. volts and amps appear together), computes rectangular components, and draws an optional dashed resultant sum.

## Fields and units

- `"kind": "phasor"` (required)
- `"phasors"` (1–6 entries, required): `[{"label":"I1","mag":10,"angle":-30,"unit":"A"}, ...]`
  - `"label"`: unique phasor name (default `"P1"`, `"P2"`, ...)
  - `"mag"`: magnitude (`>= 0`)
  - `"angle"`: phase angle in **degrees** from the $0^\circ$ reference (default `0`)
  - `"unit"`: optional unit string (e.g. `"V"`, `"A"`)
- `"sum"` (optional): `{"label":"I","of":["I1","I2"]}` — adds two or more listed phasors; `"label"` must not duplicate any phasor label.

## Sign conventions

- Angles are measured in degrees **counter-clockwise** from the $+x$ ($0^\circ$) reference axis; positive angles lead, negative angles lag.
- Output angles are normalized to $(-180^\circ, 180^\circ]$.
- Rectangular form is $\text{re} + j\,\text{im}$ where $\text{re} = M\cos\theta$ and $\text{im} = M\sin\theta$.

## Values for `claimed`

Add `"claimed": {...}` using each phasor's or sum's `"label"`:
- For any phasor `<L>`: `<L>_re`, `<L>_im`
- For the sum `<S>`: `<S>_mag`, `<S>_angle`, `<S>_re`, `<S>_im` (e.g. `I_mag`, `I_angle`)

## Examples

KCL current sum of two lagging/leading branch currents:
```fbd
{"kind":"phasor","phasors":[{"label":"I1","mag":10,"angle":-30,"unit":"A"},{"label":"I2","mag":5,"angle":90,"unit":"A"}],"sum":{"label":"I","of":["I1","I2"]}}
```

Balanced three-phase voltage set summing to zero:
```fbd
{"kind":"phasor","phasors":[{"label":"Va","mag":230,"angle":0,"unit":"V"},{"label":"Vb","mag":230,"angle":-120,"unit":"V"},{"label":"Vc","mag":230,"angle":120,"unit":"V"}],"sum":{"label":"Vsum","of":["Va","Vb","Vc"]}}
```

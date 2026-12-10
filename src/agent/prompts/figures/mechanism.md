# Figure guide: `mechanism`

Use `mechanism` for a planar linkage drawn to scale with its velocity or acceleration diagram (pole `o`). When you teach velocity or acceleration diagrams, draw this instead of describing the construction in words. The crank angle $\theta$ is a playable slider.

## Fields and units

- `"kind": "mechanism"` (required)
- `"type"` (required): `"slider_crank"` or `"four_bar"`
- `"theta"`: crank angle in **degrees** from inner dead centre ($+x$) in the direction of rotation (required)
- Crank speed (give one, constant $\alpha_2 = 0$): `"rpm"` (`> 0`) or `"omega"` (rad/s, non-zero)
- `"diagram"`: `"velocity"` (default) or `"acceleration"` (draws centripetal $a^c$ and tangential $a^t$ components dashed)
- For `"slider_crank"` (lengths in **m**): `"r"` (crank $OA$, `> 0`), `"l"` (connecting rod $AB$, must satisfy `l > r + |offset|`), optional `"offset"` (vertical piston offset from $O$, default `0`)
- For `"four_bar"` (lengths in **m**, open-circuit assembly): `"r1"` (ground $O_2O_4$), `"r2"` (crank $O_2A$), `"r3"` (coupler $AB$), `"r4"` (rocker $O_4B$), all `> 0`. Links must close at `theta` without collinear toggle. Crux also reports the Grashof class.

## Sign conventions

- `theta` is measured in degrees counter-clockwise from $+x$.
- `rpm` rotates counter-clockwise; `omega` is positive counter-clockwise and negative clockwise.
- Solved vector outputs (`vA`, `vB`, `vBA`, `aA`, `aB`, `aBA`, `omega_AB`, `alpha_AB`, `omega3`, `omega4`, `alpha3`, `alpha4`) are reported as magnitudes (m/s, m/s², rad/s, rad/s²). `OB` is the slider position along $+x$ (m); `mu` is the transmission angle in degrees.

## Values for `claimed`

Add `"claimed": {...}` with any numbers your text states:
- `"slider_crank"`: `vA`, `vB`, `vBA`, `omega_AB`, `alpha_AB`, `aB`, `aA`, `aBA`, `OB`, `omega`
- `"four_bar"`: `vA`, `vB`, `vBA`, `omega2`, `omega3`, `omega4`, `alpha3`, `alpha4`, `aB`, `aA`, `aBA`, `mu`

## Examples

Slider-crank linkage with velocity diagram:
```fbd
{"kind":"mechanism","type":"slider_crank","r":0.15,"l":0.6,"theta":45,"rpm":300}
```

Four-bar linkage with acceleration diagram:
```fbd
{"kind":"mechanism","type":"four_bar","r1":0.5,"r2":0.15,"r3":0.45,"r4":0.35,"theta":60,"omega":10,"diagram":"acceleration"}
```

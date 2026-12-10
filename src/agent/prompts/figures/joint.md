# Figure guide: `joint`

Use `joint` for a single pin joint of a planar truss solved by the method of joints ($\sum F_x = 0$, $\sum F_y = 0$). Crux draws the isolated joint, solves the two unknown member forces, and labels every member tension (`T`), compression (`C`), or `zero`.

## Fields and units

- `"kind": "joint"` (required)
- `"force_unit"`: optional force unit string (default `"kN"`)
- `"loads"` (0–6 external forces on the joint): `[{"label":"P","value":10,"angle":-90}]` (`value >= 0`, `angle` in degrees)
- `"members"` (2–5 truss members leaving the joint): `[{"label":"AB","angle":45},{"label":"AC","angle":135,"force":7.07}]`
  - **Exactly two** members must be unknown (omit `"force"`). They must not be collinear.
  - Any already-solved member carries `"force"` (signed: positive tension, negative compression).
  - Every load and member `"label"` must be distinct.

## Sign conventions

- All angles are in **degrees from $+x$, counter-clockwise**, pointing **away from the joint** (the direction a load pushes/pulls, or the direction along a member leaving the pin).
- Member forces are assumed in **tension** (pulling away from the joint): a positive solved value is tension (`T`), a negative solved value is compression (`C`), and zero is a zero-force member.

## Values for `claimed`

Add `"claimed": {...}` keyed by each member's exact `"label"` (e.g. `{"AB": 7.07, "AC": 7.07}`), using the member's solved value.

## Examples

Joint with two unknown members and a downward load:
```fbd
{"kind":"joint","loads":[{"label":"P","value":10,"angle":-90}],"members":[{"label":"AB","angle":45},{"label":"AC","angle":135}]}
```

Joint with one known member force and two unknowns:
```fbd
{"kind":"joint","force_unit":"kN","loads":[{"label":"R","value":15,"angle":90}],"members":[{"label":"AB","angle":0},{"label":"AD","angle":60},{"label":"AE","angle":180,"force":-8.66}]}
```

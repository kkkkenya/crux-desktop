# Figure guide: `frame`

Use `frame` for continuous or statically indeterminate beams, beams with internal hinges, and 2D rigid frames (portal, L-frame, multi-bay). Solves by direct stiffness, Hardy Cross moment distribution, or slope-deflection, and draws supports, loads, reactions, dashed deflected shape, BMD, and optional SFD.

## Fields and units

- `"kind":"frame"`, `"unit"` (`m` default, `cm`, `mm`), `"force_unit"` (`kN` default, `N`, `MN`).
- Stiffness (omit for relative `EI = 1`): `"E"` in **GPa** (e.g. `200`) and `"I"` in `unit^4` (e.g. `1e-4`), or `"EI"` in `force_unit·unit²` (e.g. `10000`). Optional `"A"` in `unit²`. Members may set `A`, `EI`, or `E` and `I`. With a frame `EI`, "2I" is that member's `EI` doubled; `I` alone is a ratio only without `E`/`EI`.
- `"nodes"`: `{"A":[0,0],"B":[6,0],"C":[12,0]}` (2–32 nodes in `unit`).
- `"members"`: `[{"from":"A","to":"B"},{"from":"B","to":"C","I":2e-4}]` (non-zero length; default `"id"` is `from+to`).
- `"supports"`: `{"A":"fixed","B":"roller","C":"pin"}` (`fixed`: x,y,θ; `pin`: x,y; `roller`: y).
- `"hinges"`: optional internal hinge nodes, e.g. `["B"]`.
- `"loads"`: member and/or nodal loads:
  - UDL: `{"member":"AB","type":"udl","w":10}` (`force_unit/unit`, down +)
  - Point: `{"member":"BC","type":"point","at":3,"value":30}` (`at` from `from`, down +)
  - Couple: `{"member":"AB","type":"moment","at":2,"value":15}` (CCW +)
  - Nodal: `{"node":"B","Fx":10,"Fy":-20,"M":5}` (`+x` right, `+y` up, `M` CCW +)
- `"method"`: `"stiffness"` (default), `"moment_distribution"` (Hardy Cross for beams/non-sway frames: DF, FEM, COF = ½), or `"slope_deflection"`.
- Options: `"bmd_side"`: `"tension"` (default) or `"compression"`; `"sfd":true`; `"deflected":false`; `"diagrams":false` (practice: hides BMD/SFD/deflected shape).

## Sign conventions

- Reactions: `<node>x` right +, `<node>y` up +, `M<node>` (fixed wall) **CCW +**.
- Internal moments `M_<node>` and `Mmax`: **sagging +** (hogging negative, e.g. `M_B = -45`). Rotations `theta_<node>` CCW +.

## Values for `claimed`

`<node>x`, `<node>y`, `M<node>`, `M_<node>`, `Mmax` (signed), `Mmax_x`, `Vmax`, `dmax`, `dmax_at`, `theta_<node>`, `DI`.

## Examples

Theory of Structures exam continuous beam (Hardy Cross, unequal I):
```fbd
{"kind":"frame","unit":"m","force_unit":"kN","nodes":{"A":[0,0],"B":[6,0],"C":[12,0]},"members":[{"from":"A","to":"B"},{"from":"B","to":"C","I":2}],"supports":{"A":"fixed","B":"roller","C":"pin"},"loads":[{"member":"AB","type":"udl","w":10},{"member":"BC","type":"point","at":3,"value":30}],"method":"moment_distribution"}
```

Fixed-base portal frame under wind sway and roof UDL:
```fbd
{"kind":"frame","unit":"m","force_unit":"kN","E":200,"I":1e-4,"nodes":{"A":[0,0],"B":[0,4],"C":[6,4],"D":[6,0]},"members":[{"from":"A","to":"B"},{"from":"B","to":"C"},{"from":"C","to":"D"}],"supports":{"A":"fixed","D":"fixed"},"loads":[{"node":"B","Fx":10},{"member":"BC","type":"udl","w":5}]}
```

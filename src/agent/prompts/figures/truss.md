# Figure guide: `truss`

Use `truss` for whole planar pin-jointed trusses (roof, bridge, cantilever, determinate or indeterminate): reactions, axial member forces, determinacy ($m + r$ vs $2j$), method-of-sections cuts, and optional nodal displacement. Use `joint` for a single isolated pin joint.

## Fields and units

- `"kind": "truss"` (required)
- `"unit"`: length unit (default `"m"`), `"force_unit"`: force unit (default `"kN"`).
- `"nodes"` (required, 2–32): `{"A":[0,0],"B":[4,0],"C":[8,0],"D":[4,3]}`.
- `"members"` (required, 1–64): strings like `"AB"` (`"N1-N2"` for multi-char names) or objects `{"from":"A","to":"B","E":200e6,"A":1e-3}`. Zero-length bars are refused.
- `"supports"` (required): `"pin"` (holds `x`, `y`) or `"roller"` (holds `y`, free in `x`), e.g. `{"A":"pin","C":"roller"}`. Mechanisms are refused.
- `"loads"` (0–32 nodal loads): `[{"node":"D","Fx":0,"Fy":-20,"label":"P"}]` (at least `Fx` or `Fy`; no member loads or nodal moments).
- `"section"` (optional): list of cut members, e.g. `["BC","BD","AD"]`; highlights the cut and shows the three-equation working.
- `"practice": true` with `"find": "BC"` (optional): hides every force and has the student find `BC` by sections, with each step checked. Use it whenever you ask for sections; leave out `claimed` and `section`.
- `"E"`, `"A"` (optional): modulus and area in consistent units (`force_unit/unit²`, `unit²`; default `EA = 1`; an indeterminate truss needs each on every member or on none). Giving both `E` and `A` for all bars reports `dmax`.

## Sign conventions

- Global axes: **$+x$ right, $+y$ up**. A downward load has **negative** `Fy` (`"Fy": -20`). Reactions (`Ax`, `Ay`, `Cy`) follow $+x$ right, $+y$ up.
- Member axial forces: **positive = tension `(T)`** (accent), **negative = compression `(C)`** (bold), **zero = zero-force** (dashed).

## Values for `claimed`

Add `"claimed": {...}` with any subset of:
- Member forces: `F_<member>` (e.g. `F_AB`, `F_AD`, `F_BD`; tension positive)
- Support reactions: `<node>x` (pin) and `<node>y` (pin or roller), e.g. `Ax`, `Ay`, `Cy`
- Static indeterminacy: `DI` ($m + r - 2j$)
- Maximum nodal displacement: `dmax` (when both `E` and `A` are given)

## Examples

3-4-5 roof truss exam question (20 kN apex load, identifying zero-force member `BD`):
```fbd
{"kind":"truss","unit":"m","force_unit":"kN","nodes":{"A":[0,0],"B":[4,0],"C":[8,0],"D":[4,3]},"members":["AB","BC","AD","BD","CD"],"supports":{"A":"pin","C":"roller"},"loads":[{"node":"D","Fy":-20}]}
```

Method of sections on a three-bay bridge truss, cutting `EF`, `BF`, `BC`:
```fbd
{"kind":"truss","unit":"m","force_unit":"kN","nodes":{"A":[0,0],"B":[4,0],"C":[8,0],"D":[12,0],"E":[4,3],"F":[8,3]},"members":["AB","BC","CD","AE","BE","EF","BF","CF","DF"],"supports":{"A":"pin","D":"roller"},"loads":[{"node":"B","Fy":-20},{"node":"C","Fy":-10}],"section":["EF","BF","BC"]}
```

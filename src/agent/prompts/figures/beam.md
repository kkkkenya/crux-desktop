# Figure guide: `beam`

Use `beam` for simply supported or cantilever beams: reactions, FBD, SFD/BMD, section cuts, BMD in parts, and bending stress / breaking point.

## Fields and units

- `"kind":"beam"`, `"length"` (>0), `"unit"` (`m` default, `cm`, `mm`), `"force_unit"` (`kN` default, `N`, `MN`).
- `"support"`: `"simple"` (default; pin at `a` default 0, roller at `b` default `length`, `b > a`) or `"cantilever"` (`"fixed":"left"` default, or `"right"`).
- `"loads"` (1–10 items; `"self_weight":w` in force/length adds a full-span UDL):
  - `{"type":"point","x":2,"value":10,"label":"P"}`
  - `{"type":"udl","from":0,"to":6,"w":2,"label":"w"}` (`to > from`)
  - `{"type":"moment","x":3,"value":5,"label":"M"}`
- `"diagrams":false`: hides SFD/BMD and V, M values (loads, supports, reactions only; on a cut, face shows just V and M). Use in practice while solving.
- `"cut":4` (`0 < cut < length`): draws the left-hand part alone with its loads, reactions, and V, M on the cut face (`V_cut`, `M_cut`). Draw one cut per region.
- Paper's letters: `"names":["B","D"]` for supports (pin first; `["A"]` for cantilever wall) and `"points":{"A":0,"C":8}` (up to 8); reactions become `By`, `Dy`.
- `"parts":true` (right end fixed) or `"parts":"A"` (end letter at 0 or `length`): for "in parts"/"by parts", draws each load's own moment, fixed-end values (`part_R_A`, `part_P`, `part_w`, `part_M`), and superposition table at every lettered point; teach as superposition adding up at a point.
- Breaking point: `"section"` in mm (`{"type":"rect","b":50,"h":100}`, `circle` `d`, `tube` `d`/`d_i`, or `I` `I`/`c`) + `"material":{"yield":250}` (MPa; `"ultimate"` works) give σ = Mc/I, FoS, and load at FoS = 1.

## Sign conventions

- Point and UDL values are positive **downward**; couples are positive **counter-clockwise** (CW is negative; for a photo couple, ask the student which way it turns first).
- V is positive up on the left (down on a right cut face); M is sagging positive (CCW on a right cut face). Marks max |M|, sagging/hogging peaks (`Mmax_pos`, `Mmax_neg`), and contraflexure (`contra_1`).

## Values for `claimed`

`Ax`, reactions (`Ay`, `By`, or `<letter>y`), `MA`, `Vmax`, `Mmax`, `Mmax_signed`, `Mmax_x`, `Mmax_pos`, `Mmax_pos_x`, `Mmax_neg`, `Mmax_neg_x`, `contra_1`, `part_<label>`, `V_cut`, `M_cut`, `sigma`, `fos`, `breakingScale`.

## Examples

```fbd
{"kind":"beam","length":6,"unit":"m","force_unit":"kN","loads":[{"type":"point","x":2,"value":10},{"type":"udl","from":0,"to":6,"w":2},{"type":"moment","x":3,"value":5}]}
```

```fbd
{"kind":"beam","length":8,"unit":"m","force_unit":"kN","a":2,"b":8,"names":["B","D"],"points":{"A":0,"C":5},"loads":[{"type":"point","x":0,"value":6},{"type":"udl","from":2,"to":8,"w":4}],"cut":4,"diagrams":false}
```

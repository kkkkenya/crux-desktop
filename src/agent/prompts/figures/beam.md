# Figure guide: `beam`

Use `beam` for simply supported or cantilever beams: reactions, FBD, SFD/BMD, section cuts, BMD in parts, deflection, and bending stress / breaking point.

## Fields and units

- `"kind":"beam"`, `"length"` (>0), `"unit"` (`m` default, `cm`, `mm`), `"force_unit"` (`kN` default, `N`, `MN`).
- `"support"`: `"simple"` (default; pin `a` default 0, roller `b` default `length`, `b > a`) or `"cantilever"` (`"fixed":"left"` default, or `"right"`).
- `"loads"` (1–10; `"self_weight":w` adds a full-span UDL):
  - `{"type":"point","x":2,"value":10,"label":"P"}`
  - `{"type":"udl","from":0,"to":6,"w":2,"label":"w"}` (`to > from`)
  - `{"type":"moment","x":3,"value":5,"label":"M"}`
- `"diagrams":false`: hides SFD/BMD/deflection and V, M values (loads, supports, reactions only; cut shows V, M). Use in practice while solving.
- `"cut":4` (`0 < cut < length`): left part alone with V, M on the cut face (`V_cut`, `M_cut`). Draw one cut per region.
- Letters: `"names":["B","D"]` (pin first; `["A"]` for wall), `"points":{"A":0,"C":8}` (<=8); reactions become `By`, `Dy`.
- `"parts":true` (right fixed) or `"parts":"A"` (end at 0 or `length`): BMD in parts (`part_R_A`, `part_P`, `part_w`, `part_M`) and superposition table.
- Deflection: `"EI":20000` (`force_unit·unit²`, e.g. kN·m²) or `"E"` + `"I"` adds an elastic curve under BMD (mm on figure, `unit` in `claimed`, downward +; θ in rad). `"working":"macaulay"` adds Macaulay working.
- Stress: `"section"` in mm (`rect` `b`/`h`, `circle` `d`, `tube` `d`/`d_i`, `I` `I`/`c`) + `"material":{"yield":250}` (MPa; `"ultimate"` works) give σ = Mc/I, FoS, breaking load.

## Sign conventions

- Point/UDL positive **downward**; couples positive **counter-clockwise** (CW negative; for a photo couple, ask which way it turns first).
- V positive up on left; M sagging positive. Marks max |M|, `Mmax_pos`, `Mmax_neg`, `contra_1`. Deflection positive **downward**; θ = dδ/dx (rad).

## Values for `claimed`

`Ax`, reactions (`Ay`, `By`, or `<letter>y`), `MA`, `Vmax`, `Mmax`, `Mmax_signed`, `Mmax_x`, `Mmax_pos`, `Mmax_pos_x`, `Mmax_neg`, `Mmax_neg_x`, `contra_1`, `part_<label>`, `V_cut`, `M_cut`, `dmax`, `dmax_x`, `theta_A`, `theta_B`, `d_at_<point>`, `sigma`, `fos`, `breakingScale`.

## Examples

```fbd
{"kind":"beam","length":6,"unit":"m","force_unit":"kN","loads":[{"type":"point","x":2,"value":10},{"type":"udl","from":0,"to":6,"w":2},{"type":"moment","x":3,"value":5}]}
```

```fbd
{"kind":"beam","length":8,"unit":"m","force_unit":"kN","a":2,"b":8,"names":["B","D"],"points":{"A":0,"C":5},"loads":[{"type":"point","x":0,"value":6},{"type":"udl","from":2,"to":8,"w":4}],"cut":4,"diagrams":false}
```

```fbd
{"kind":"beam","length":6,"unit":"m","force_unit":"kN","EI":10000,"points":{"C":3},"loads":[{"type":"udl","from":0,"to":6,"w":10}],"working":"macaulay"}
```

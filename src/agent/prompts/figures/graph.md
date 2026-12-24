# Figure guide: `graph`

Use `graph` for any x-y curve from a formula or tabulated data: motion graphs, response curves, stress-strain curves, characteristics, turning-moment (flywheel) diagrams, and any formula with sliders.

## Fields and units

- `"kind": "graph"` (required)
- `"x"`: `{"label":"t","unit":"s","min":0,"max":2.5}` (axis variable in formulas is always `x`; `min`/`max` default to data bounds or `0..10`)
- `"y"`: `{"label":"y","unit":"m"}` (optional `"min"`, `"max"`; auto-scales if omitted)
- `"params"` (0–4 sliders): `[{"name":"v","label":"Speed","value":20,"min":5,"max":40,"step":1,"unit":"m/s"}]` — each `name` (not `x` or a built-in function) can be used inside formulas. No slider that only rescales the curve. Give each `"try"` (one thing to do), `"notice"` (what it shows and why) and `"goal"` (the value that shows it, not the start).
- `"curves"` (1–4 curves, required): each has `"label"` and either:
  - `"expr"` (max 160 chars): uses `+ - * / ^`, brackets `()`, `pi`, `e`, `sin cos tan` (radians), `sind cosd tand` (degrees), `asin acos atan atan2 sinh cosh tanh exp ln log10 sqrt abs sign min max clamp floor ceil`, `step(x-a)` (0 before `a`, 1 after), and `ramp(x)` (`max(0, x)`).
  - `"points"`: data table `[[0,0],[1,200],...]` (2–80 `[x,y]` pairs).
- `"marks"` (0–12 points read off a curve): `[{"key":"P","x":1.5,"label":"P","curve":0}]` (`curve` defaults to `0`).
- `"area"`: `{"from":0,"to":2,"curve":0}` shades and integrates (Simpson's rule).
- `"flywheel"`: `{"rpm":300,"Cs":0.02}` for a turning-moment diagram — curve 0 must be torque (N·m) vs crank angle `x` over one cycle, with `x.unit` `"rad"` (formulas use `sin`) or `"deg"` (use `sind`); computes `T_mean`, `E_max`, `E_min`, `dE` (J), and `I` (kg·m²).

## Sign conventions

- Standard Cartesian ($x$ right, $y$ up). `area` is the signed integral $\int_{\text{from}}^{\text{to}} y\,dx$ (negative if `from > to` or $y < 0$).

## Values for `claimed`

Curve 0: `ymax`, `x_at_ymax`, `ymin`, `x_at_ymin`, `root`, `root_1`..`root_10` (curves 1–3 use prefixes `c1_`, `c2_`, `c3_`). Also `intersect_x`, `intersect_y` (first crossing of curves 0 and 1), `area`, each mark's `key`, and flywheel values `T_mean`, `E_max`, `E_min`, `dE`, `I`.

## Examples

Projectile height with a slider, a mark and an area:
```fbd
{"kind":"graph","x":{"label":"t","unit":"s","min":0,"max":2.5},"y":{"label":"y","unit":"m"},"params":[{"name":"v","label":"Speed","value":20,"min":5,"max":40,"unit":"m/s","try":"Double the launch speed.","notice":"The peak is 4 times higher: it goes with v².","goal":40}],"curves":[{"label":"height","expr":"v*sind(30)*x - 4.905*x^2"}],"marks":[{"key":"P","x":1.5,"label":"P"}],"area":{"from":0,"to":2}}
```

Flywheel sizing:
```fbd
{"kind":"graph","x":{"label":"θ","unit":"rad","min":0,"max":6.2832},"y":{"label":"T","unit":"N·m"},"curves":[{"label":"Torque","expr":"200 + 80*sin(2*x)"}],"flywheel":{"rpm":300,"Cs":0.02}}
```

# Figure guide: `influence`

Use `influence` for Müller-Breslau influence lines of reactions, shear, or bending moment on determinate (simple, overhanging, cantilever, Gerber) or continuous beams, plus worst-case response under a moving load train or UDL. Load position has a playable slider.

## Fields and units

- `"kind": "influence"` (required).
- `"beam"` (required, no loads): `{"length":10,"supports":[{"x":0,"type":"pin"},{"x":10,"type":"roller"}]}`. Support `type` is `"pin"`, `"roller"`, or `"fixed"`, with optional `"name"` (default left-to-right `A`, `B`, `C`, ...). Optional `"hinges":[4]` for internal hinges. Also accepts `beam` shorthand (`"support":"simple"|"cantilever"`) or collinear `nodes`/`members`/`supports`.
- `"unit"` (`"m"` default, `"cm"`, `"mm"`), `"force_unit"` (`"kN"` default, `"N"`, `"MN"`).
- `"quantity"` (required): `"R_<support>"` (e.g. `"R_A"`, `"R_B"`), `"M_<fixed>"` (fixed-end reaction moment), `"V"` (shear at `"at"`), or `"M"` (moment at `"at"`).
- `"at"`: required for `"V"` and `"M"` — x in `0..length` or lettered point/support name (e.g. `"C"`). Optional `"side":"left"|"right"` for `"V"` at a support.
- `"points"`: optional map of lettered points, e.g. `{"C":5,"D":2}` (up to 10).
- Optional moving load (at most one):
  - `"train"`: axles moving left-to-right, lead axle first: `[{"P":100},{"P":150,"gap":2}]` (`P` in `force_unit`, `gap` in `unit`).
  - `"udl"`: `{"w":20,"length":3}` (`w` in `force_unit/unit`; omit `"length"` for a live UDL on all favourable regions).

## Sign conventions

- Unit load and moving loads act **downward**.
- Reactions `R_<support>`: **upward positive**; fixed-end moments `M_<fixed>`: **CCW positive**.
- Shear `V`: **left-up positive** (jumps $+1$ across `at` left-to-right); moment `M`: **sagging positive**.
- Ordinates are unitless (`R`/`V`) or in `unit` (`M`); moving-load effects are in `force_unit` (`R`/`V`) or `force_unit·unit` (`M`).

## Values for `claimed`

`max_value`, `max_at`, `min_value`, `min_at`, `area`, `area_pos`, `area_neg`, `il_<letter>` (supports and `points`; `il_<letter>_left`/`_right` at a shear jump), `il_at`. Train: `train_max`, `train_max_at` (lead axle x), `train_min`, `train_min_at`, `train_at`. UDL: `udl_max`, `udl_max_at` (patch start), `udl_min`, `udl_min_at`, `udl_at`.

## Examples

12 m bridge girder crossed by a 3-axle truck for max moment at $C$ ($x = 4$ m):
```fbd
{"kind":"influence","beam":{"length":12,"supports":[{"x":0,"type":"pin"},{"x":12,"type":"roller"}]},"quantity":"M","at":"C","points":{"C":4},"train":[{"P":80},{"P":120,"gap":3},{"P":100,"gap":2}]}
```

Two-span continuous beam (6 m + 6 m), influence line for middle reaction $R_B$:
```fbd
{"kind":"influence","beam":{"length":12,"supports":[{"x":0,"type":"pin"},{"x":6,"type":"roller"},{"x":12,"type":"roller"}]},"quantity":"R_B","points":{"D":3,"B":6,"E":9}}
```

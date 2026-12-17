# Figure guide: `pulley`

Use `pulley` for connected-mass pulley systems (`atwood`, `table`, `incline`, `double-incline`, `two-hanging`, `movable`, optional heavy pulley) or a mass hung from two angled cables (`two-cable`).

## Fields and units

- `"kind": "pulley"`, `"case"` (required), `"g"` (m/s², default `9.81`)
- `"atwood"`: `"m1"` (left, kg > 0), `"m2"` (right, kg > 0), optional `"pulley"`
- `"table"`: `"m1"` (table), `"m2"` (hanging), optional `"mu_s"`, `"mu_k"` (or `"mu"` >= 0), optional `"pulley"`
- `"incline"`: `"m1"` (slope), `"m2"` (hanging), `"angle"` (deg, `0 < angle < 90`), optional friction, optional `"pulley"`
- `"double-incline"`: `"m1"` (left slope), `"m2"` (right slope), `"alpha"`, `"beta"` (deg, `0 < angle < 90`), optional friction (shared μ)
- `"two-hanging"`: `"m1"` (table), `"m2"` (right hanging), `"m3"` (left hanging, all kg > 0), optional friction
- `"movable"`: `"m1"` (table), `"m2"` (hanging on movable pulley), optional friction
- `"two-cable"`: `"mass"` (kg > 0), `"alpha"` (left), `"beta"` (right, `0 < angle < 90`)
- Heavy pulley (`atwood`, `table`, `incline` only): `"pulley": {"I": 0.02, "r": 0.1}` (kg·m², m) or `"pulley": {"mass": 4, "r": 0.1}` (solid disc $I = mr^2/2$). Adds $I/r^2$ to moving mass; reports `T1`, `T2` (no `T`).
- Cable stress (optional): `"cable": {"d": 4}` (mm, or `{"area": 12.6}` mm²) + `"material": {"yield": 250}` (MPa; or `"ultimate"`). Uses largest tension; scales all masses.

## Sign conventions

- `a_signed > 0`: `m2` goes down (or slides down its slope in `double-incline`; `m1` moves right in `two-hanging`); `a = |a_signed|`.
- Friction holds at rest when $|drive| \le \mu_s \sum N$; else kinetic friction $\mu_k \sum N$ opposes motion.
- `"movable"`: `a₁ = 2a₂`, upward force on `m2` is `2T`.
- `"two-cable"`: `alpha`, `beta` measured up from left/right horizontals.

## Values for `claimed`

- `"atwood"`: `T` (or `T1`, `T2`), `a`, `a_signed`
- `"table"`, `"incline"`: `T` (or `T1`, `T2`), `a`, `a_signed` (incline), `f`, `N`
- `"double-incline"`: `T`, `a`, `a_signed`, `f`, `f1`, `f2`, `N1`, `N2`
- `"two-hanging"`: `T2`, `T3`, `a`, `a_signed`, `f`, `N`
- `"movable"`: `T`, `a1`, `a2`, `f`, `N`
- `"two-cable"`: `W`, `T1`, `T2`
- With `cable` + `material`: `sigma`, `fos`, `breakingScale`

## Examples

```fbd
{"kind":"pulley","case":"atwood","m1":2,"m2":3,"pulley":{"mass":4,"r":0.1}}
```
```fbd
{"kind":"pulley","case":"table","m1":6,"m2":4,"mu_s":0.35,"mu_k":0.25,"cable":{"d":4},"material":{"yield":250}}
```
```fbd
{"kind":"pulley","case":"incline","m1":4,"m2":3,"angle":30,"mu_s":0.15,"mu_k":0.1}
```
```fbd
{"kind":"pulley","case":"double-incline","m1":2,"m2":3,"alpha":30,"beta":45,"mu_s":0.12,"mu_k":0.1}
```
```fbd
{"kind":"pulley","case":"two-hanging","m1":4,"m2":3,"m3":1,"mu_s":0.25,"mu_k":0.2}
```
```fbd
{"kind":"pulley","case":"movable","m1":2,"m2":5,"mu_s":0.3,"mu_k":0.25}
```
```fbd
{"kind":"pulley","case":"two-cable","mass":20,"alpha":35,"beta":50}
```

# Figure guide: `pulley`

Use `pulley` for connected masses over an ideal pulley (Atwood machine or block on a horizontal table) or a mass hung from two angled cables. Crux draws the isolated bodies, solves tensions and acceleration, and provides mass, angle, and $\mu$ sliders.

## Fields and units

- `"kind": "pulley"` (required)
- `"case"` (required): `"atwood"`, `"table"`, or `"two-cable"`
- `"g"`: gravity in m/s² (optional, default `9.81`)
- For `"atwood"`: `"m1"` (left mass, kg `> 0`), `"m2"` (right mass, kg `> 0`)
- For `"table"`: `"m1"` (block on table, kg `> 0`), `"m2"` (hanging mass, kg `> 0`), optional `"mu_s"`, `"mu_k"` (or single `"mu"`, `>= 0`; omit for a smooth table)
- For `"two-cable"`: `"mass"` (hung mass, kg `> 0`), `"alpha"` (left cable angle from horizontal, degrees, `0 < alpha < 90`), `"beta"` (right cable angle from horizontal, degrees, `0 < beta < 90`)
- Breaking point (optional): add `"cable": {"d": 4}` (diameter in mm, or `{"area": 12.6}` in mm²) and `"material": {"yield": 250}` (MPa; `"ultimate"` also works) to get working cable stress $\sigma = T/A$, factor of safety, and the masses where FoS = 1.

## Sign conventions

- `"atwood"`: `a_signed` is positive when `m2` (right) moves downward and `m1` (left) rises; `a` is the magnitude $|a|$. Tension `T` is positive.
- `"table"`: `a >= 0` (rightward for `m1`, downward for `m2`); static friction holds the system at rest ($a = 0$, $f = m_2 g$) when $m_2 g \le \mu_s m_1 g$, otherwise kinetic friction $f = \mu_k m_1 g$ opposes motion.
- `"two-cable"`: `alpha` is measured up from the left horizontal and `beta` up from the right horizontal; `T1` (left) and `T2` (right) are positive tensions.

## Values for `claimed`

Add `"claimed": {...}` with any numbers your text states:
- `"atwood"`: `T`, `a`, `a_signed`
- `"table"`: `T`, `a`, `f`, `N`
- `"two-cable"`: `W`, `T1`, `T2`
- With `cable` + `material`: `sigma`, `fos`, `breakingScale`

## Examples

Table block-and-pulley with friction and cable safety check:
```fbd
{"kind":"pulley","case":"table","m1":6,"m2":4,"mu_s":0.35,"mu_k":0.25,"cable":{"d":4},"material":{"yield":250}}
```

Two-cable suspension:
```fbd
{"kind":"pulley","case":"two-cable","mass":20,"alpha":35,"beta":50}
```

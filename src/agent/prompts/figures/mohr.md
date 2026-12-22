# Figure guide: `mohr`

Use `mohr` for 2D Mohr's circle: plane stress transformation, principal stresses and maximum shear, plane strain transformation, and Mohr–Coulomb soil shear strength (triaxial tests). Crux solves centre $C$, radius $R$, principal values, principal angle $\theta_p$, stresses/strains on an inclined plane $\theta$, and (with an envelope) $\sigma_{1f}$, failure angle, and FoS.

## Fields and units

- `"kind": "mohr"` (required).
- **Plane stress** (default): `"sx"`, `"sy"` (required), `"txy"` (default `0`), `"unit"` (default `"MPa"`).
- **Plane strain**: `"strain": true`, `"ex"`, `"ey"` (required), `"gxy"` (engineering shear strain, default `0`), `"unit"` (default `"με"`).
- **Soils (Mohr–Coulomb)**: `"envelope": {"c": 10, "phi": 30}` (`c >= 0`, `0 <= phi < 90`, not both 0), `"unit"` (default `"kPa"`), with `"s3"` (and optional `"fail": true`) for the failure circle, or `"s1"` and `"s3"` (`s1 > s3`) for FoS, or `"sx"`, `"sy"`, `"txy"`.
- Optional: `"theta"` (degrees CCW from $x$-face; slider sweeps `0–180°`), `"convention"` (`"tension_positive"` default for stress/strain, `"compression_positive"` default for soils), `"shear"` (`"clockwise_positive"` default, or `"counterclockwise_positive"`): only which way the circle's $\tau$ axis points, never a number.
- Refused: missing pair or hydrostatic state ($R = 0$).

## Sign conventions

- Plane stress/strain: **tension positive** ($\sigma > 0$ outward); `txy`/`gxy` **positive acts $+y$ on the $+x$ face** (counter-clockwise on that face; negate a clockwise one). The circle's $+\tau$ axis points down, so $2\theta$ CCW matches $\theta$ CCW. With `compression_positive`, positive `txy` acts $-y$ on the $+x$ face.
- Soils (`envelope`): **compression positive** ($\sigma > 0$ inward) with $+\tau$ upward so $\tau = c + \sigma\tan\phi$ rises into quadrant I; failure angle $\alpha_f = 45^\circ + \phi/2$, $\text{FoS} = R_{\text{env}}/R$.
- $\theta_p = \tfrac{1}{2}\operatorname{atan2}(2\tau_{xy}, \sigma_x - \sigma_y)$ (using $\gamma_{xy}$ for strain), CCW from the $x$-face to $\sigma_1$ ($\varepsilon_1$).

## Values for `claimed`

- Stress: `C`, `R`, `s1`, `s2`, `tmax` (in-plane), `thetap`, `sn`, `tn`.
- Strain: `C`, `R`, `e1`, `e2`, `gmax`, `thetap`, `en`, `gn`.
- Soils: `C`, `R`, `s1`, `s3`, `tmax`, `s1f`, `fail_angle`, `fos`, `sf`, `tf`, `sn`, `tn`.

## Examples

Strength of Materials exam — plane stress with inclined plane at $20^\circ$:
```fbd
{"kind":"mohr","sx":80,"sy":-40,"txy":30,"unit":"MPa","theta":20}
```

Soil Mechanics exam — drained triaxial test on a $c$–$\phi$ soil at failure:
```fbd
{"kind":"mohr","envelope":{"c":10,"phi":30},"s3":100,"unit":"kPa"}
```

Plane strain transformation from strain-rosette values:
```fbd
{"kind":"mohr","strain":true,"ex":400,"ey":-100,"gxy":200,"unit":"με","theta":30}
```

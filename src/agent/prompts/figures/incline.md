# Figure guide: `incline`

Use `incline` for a block on an inclined plane with weight, normal reaction, friction, and an optional applied force. Crux solves for $W$, $N$, friction needed against friction available ($F_{\max}$), acceleration $a$, and whether the block slips, and gives sliders for the angle, $\mu$, and applied force.

## Fields and units

- `"kind": "incline"` (required)
- `"angle"`: slope angle in degrees, strictly between `0` and `90` (required)
- `"mass"` (kg, `> 0`) **or** `"weight"` (N, `> 0`) — give one; `"g"` defaults to `9.81` m/s²
- `"mu_s"`, `"mu_k"`: static and kinetic friction coefficients (`>= 0`, optional; a single `"mu"` sets `"mu_s"`; omit all for a smooth slope)
- `"applied"`: optional external force `{"value": 20, "dir": "up-slope", "label": "P"}` (`value` in N `>= 0`; `dir` is `"up-slope"`, `"down-slope"`, or `"horizontal"`, default `"up-slope"`; `label` optional, default `"P"`)

## Sign conventions

- The slope rises to the right; rotated axes have $x'$ positive **up-slope** and $y'$ positive normal away from the surface.
- `"horizontal"` pushes horizontally toward the slope (rightward), adding $P\cos\theta$ up-slope and $P\sin\theta$ into the surface (increasing $N$).
- Friction acts along the slope opposing sliding (or the tendency to slide): Crux draws it from the solved case, so match its direction.
- `a` is the acceleration magnitude (m/s²); `a_up` is signed (positive up-slope, negative down-slope); `D` is the net driving force along the slope without friction (positive up-slope).

## Values for `claimed`

Add `"claimed": {...}` with any numbers your text states: `W`, `N`, `F` (actual friction magnitude), `Fmax` ($\mu_s N$), `a`, `a_up`, `D`, `m`, and the applied-force label (`P` by default). If that label is `"F"`, friction is named `F_f`; labels naming other solved values are refused.

## Examples

Rough slope with an up-slope pull:
```fbd
{"kind":"incline","angle":30,"mass":5,"mu_s":0.4,"mu_k":0.3,"applied":{"value":20,"dir":"up-slope"}}
```

Smooth slope given by weight with a horizontal push:
```fbd
{"kind":"incline","angle":25,"weight":80,"applied":{"value":45,"dir":"horizontal","label":"F_p"}}
```

# Figure guide: `powersys`

Use `powersys` for power-system per-unit conversion, one-line/reactance diagrams, and symmetrical 3-phase fault analysis ($Z_{\text{th}}$, $I_f$ in pu/kA, fault MVA).

## Fields and units

- `"kind": "powersys"` (required)
- `"base"` (required): `{"S": 100}` — common base `S` in **MVA** (`> 0`). Optional `"kV"` (`> 0`, L-L base kV) and `"bus"` (defaults to first bus). If `"kV"` is omitted, zone base voltages propagate from generator/transformer ratings via turns ratios.
- `"buses"` (required): 1–8 unique bus name strings, e.g. `["1","2","3"]`.
- `"elements"` (required): 1–12 items, each with optional unique `"label"` (defaults: `gen1`, `motor1`, `transformer1`, `line1`, …):
  - Gen / motor: `{"type":"gen"|"motor","bus":"1","S":50,"kV":11,"x":0.15}` (`S` MVA, opt `kV`, `x` pu on own rating, opt `r` pu).
  - Transformer: `{"type":"transformer","from":"1","to":"2","S":100,"kV":[11,132],"x":0.1}` (`S` MVA, opt `[from_kV,to_kV]`, without which no base kV crosses it, `x` pu on own rating, opt `r` pu).
  - Line: `{"type":"line","from":"2","to":"3","X":20}` (`X`, opt `R` in $\Omega$) **or** `{"type":"line","from":"2","to":"3","x":0.12}` (`x` pu on system base, or with `"S"`/`"kV"`).
- `"fault"` (optional): `{"bus":"3","type":"3ph"}` — symmetrical 3-phase fault at `"bus"`. Optional `"Vf"` (pu, default `1`), `"rf"`, `"xf"` (pu, default `0`).

## Conventions

- Per-unit: $x_{\text{pu}} = x_{\text{rated}}(S_b/S_{\text{rated}})(V_{\text{rated}}/V_b)^2$; ohm lines: $x_{\text{pu}} = X_\Omega S_b / V_b^2$.
- Fault: machine EMFs $= V_f\angle 0^\circ$ shorted to reference for $Z_{\text{th}} = Z_{\text{bus}}[k,k]$; $I_{f,\text{pu}} = V_f/|Z_{\text{th}}+Z_f|$, $I_b = S_b/(\sqrt{3}V_b)$ kA, $I_{f,\text{kA}} = I_{f,\text{pu}}I_b$, $S_{\text{fault}} = S_b V_f I_{f,\text{pu}}$ MVA.

## Values for `claimed`

Pass `"claimed": {...}` for numbers stated in text: `x_pu_<elem>` (e.g. `x_pu_gen1`, `x_pu_transformer1`, `x_pu_line1`), `Zth` (pu), `If_pu` (pu), `If_kA` (kA), `S_fault` (MVA), `I_base` (kA).

## Examples

Single 100 MVA generator faulted at its 11 kV terminals:
```fbd
{"kind":"powersys","base":{"S":100},"buses":["1"],"elements":[{"type":"gen","bus":"1","S":100,"kV":11,"x":0.2}],"fault":{"bus":"1","type":"3ph"}}
```

Three-bus gen–transformer–line (100 MVA base, 11/132 kV, $X = 34.85\ \Omega$, 3-phase fault at bus 3):
```fbd
{"kind":"powersys","base":{"S":100},"buses":["1","2","3"],"elements":[{"type":"gen","bus":"1","S":50,"kV":11,"x":0.15},{"type":"transformer","from":"1","to":"2","S":100,"kV":[11,132],"x":0.1},{"type":"line","from":"2","to":"3","X":34.85}],"fault":{"bus":"3","type":"3ph"}}
```

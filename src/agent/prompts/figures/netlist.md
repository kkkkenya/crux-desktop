# Figure guide: `netlist`

Use `netlist` for general linear DC or single-frequency AC circuits beyond series-parallel: bridges (Wheatstone), multi-source nodal/mesh analysis, Thevenin/Norton equivalents, ideal op-amps, controlled sources, ideal transformers, switches, and first-order RC/RL transients. For single-source series-parallel RLC networks, `circuit` is simpler.

## Fields and units

- `"kind": "netlist"` (required)
- `"elements"` (required, 1–30 items): each has unique `"id"`, `"type"`, and node list `"n"` (strings; `"0"` is ground):
  - Passive (`value > 0`, SI): `"R"` (Ω), `"L"` (H), `"C"` (F) with `"n": [a, b]`.
  - Sources: `"V"` (V), `"I"` (A) with `"n": [a, b]`, `"value"`, optional `"phase"` (degrees, default `0`).
  - Controlled: `"VCVS"`, `"VCCS"` with `"n": [a, b, c, d]`, `"gain"`; `"CCCS"`, `"CCVS"` with `"n": [a, b]`, `"gain"`, `"ctrl"` (id of a `"V"` source).
  - `"opamp"`: `"n": [plus, minus, out]`.
  - `"transformer"`: `"n": [p1, p2, s1, s2]`, turns ratio `"ratio"` (`> 0`).
  - `"switch"`: `"n": [a, b]`, `"closed": true|false`.
- `"ac"` (optional): `{"f": 50}` (Hz, `> 0`) or `{"omega": 314.16}` (rad/s). Omit for DC.
- `"ask"` (optional): `"V(2)"`, `"I(R1)"`, `"P(R1)"`, `"thevenin(2,0)"`, `"norton(2,0)"`.
- `"layout"` (optional): node grid positions `{"1": [0, 0], "2": [2, 0], "0": [0, -2]}` (x right, y up). Omit for auto-layout.
- `"method"` (optional): `"nodal"` or `"mesh"` (with optional `"meshes"`: `{"id","elements"}`, listed in order round the loop; that order is the positive current direction; list every mesh).
- `"t"` (optional, DC with one `C` or `L`): `{"max": 0.05, "initial": 0}` plots the transient and computes `tau`.

Refused: floating nodes with no DC path to `"0"`, voltage-source loops, current-source cut-sets, or > 30 elements.

## Sign conventions

- Ground is `"0"` ($V(0) = 0$). Passive sign: `I_<id>` flows `n[0]` → `n[1]`; voltage is $V(n[0]) - V(n[1])$; `P_<id>` is absorbed power in W (negative = delivered).
- DC: `V_<node>`, `I_<id>` are signed reals. AC: RMS magnitudes plus angles in degrees (`V_<node>_angle`, `I_<id>_angle`).

## Values for `claimed`

`V_<node>`, `I_<id>`, `P_<id>`, plus `_angle` in AC; `Vth`, `Rth`, `Zth`, `IN` (and `_angle` in AC) for Thevenin/Norton; `tau` for transients.

## Examples

Thevenin equivalent of a 12 V divider (6 Ω, 3 Ω → $V_{\text{th}} = 4\text{ V}$, $R_{\text{th}} = 2\ \Omega$):
```fbd
{"kind":"netlist","elements":[{"id":"V1","type":"V","n":["1","0"],"value":12},{"id":"R1","type":"R","n":["1","2"],"value":6},{"id":"R2","type":"R","n":["2","0"],"value":3}],"ask":["thevenin(2,0)"]}
```

Inverting op-amp ($R_f/R_{\text{in}} = 10 \Rightarrow V_{\text{out}} = -10\text{ V}$):
```fbd
{"kind":"netlist","elements":[{"id":"V1","type":"V","n":["in","0"],"value":1},{"id":"R1","type":"R","n":["in","m"],"value":1000},{"id":"R2","type":"R","n":["m","out"],"value":10000},{"id":"OA1","type":"opamp","n":["0","m","out"]}]}
```

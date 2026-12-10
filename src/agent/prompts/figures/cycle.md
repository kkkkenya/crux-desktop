# Figure guide: `cycle`

Use `cycle` for ideal-gas air-standard thermodynamic cycles on paired $P\text{–}v$ and $T\text{–}s$ diagrams with numbered states, shaded $w_{\text{net}}$ area, and a full state table. Steam (Rankine) and vapour-compression refrigeration cycles are not supported yet.

## Fields and units

All pressures are in **kPa**, temperatures in **K**, specific heat/work/enthalpy in **kJ/kg**, specific volume in **m³/kg**, and entropy in **kJ/(kg·K)**. Optional `"gas"` defaults to `"air"` (`air`, `nitrogen`, `oxygen`, `helium`, `argon`, `co2`, `hydrogen`).

- `"kind": "cycle"` (required), `"type"` (required):
  - `"otto"`: `"r"` ($>1$, compression ratio), `"T1"` (default `300`), `"P1"` (default `100`), plus `"q_in"` (default `1800`) **or** `"T3"` ($>T_2$).
  - `"diesel"`: `"r"` ($>1$), `"rc"` ($1 < r_c < r$, cutoff ratio; or `"q_in"` / `"T3"`), `"T1"` (default `300`), `"P1"` (default `100`).
  - `"dual"`: `"r"` ($>1$), `"rp_cv"` ($>1$, constant-volume pressure ratio $P_3/P_2$), `"rc"` ($1 < r_c < r$), `"T1"` (default `300`), `"P1"` (default `100`).
  - `"brayton"`: `"rp"` ($>1$, pressure ratio $P_2/P_1$), `"T3"` ($>T_2$, turbine inlet; or `"q_in"`), `"T1"` (default `300`), `"P1"` (default `100`), optional `"eta_c"`, `"eta_t"` (in $(0,1]$, default `1`), `"regenerator"` effectiveness $\varepsilon \in [0,1]$ (default `0`, requires $T_4 > T_2$).
  - `"carnot"`: `"TH"`, `"TL"` ($T_H > T_L > 0$), optional `"P1"` (default `1000`), `"r"` (isothermal volume ratio $>1$, default `2`), `"mode"` (`"engine"` default, `"refrigerator"`, `"heat_pump"`).
  - `"stirling"`: `"TH"`, `"TL"` ($T_H > T_L$), optional `"r"` ($>1$, default `2`), `"P1"` (default `100`), `"regenerator"` ($\in [0,1]$, default `1`).
  - `"ericsson"`: `"TH"`, `"TL"` ($T_H > T_L$), optional `"rp"` ($>1$, default `4`), `"P1"` (default `100`), `"regenerator"` ($\in [0,1]$, default `1`).

## Sign conventions

- Heat $q > 0$ added to the gas; work $w > 0$ done by the gas.
- Power cycles traverse clockwise on $P\text{–}v$ and $T\text{–}s$ ($w_{\text{net}} = q_{\text{in}} - q_{\text{out}} > 0$, $\eta = w_{\text{net}}/q_{\text{in}}$). Reversed Carnot (`refrigerator`, `heat_pump`) traverses counter-clockwise and reports `cop` and work input magnitude `w_net`.

## Values for `claimed`

`eta`, `cop`, `w_net`, `q_in`, `q_out`, `mep`, `bwr`, `w_c`, `w_t`, process `w_12`..`w_51` and `q_12`..`q_51`, states `T1`..`T5`, `P1`..`P5`, `v1`..`v5`, `s1`..`s5`, `h1`..`h5`, plus `T2s`, `T4s`, `T5`, `T6` on Brayton.

## Examples

Air-standard Otto cycle exam question ($r = 8$, $T_1 = 300\text{ K}$, $P_1 = 100\text{ kPa}$, $q_{\text{in}} = 1800\text{ kJ/kg}$):
```fbd
{"kind":"cycle","type":"otto","r":8,"T1":300,"P1":100,"q_in":1800,"gas":"air"}
```

Gas-turbine Brayton cycle with component efficiencies and regeneration:
```fbd
{"kind":"cycle","type":"brayton","rp":10,"T1":300,"P1":100,"T3":1400,"eta_c":0.85,"eta_t":0.88,"regenerator":0.75}
```

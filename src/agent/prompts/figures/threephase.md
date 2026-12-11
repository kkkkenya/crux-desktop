# Figure guide: `threephase`

Use `threephase` for balanced or unbalanced three-phase AC circuits with star (Y) or delta (Δ) sources and loads. Crux solves per phase via complex MNA, computes line/phase voltages and currents, per-phase and total power ($P$, $Q$, $S$, $\text{pf}$), neutral current $I_N$, and two-wattmeter readings ($W_1$, $W_2$), and draws the connection sketch plus a dual-scale phasor diagram.

## Fields and units

- `"kind": "threephase"` (required)
- `"source"` (required):
  - `"V_line"`: line-to-line RMS voltage in **V** (`> 0`, required)
  - `"f"`: frequency in **Hz** (`> 0`, default `50`)
  - `"connection"`: `"star"` (default) or `"delta"`
  - `"sequence"`: `"ABC"` (default) or `"ACB"`
- `"load"` (required):
  - `"connection"`: `"star"` or `"delta"` (required)
  - `"Z"`: **1** impedance (balanced) or **3** impedances `[Za, Zb, Zc]` (or `[Zab, Zbc, Zca]` for delta) in **Ω**:
    - Cartesian: `{"r": 8.66, "x": 5}` (`r >= 0`, `x` default `0`, $|Z| > 0$)
    - Polar: `{"mag": 10, "angle": 30}` (`mag > 0`, `angle` in degrees, $-90^\circ$ to $90^\circ$)
  - `"balanced"`: optional boolean (inferred from `"Z"` if omitted)
  - `"neutral"`: optional boolean for star loads (`true` = 4-wire neutral, default for star source; `false` = 3-wire floating neutral)

## Sign conventions

- Positive sequence (`ABC`): $V_a = (V_{\text{line}}/\sqrt{3})\angle 0^\circ$, $V_b$ at $-120^\circ$, $V_c$ at $+120^\circ$.
- $Q > 0$ is inductive (lagging, $x > 0$); $Q < 0$ is capacitive (leading, $x < 0$); `pf` is unsigned ($P/S \in [0, 1]$).
- Two-wattmeter (phase C common): $W_1 = \text{Re}(V_{ac} I_a^*)$, $W_2 = \text{Re}(V_{bc} I_b^*)$. In 3-wire systems $W_1 + W_2 = P$, and for balanced loads $\sqrt{3}(W_1 - W_2) = Q$.

## Values for `claimed`

Add `"claimed": {...}` (V, A, W, VAr, VA):
- Summary / balanced: `V_line`, `V_ph`, `I_ph`, `I_L`, `I_N`, `V_N`, `P`, `Q`, `S`, `pf`, `W1`, `W2`
- Per-phase: `V_ph_a/b/c`, `I_ph_a/b/c`, `I_L_a/b/c`, `P_a/b/c`, `Q_a/b/c`, `S_a/b/c`

## Examples

Exam question — balanced 400 V, 50 Hz star load ($Z = 10\angle 30^\circ\ \Omega$):
```fbd
{"kind":"threephase","source":{"V_line":400,"f":50,"connection":"star"},"load":{"connection":"star","Z":[{"mag":10,"angle":30}],"balanced":true}}
```

Unbalanced 4-wire star load on 400 V showing neutral current $I_N$:
```fbd
{"kind":"threephase","source":{"V_line":400,"f":50,"connection":"star"},"load":{"connection":"star","Z":[{"r":10,"x":0},{"r":12,"x":6},{"r":8,"x":-4}],"neutral":true}}
```

Balanced delta load on 400 V ($Z = 10 + j5\ \Omega$ per phase):
```fbd
{"kind":"threephase","source":{"V_line":400,"f":50,"connection":"star"},"load":{"connection":"delta","Z":[{"r":10,"x":5}],"balanced":true}}
```

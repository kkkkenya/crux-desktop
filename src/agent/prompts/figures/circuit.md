# Figure guide: `circuit`

Use `circuit` for series-parallel R, L, and C networks driven by a DC or single-frequency AC voltage source. Crux draws the schematic, solves total impedance, current, power (and AC power factor), and finds every element's voltage, current, and reactance.

## Fields and units

- `"kind": "circuit"` (required)
- `"source"` (required):
  - DC: `{"type":"dc","V":12}` (`V > 0`, volts)
  - AC: `{"type":"ac","V":230,"f":50,"phase":0}` (`V` in **V rms** `> 0`, `f` in **Hz** `> 0`, optional `phase` in degrees)
- `"network"` (required): a single element or nested `{"series":[...]}` / `{"parallel":[...]}` groups:
  - Elements (all in **SI units**, `> 0`): `{"R": ohms}`, `{"L": henries}`, `{"C": farads}`, each with optional unique `"label"` (defaults are `R1`, `R2`, `L1`, `C1` in traversal order).
  - Nest `series` and `parallel` up to **4 levels deep**, with at most **12 elements** total.
  - Each network object holds exactly one of `series`, `parallel`, `R`, `L`, or `C`.
  - Avoid DC open circuits (e.g. a series capacitor with no DC resistor path) or DC shorts (a pure inductor loop with zero resistance).

## Sign conventions

- Source voltage is taken as the $0^\circ$ reference; total current arrow leaves the positive terminal on the top wire.
- `Z` is total impedance magnitude ($\Omega$); `Z_angle` is impedance phase in degrees (positive = inductive / lagging, negative = capacitive / leading, `0` for DC).
- `I` and per-element `V_<label>`, `I_<label>` are magnitudes (rms for AC); `P` is real power in W; `pf` is $|\cos(\text{Z\_angle})|$; `X_<label>` is reactance magnitude ($\omega L$ or $1/(\omega C)$) for L and C in AC.

## Values for `claimed`

Add `"claimed": {...}` with any numbers your text states: `Z`, `Z_angle`, `I`, `P`, `pf` (AC), and per-element `V_<label>`, `I_<label>`, `X_<label>` (e.g. `V_R1`, `I_L1`, `X_C1`).

## Examples

DC series-parallel resistor network:
```fbd
{"kind":"circuit","source":{"type":"dc","V":12},"network":{"series":[{"R":4},{"parallel":[{"R":6},{"R":3}]}]}}
```

AC series RLC circuit at 50 Hz:
```fbd
{"kind":"circuit","source":{"type":"ac","V":230,"f":50},"network":{"series":[{"R":30,"label":"R1"},{"L":0.15,"label":"L1"},{"C":0.0001,"label":"C1"}]}}
```

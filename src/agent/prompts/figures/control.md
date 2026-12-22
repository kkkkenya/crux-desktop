# Figure guide: `control`

Use `control` for LTI feedback control: root locus, Nyquist plots, closed-loop step/impulse/ramp responses, pole-zero maps, polynomial Bode plots with stability margins, and Routh-Hurwitz arrays. Use `bode` only for simple factored real-corner asymptote sketches; use `mermaid` for block diagrams.

## Fields and units

- `"kind":"control"` (required)
- `"plot"`: `"rootlocus"` (default), `"nyquist"`, `"step"`, `"impulse"`, `"ramp"`, `"pz"`, `"bode"`, or `"routh"`.
- Plant $G(s)$ — give **one** of:
  - Polynomial (descending $s$, degree $\le 10$, non-zero): `"G":{"num":[1],"den":[1,3,2,0]}`
  - Pole-zero: `"zeros":[],"poles":[0,-1,-2],"gain":1` (complex entries as `[re,im]` conjugate pairs)
  - Canonical second-order (adds a $\zeta$ slider): `"zeta":0.5,"wn":2` ($\omega_n$ in rad/s; $G(s)=\omega_n^2/[s(s+2\zeta\omega_n)]$, giving $T(s)=\omega_n^2/(s^2+2\zeta\omega_n s+\omega_n^2)$ at $K=1$)
- `"K"`: positive loop gain (default `1`; log slider, playable on `rootlocus`).
- `"H"`: feedback path, number or `{"num":[...],"den":[...]}` (default unity `1`).
- `"delay"`: time delay $\tau \ge 0$ in s (`"nyquist"` only, default `0`).
- `"t_max"`: optional simulation horizon in s (`step`, `impulse`, `ramp`).
- Improper plants ($\deg\text{num} > \deg\text{den}$) are refused for `nyquist`, `step`, `impulse`, and `ramp`.

## Sign conventions

- **Negative feedback**: loop $L(s)=K\,G(s)H(s)$, closed-loop $T(s)=\frac{K\,G(s)}{1+K\,G(s)H(s)}$, characteristic eq. $D_L(s)+K\,N_L(s)=0$.
- **Stability**: right half-plane is $\operatorname{Re}(s)>0$ (`n_rhp` poles).
- **Nyquist**: `N_enc` counts **clockwise** encirclements of $-1+j0$, so $Z=N_{\text{enc}}+P$.
- **Margins**: `GM_db` $=-20\log_{10}|L(j\omega_{pc})|$ (dB, $>0$ when $|L|<1$ at $-180^\circ$); `PM` $=180^\circ+\angle L(j\omega_{gc})$ (deg). With several crossovers, the margin nearest zero.
- **Step**: `OS` (%), `tr` 10–90% rise time (s), `tp` peak time (s), `ts` 2% settling time (s), `ess` $=1-y_{ss}$.

## Values for `claimed`

Add `"claimed":{...}` with any stated numbers:
- Poles & stability: `poles_cl_1_re`, `poles_cl_1_im`, …, `n_rhp`, `n_jw`, `K_min`, `K_max`
- Root locus: `breakaway`, `K_breakaway`, `K_cross`, `w_cross`, `asymptote_sigma`, `dep_1`, `arr_1`
- Nyquist / Bode: `GM_db`, `PM`, `wgc`, `wpc`, `N_enc`
- Time response: `OS`, `tr`, `tp`, `ts`, `y_ss`, `y_peak`, `ess`, `Kp`, `Kv`, `Ka`

## Examples

Exam root locus ($G(s)=\frac{1}{s(s+1)(s+2)}$, unity feedback: $j\omega$ crossing at $K=6$, $\omega=\sqrt{2}$ rad/s):
```fbd
{"kind":"control","G":{"num":[1],"den":[1,3,2,0]},"K":1,"plot":"rootlocus"}
```

Second-order step response ($\zeta=0.5$, $\omega_n=2$ rad/s) with gain and damping sliders:
```fbd
{"kind":"control","zeta":0.5,"wn":2,"plot":"step"}
```

Nyquist stability margins for $G(s)=\frac{1}{(s+1)^3}$ in pole-zero form:
```fbd
{"kind":"control","zeros":[],"poles":[-1,-1,-1],"gain":1,"K":1,"plot":"nyquist"}
```

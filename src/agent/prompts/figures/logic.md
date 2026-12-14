# Figure guide: `logic`

Use `logic` for digital logic: combinational Boolean algebra (expressions, minterms/don't-cares, truth tables, 2–4 variable K-maps, Quine–McCluskey minimal SOP/POS, NAND-only and NOR-only forms, ANSI gate networks) and sequential logic (synchronous counters with JK/D/T/SR flip-flops, excitation equations, and timing diagrams).

## Fields and units

All signals are binary (`0` / `1`). Combinational supports up to **6 variables**; sequential supports **1–4 flip-flops** and up to **16 clock cycles**.

- `"kind": "logic"` (required)
- **Combinational** (give `"expr"` **or** `"minterms"`, not both):
  - `"expr"`: Boolean expression using `A`–`Z`, `0`/`1`, NOT (`'`, `¬`, `!`, `~`), AND (`·`, `*`, `&`, or adjacency `AB`), OR (`+`, `|`), XOR (`⊕`, `^`), and parentheses.
  - `"vars"`: ordered list of variables, MSB first, e.g. `["A","B","C"]` (required with `"minterms"`, optional with `"expr"`).
  - `"minterms"`: integer indices in `0 .. 2^n - 1`.
  - `"dont_care"`: optional don't-care indices in `0 .. 2^n - 1` (disjoint from `"minterms"`).
  - `"show"`: optional list from `["gates","truth","kmap","minimal","nand","nor"]` (default `["kmap","gates"]` for 2–4 vars, `["gates"]` otherwise).
- **Sequential** (give `"seq"` and/or `"inputs"`):
  - Counter: `"seq": {"ff":"JK"|"D"|"T"|"SR", "n":1..4, "type":"counter", "mode":"up"|"down", "mod":2..2^n, "edge":"rising"|"falling"}`, `"clock"` (`2..16`), optional `"init"` (`0..mod-1`, default `0`).
  - Custom flip-flop timing: `"seq": {"ff":"JK"|"D"|"T"|"SR", "edge":"rising"|"falling"}`, `"inputs": {"J":"0101","K":"0011"}` (or `"D"`, `"T"`, `"S"`/`"R"` of equal length; `S=1, R=1` is refused), optional `"init"` (`0` or `1`).

## Sign conventions

- **MSB first**: the first variable in `"vars"` is the MSB of minterm index `m_k` (for `A,B,C`: `A'B'C = 001 = m_1`, `AB'C' = 100 = m_4`).
- **Counters**: `Q_{n-1}` is MSB and `Q_0` is LSB; states update on each active clock edge (default rising) starting from `state_0 = init`.

## Values for `claimed`

Add `"claimed": {...}` with any numbers your text states:
- Combinational: `m_<k>` (`0` or `1` for row `k`), `n_minterms`, `n_terms`, `n_literals`, `n_gates`, `n_pos_terms`.
- Sequential: `state_<k>` (decimal state after `k` clock edges, from `state_0`), `n_states`.

## Examples

Exam question — minimise $F(A,B,C,D) = \sum m(0,1,2,5,8,9,10)$ with K-map and ANSI gates:
```fbd
{"kind":"logic","minterms":[0,1,2,5,8,9,10],"vars":["A","B","C","D"],"show":["kmap","gates"]}
```

Mod-6 synchronous up counter using 3 JK flip-flops over 8 clock cycles:
```fbd
{"kind":"logic","seq":{"ff":"JK","n":3,"type":"counter","mode":"up","mod":6},"clock":8}
```

# Build: every block-and-pulley case

This replaces Unit 1 of `BUILD-incline-pulley-and-prompt-builder.md`. Unit 2 of that file, the prompt builder, is still open there.

The owner asked for all the common exam cases of blocks and pulleys, not only the slope one. Every decision below is made, so the builder does not need to ask anything. The tests are already written and fail now; the build is done when they pass.

## What the `pulley` kind covers after this build

| Case | What it is | Status |
|---|---|---|
| `atwood` | Two blocks hanging over one pulley | exists |
| `table` | Block on a flat table, rope over the edge to a hanging block | exists |
| `two-cable` | A weight hung from two angled cables (statics) | exists |
| `incline` | Block on a slope, rope over a pulley at the top to a hanging block | **new** |
| `double-incline` | Two blocks on two slopes that meet at a pulley at the top | **new** |
| `two-hanging` | Block on a table with a hanging block at each end | **new** |
| `movable` | Table block pulling a rope that runs down round a movable pulley carrying a hanging block, then up to a fixed point | **new** |
| `pulley` option | A heavy pulley (moment of inertia) for `atwood`, `table` and `incline` | **new** |

Left out on purpose: stacked blocks, a pulley on a cart, and force-pulled blocks with no second mass. The `incline` kind already covers a pushed block on a slope.

## Files

Only these may change:

- `lib/mechanics/pulley.ts`: parse, solve, draw, controls, apply, summary, valueNames.
- `src/agent/prompts/figures/pulley.md`: every case, its fields, its sign convention, one working one-line `fbd` example per case, and the heavy pulley.
- `src/agent/prompts/shared/34-figures.md`: the pulley summary line, which must equal the new `summary`.

Tests (written already; do not edit): `tests/pulley-cases.test.ts`, `tests/fixtures/figures/pulley/*.json` (hand values) and new entries in `tests/mechanics.test.ts` (fit and render). `tests/figure-layout.test.ts` checks every fixture for overlapping labels at both ends and the middle of every slider.

## Shared rules

- The pulleys are light and frictionless unless the `pulley` option is given. Ropes are light and do not stretch.
- Friction (`mu_s`, `mu_k` or a single `mu`, as `table` does it): the system is at rest when `|drive| ≤ μs × (sum of the normal forces of the blocks that touch a surface)`. Then the total friction equals `|drive|`. Otherwise kinetic friction `μk × (sum of normal forces)` acts against the motion. `drive` is the net gravity force along the direction of motion when nothing moves.
- `a_signed > 0` always means `m2` goes down (or, for `double-incline`, slides down its slope). `a = |a_signed|`.
- Cable stress uses the largest rope tension. The breaking line scales every mass, `m3` included.
- The arrow that shows the direction of motion must not use the `force` or `reaction` class (use `axis`, or an arc as `atwood` does). The tests read `force` and `reaction` arrows as forces on bodies.
- Every force arrow on a body starts at that body's centre point. Each body with forces is drawn once.
- Labels: value labels as the existing cases write them (`T = 25.2 N`, using `sig`), masses as `m₁ = 4 kg`, angles as `30°`, accelerations as `a = 1.4 m/s²`. No acceleration label at rest. No friction arrow when the friction is 0.

## Case `incline`

Fields: `m1` (block on the slope), `m2` (hanging), `angle` (degrees, 0 < angle < 90, open at both ends), friction fields, `g`, `cable`, `material`, `pulley`.

- `N = m1 g cos θ`, `drive = m2 g − m1 g sin θ`, total moving mass `M = m1 + m2 (+ I/r²)`.
- `a_signed` from the shared friction rule. `f` acts down the slope when `drive > 0` (at rest too), up the slope when `drive < 0`.
- `T = m2 (g − a_signed)`.
- Values: `T, a, a_signed, f, N`.
- Figure: the slope rises to the right and the pulley sits on its top corner. Copy the slope triangle, the rotated block and the label placement from `drawIncline`, and the pulley and hanging block from the `table` branch. `m1` has `W` straight down, `N` away from the slope, `T` up the slope toward the pulley, and `f` along the slope. The rope runs parallel to the slope, over the pulley, then down to `m2`. `m2` has `T` up and `W` down. Mark θ at the foot.
- Sliders: `m1`, `m2`, `angle` (min 5, max 80, step 1, value as given), then `mu` only when friction was given. `apply` clamps `angle` to 1..89.
- Line: `a = 1.4 m/s2 (m₂ goes down), T = m₂(g − a) = 25.2 N`, adding `, friction = … N` when there is friction. At rest: `at rest: T = m₂g = … N, friction = … N`.

## Case `double-incline`

Fields: `m1` on the left slope at `alpha` degrees, `m2` on the right slope at `beta` degrees (both 0 < angle < 90, open), friction fields (one μ for both blocks), `g`, `cable`, `material`. No `pulley` option.

- `N1 = m1 g cos α`, `N2 = m2 g cos β`, `drive = m2 g sin β − m1 g sin α`, `M = m1 + m2`.
- `a_signed` from the shared rule with the normal force `N1 + N2`. The total friction `f` is split between the blocks in proportion to their normal forces: `f1 = f N1/(N1+N2)`, `f2 = f N2/(N1+N2)`. Each opposes its own block's motion (or tendency to move).
- `T = m1 (a_signed + g sin α) + s f1`, where `s` is the sign of `drive`.
- At rest add a warning: `at rest the friction is shared between the blocks in proportion to their normal forces; the real split is not fixed by statics`.
- Values: `T, a, a_signed, f, f1, f2, N1, N2`.
- Figure: a triangle with the apex at the top and the pulley on the apex. `m1` on the left face, `m2` on the right face, each rotated to its slope, with `W`, `N`, `T` (toward the apex) and its `f`. Mark both angles at the feet.
- Sliders: `m1`, `m2`, `alpha`, `beta` (each 5..80, step 1), then `mu` when friction was given. Clamp both angles to 1..89.

## Case `two-hanging`

Fields: `m1` on the table, `m2` hanging off the right edge, `m3` hanging off the left edge (all kg > 0), friction fields, `g`, `cable`, `material`. No `pulley` option.

- `N = m1 g`, `drive = (m2 − m3) g`, `M = m1 + m2 + m3`.
- `a_signed` from the shared rule. `a_signed > 0` means `m2` goes down and `m1` moves right.
- `T2 = m2 (g − a_signed)` (right rope), `T3 = m3 (g + a_signed)` (left rope).
- Values: `T2, T3, a, a_signed, f, N`. No `T`.
- Figure: the table top with a pulley at each corner. `m1` has `N` up, `W` down, `T₂` right, `T₃` left and `f` against the motion. Each hanging block has its rope tension up and `W` down. Label the ropes `T₂ = … N` and `T₃ = … N`.
- Sliders: `m1`, `m2`, `m3`, then `mu` when friction was given.

## Case `movable`

Fields: `m1` on the table, `m2` hanging from a movable pulley, friction fields, `g`, `cable`, `material`. No `pulley` option.

The rope runs from `m1` over a fixed pulley at the table's right edge, down and round the movable pulley, and up to a fixed point. So `a1 = 2 a2`. `m2` can only go down or stay at rest.

- `N = m1 g`. At rest when `m2 g / 2 ≤ μs N`: `a1 = a2 = 0`, `T = m2 g / 2`, `f = T`.
- Otherwise `f = μk N` (0 when smooth), `a2 = (m2 g − 2f) / (m2 + 4 m1)`, `a1 = 2 a2`, `T = m1 a1 + f`.
- Values: `T, a1, a2, f, N`.
- Figure: `m1` with `N`, `W`, `T` toward the edge and `f` away from it. The rope over the edge pulley, down round the movable pulley, up to a fixed bracket. `m2` hangs below the movable pulley with an arrow `2T = … N` up and `W` down. Show `a₁ = … m/s²` and `a₂ = … m/s²` when moving.
- Sliders: `m1`, `m2`, then `mu` when friction was given.

## Option `pulley` (heavy pulley)

`"pulley": {"I": 0.02, "r": 0.1}` (kg·m², m) or `"pulley": {"mass": 4, "r": 0.1}` (a solid disc, `I = mass r² / 2`). Allowed on `atwood`, `table` and `incline`. On any other case, refuse with a message that names `pulley` and the three allowed cases. Without `r`, refuse with a message that names `r`. With neither `I` nor `mass`, refuse with a message that names `pulley`.

- Add `I / r²` to the moving mass `M`. Static checks do not change.
- The two rope tensions differ. Report `T1` (the rope to `m1`) and `T2` (the rope to `m2`) and no `T`:
  - `atwood`: `T1 = m1 (g + a_signed)`, `T2 = m2 (g − a_signed)`.
  - `table`: `T1 = m1 a + f`, `T2 = m2 (g − a)`.
  - `incline`: `T1 = m1 (a_signed + g sin θ) + s f`, `T2 = m2 (g − a_signed)`.
- Figure: label the two ropes `T₁ = … N` and `T₂ = … N`. Write the pulley's `I` next to it, small.

## Summary and value names

- `summary`: `pulley: Atwood, table, incline, double-incline, two-hanging, movable, heavy pulley, cables`.
- `valueNames` gains `T3, N1, N2, f1, f2, a1, a2` (keep the old ones).
- `topics` gains `inclined plane`, `movable pulley`, `moment of inertia`.

## Done when

1. `npm test` exits 0 (run it as `node node_modules/tsx/dist/cli.mjs --test tests/*.test.ts tests/*.test.tsx` with `NODE_ENV=test`; the `&` in the folder path breaks the npm shim).
2. The figures for the four new cases and the heavy pulley, in light and dark, are rendered to PNG beside this file for the owner to look at.
3. Crux web takes the change with `node study/tools/sync-tutor.js` (with `LEARNHARNESS_DIR` set to this folder) and its tests pass.

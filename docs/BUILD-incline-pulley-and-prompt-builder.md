# Build: incline-and-pulley figure, and the prompt builder

Two units. They are independent: build them in either order, in separate commits.

- **Unit 1, `pulley` case `"incline"`:** a block on a slope tied by a rope over a pulley at the top of the slope to a hanging block. The decisions are made below, so this is ready to build.
- **Unit 2, the prompt builder:** a panel that helps a student write a good first message. Part of its design is still open. Per `AGENTS.md`, ask the owner the questions in "Open questions" before writing any code for it.

Both are needed for the Crux ad (the past-papers ad in `crux-video-pastpapers/STORYBOARDS.md`). The ad shows only what the app really does, so it waits for these.

---

## Unit 1: `pulley` case `"incline"`

### Why the app can't draw it today

`lib/mechanics` is not a general physics engine. Each figure kind has hand-written equations and a hand-drawn figure for a fixed set of cases. `pulley` has three cases (`atwood`, `table`, `two-cable`) and `incline` is a single block on a slope. Nobody has written the case that joins them.

### Decisions (made, do not change without asking)

| Question | Decision |
|---|---|
| New kind or new case? | A new case of `pulley`: `"case": "incline"`. It is connected masses over a pulley, like `table`. |
| Geometry | The slope rises to the right. The pulley sits at the top corner of the slope. `m1` is on the slope, `m2` hangs straight down past the vertical side. |
| Field names | `m1` (block on the slope, kg > 0), `m2` (hanging block, kg > 0), `angle` (slope angle in degrees, 0 < angle < 90, same name as the `incline` kind), optional `mu_s`, `mu_k` or a single `mu` (same rules as `table`), optional `g`, `cable`, `material` (as for every pulley case). |
| Which way it moves | Either way. `a_signed > 0` means `m2` goes down and `m1` goes up the slope. `a_signed < 0` means `m1` slides down the slope and `m2` rises. |
| Friction | Same pattern as `table`, but it can act either way along the slope. It opposes the motion, or the tendency to move when the system is at rest. |
| Pulley | Ideal: massless, frictionless. The rope is light and inextensible. |

### The physics

With `N = m1 g cos θ` and `drive = m2 g − m1 g sin θ`:

- **Smooth** (no `mu`): `a_signed = drive / (m1 + m2)`.
- **With friction:**
  - If `|drive| ≤ μs N`, the system stays at rest: `a_signed = 0`, `f = |drive|`.
  - Otherwise it slides: `f = μk N`, `a_signed = (drive − sign(drive) · f) / (m1 + m2)`.
- **Always:** `a = |a_signed|`, `T = m2 (g − a_signed)`.

### Values

These go in `sol.values` and in the `claimed` list in the prompt guide: `T`, `a`, `a_signed`, `f`, `N`. All of them are already in `valueNames`, so nothing new is needed there. With `cable` + `material`, the existing stress and FoS code applies unchanged (`Tmax = T`).

Solution line, in the style of `table`:
- Moving: `a = 1.40 m/s2 (m₂ goes down), T = m₂(g − a) = 25.2 N`, then `, friction = … N` when there is friction.
- At rest: `at rest: T = m₂g = … N, friction = … N`.

### The figure

Use the existing `Scene` calls (`poly`, `line`, `circle`, `arrow`, `text`, `arc`, `dot`, `tipLabel`). Follow `drawIncline` for the slope and the rotated block, and the `table` branch of `drawPulley` for the pulley and the hanging block.

- **The slope:** a right triangle. Mark the angle θ with an arc at the foot. Draw the pulley as a circle at the top corner.
- **`m1` on the slope:** the block is drawn rotated to sit flat on the slope (as `drawIncline` does). Its arrows start at the block's centre:
  - `W = m₁g` straight down
  - `N` perpendicular to the slope, away from it
  - `T` along the slope, toward the pulley
  - `f` along the slope, against the motion. Draw it only when `f > 0`.
- **The rope:** from the block, parallel to the slope, over the pulley, then straight down to `m2`.
- **`m2` hanging:** `T` up and `W = m₂g` down.
- **Labels:** each arrow is labelled with its value, as in the existing cases. Label the masses (`m₁ = 4 kg`), mark the angle (`30°`), and give `a = … m/s²` with a small arrow showing the direction of motion (none at rest).
- **No clashes:** labels must not overlap lines or each other. Reuse `drawIncline`'s label placement (the candidate positions that clear every segment).

### Sliders

`m₁`, `m₂`, `θ` (5–80°, step 1) and `μ` (only when friction was given, like `table`). Add `"angle"` to `applyPulley`, clamped to 1–89.

### Other files to touch

- `lib/mechanics/pulley.ts`: parse, solve, draw, controls, apply. Change `summary` to `"pulley: Atwood machine, table or incline block-and-pulley, and two-cable tension"`.
- `src/agent/prompts/figures/pulley.md`: add the case, its fields, its sign convention and an example.
- `src/agent/prompts/shared/34-figures.md`: make the pulley summary line match the new `summary`.
- `tests/mechanics.test.ts`: add the specs to the fixture list (around line 119) and the hand-value tests below.
- `tests/fixtures/figures/pulley/incline.json`: one fixture, the smooth example below.

### Tests (all must pass; hand values with g = 9.81)

| Spec | a_signed | T (N) | N (N) | f (N) |
|---|---|---|---|---|
| `m1 4, m2 3, angle 30` (smooth, m2 goes down) | 1.401429 | 25.225714 | 33.982837 | 0 |
| `m1 6, m2 1, angle 30` (smooth, m1 slides down) | −2.802857 | 12.612857 | 50.974255 | 0 |
| `m1 4, m2 2.2, angle 30, mu_s 0.3, mu_k 0.2` (stays at rest) | 0 | 21.582 | 33.982837 | 1.962 |
| `m1 4, m2 3, angle 30, mu_s 0.15, mu_k 0.1` (m2 goes down, friction) | 0.915959 | 26.682122 | 33.982837 | 3.398284 |
| `m1 6, m2 1, angle 30, mu_s 0.2, mu_k 0.15` (m1 slides down, friction) | −1.710552 | 11.520552 | 50.974255 | 7.646138 |

Also test:
- At `angle → 0` with no friction, the result matches the `table` case for the same masses.
- The figure draws for all five specs. On the friction cases `f` points against the motion: down the slope when `a_signed > 0`, up the slope when `a_signed < 0`.
- The existing label-overlap checks pass for all five figures.
- The slider for `θ` changes `angle` and the figure redraws.

### Done when

1. `npm test` exits 0, with the new tests in it.
2. In the running app, a chat answer containing this spec shows the figure with the values above:
   ```fbd
   {"kind":"pulley","case":"incline","m1":4,"m2":3,"angle":30}
   ```
3. A screenshot of that figure, in light and dark themes, is saved next to this file for the owner to approve.

---

## Unit 2: the prompt builder

### What it is for

Many students don't know how to ask an AI for help, so they get a generic answer. The prompt builder helps them put together a good first message from a few choices. It also fits the ad's story: Crux is easy because you don't have to know how to prompt.

### Proposed v1 (for the owner to confirm, not to build as is)

A small panel opened from a button next to the composer's attach button. The student picks:

1. **What I need:** explain this, check my answer, quiz me, or give me a formula sheet.
2. **Where it's from:** a unit, and optionally a paper and a question number from that unit's files (the same files the Crux reader opens).
3. **How deep:** fast or deep, which matches the confidence slider's idea.
4. **Anything else:** a free-text box.

The panel shows the prompt it will send, written out in plain words, so the student can edit it before it goes into the composer. Nothing is sent until the student presses send as normal.

### Open questions (ask the owner before building, one at a time)

1. Is this the "prompt pack" the owner mentioned earlier, or a different thing? If there is a prompt pack, what is in it, and should the builder use it?
2. Where does it open: a composer button, the empty-chat home screen, or both?
3. Are the four "What I need" choices the right ones? What other choices, if any?
4. Is "how deep" a separate choice here, or should it just read the confidence slider?
5. Should the built prompt be shown to the student before sending (proposed), or sent straight away?
6. Should students be able to save their own built prompts for reuse?
7. Is it in Crux web too, or the desktop app only?

### Done when (once the design is approved)

- The approved design is built.
- Tests cover building the prompt text from each combination of choices.
- `npm test` exits 0.
- A screenshot of the panel in light and dark themes is saved next to this file for the owner to approve.

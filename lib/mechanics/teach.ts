/**
 * What each figure slider teaches: the marks worth stopping at, one thing to try, what to notice, and the solved
 * numbers to watch. The kinds say which sliders exist; this file says what they are for. Every line here is checked
 * against the solver or holds for any spec of that kind (tests/figure-sliders.test.tsx).
 */
import { resonance } from "./circuit.ts";
import { kindDef } from "./registry.ts";
import type { Spec } from "./registry.ts";
import { sig } from "./scene.ts";
import type { Control, Solution, Watch } from "./types.ts";

type Of<K extends Spec["kind"]> = Extract<Spec, { kind: K }>;
type Lesson = Pick<Control, "try" | "notice" | "goal" | "marks">;

const DEG = Math.PI / 180;
const n = (v: number) => sig(v).replace("-", "−");

function at(spec: Spec, key: string, v: number): Solution | null {
	const def = kindDef(spec.kind)!;
	try {
		return def.solve(def.apply(spec, key, v));
	} catch {
		return null;
	}
}

/** One of `wanted` the slider can reach and does not start at. */
const pick = (c: Control, ...wanted: number[]) => wanted.map((v) => Number(v.toPrecision(10))).find((v) => v >= c.min && v <= c.max && Math.abs(v - c.value) > c.step / 2);
/** Any reachable value well away from the start: double it, else half the way to the far end. */
const away = (c: Control) => pick(c, c.value * 2) ?? (c.max - c.value >= c.value - c.min ? (c.value + c.max) / 2 : (c.value + c.min) / 2);
const verb = (c: Control, goal: number) => (goal > c.value ? "Raise" : "Lower");
const lower = (s: string) => (/^[A-Z][a-z]/.test(s) ? s[0]!.toLowerCase() + s.slice(1) : s);
const withUnit = (c: Control, v: number) => `${n(v)}${c.unit === "°" ? "°" : c.unit ? ` ${c.unit}` : ""}`;

/** "Raise the slope angle to 40°." and the goal it names. */
function go(c: Control, goal: number | undefined, notice: string, what = `the ${lower(c.label)}`): Lesson {
	const g = goal ?? away(c);
	return { goal: g, try: `${verb(c, g)} ${what} to ${withUnit(c, g)}.`, notice };
}

/** Resting (0) or moving one way or the other, as the slider sweeps; every place that changes, found by halving. */
function edges(spec: Spec, c: Control) {
	const state = (v: number) => {
		const s = at(spec, c.key, v)?.values;
		const a = s?.a_up ?? s?.a_signed ?? s?.a1 ?? s?.a;
		return a === undefined ? null : Math.abs(a) < 1e-9 ? 0 : Math.sign(a);
	};
	const N = 80;
	const out: { at: number; from: number; to: number }[] = [];
	let v0 = c.min;
	let s0 = state(v0);
	for (let i = 1; i <= N; i++) {
		const v1 = c.min + ((c.max - c.min) * i) / N;
		const s1 = state(v1);
		if (s0 !== null && s1 !== null && s0 !== s1) {
			let lo = v0;
			let hi = v1;
			for (let k = 0; k < 45; k++) {
				const mid = (lo + hi) / 2;
				if (state(mid) === s0) lo = mid;
				else hi = mid;
			}
			// keep the side that rests, so the mark itself holds still
			out.push({ at: s1 === 0 ? hi : lo, from: s0, to: s1 });
		}
		v0 = v1;
		s0 = s1;
	}
	// a balance hit exactly on a sample looks like two changes at one place
	const tidy: typeof out = [];
	for (const e of out) {
		const last = tidy.at(-1);
		if (last && last.to === 0 && e.from === 0 && Math.abs(e.at - last.at) < (c.max - c.min) * 1e-6) last.to = e.to;
		else tidy.push(e);
	}
	return { list: tidy, state };
}

function motion(spec: Spec, c: Control, notice: { rest: string; balance: string; none: string }): Lesson {
	const { list, state } = edges(spec, c);
	// without friction nothing holds over a range: the two sides only balance at one value
	const m = spec as { mu_s?: number; mu_k?: number };
	const rests = (e: { from: number; to: number }) => (m.mu_s ?? m.mu_k ?? 0) + (c.key === "mu" ? 1 : 0) > 0 && (e.from === 0 || e.to === 0);
	const marks = list.map((e) => ({ at: e.at, label: rests(e) ? "Just holds" : "Balance" }));
	const near = [...list].filter((e) => Math.abs(e.at - c.value) > c.step / 2).sort((p, q) => Math.abs(p.at - c.value) - Math.abs(q.at - c.value))[0];
	if (!near) return { ...go(c, undefined, notice.none), marks };
	const up = near.at > c.value;
	const target = up ? near.to : near.from;
	const goal = target === 0 ? near.at : Math.min(c.max, Math.max(c.min, near.at + (up ? c.step : -c.step)));
	const what = target === 0 ? (rests(near) ? "until everything holds still" : "until the two sides balance") : state(c.value) === 0 ? "until it starts to move" : "until the motion reverses";
	return { marks, goal, try: `${verb(c, goal)} the ${lower(c.label)} ${what}.`, notice: rests(near) ? notice.rest : notice.balance };
}

/** Does this result stay put across the slider? */
function flat(spec: Spec, c: Control, key: string): boolean {
	const v = [c.min + 0.2 * (c.max - c.min), c.value, c.min + 0.8 * (c.max - c.min)].map((x) => at(spec, c.key, x)?.values[key]);
	return v.every((x) => x !== undefined && Math.abs(x - v[1]!) < 1e-6 * Math.max(1e-9, Math.abs(v[1]!)));
}

function strength(spec: Spec, c: Control, sol: Solution): Lesson {
	const st = sol.stress;
	if (!st) return go(c, undefined, "Every result grows by the same factor as the loads.");
	const word = st.strengthKind === "yield" ? "yields" : "breaks";
	const goal = pick(c, st.breakingScale);
	return {
		marks: goal ? [{ at: goal, label: st.strengthKind === "yield" ? "Yields" : "Breaks" }] : [],
		...(goal ? { goal, try: `${verb(c, goal)} the loads to the point where it just ${word}.` } : { try: "Raise the loads and watch the factor of safety.", goal: away(c) }),
		notice: "Stress grows in step with the loads, so the factor of safety tells you how many times bigger the loads can get.",
	};
}

type Teacher<K extends Spec["kind"]> = (s: Of<K>, c: Control, sol: Solution) => Lesson;

const incline: Teacher<"incline"> = (s, c) => {
	const plain = !s.applied;
	const slip = (s.mu_s ?? s.mu_k ?? 0) > 0 ? Math.atan(s.mu_s ?? s.mu_k!) / DEG : 0;
	if (c.key === "angle")
		return motion(s, c, {
			rest: plain ? `It holds up to ${slip.toFixed(1)}°, where tan θ equals μ. The mass is not in that rule, so a heavier block slips at the same angle.` : "The slope and the extra force share the work. Friction only fills the gap between them, up to μN.",
			balance: "The extra force and the block's own pull down the slope cancel here, so nothing accelerates.",
			none: "The weight never changes, but more of it pulls along the slope as the angle grows.",
		});
	if (c.key === "mu")
		return motion(s, c, {
			rest: plain ? "The block holds once μ reaches tan θ. Friction only matches the pull of the slope; it never pushes harder than it has to." : "Friction only matches what is needed to hold the block, and it can never be more than μN.",
			balance: "Friction can never be more than μN.",
			none: "Friction can never be more than μN. If the slope pulls harder than that, the block slides whatever you do.",
		});
	return motion(s, c, {
		rest: "There is a whole range of forces that hold the block. Friction changes size, and even direction, to make up the difference.",
		balance: "This one force holds the block. A little more or a little less and it accelerates.",
		none: "Along the slope, the applied force works against the block's own pull. The bigger one wins.",
	});
};

const pulley: Teacher<"pulley"> = (s, c) => {
	if (s.case === "two-cable") {
		const other = c.key === "alpha" ? s.beta : s.alpha;
		const goal = pick(c, 10, 30);
		return {
			...go(c, goal, "Only the vertical part of each pull carries the weight. When the cables are shallow that part is small, so the tensions can grow far past the weight."),
			marks: other >= c.min && other <= c.max ? [{ at: other, label: "Equal angles" }] : [],
		};
	}
	if (c.key === "mu")
		return motion(s, c, {
			rest: "Friction matches the pull until it reaches μN. After that it can give no more, and the masses move.",
			balance: "Friction can never be more than μN.",
			none: "Friction can never be more than μN, so past a certain pull it cannot stop the motion.",
		});
	if (c.key.startsWith("m"))
		return motion(s, c, {
			rest: "At this edge friction is giving all it can. Any extra pull past it turns into acceleration.",
			balance: "The pulls on the two sides are equal here, so nothing accelerates. Away from it, the difference in pull drives all the mass.",
			none: "The difference in pull drives the system, and the total mass resists it. That is why a does not reach g.",
		});
	return motion(s, c, {
		rest: "A steeper slope puts more of the weight along the cable and less onto the surface, so there is also less friction to hold it.",
		balance: "Here the slope's pull along the cable matches the other side. Steeper than this and the slope side wins.",
		none: "A steeper slope puts more of that weight along the cable.",
	});
};

const beam: Teacher<"beam"> = (s, c, sol) => {
	const L = s.length;
	const loads = s.loads.filter((l) => l.type === "point").map((l) => (l as { x: number }).x);
	if (c.key === "scale") return strength(s, c, sol);
	if (c.key === "cut") {
		const next = loads.filter((x) => x > c.min && x < c.max);
		const load = next.find((x) => x > c.value) ?? next.at(-1);
		const marks = [...new Set(next)].map((x) => ({ at: x, label: next.length === 1 ? "At the load" : "" }));
		if (load !== undefined && s.diagrams) {
			const right = load >= c.value;
			const goal = Math.min(c.max, Math.max(c.min, load + (right ? 1 : -1) * c.step * 2));
			return { marks, goal, try: `Slide the cut to the ${right ? "right" : "left"}, past the load.`, notice: "The shear jumps by the size of the load as the cut crosses it. The moment does not jump; its line just turns a corner." };
		}
		return { marks, ...go(c, pick(c, L * 0.75, L * 0.25), s.diagrams ? "V is the sum of the forces on one side of the cut, and M is the sum of their moments. Where V passes through zero, M is at a peak." : "Everything on one side of the cut must balance. That is the only rule you need to find V and M here.", "the cut") , try: `Move the cut to ${withUnit(c, pick(c, L * 0.75, L * 0.25)!)}.` };
	}
	if (s.support === "cantilever") {
		const free = s.fixed === "left" ? L : 0;
		const goal = pick(c, free, L / 2)!;
		return { marks: [{ at: free, label: "Free end" }], goal, try: `Move ${c.label.replace("Position of ", "")} to ${goal === free ? "the free end" : "the middle"}.`, notice: "The wall has to resist load × distance, so the same load does the most damage at the free end." };
	}
	const mid = (s.a + s.b) / 2;
	const goal = pick(c, mid, s.a + (s.b - s.a) / 10)!;
	const simple = s.loads.length === 1 && s.a === 0 && s.b === L;
	return {
		marks: [{ at: s.a, label: `Support ${s.names[0] ?? ""}`.trim() }, { at: mid, label: "Midspan" }, { at: s.b, label: `Support ${s.names[1] ?? ""}`.trim() }],
		goal,
		try: `Move ${c.label.replace("Position of ", "")} ${goal === mid ? "to midspan" : "towards a support"}.`,
		notice: simple && s.diagrams ? "The closer support takes more of the load. The moment peaks under the load, and midspan is the worst place for it." : "Between the supports, the closer one takes more of the load.",
	};
};

const shaft: Teacher<"shaft"> = (s, c, sol) => {
	if (c.key === "scale") return strength(s, c, sol);
	const d = s.dDrawn ?? s.d;
	const marks = [{ at: d / 2, label: "Half" }, { at: d * 2, label: "Double" }];
	return {
		marks,
		goal: pick(c, d * 2, d) ?? c.max,
		try: `Double the diameter, from ${n(d)} mm to ${n(2 * d)} mm.`,
		notice: s.di > 0 ? "The stress and the twist fall much faster than the size grows, because J goes with the fourth power of the diameter." : "The stress falls to one eighth and the twist to one sixteenth. Stress goes with 1/d³ and twist with 1/d⁴.",
	};
};

const joint: Teacher<"joint"> = (s, c) => {
	const other = s.members.find((m, i) => i > 0 && m.force === undefined);
	const near = (c.blocked ?? []).filter((b) => Math.abs(b) < 180).sort((a, b) => Math.abs(a - c.value) - Math.abs(b - c.value))[0];
	if (other && near !== undefined && Math.abs(near - c.value) > 15) {
		const goal = near + (near > c.value ? -10 : 10);
		return { goal, try: `Turn ${s.members[0]!.label} until it almost lines up with ${other.label}.`, notice: "As two members come close to one line they can hardly hold a load from the side, so the forces grow very large. Exactly in line, the joint cannot be solved." };
	}
	return go(c, pick(c, c.value + 30, c.value - 30), "Each member can only push or pull along its own line. Turn one and the others have to change to keep the joint balanced.", `the angle of ${s.members[0]!.label}`);
};

const truss: Teacher<"truss"> = (s, c) => ({
	...go(c, pick(c, c.value * 2), s.loads.every((l) => Math.abs(l.Fx) < 1e-9) ? "The deeper truss carries the same load with smaller forces along the top and bottom, because force × depth has to match the same moment." : "The height changes every angle in the truss, so each member takes a different share of the load."),
	try: "Make the truss twice as deep.",
	marks: [{ at: c.value * 2, label: "Twice as deep" }],
});

const frame: Teacher<"frame"> = (s, c, sol) => {
	if (c.key === "pos") {
		const mid = c.max / 2;
		const goal = pick(c, mid, c.max / 10)!;
		const moment = s.loads.some((l) => l.kind === "moment") && !s.loads.some((l) => l.kind === "point");
		return {
			marks: [{ at: 0, label: "Start" }, { at: mid, label: "Middle" }, { at: c.max, label: "End" }],
			goal,
			try: `Move the load ${goal === mid ? "to the middle of the member" : "close to a joint"}.`,
			notice: moment ? "The moment diagram jumps where the moment acts, and the jump moves with it." : "The moment diagram has its corner under the load and moves with it.",
		};
	}
	const only = s.members.length < 2;
	return {
		marks: [{ at: 0.5, label: "Half" }, { at: 1, label: "Same" }, { at: 2, label: "Double" }],
		goal: 2,
		try: "Make this member twice as stiff.",
		notice: (sol.values.DI ?? 0) <= 0 ? "The moments do not move at all. This frame is determinate, so balance alone sets them, and only the deflection changes." : only ? "The moments stay and the deflection halves, because there is no other member to share with." : "The stiffer member takes a bigger share of the moment at its joints. That only happens because the frame is indeterminate.",
	};
};

const influence: Teacher<"influence"> = (_s, c, sol) => {
	const v = sol.values;
	const worst = (["train", "udl"] as const).map((p) => ({ hi: v[`${p}_max`], hiAt: v[`${p}_max_at`], lo: v[`${p}_min`], loAt: v[`${p}_min_at`] })).find((w) => w.hiAt !== undefined) ?? { hi: v.max_value, hiAt: v.max_at, lo: v.min_value, loAt: v.min_at };
	const where = Math.abs(worst.hi ?? 0) >= Math.abs(worst.lo ?? 0) ? worst.hiAt : worst.loAt;
	const marks = where !== undefined && where >= c.min && where <= c.max ? [{ at: where, label: "Worst place" }] : [];
	const goal = pick(c, where ?? c.max, c.max / 4, (c.max * 3) / 4)!;
	return { marks, goal, try: goal === where ? "Move the load to the worst place." : "Move the load away from the worst place.", notice: "Read the height of the line under each load and multiply by the load. The worst place puts the load where the line is furthest from zero." };
};

const mechanism: Teacher<"mechanism"> = (s, c) => {
	if (c.key === "theta") {
		if (s.type === "slider_crank" && Math.abs(s.offset) < 1e-12) {
			const goal = c.value < 180 ? 180 : pick(c, 360, 180)!;
			return { marks: [{ at: 0, label: "Dead centre" }, { at: 180, label: "Dead centre" }, { at: 360, label: "" }], goal, try: `Turn the crank to ${n(goal)}°, a dead centre.`, notice: "The piston stops for an instant here, so vB is zero, while the crank pin keeps going at the same speed." };
		}
		return go(c, pick(c, c.value + 90, c.value - 90), "The crank pin keeps the same speed all the way round. The rest of the linkage speeds up and slows down as the shape changes.");
	}
	if (c.key === "l") return { ...go(c, pick(c, c.value * 2), "A longer rod stays closer to the line of the stroke, so the piston moves more like a pure sine wave."), try: "Make the rod twice as long." };
	return { goal: pick(c, c.value * 2) ?? away(c), try: "Double the crank speed.", notice: "Twice the speed gives twice every velocity, but four times every acceleration, and so four times the inertia forces." };
};

const mohr: Teacher<"mohr"> = (s, c, sol) => {
	if (c.key === "theta") {
		const tp = sol.values.thetap ?? 0;
		const inRange = (a: number) => ((a % 180) + 180) % 180;
		const p = [inRange(tp), inRange(tp + 90)].sort((a, b) => a - b);
		const m = [inRange(tp + 45), inRange(tp + 135)].sort((a, b) => a - b);
		const goal = pick(c, ...p)!;
		return {
			marks: [...p.map((a, i) => ({ at: a, label: i ? "" : "Principal" })), ...m.map((a, i) => ({ at: a, label: i ? "" : "Most shear" }))],
			goal,
			try: `Turn the plane to ${n(goal)}°, a principal plane.`,
			notice: "The shear on this plane is zero. Turning the plane by θ moves its point 2θ round the circle, so the most shear is always 45° away.",
		};
	}
	if (c.key === "s3") {
		if (s.inputMode === "s3_fail") return go(c, pick(c, c.value * 1.5) ?? away(c), "The more the soil is squeezed from the side, the more it can carry from the top before it fails.");
		return go(c, pick(c, c.value + 0.5 * ((s.s1 ?? c.max) - c.value)) ?? away(c), "The circle shrinks as the two stresses come together, so the largest shear falls. Shear comes from the difference, not from the size.");
	}
	const marks = c.min <= 0 && c.max >= 0 ? [{ at: 0, label: "No shear" }] : [];
	const goal = marks.length ? pick(c, 0) : undefined;
	return { marks, ...(goal === 0 ? { goal, try: "Take the shear away." } : go(c, undefined, "")), notice: "With no shear, the x and y faces are the principal planes. Any shear, either way, makes the circle bigger and turns those planes." };
};

const cycle: Teacher<"cycle"> = (s, c, sol) => {
	const eta = sol.values.eta !== undefined;
	const still = eta && flat(s, c, "eta");
	const plain = "Watch which numbers move and which stay still.";
	if (!eta) return go(c, undefined, plain);
	if (c.key === "TH" || c.key === "TL") return go(c, pick(c, c.key === "TH" ? c.value + 100 : c.value - 50), "The two temperatures set the limit, 1 − TL/TH. A degree taken off the cold side helps more than a degree added to the hot side.");
	if (c.key === "regenerator") return go(c, pick(c, 1, 0), "The hot exhaust warms the air before the burner, so the same work needs less heat.");
	if (c.key === "q_in" || c.key === "T3") return go(c, pick(c, c.value * 1.25, c.value * 1.1), still ? "The work grows but the efficiency does not move. More heat makes a stronger engine, not a better one." : "A hotter cycle gives more work, and here more of the heat turns into work too.");
	if (c.key === "rp" && s.type === "brayton") {
		let best = c.min;
		let w = -Infinity;
		for (let i = 0; i <= 240; i++) {
			const v = c.min + ((c.max - c.min) * i) / 240;
			const x = at(s, "rp", v)?.values.w_net ?? -Infinity;
			if (x > w) [w, best] = [x, v];
		}
		if (best > c.min + c.step / 2 && best < c.max - c.step / 2) {
			const goal = pick(c, best) ?? away(c);
			return { marks: [{ at: best, label: "Most work" }], goal, try: goal === Number(best.toPrecision(10)) ? "Find the pressure ratio that gives the most work." : "Move away from the pressure ratio that gives the most work.", notice: "The work has a peak and then falls. The efficiency does not peak at the same place, so a designer has to choose." };
		}
	}
	if (still) return go(c, undefined, "The work grows but the efficiency does not move at all. It depends only on the two temperatures.");
	if (c.key === "rc") return go(c, undefined, "A longer burn gives more work, but the efficiency falls, because the last part of the heat goes in late.");
	if (c.key === "rp_cv") return go(c, undefined, "More of the heat now goes in at constant volume, as it does in an Otto engine, and the efficiency creeps up.");
	return go(c, pick(c, c.value + 4, c.value + 2), "The efficiency rises, but each step adds less than the one before.");
};

const control: Teacher<"control"> = (s, c, sol) => {
	const v = sol.values;
	if (c.key === "K") {
		const limit = [v.K_max, v.K_min].find((k) => k !== undefined && k > c.min && k < c.max);
		const marks: { at: number; label: string }[] = [];
		if (s.plot === "rootlocus" && v.K_breakaway! > c.min && v.K_breakaway! < c.max) marks.push({ at: v.K_breakaway!, label: "Poles meet" });
		if (limit) {
			marks.push({ at: limit, label: "Stability limit" });
			const bad = (v.n_rhp ?? 0) > 0;
			const above = c.value <= limit;
			const goal = Math.min(c.max, Math.max(c.min, limit * (above ? 1.1 : 0.9)));
			return { marks, goal, try: `${above ? "Raise" : "Lower"} K until the closed loop turns ${bad ? "stable" : "unstable"}.`, notice: `The change happens at K = ${n(limit)}, where poles sit exactly on the imaginary axis. However good the response looked before, past that line it ${bad ? "settles" : "grows without end"}.` };
		}
		return { marks, ...go(c, pick(c, c.value * 5, c.value / 5), "The gain moves the closed-loop poles along fixed paths. It picks the point on the path; it cannot change the path.", "K") };
	}
	if (c.key === "zeta") {
		const marks = [{ at: 0.7, label: "0.7" }, { at: 1, label: "Critical" }].filter((m) => m.at <= c.max && m.at >= c.min);
		const goal = c.value < 1 ? pick(c, 1)! : pick(c, 0.7, 0.4)!;
		const step = s.plot === "step" && Math.abs(s.K - 1) < 1e-9;
		return { marks, goal, try: step && goal === 1 ? "Raise the damping until the overshoot is gone." : `${verb(c, goal)} the damping to ${n(goal)}.`, notice: step ? "At ζ = 1 there is no overshoot but the rise is slower. Around 0.7 you accept about 5% overshoot for a quicker rise." : "Damping pulls the poles away from the imaginary axis. More of it means less ringing and a slower rise." };
	}
	const wgc = v.wgc;
	const safe = wgc && v.PM !== undefined ? s.delay + (v.PM * DEG) / wgc : undefined;
	const inside = safe !== undefined && safe > c.min && safe < c.max;
	const goal = inside ? Math.min(c.max, Math.max(c.min, safe + (safe >= c.value ? c.step : -c.step))) : away(c);
	return { marks: inside ? [{ at: safe, label: "Largest safe delay" }] : [], goal, try: inside ? `${verb(c, goal)} the delay just past its safe limit.` : `${verb(c, goal)} the delay to ${withUnit(c, goal)}.`, notice: "The delay changes no size on the plot, only the phase. That alone is enough to turn a stable loop unstable." };
};

const bode: Teacher<"bode"> = (_s, c) => {
	if (c.key === "gain_db") return { goal: c.value + 20 <= c.max ? c.value + 20 : c.max, marks: [{ at: Math.min(c.max, c.value + 20), label: "10 times" }], try: "Add 20 dB of gain.", notice: "The whole magnitude curve moves up by the same amount. The phase curve does not move at all." };
	const pole = c.key === "pole_at";
	return { ...go(c, c.max, `The corner and its phase change move together. From its corner on, each ${pole ? "pole tips the slope down" : "zero tips the slope up"} by 20 dB per decade.`), try: `Move the ${pole ? "pole" : "zero"} ten times higher.` };
};

const circuit: Teacher<"circuit"> = (s, c) => {
	if (c.key === "R") return go(c, pick(c, c.value * 2), "The total current falls as this resistor grows, and every other part has to share what is left.", `resistor ${c.label.replace("Resistor ", "")}`);
	const f0 = resonance(s);
	const net = s.network;
	const inLine = net.t === "series" && net.items.every((i) => i.t === "el");
	if (f0 && f0 > c.min && f0 < c.max) {
		const goal = pick(c, f0) ?? c.value * 2;
		return { marks: [{ at: f0, label: inLine ? "Resonance" : "X_L = X_C" }], goal, try: goal === c.value * 2 ? "Move away from the marked frequency." : `${verb(c, goal)} the frequency until the two reactances are equal.`, notice: inLine ? "The inductor and capacitor cancel at resonance, so only the resistance is left and the current is at its largest." : "The two reactances are the same size here. Below it the capacitor blocks more, above it the inductor does." };
	}
	const has = (t: "L" | "C") => JSON.stringify(net).includes(`"type":"${t}"`);
	return go(c, c.value * 5, has("L") && !has("C") ? "The inductor blocks more as the frequency rises, because X_L = 2πfL." : has("C") && !has("L") ? "The capacitor blocks less as the frequency rises, because X_C = 1/(2πfC)." : has("L") ? "Inductors block more and capacitors block less as the frequency rises." : "Nothing moves. Resistors do not care about frequency.");
};

const netlist: Teacher<"netlist"> = (_s, c) => {
	if (c.key === "src") return go(c, undefined, "Each voltage and current is made of one part from each source, and only this source's part moves. That is superposition.", `source ${c.label.replace("Source ", "")}`);
	if (c.key === "R") return go(c, pick(c, c.value * 2), "Change one part and the others adjust to it. The powers still add up to zero.", `resistor ${c.label.replace("Resistor ", "")}`);
	return go(c, c.value * 5, "Inductors block more and capacitors block less as the frequency rises.");
};

const threephase: Teacher<"threephase"> = (s, c) => {
	const one = s.load.balanced ? "" : " in phase a";
	if (c.key === "R") return go(c, undefined, `The current${one} falls as R grows, and it swings closer to its voltage, so the power factor rises.`);
	const zero = c.min <= 0 && c.max >= 0;
	const goal = zero ? pick(c, 0) : undefined;
	return { ...go(c, goal, zero ? `With X = 0 the current${one} lines up with its voltage: power factor 1 and no reactive power. A positive X makes it lag, a negative X makes it lead.` : "A larger reactance lets less current through."), marks: zero ? [{ at: 0, label: "Power factor 1" }] : [], ...(goal === 0 ? { try: "Take the reactance away." } : {}) };
};

const phasor: Teacher<"phasor"> = (s, c) => {
	const wrap = (a: number) => ((((a + 180) % 360) + 360) % 360) - 180;
	const first = s.phasors[0]!;
	if (s.phasors.length !== 2) return go(c, pick(c, wrap(c.value + 90)), "Turning a phasor keeps its size but changes how much of it adds to the others.");
	const same = wrap(first.angle);
	const opp = wrap(first.angle + 180);
	const goal = pick(c, opp, same)!;
	return { marks: [{ at: same, label: "In phase" }, { at: opp, label: "Opposite" }], goal, try: `Turn ${c.label.replace("Angle of ", "")} until it is ${goal === same ? "in line with" : "opposite"} ${first.label}.`, notice: "In phase, the sizes simply add. Opposite, they subtract. Anywhere else you have to add them as vectors." };
};

const waveform: Teacher<"waveform"> = (s, c) => {
	const [a, b] = s.signals;
	const same = a && b && Math.abs(a.freq - b.freq) <= 1e-9 * a.freq;
	const inPhase = same && a.phase >= c.min && a.phase <= c.max ? a.phase : undefined;
	const goal = pick(c, ...(inPhase !== undefined ? [inPhase] : []), 90, 0)!;
	return { marks: inPhase !== undefined ? [{ at: inPhase, label: "In phase" }] : [], ...go(c, goal, same ? "A phase angle is a time gap: 360° is one whole cycle, so 90° is a quarter of one. The sizes never change." : "The two waves have different frequencies, so the gap between them keeps changing.", c.label.replace("Phase of", "the phase of")) };
};

const power: Teacher<"power"> = (_s, c) =>
	c.key === "pf"
		? go(c, pick(c, 1, 0.8), "The real power stays the same, but S follows the power factor the other way. A poor power factor means more current for the same useful work.")
		: go(c, pick(c, 1, 0.95, 0.9), "The last few points of power factor cost the most capacitor. That is why plants usually stop near 0.95.");

const powersys: Teacher<"powersys"> = (s, c) => {
	if (c.key === "S_base") return go(c, pick(c, c.value * 2, c.value / 2), s.fault ? "Every per-unit number changes, but the fault current in kA stays exactly the same. The base is only a measuring stick." : "The per-unit numbers change, but the network does not. The base is only a measuring stick.");
	return go(c, pick(c, c.value * 2), s.fault ? "Reactance between the source and the fault holds the fault current down. If this part is not on that path, nothing moves." : "The per-unit reactance follows the reactance of the part.", c.label.replace("Reactance", "the reactance"));
};

const logic: Teacher<"logic"> = (_s, c) => {
	if (c.key === "probe") return { try: "Step through the input rows.", notice: "Follow the 0s and 1s from the inputs through each gate. The output always matches that row of the truth table." };
	if (c.key === "init") return { try: "Start the first flip-flop from the other state.", notice: "The clock and the gates are the same, but the sequence starts from a different place." };
	return { goal: pick(c, c.max, c.value - 1), try: c.value < c.max ? `Let it use all ${c.max} states.` : "Make it restart one count earlier.", notice: "The counter has exactly this many states before it repeats. Fewer than a power of two needs extra logic to force the restart." };
};

const TEACHERS: { [K in Exclude<Spec["kind"], "graph">]: Teacher<K> } = {
	incline, pulley, beam, shaft, joint, truss, frame, influence, mechanism, mohr, cycle, control, bode, circuit, netlist, threephase, phasor, waveform, power, powersys, logic,
};

/** The two that show first when a figure has more than two; the rest sit under "More". */
const FIRST: Partial<Record<Spec["kind"], string[]>> = {
	pulley: ["angle", "alpha", "mu", "m3", "m1", "m2", "beta"],
	beam: ["cut", "pos", "scale"],
	mechanism: ["theta", "rpm", "omega", "l"],
	powersys: ["x_gen", "S_base", "x_branch"],
	control: ["zeta", "delay", "K"],
};

export function teach(spec: Spec, controls: Control[], only = ""): Control[] {
	let sol: Solution | null = null;
	try {
		sol = kindDef(spec.kind)!.solve(spec);
	} catch {
		/* a slider took the spec somewhere the solver refuses: the sliders still draw, without their lessons */
	}
	// a load slider that stops short of the strength would hide the one thing it is there to show
	const breaks = sol?.stress?.breakingScale;
	controls = controls.map((c) => (c.key === "scale" && breaks !== undefined && breaks > c.max * 0.95 && breaks < 50 ? { ...c, max: Math.ceil(breaks * 1.2), step: breaks > 10 ? 0.25 : c.step } : c));
	const order = FIRST[spec.kind];
	const rank = (c: Control) => (order ? order.indexOf(c.key) : controls.indexOf(c));
	const first = new Set([...controls].sort((a, b) => rank(a) - rank(b)).slice(0, 2));
	return controls.map((c) => {
		const lesson = sol && spec.kind !== "graph" && (!only || only === c.key) ? (TEACHERS[spec.kind] as Teacher<Spec["kind"]>)(spec as never, c, sol) : {};
		const marks = lesson.marks?.filter((m) => m.at >= c.min && m.at <= c.max);
		return { ...c, ...lesson, ...(marks ? { marks } : {}), ...(controls.length > 2 && !first.has(c) ? { more: true } : {}) };
	});
}

const w = (key: string, name: string, unit: string, scale = 1): Watch => ({ key, name, unit, scale });

/** Up to three solved numbers to show beside their starting values. Nothing a practice figure hides. */
export function watchFor(spec: Spec, sol: Solution): Watch[] {
	const all = ((): Watch[] => {
		switch (spec.kind) {
			case "incline": return [w("N", "Normal force N", "N"), w("F", "Friction", "N"), w("a", "Acceleration", "m/s²")];
			case "pulley": return [w("T", "Tension T", "N"), w("T1", "Tension T₁", "N"), w("T2", "Tension T₂", "N"), w("T3", "Tension T₃", "N"), w("f", "Friction", "N"), w("a", "Acceleration", "m/s²"), w("a1", "Acceleration a₁", "m/s²")].filter((x) => x.key !== "f" || spec.mu_s !== undefined);
			case "beam": {
				const f = spec.forceUnit;
				const m = `${f}·${spec.unit}`;
				const [a, b] = spec.names;
				if (!spec.diagrams) return [w(`${a}y`, `Support ${a}`, f), w(`${b}y`, `Support ${b}`, f)];
				if (spec.cut !== undefined) return [w("V_cut", "Shear at the cut", f), w("M_cut", "Moment at the cut", m), w("Mmax", "Largest moment", m)];
				return [w("fos", "Factor of safety", ""), w(`${a}y`, `Support ${a}`, f), w(`${b}y`, `Support ${b}`, f), w("Mmax", "Largest moment", m)];
			}
			case "shaft": return [w("tau", "Largest shear stress", "MPa"), w("phi_deg", "Twist at the end", "°"), w("fos", "Factor of safety", "")];
			case "joint": return spec.members.slice(0, 3).map((m) => w(m.label, `Force in ${m.label}`, spec.unit));
			case "mechanism": return spec.diagram === "acceleration" ? [w("vB", "Velocity of B", "m/s"), w("aB", "Acceleration of B", "m/s²")] : [w("vA", "Velocity of A", "m/s"), w("vB", "Velocity of B", "m/s")];
			case "mohr": return spec.strain ? [] : [w("sn", "Normal stress on the plane", spec.unit), w("tn", "Shear stress on the plane", spec.unit), w("tmax", "Largest shear stress", spec.unit)];
			case "cycle": return [w("eta", "Efficiency", "%", 100), w("w_net", "Net work", "kJ/kg"), w("q_in", "Heat in", "kJ/kg")];
			case "control": return spec.plot === "step" ? [w("OS", "Overshoot", "%"), w("tr", "Rise time", "s"), w("ts", "Settling time", "s")] : [w("n_rhp", "Unstable poles", ""), w("GM_db", "Gain margin", "dB"), w("PM", "Phase margin", "°")];
			case "bode": return [w("dc_db", "Low-frequency gain", "dB"), w("f3db", "−3 dB point", spec.unit)];
			case "circuit": return [w("Z", "Total impedance", "Ω"), w("I", "Total current", "A"), w("P", "Power", "W")];
			case "threephase": return [w("I_L", "Line current", "A"), w("P", "Real power", "kW", 0.001), w("pf", "Power factor", "")];
			case "power": return [w("S", "Apparent power S", spec.unit.replace("W", "VA")), w("Q", "Reactive power Q", spec.unit.replace("W", "VAr")), w("Qc", "Capacitor needed", spec.unit.replace("W", "VAr"))];
			case "powersys": return [w("Zth", "Path reactance", "pu"), w("If_pu", "Fault current", "pu"), w("If_kA", "Fault current", "kA")];
			case "influence": return [w("il_at", "Height of the line at the load", ""), w("train_at", "Effect of the loads", ""), w("udl_at", "Effect of the load", "")];
			default: return [];
		}
	})();
	return all.filter((x) => Number.isFinite(sol.values[x.key])).slice(0, 3);
}

"use client";

/**
 * Method of sections, done by the student: cut the truss, keep one part, put its forces on, pick the equation that
 * leaves one unknown, then solve it. Crux checks each step (lib/mechanics/truss-cut.ts) and gives a hint before it
 * gives the step. Crux Web runs this same file (study/tools/sync-tutor.js copies it), so its imports are relative.
 */
import { useId, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import { CUT_CSS } from "../lib/mechanics/cut-css.ts";
import { solve } from "../lib/mechanics/index.ts";
import { sig } from "../lib/mechanics/scene.ts";
import { bodyForces, checkAnswer, checkCut, checkForces, checkTerm, crossed, equationsFor, forceChoices, judge, sidesOf, termsOf, workingLines } from "../lib/mechanics/truss-cut.ts";
import type { Check, Force } from "../lib/mechanics/truss-cut.ts";
import type { TrussSpec } from "../lib/mechanics/truss.ts";

type Pt = [number, number];
type Sign = -1 | 0 | 1 | null;
const STEPS = ["Cut", "Keep a part", "Forces", "Equation", "Solve"];
const W = 460;
const num = (v: number) => sig(v).replace("-", "−");
const press = (fn: () => void) => ({
	role: "button",
	tabIndex: 0,
	onClick: fn,
	onKeyDown: (e: KeyboardEvent) => {
		if (e.key === "Enter" || e.key === " ") {
			e.preventDefault();
			fn();
		}
	},
});

/** A cut that works for this member, found by trying straight lines: the hint and "Do this step" use it. */
function goodCut(s: TrussSpec, target: string): string[] | null {
	const m = s.members.find((x) => x.id === target)!;
	const a = s.nodes[m.from]!;
	const b = s.nodes[m.to]!;
	const far = 100 * Math.max(1, ...Object.values(s.nodes).flat().map(Math.abs));
	let best: string[] | null = null;
	for (const k of [0.5, 0.35, 0.65])
		for (let deg = 90; deg < 270; deg += 5) {
			const c: Pt = [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
			const d: Pt = [Math.cos((deg * Math.PI) / 180) * far, Math.sin((deg * Math.PI) / 180) * far];
			const cut = crossed(s, [c[0] - d[0], c[1] - d[1]], [c[0] + d[0], c[1] + d[1]]);
			if ((!best || cut.length < best.length) && checkCut(s, cut, target).ok) best = cut;
		}
	return best;
}

export function TrussCut({ spec: s, onClose, closeLabel = "Back to the figure", onSolved }: { spec: TrussSpec; onClose?: () => void; closeLabel?: string; onSolved?: () => void }) {
	const uid = useId().replace(/\W/g, "");
	const sol = useMemo(() => solve(s), [s]);
	const [target, setTarget] = useState<string | null>(s.find ?? null);
	const [step, setStep] = useState(0);
	const [cut, setCut] = useState<string[]>([]);
	const [sideAt, setSideAt] = useState<number | null>(null);
	const [chosen, setChosen] = useState<string[]>([]);
	const [eqId, setEqId] = useState<string | null>(null);
	const [signs, setSigns] = useState<Record<string, Sign>>({});
	const [arms, setArms] = useState<Record<string, string>>({});
	const [size, setSize] = useState("");
	const [state, setState] = useState<"T" | "C" | "0" | null>(null);
	const [found, setFound] = useState<string[]>([]);
	const [said, setSaid] = useState<Check | null>(null);
	const [termSaid, setTermSaid] = useState<Record<string, string>>({});
	const [termsOk, setTermsOk] = useState(false);
	const [done, setDone] = useState(false);
	const [tries, setTries] = useState(0);
	const [drag, setDrag] = useState<{ from: Pt; to: Pt } | null>(null);
	const svg = useRef<SVGSVGElement>(null);

	const sides = useMemo(() => sidesOf(s, cut), [s, cut]);
	const side = step > 0 && sideAt !== null ? sides[sideAt] : undefined;
	const choices = useMemo(() => (side ? forceChoices(s, sol, cut, side) : []), [s, sol, cut, side]);
	const forces = useMemo(() => (side ? bodyForces(s, sol, cut, side, found) : []), [s, sol, cut, side, found]);
	const equations = useMemo(() => (step >= 3 ? equationsFor(s, cut) : []), [s, cut, step]);
	const eq = equations.find((e) => e.id === eqId);
	const terms = useMemo(() => (eq ? termsOf(forces, eq) : []), [forces, eq]);

	// ── drawing frame: truss units to picture units, with room for arrows and for points off the truss
	const view = useMemo(() => {
		const pts = [...Object.values(s.nodes), ...(step === 3 || step === 4 ? equations.flatMap((e) => (e.point ? [e.point] : [])) : [])];
		const xs = pts.map((p) => p[0]);
		const ys = pts.map((p) => p[1]);
		const x0 = Math.min(...xs);
		const y1 = Math.max(...ys);
		const w = Math.max(...xs) - x0;
		const h = y1 - Math.min(...ys);
		const k = Math.min(w > 0 ? (W - 130) / w : Infinity, h > 0 ? 220 / h : Infinity);
		const left = (W - w * k) / 2;
		return { k, h: h * k + 140, to: (p: Pt): Pt => [left + (p[0] - x0) * k, 70 + (y1 - p[1]) * k], back: (p: Pt): Pt => [x0 + (p[0] - left) / k, y1 - (p[1] - 70) / k] };
	}, [s, step, equations]);

	const clearEquation = () => {
		setEqId(null);
		setSigns({});
		setArms({});
		setTermSaid({});
		setTermsOk(false);
		setSize("");
		setState(null);
		setDone(false);
	};
	const go = (n: number) => {
		setStep(n);
		setSaid(null);
		setTries(0);
		if (n < 1) setSideAt(null);
		if (n < 2) {
			setChosen([]);
			setFound([]);
		}
		if (n < 4) clearEquation();
	};
	const wrong = (c: Check) => {
		setSaid(c);
		setTries((t) => t + 1);
	};
	const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

	const finish = (id: string) => {
		setDone(true);
		setSaid(null);
		setFound((f) => [...new Set([...f, id])]);
		onSolved?.();
	};

	// ── what the main button checks, and what "Do this step" fills in
	const check = () => {
		if (!target) return;
		if (step === 0) {
			const c = checkCut(s, cut, target);
			if (c.ok) {
				go(1);
				setSaid(c);
			} else wrong(c);
		} else if (step === 2) {
			const c = checkForces(choices, chosen);
			if (c.ok) {
				go(3);
				setSaid(c);
			} else wrong(c);
		} else if (step === 4 && eq && !termsOk) {
			const bad: Record<string, string> = {};
			for (const t of terms) {
				const c = checkTerm(t, eq, signs[t.force.id] ?? null, arms[t.force.id] ?? "");
				if (!c.ok) bad[t.force.id] = c.note;
			}
			setTermSaid(bad);
			if (Object.keys(bad).length === 0) {
				setTermsOk(true);
				setSaid(null);
				setTries(0);
			} else setTries((n) => n + 1);
		} else if (step === 4 && eq) {
			const c = checkAnswer(sol.values[`F_${target}`] ?? 0, size, state);
			if (c.ok) {
				finish(target);
			} else wrong(c);
		}
	};
	const keep = (i: number) => {
		setSideAt(i);
		setStep(2);
		setChosen([]);
		setTries(0);
		const other = sides[1 - i]!;
		const mine = sides[i]!;
		setSaid(other.outside < mine.outside ? { ok: true, note: `That works. The ${other.name.toLowerCase()} has fewer support forces and loads, so it would be less work.` } : null);
	};
	const choose = (id: string) => {
		if (!target) return;
		const e = equations.find((x) => x.id === id)!;
		const c = judge(forces, e, target);
		clearEquation();
		setEqId(id);
		if (!c.ok) return wrong(c);
		setStep(4);
		setTries(0);
		setSaid(c);
	};
	const doStep = () => {
		if (!target) return;
		if (step === 0) {
			const best = goodCut(s, target);
			if (best) setCut(best);
			setSaid(best ? { ok: true, note: `This cut goes through ${best.join(", ")} and leaves two parts. Press Check the cut.` } : { ok: false, note: `No straight cut gives ${target} on its own. Find another member first, or work joint by joint.` });
		} else if (step === 2) {
			setChosen(choices.filter((c) => c.on).map((c) => c.id));
			setSaid({ ok: true, note: "These are the forces on this part: its supports, its loads, and one pull along each member you cut." });
		} else if (step === 3) {
			const e = equations.find((x) => judge(forces, x, target).ok);
			if (e) choose(e.id);
		} else if (step === 4 && eq && !termsOk) {
			setSigns(Object.fromEntries(terms.map((t) => [t.force.id, t.sign])));
			setArms(Object.fromEntries(terms.map((t) => [t.force.id, t.sign ? sig(t.factor, 4) : ""])));
			setTermSaid({});
		} else if (step === 4 && eq) {
			finish(target);
		}
	};
	const hint = (): string => {
		if (step === 0) return `Draw the line through ${target} and out of the truss on both sides. Try to cross only three members.`;
		if (step === 2) return "Three kinds of force can act on this part: supports on it, loads on it, and one for each member you cut. Members you did not cut stay inside and cancel out.";
		if (step === 3) {
			const others = cut.filter((id) => id !== target && !found.includes(id));
			return others.length > 1 ? `You do not want ${others.join(" or ")}. Where do ${others.length > 2 ? "their" : "the two"} lines cross? A force has no moment about a point on its own line.` : `You do not want ${others[0] ?? "the others"}. Pick a point on its line.`;
		}
		return eq?.kind === "M" ? `For each force, measure from ${eq.pointName} to its line, at right angles. If the arrow would turn the part anticlockwise about ${eq.pointName}, it is +.` : "A force along this direction counts in full. For a sloping member, use its side in this direction over its length.";
	};
	const another = (id: string) => {
		setTarget(id);
		go(3);
	};

	// ── drawing
	const at = (e: PointerEvent): Pt => {
		const r = svg.current!.getBoundingClientRect();
		const k = Math.max(W / r.width, view.h / r.height);
		return [(e.clientX - r.left - r.width / 2) * k + W / 2, (e.clientY - r.top - r.height / 2) * k + view.h / 2];
	};
	const kept = (node: string) => !side || side.nodes.includes(node);
	const shownForces: Force[] = !side ? [] : step === 2 ? choices.filter((c) => chosen.includes(c.id) && c.on) : forces;
	/** Room round each joint: the directions its members leave in, in picture units. */
	const rays = useMemo(() => {
		const out: Record<string, Pt[]> = Object.fromEntries(Object.keys(s.nodes).map((id) => [id, []]));
		for (const m of s.members) {
			const a = view.to(s.nodes[m.from]!);
			const b = view.to(s.nodes[m.to]!);
			const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
			out[m.from]!.push([(b[0] - a[0]) / L, (b[1] - a[1]) / L]);
			out[m.to]!.push([(a[0] - b[0]) / L, (a[1] - b[1]) / L]);
		}
		return out;
	}, [s, view]);
	/** An outside force pushes into its joint, unless a member is in the way: then it pulls out of the other side. */
	const outside = (node: string, u: Pt) => {
		const [x, y] = view.to(s.nodes[node]!);
		const blocked = (d: Pt) => rays[node]!.some((r) => r[0] * d[0] + r[1] * d[1] > 0.93);
		const pull = blocked([-u[0], -u[1]]) && !blocked(u);
		const d: Pt = pull ? u : [-u[0], -u[1]];
		const near: Pt = [x + d[0] * 9, y + d[1] * 9];
		const far: Pt = [x + d[0] * 50, y + d[1] * 50];
		return { a: pull ? near : far, b: pull ? far : near, end: far, out: d };
	};
	/** The letter goes in the widest gap between a joint's members. */
	const letter = (node: string): Pt => {
		const loads = s.loads.filter((l) => l.node === node && (l.Fx || l.Fy)).map((l) => outside(node, [l.Fx / Math.hypot(l.Fx, l.Fy), -l.Fy / Math.hypot(l.Fx, l.Fy)]).out);
		const angles = [...rays[node]!, ...loads].map((r) => Math.atan2(r[1], r[0]));
		let best: Pt = [0, -1];
		let room = -1;
		for (let k = 0; k < 24; k++) {
			const t = -Math.PI / 2 + ((k % 2 ? 1 : -1) * Math.ceil(k / 2) * Math.PI) / 12;
			const gap = Math.min(...angles.map((g) => Math.abs(Math.atan2(Math.sin(t - g), Math.cos(t - g)))), s.supports[node] && Math.sin(t) > 0.5 ? 0 : 9, 1.2);
			if (gap > room + 1e-9) {
				room = gap;
				best = [Math.cos(t), Math.sin(t)];
			}
		}
		return best;
	};
	const arrow = (f: Force) => {
		const [x, y] = view.to(f.at);
		const cutEnd = f.kind === "cut";
		const u: Pt = [f.dir[0], -f.dir[1]];
		const push = outside(f.node, u);
		const m = s.members.find((k) => k.id === f.id);
		const len = m ? Math.hypot(s.nodes[m.to]![0] - s.nodes[m.from]![0], s.nodes[m.to]![1] - s.nodes[m.from]![1]) * view.k : 0;
		const L = Math.min(56, len * 0.62);
		const a: Pt = cutEnd ? [x + u[0] * 8, y + u[1] * 8] : push.a;
		const b: Pt = cutEnd ? [x + u[0] * (8 + L), y + u[1] * (8 + L)] : push.b;
		// a member's name sits beside its arrow, above it or to its left; an outside force has it at the free end
		const side0: Pt = u[0] >= 0 ? [u[1], -u[0]] : [-u[1], u[0]];
		const spot: Pt = cutEnd ? [(a[0] + b[0]) / 2 + side0[0] * 11, (a[1] + b[1]) / 2 + side0[1] * 11 + 4] : [push.end[0] + push.out[0] * 8 + (Math.abs(push.out[0]) < 0.3 ? 8 : 0), push.end[1] + push.out[1] * 8 + 4];
		const anchor = cutEnd ? (side0[0] < -0.3 ? "end" : side0[0] > 0.3 ? "start" : "middle") : push.out[0] < -0.3 ? "end" : "start";
		const idle = eq && step === 4 && terms.find((t) => t.force.id === f.id)?.sign === 0;
		const text = f.size === undefined || cutEnd ? f.id : `${f.kind === "load" ? "" : `${f.name} = `}${num(f.size)}`;
		return (
			<g key={f.id} className={idle ? "tc-dim" : undefined} style={{ color: cutEnd ? "color-mix(in srgb,var(--a2) 62%,var(--foreground))" : "var(--foreground)" }}>
				<line className="tc-arrow" x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} markerEnd={`url(#tip${uid})`} />
				<text className="sm" x={spot[0]} y={spot[1]} textAnchor={anchor}>
					{text}
				</text>
			</g>
		);
	};
	const picture = (
		<svg
			ref={svg}
			viewBox={`0 0 ${W} ${Math.round(view.h)}`}
			className={step === 0 && target ? "tc-draw" : undefined}
			role="group"
			aria-label="The truss"
			onPointerDown={(e) => {
				if (step !== 0 || !target) return;
				const p = at(e);
				setDrag({ from: p, to: p });
				svg.current!.setPointerCapture?.(e.pointerId);
			}}
			onPointerMove={(e) => drag && setDrag({ from: drag.from, to: at(e) })}
			onPointerCancel={() => setDrag(null)}
			onPointerUp={(e) => {
				if (!drag) return;
				const to = at(e);
				setDrag(null);
				setSaid(null);
				if (Math.hypot(to[0] - drag.from[0], to[1] - drag.from[1]) > 14) {
					setCut(crossed(s, view.back(drag.from), view.back(to)));
					return;
				}
				// a tap: the capture took the click away from the member, so find the nearest one
				const near = s.members
					.map((m) => {
						const a = view.to(s.nodes[m.from]!);
						const b = view.to(s.nodes[m.to]!);
						const t = Math.max(0.12, Math.min(0.88, ((to[0] - a[0]) * (b[0] - a[0]) + (to[1] - a[1]) * (b[1] - a[1])) / ((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2)));
						return { id: m.id, d: Math.hypot(to[0] - a[0] - t * (b[0] - a[0]), to[1] - a[1] - t * (b[1] - a[1])) };
					})
					.sort((a, b) => a.d - b.d)[0]!;
				if (near.d < 16) setCut((c) => toggle(c, near.id));
			}}
		>
			<defs>
				<marker id={`tip${uid}`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="4.5" markerHeight="4.5" orient="auto">
					<path d="M0 0L10 5L0 10z" fill="context-stroke" />
				</marker>
			</defs>
			{Object.entries(s.supports).map(([id, kind]) => {
				const [x, y] = view.to(s.nodes[id]!);
				if (side && step >= 2) return null;
				return (
					<g key={id} stroke="var(--muted-foreground)" strokeWidth="1.6" fill="none">
						<path d={`M${x} ${y + 4}l-10 14h20z`} />
						{kind === "pin" ? <path d={`M${x - 15} ${y + 18}h30`} /> : <path d={`M${x - 15} ${y + 25}h30M${x - 8} ${y + 21.5}a3 3 0 1 0 6 0a3 3 0 1 0-6 0M${x + 2} ${y + 21.5}a3 3 0 1 0 6 0a3 3 0 1 0-6 0`} />}
					</g>
				);
			})}
			{s.members.map((m) => {
				const a = view.to(s.nodes[m.from]!);
				const b = view.to(s.nodes[m.to]!);
				const isCut = cut.includes(m.id);
				const mid: Pt = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
				const gone = side && step >= 2 && !(kept(m.from) && kept(m.to));
				const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
				const n: Pt = [-(b[1] - a[1]) / L, (b[0] - a[0]) / L];
				const act = () => {
					if (!target) return setTarget(m.id);
					if (step === 0) {
						setSaid(null);
						setCut((c) => toggle(c, m.id));
					}
				};
				const live = !target || step === 0;
				return (
					<g key={m.id}>
						<g className={gone ? "tc-gone" : undefined}>
							<line className={`tc-bar${isCut ? " cut" : ""}${m.id === target && !isCut ? " want" : ""}`} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} />
							{!gone && !(side && step >= 2) && (
								<text className="sm" x={mid[0] + n[0] * 13} y={mid[1] + n[1] * 13 + 4} textAnchor="middle">
									{m.id}
								</text>
							)}
						</g>
						{live && <line className="tc-hit" x1={a[0] + (b[0] - a[0]) * 0.12} y1={a[1] + (b[1] - a[1]) * 0.12} x2={a[0] + (b[0] - a[0]) * 0.88} y2={a[1] + (b[1] - a[1]) * 0.88} aria-label={target ? `Cut ${m.id}` : `Find ${m.id}`} aria-pressed={target ? isCut : undefined} {...press(act)} onClick={target ? undefined : act} />}
					</g>
				);
			})}
			{step < 2 &&
				s.loads.map((l, i) => {
					const F = Math.hypot(l.Fx, l.Fy);
					if (!F) return null;
					const p = outside(l.node, [l.Fx / F, -l.Fy / F]);
					return (
						<g key={`${l.node}${i}`} className={step === 1 ? "tc-dim" : undefined}>
							<line className="tc-arrow" x1={p.a[0]} y1={p.a[1]} x2={p.b[0]} y2={p.b[1]} markerEnd={`url(#tip${uid})`} />
							<text className="sm" x={p.end[0] + p.out[0] * 8 + (Math.abs(p.out[0]) < 0.3 ? 8 : 0)} y={p.end[1] + p.out[1] * 6 + 4} textAnchor={p.out[0] < -0.3 ? "end" : "start"}>
								{num(F)} {s.forceUnit}
							</text>
						</g>
					);
				})}
			{drag && <line className="tc-line" x1={drag.from[0]} y1={drag.from[1]} x2={drag.to[0]} y2={drag.to[1]} />}
			{eq?.kind === "M" && step === 4 && cut.map((id) => forces.find((f) => f.id === id)!).map((f) => {
				const a = view.to(f.at);
				const p = view.to(eq.point!);
				const u: Pt = [f.dir[0], -f.dir[1]];
				const t = (p[0] - a[0]) * u[0] + (p[1] - a[1]) * u[1];
				return <line key={f.id} className="tc-ghost" x1={a[0]} y1={a[1]} x2={a[0] + u[0] * t} y2={a[1] + u[1] * t} />;
			})}
			{shownForces.map(arrow)}
			{Object.entries(s.nodes).map(([id, p]) => {
				const [x, y] = view.to(p);
				const l = letter(id);
				return (
					<g key={id} className={step === 2 && !kept(id) ? "tc-gone" : undefined}>
						<circle className={`tc-pin${eq?.pointName === id ? " on" : ""}`} cx={x} cy={y} r="5" />
						<text x={x + l[0] * 16} y={y + l[1] * 16 + 5} textAnchor="middle">
							{id}
						</text>
					</g>
				);
			})}
			{step === 1 &&
				sides.map((p, i) => {
					const c = p.nodes.map((id) => view.to(s.nodes[id]!));
					const x = c.map((q) => q[0]);
					const y = c.map((q) => q[1]);
					return <rect key={p.name} className="tc-hit" x={Math.min(...x) - 18} y={Math.min(...y) - 18} width={Math.max(...x) - Math.min(...x) + 36} height={Math.max(...y) - Math.min(...y) + 36} rx="12" aria-label={`Keep the ${p.name.toLowerCase()}`} {...press(() => keep(i))} />;
				})}
			{(step === 3 || step === 4) &&
				equations.filter((e) => e.point).map((e) => {
					const [x, y] = view.to(e.point!);
					const off = !s.nodes[e.pointName!];
					return (
						<g key={e.id}>
							{off && (
								<>
									<circle className={`tc-pin off${eqId === e.id ? " on" : ""}`} cx={x} cy={y} r="5" />
									<text x={x + 9} y={y - 9}>
										{e.pointName}
									</text>
								</>
							)}
							{step === 3 && <circle className="tc-hit" cx={x} cy={y} r="7" aria-label={e.name} {...press(() => choose(e.id))} />}
						</g>
					);
				})}
		</svg>
	);

	const title = !target
		? "Which member do you want?"
		: step === 0
			? `Cut the truss through ${target}`
			: step === 1
				? "Which part will you keep?"
				: step === 2
					? "What acts on this part?"
					: step === 3
						? `Which equation gives ${target} on its own?`
						: done
							? `${target} is ${Math.abs(sol.values[`F_${target}`] ?? 0) < 1e-9 ? "a zero-force member" : `${num(Math.abs(sol.values[`F_${target}`]!))} ${s.forceUnit} in ${sol.values[`F_${target}`]! > 0 ? "tension" : "compression"}`}`
							: termsOk
								? `Solve for ${target}`
								: eq!.name;
	const sub = !target
		? "Tap it on the truss."
		: step === 0
			? "Draw a line right across the truss, or tap each member to cut."
			: step === 1
				? "Either part gives the same answer. The one with fewer forces is less work."
				: step === 2
					? "Tap every force that acts on it. The support forces are already worked out."
					: step === 3
						? "Tap a point to take moments about it, or add up the forces in one direction."
						: done
							? ""
							: termsOk
								? "Every term is right. Work out the unknown."
								: eq!.kind === "M"
									? `Which way does each force turn the part about ${eq!.pointName}, and how far away is its line?`
									: "Which way does each force act, and how much of it is in this direction?";
	const segs: [Sign, string, string][] = eq?.kind === "M" ? [[1, "↺ +", "Anticlockwise"], [-1, "↻ −", "Clockwise"], [0, "none", "No moment"]] : [[1, eq?.id === "Fx" ? "→ +" : eq?.id === "Fy" ? "↑ +" : "+", "Positive"], [-1, eq?.id === "Fx" ? "← −" : eq?.id === "Fy" ? "↓ −" : "−", "Negative"], [0, "none", "No part"]];
	const rest = cut.filter((id) => !found.includes(id));

	return (
		<div className="tc" data-testid="truss-cut">
			<style href="crux-truss-cut" precedence="default">{CUT_CSS}</style>
			<ol className="tc-steps" aria-label="Steps">
				{STEPS.map((name, i) => (
					<li key={name} aria-current={i === step ? "step" : undefined} data-done={i < step || done ? "" : undefined}>
						{i + 1} <span>{name}</span>
					</li>
				))}
			</ol>
			<div aria-live="polite">
				<h4 className="tc-h">{title}</h4>
				{sub && <p className="tc-sub">{sub}</p>}
			</div>
			{picture}
			{step === 1 && (
				<div className="tc-row">
					{sides.map((p, i) => (
						<button key={p.name} type="button" className="tc-b" onClick={() => keep(i)}>
							{p.name} ({p.nodes.join(", ")})
						</button>
					))}
				</div>
			)}
			{step === 2 && (
				<div className="tc-row" role="group" aria-label="Forces">
					{choices.map((c) => (
						<button key={c.id} type="button" className="tc-b" aria-pressed={chosen.includes(c.id)} onClick={() => { setSaid(null); setChosen((l) => toggle(l, c.id)); }}>
							{c.kind === "cut" ? `Force in ${c.id}` : c.name}
						</button>
					))}
				</div>
			)}
			{step === 3 && (
				<div className="tc-row">
					{equations.filter((e) => e.kind === "F").map((e) => (
						<button key={e.id} type="button" className="tc-b" onClick={() => choose(e.id)}>
							{e.name}
						</button>
					))}
				</div>
			)}
			{step === 4 && eq && !termsOk && (
				<ul className="tc-terms">
					{terms.map((t) => {
						const id = t.force.id;
						const label = t.force.kind === "cut" ? id : t.force.name;
						const askFactor = signs[id] !== 0 && !(eq.kind === "F" && t.force.kind !== "cut");
						return (
							<li key={id}>
								<span className="tc-name">
									{label}
									<small>{t.force.size === undefined ? "unknown" : `${num(t.force.size)} ${s.forceUnit}`}</small>
								</span>
								<span className="tc-seg" role="group" aria-label={`Direction of ${label}`}>
									{segs.map(([v, text, say]) => (
										<button key={text} type="button" aria-label={say} aria-pressed={signs[id] === v} onClick={() => setSigns((p) => ({ ...p, [id]: v }))}>
											{text}
										</button>
									))}
								</span>
								{askFactor ? <input inputMode="decimal" value={arms[id] ?? ""} placeholder={eq.kind === "M" ? `distance, ${s.unit}` : "part, 0 to 1"} aria-label={eq.kind === "M" ? `Distance of ${label} in ${s.unit}` : `Part of ${label}`} onChange={(e) => setArms((p) => ({ ...p, [id]: e.target.value }))} onKeyDown={(e) => e.key === "Enter" && check()} /> : <span />}
								{termSaid[id] && <span className="tc-say">{termSaid[id]}</span>}
							</li>
						);
					})}
				</ul>
			)}
			{step === 4 && eq && termsOk && target && (
				<p className="tc-eq" data-testid="truss-cut-equation">
					{workingLines(forces.map((f) => (f.id === target ? { ...f, size: undefined } : f)), eq, target, s).slice(done ? 0 : 1, done ? undefined : 2).map((l) => (
						<span key={l}>{l}</span>
					))}
				</p>
			)}
			{step === 4 && termsOk && !done && target && (
				<div className="tc-row">
					<input inputMode="decimal" value={size} placeholder={`size, ${s.forceUnit}`} aria-label={`Size of the force in ${target}`} onChange={(e) => setSize(e.target.value)} onKeyDown={(e) => e.key === "Enter" && check()} />
					<span className="tc-seg" role="group" aria-label="Tension or compression">
						{(["T", "C", "0"] as const).map((v) => (
							<button key={v} type="button" aria-pressed={state === v} onClick={() => setState(v)}>
								{v === "T" ? "Tension" : v === "C" ? "Compression" : "No force"}
							</button>
						))}
					</span>
				</div>
			)}
			{said && (
				<p className={`tc-note${said.ok ? "" : " bad"}`} role={said.ok ? "status" : "alert"}>
					{said.note}
				</p>
			)}
			<div className="tc-row">
				{target && !done && (step === 0 || step === 2 || step === 4) && (
					<button type="button" className="tc-b go" onClick={check} disabled={step === 0 && cut.length === 0}>
						{step === 0 ? "Check the cut" : step === 2 ? "Check the forces" : termsOk ? "Check the answer" : "Check the equation"}
					</button>
				)}
				{done && rest.map((id) => (
					<button key={id} type="button" className="tc-b" onClick={() => another(id)}>
						Now find {id}
					</button>
				))}
				{target && step > 0 && !done && (
					<button type="button" className="tc-l" onClick={() => go(step === 4 ? 3 : step === 2 && sideAt !== null ? 1 : step - 1)}>
						Back
					</button>
				)}
				{target && !done && step !== 1 && (
					<button type="button" className="tc-l" onClick={() => setSaid({ ok: true, note: hint() })}>
						Hint
					</button>
				)}
				{target && !done && step !== 1 && tries > 0 && (
					<button type="button" className="tc-l" onClick={doStep}>
						Do this step
					</button>
				)}
				{(done || (step === 0 && !s.find && target)) && (
					<button type="button" className="tc-l" onClick={() => { setCut([]); go(0); setTarget(s.find && !done ? s.find : null); }}>
						{done ? "New cut" : "Choose another member"}
					</button>
				)}
				{onClose && (
					<button type="button" className="tc-l" onClick={onClose}>
						{closeLabel}
					</button>
				)}
			</div>
		</div>
	);
}

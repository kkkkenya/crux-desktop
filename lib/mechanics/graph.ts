/**
 * General figure `graph`: x-y plots from safe formulas or tabulated data points,
 * with parameter sliders, extrema, zero crossings, intersections, Simpson area,
 * marked points, and flywheel torque-energy analysis.
 */
import { clipPolyline, niceRange, scale, tickLabel, ticks } from "./axes.ts";
import { compileExpr, isFunctionName } from "./expr.ts";
import type { CompiledExpr } from "./expr.ts";
import { minus, niceStep, styledLine, styledPath } from "./plot.ts";
import type { KindDef } from "./registry.ts";
import { Scene, sig } from "./scene.ts";
import type { Control, Figure, Solution, Theme } from "./types.ts";
import { SpecError } from "./types.ts";
import { isObj, list, num, optNum, str } from "./util.ts";
import type { Raw } from "./util.ts";

export interface AxisSpec {
	label: string;
	unit: string;
	min: number;
	max: number;
}

export interface YAxisSpec {
	label: string;
	unit: string;
	min?: number;
	max?: number;
}

export interface GraphParam {
	name: string;
	label: string;
	value: number;
	min: number;
	max: number;
	step: number;
	unit: string;
	/** The tutor's own lines for this slider: what to try, what to notice, and the value that shows it. */
	try?: string;
	notice?: string;
	goal?: number;
}

export type GraphCurve =
	| { kind: "expr"; label: string; expr: string; compiled: CompiledExpr }
	| { kind: "points"; label: string; points: [number, number][] };

export interface GraphMark {
	key: string;
	x: number;
	curve: number;
	label: string;
}

export interface GraphArea {
	from: number;
	to: number;
	curve: number;
}

export interface GraphFlywheel {
	rpm: number;
	Cs: number;
}

export interface GraphSpec {
	kind: "graph";
	x: AxisSpec;
	y: YAxisSpec;
	params: GraphParam[];
	curves: GraphCurve[];
	marks: GraphMark[];
	area?: GraphArea;
	flywheel?: GraphFlywheel;
}

const MAX_ABS_Y = 1e12;
const SAMPLE_N = 400;
const IDENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

const isValidY = (y: number) => Number.isFinite(y) && Math.abs(y) <= MAX_ABS_Y;

function parseCurveIndex(raw: Raw, count: number, ctx: string): number {
	const idx = num(raw, "curve", { def: 0 });
	if (!Number.isInteger(idx) || idx < 0 || idx >= count) {
		throw new SpecError(`${ctx} "curve" must be an integer from 0 to ${count - 1}, got ${idx}.`);
	}
	return idx;
}

function parsePoints(raw: unknown, label: string): [number, number][] {
	if (!Array.isArray(raw)) throw new SpecError(`curve "${label}" points must be a list of [x, y] pairs.`);
	if (raw.length < 2) throw new SpecError(`curve "${label}" needs at least 2 points.`);
	if (raw.length > 80) throw new SpecError(`curve "${label}" has ${raw.length} points; at most 80 are allowed.`);
	const pts: [number, number][] = raw.map((pair, i) => {
		if (!Array.isArray(pair) || pair.length !== 2) {
			throw new SpecError(`curve "${label}" point ${i} must be an [x, y] pair.`);
		}
		const a = typeof pair[0] === "string" && pair[0].trim() !== "" ? Number(pair[0]) : pair[0];
		const b = typeof pair[1] === "string" && pair[1].trim() !== "" ? Number(pair[1]) : pair[1];
		if (typeof a !== "number" || !Number.isFinite(a) || typeof b !== "number" || !Number.isFinite(b)) {
			throw new SpecError(`curve "${label}" point ${i} must contain two finite numbers.`);
		}
		return [a, b];
	});
	pts.sort((p, q) => p[0] - q[0]);
	return pts;
}

export function parseGraph(raw: Raw): GraphSpec {
	let rawX: Raw = {};
	if (raw.x !== undefined && raw.x !== null) {
		if (!isObj(raw.x)) throw new SpecError(`"x" must be an object like {"label":"x","min":0,"max":10}.`);
		rawX = raw.x;
	}
	let rawY: Raw = {};
	if (raw.y !== undefined && raw.y !== null) {
		if (!isObj(raw.y)) throw new SpecError(`"y" must be an object like {"label":"y","unit":"m"}.`);
		rawY = raw.y;
	}

	const yMin = optNum(rawY, "min");
	const yMax = optNum(rawY, "max");
	if (yMin !== undefined && yMax !== undefined && yMax <= yMin) {
		throw new SpecError(`"y.max" (${yMax}) must be greater than "y.min" (${yMin}).`);
	}
	const y: YAxisSpec = {
		label: str(rawY, "label", "y") || "y",
		unit: str(rawY, "unit", ""),
		...(yMin !== undefined ? { min: yMin } : {}),
		...(yMax !== undefined ? { max: yMax } : {}),
	};

	const paramRows = list(raw, "params", 4);
	const paramNames = new Set<string>();
	const params: GraphParam[] = paramRows.map((r) => {
		const name = str(r, "name").trim();
		if (!IDENT_RE.test(name)) throw new SpecError(`parameter name "${name}" must be a simple identifier.`);
		if (name === "x") throw new SpecError(`parameter cannot be named "x" because "x" is the horizontal axis variable.`);
		if (isFunctionName(name)) throw new SpecError(`parameter cannot be named "${name}" because it is a built-in function.`);
		if (paramNames.has(name)) throw new SpecError(`duplicate parameter name "${name}".`);
		paramNames.add(name);
		const value = num(r, "value");
		const minOpt = optNum(r, "min");
		const maxOpt = optNum(r, "max");
		if (minOpt !== undefined && maxOpt !== undefined && maxOpt <= minOpt) {
			throw new SpecError(`parameter "${name}" max (${maxOpt}) must be greater than min (${minOpt}).`);
		}
		let min: number;
		let max: number;
		if (minOpt !== undefined && maxOpt !== undefined) {
			min = Math.min(minOpt, value);
			max = Math.max(maxOpt, value);
		} else if (minOpt !== undefined) {
			min = Math.min(minOpt, value);
			max = value > min ? min + 2 * (value - min) : min + Math.max(10, Math.abs(min));
		} else if (maxOpt !== undefined) {
			max = Math.max(maxOpt, value);
			min = value < max ? max - 2 * (max - value) : max - Math.max(10, Math.abs(max));
		} else {
			min = value > 0 ? 0 : value < 0 ? value * 2 : -10;
			max = value > 0 ? value * 2 : value < 0 ? 0 : 10;
		}
		const step = optNum(r, "step", { min: 0, open: true }) ?? niceStep(max - min, 40);
		const goal = optNum(r, "goal");
		return {
			name,
			label: str(r, "label", name) || name,
			value,
			min,
			max,
			step,
			unit: str(r, "unit", ""),
			...(r.try !== undefined ? { try: str(r, "try") } : {}),
			...(r.notice !== undefined ? { notice: str(r, "notice") } : {}),
			// a goal outside the track, or where the slider starts, cannot be reached: any move counts instead
			...(goal !== undefined && goal >= min && goal <= max && goal !== value ? { goal } : {}),
		};
	});

	const curveRows = list(raw, "curves", 4);
	if (!curveRows.length) {
		throw new SpecError(`"curves" needs at least one curve with an "expr" formula or "points" list.`);
	}
	const vars = ["x", ...paramNames];
	const dataXs: number[] = [];
	const curves: GraphCurve[] = curveRows.map((r, i) => {
		const label = str(r, "label", `c${i + 1}`) || `c${i + 1}`;
		const hasExpr = r.expr !== undefined && r.expr !== null;
		const hasPoints = r.points !== undefined && r.points !== null;
		if (hasExpr && hasPoints) throw new SpecError(`curve "${label}" must specify either "expr" or "points", not both.`);
		if (!hasExpr && !hasPoints) throw new SpecError(`curve "${label}" needs an "expr" formula or a "points" list.`);
		if (hasExpr) {
			const expr = str(r, "expr");
			return { kind: "expr", label, expr, compiled: compileExpr(expr, vars) };
		}
		const points = parsePoints(r.points, label);
		for (const p of points) dataXs.push(p[0]);
		return { kind: "points", label, points };
	});

	const xMinRaw = optNum(rawX, "min");
	const xMaxRaw = optNum(rawX, "max");
	const xMin = xMinRaw ?? (dataXs.length ? Math.min(...dataXs) : 0);
	const xMax = xMaxRaw ?? (dataXs.length ? Math.max(...dataXs) : 10);
	if (!(xMax > xMin)) throw new SpecError(`"x.max" (${xMax}) must be greater than "x.min" (${xMin}).`);
	const x: AxisSpec = {
		label: str(rawX, "label", "x") || "x",
		unit: str(rawX, "unit", ""),
		min: xMin,
		max: xMax,
	};

	const markRows = list(raw, "marks", 12);
	const marks: GraphMark[] = markRows.map((r) => {
		const key = str(r, "key").trim();
		if (!key) throw new SpecError(`each entry in "marks" needs a non-empty "key".`);
		return {
			key,
			x: num(r, "x"),
			curve: parseCurveIndex(r, curves.length, `mark "${key}"`),
			label: str(r, "label", key) || key,
		};
	});

	let area: GraphArea | undefined;
	if (raw.area !== undefined && raw.area !== null) {
		if (!isObj(raw.area)) throw new SpecError(`"area" must be an object like {"from":0,"to":2}.`);
		area = {
			from: num(raw.area, "from"),
			to: num(raw.area, "to"),
			curve: parseCurveIndex(raw.area, curves.length, `"area"`),
		};
	}

	let flywheel: GraphFlywheel | undefined;
	if (raw.flywheel !== undefined && raw.flywheel !== null) {
		if (!isObj(raw.flywheel)) throw new SpecError(`"flywheel" must be an object like {"rpm":300,"Cs":0.02}.`);
		flywheel = {
			rpm: num(raw.flywheel, "rpm", { min: 0, open: true }),
			Cs: num(raw.flywheel, "Cs", { min: 0, open: true }),
		};
	}

	if (flywheel) radiansPer(x);

	return { kind: "graph", x, y, params, curves, marks, ...(area ? { area } : {}), ...(flywheel ? { flywheel } : {}) };
}

function evalPoints(pts: [number, number][], x: number): number {
	const first = pts[0]!;
	const last = pts[pts.length - 1]!;
	if (x < first[0] - 1e-12 || x > last[0] + 1e-12) return NaN;
	if (x <= first[0]) return first[1];
	if (x >= last[0]) return last[1];
	let lo = 0;
	let hi = pts.length - 1;
	while (hi - lo > 1) {
		const mid = (lo + hi) >> 1;
		if (pts[mid]![0] <= x) lo = mid;
		else hi = mid;
	}
	const [x0, y0] = pts[lo]!;
	const [x1, y1] = pts[hi]!;
	const dx = x1 - x0;
	if (dx === 0) return y1;
	return y0 + ((x - x0) / dx) * (y1 - y0);
}

function makeEvaluator(curve: GraphCurve, params: GraphParam[]): (x: number) => number {
	if (curve.kind === "points") return (x: number) => evalPoints(curve.points, x);
	const env: Record<string, number> = Object.create(null);
	for (const p of params) env[p.name] = p.value;
	return (x: number) => {
		env.x = x;
		return curve.compiled.evaluate(env);
	};
}

const PHI = (Math.sqrt(5) - 1) / 2;

function refineExtremum(f: (x: number) => number, a: number, b: number, bestX: number, bestY: number, findMax: boolean): { x: number; y: number } {
	const fa = f(a);
	const fb = f(b);
	if (!isValidY(fa) || !isValidY(fb)) return { x: bestX, y: bestY };
	let rx = bestX;
	let ry = bestY;
	const consider = (x: number, y: number) => {
		if (!isValidY(y)) return;
		if (findMax ? y > ry : y < ry) {
			rx = x;
			ry = y;
		}
	};
	consider(a, fa);
	consider(b, fb);
	let lo = a;
	let hi = b;
	let c = hi - PHI * (hi - lo);
	let d = lo + PHI * (hi - lo);
	let fc = f(c);
	let fd = f(d);
	for (let i = 0; i < 45; i++) {
		if (!isValidY(fc) || !isValidY(fd)) return { x: bestX, y: bestY };
		if (findMax ? fc >= fd : fc <= fd) {
			hi = d;
			d = c;
			fd = fc;
			c = hi - PHI * (hi - lo);
			fc = f(c);
		} else {
			lo = c;
			c = d;
			fc = fd;
			d = lo + PHI * (hi - lo);
			fd = f(d);
		}
	}
	const mid = (lo + hi) / 2;
	const fm = f(mid);
	if (!isValidY(fm)) return { x: bestX, y: bestY };
	consider(mid, fm);
	return { x: rx, y: ry };
}

/** True when sample k sits beside a vertical asymptote: a neighbour is not finite, or the curve jumps across zero by
 *  more than five times its usual spread (5th to 95th percentile). Such a "peak" is not a peak. */
function nearAsymptote(ys: number[], k: number): boolean {
	if (k < 0) return false;
	const ok = ys.filter(isValidY).sort((a, b) => a - b);
	if (ok.length < 4) return false;
	const span = Math.max(ok[Math.floor(ok.length * 0.95)]! - ok[Math.floor(ok.length * 0.05)]!, 1e-12);
	for (let j = Math.max(0, k - 2); j < Math.min(ys.length - 1, k + 2); j++) {
		const a = ys[j]!, b = ys[j + 1]!;
		if (!isValidY(a) || !isValidY(b)) return true;
		if (a * b < 0 && Math.abs(a - b) > 5 * span) return true;
	}
	return false;
}

function bisectRoot(f: (x: number) => number, a: number, b: number, ya: number, yb: number): number | undefined {
	let lo = a;
	let hi = b;
	let flo = ya;
	for (let i = 0; i < 50; i++) {
		const mid = (lo + hi) / 2;
		const fm = f(mid);
		if (!Number.isFinite(fm)) return undefined;
		if (fm === 0) return mid;
		if ((flo < 0 && fm < 0) || (flo > 0 && fm > 0)) {
			lo = mid;
			flo = fm;
		} else {
			hi = mid;
		}
	}
	const mid = (lo + hi) / 2;
	const fm = f(mid);
	if (!Number.isFinite(fm)) return undefined;
	const edgeMin = Math.min(Math.abs(ya), Math.abs(yb));
	if (Math.abs(fm) > Math.max(1e-7, 0.5 * edgeMin)) return undefined;
	return mid;
}

function findSignChanges(f: (x: number) => number, xs: number[], ys: number[]): number[] {
	const roots: number[] = [];
	const tol = (xs[xs.length - 1]! - xs[0]!) * 1e-6;
	const push = (r: number) => {
		if (roots.length && Math.abs(r - roots[roots.length - 1]!) <= tol) return;
		roots.push(r);
	};
	for (let k = 0; k < xs.length - 1; k++) {
		const y0 = ys[k]!;
		const y1 = ys[k + 1]!;
		if (k > 0 && isValidY(y0) && y0 === 0) {
			const ym = ys[k - 1]!;
			if (isValidY(ym) && isValidY(y1) && ym * y1 < 0) push(xs[k]!);
		}
		if (isValidY(y0) && isValidY(y1) && y0 * y1 < 0) {
			const r = bisectRoot(f, xs[k]!, xs[k + 1]!, y0, y1);
			if (r !== undefined) push(r);
		}
	}
	return roots;
}

function simpson(f: (x: number) => number, from: number, to: number, slices: number): number | undefined {
	if (from === to) return 0;
	const h = (to - from) / slices;
	const f0 = f(from);
	const fn = f(to);
	if (!isValidY(f0) || !isValidY(fn)) return undefined;
	let sum = f0 + fn;
	for (let i = 1; i < slices; i++) {
		const y = f(from + i * h);
		if (!isValidY(y)) return undefined;
		sum += (i % 2 === 1 ? 4 : 2) * y;
	}
	return (sum * h) / 3;
}

/** Radians in one unit of the crank-angle axis; torque integrates to joules only over radians. */
function radiansPer(x: { unit: string; min: number; max: number }): number {
	const unit = x.unit.trim().toLowerCase();
	if (["deg", "degree", "degrees", "°"].includes(unit)) return Math.PI / 180;
	// No unit means radians, unless the range is longer than any engine cycle (4π).
	if (["rad", "radian", "radians"].includes(unit) || (!unit && x.max - x.min <= 4 * Math.PI + 0.01)) return 1;
	throw new SpecError(`"flywheel" needs the crank angle "x.unit" to be "rad" or "deg".`);
}

function unitSuffix(unit: string): string {
	return unit ? ` ${unit}` : "";
}

export function solveGraph(s: GraphSpec): Solution {
	const values: Record<string, number> = {};
	const lines: string[] = [];
	const warnings: string[] = [];

	const xs: number[] = [];
	for (let k = 0; k <= SAMPLE_N; k++) {
		xs.push(s.x.min + ((s.x.max - s.x.min) * k) / SAMPLE_N);
	}

	const fns = s.curves.map((c) => makeEvaluator(c, s.params));
	const allYs = fns.map((f) => xs.map((x) => f(x)));

	s.curves.forEach((curve, ci) => {
		const prefix = ci === 0 ? "" : `c${ci}_`;
		const f = fns[ci]!;
		const ys = allYs[ci]!;

		let kMax = -1;
		let kMin = -1;
		let bestMaxX = NaN;
		let bestMaxY = -Infinity;
		let bestMinX = NaN;
		let bestMinY = Infinity;

		for (let k = 0; k <= SAMPLE_N; k++) {
			const y = ys[k]!;
			if (!isValidY(y)) continue;
			if (y > bestMaxY) {
				bestMaxY = y;
				bestMaxX = xs[k]!;
				kMax = k;
			}
			if (y < bestMinY) {
				bestMinY = y;
				bestMinX = xs[k]!;
				kMin = k;
			}
		}

		if (curve.kind === "points") {
			for (const [px, py] of curve.points) {
				if (px < s.x.min - 1e-12 || px > s.x.max + 1e-12 || !isValidY(py)) continue;
				if (py > bestMaxY) {
					bestMaxY = py;
					bestMaxX = px;
					kMax = -1;
				}
				if (py < bestMinY) {
					bestMinY = py;
					bestMinX = px;
					kMin = -1;
				}
			}
		}

		const unboundedMax = curve.kind === "expr" && nearAsymptote(ys, kMax);
		const unboundedMin = curve.kind === "expr" && nearAsymptote(ys, kMin);
		if (unboundedMax || unboundedMin) warnings.push(`${curve.label} has no limit near ${s.x.label} = ${sig(unboundedMax ? bestMaxX : bestMinX)}, so it has no ${unboundedMax && unboundedMin ? "peak or lowest point" : unboundedMax ? "peak" : "lowest point"} there.`);
		if (Number.isFinite(bestMaxX)) {
			const peak =
				curve.kind === "expr" && kMax >= 0
					? refineExtremum(f, xs[Math.max(0, kMax - 1)]!, xs[Math.min(SAMPLE_N, kMax + 1)]!, bestMaxX, bestMaxY, true)
					: { x: bestMaxX, y: bestMaxY };
			const trough =
				curve.kind === "expr" && kMin >= 0
					? refineExtremum(f, xs[Math.max(0, kMin - 1)]!, xs[Math.min(SAMPLE_N, kMin + 1)]!, bestMinX, bestMinY, false)
					: { x: bestMinX, y: bestMinY };
			if (!unboundedMax) {
				values[`${prefix}ymax`] = peak.y;
				values[`${prefix}x_at_ymax`] = peak.x;
			}
			if (!unboundedMin) {
				values[`${prefix}ymin`] = trough.y;
				values[`${prefix}x_at_ymin`] = trough.x;
			}
		} else if (ci === 0) {
			warnings.push(`Curve "${curve.label}" has no finite values over the x range.`);
		}

		const roots = findSignChanges(f, xs, ys);
		if (roots.length > 0) {
			values[`${prefix}root`] = roots[0]!;
			const cap = Math.min(roots.length, 10);
			for (let j = 0; j < cap; j++) {
				values[`${prefix}root_${j + 1}`] = roots[j]!;
			}
		}
	});

	if (s.curves.length >= 2) {
		const f0 = fns[0]!;
		const f1 = fns[1]!;
		const diff = (x: number) => f0(x) - f1(x);
		const ys0 = allYs[0]!;
		const ys1 = allYs[1]!;
		const dys = xs.map((_, k) => ys0[k]! - ys1[k]!);
		const crossings = findSignChanges(diff, xs, dys);
		if (crossings.length > 0) {
			const ix = crossings[0]!;
			const y0 = f0(ix);
			const y1 = f1(ix);
			if (isValidY(y0) && isValidY(y1)) {
				values.intersect_x = ix;
				values.intersect_y = (y0 + y1) / 2;
			}
		}
	}

	for (const m of s.marks) {
		const y = fns[m.curve]!(m.x);
		if (isValidY(y)) values[m.key] = y;
		else warnings.push(`Mark "${m.label}" is not finite at ${s.x.label} = ${sig(m.x)}.`);
	}

	if (s.area) {
		const aVal = simpson(fns[s.area.curve]!, s.area.from, s.area.to, 200);
		if (aVal !== undefined && Number.isFinite(aVal)) values.area = aVal;
		else warnings.push(`Could not integrate the shaded area cleanly because the curve is not finite on the interval.`);
	}

	if (s.flywheel) {
		const f0 = fns[0]!;
		const N = 800;
		const span = s.x.max - s.x.min;
		const h = span / N;
		const samples: number[] = [];
		let ok = true;
		for (let j = 0; j <= 2 * N; j++) {
			const y = f0(s.x.min + (j * h) / 2);
			if (!isValidY(y)) {
				ok = false;
				break;
			}
			samples.push(y);
		}
		if (ok) {
			let sum = samples[0]! + samples[2 * N]!;
			for (let j = 1; j < 2 * N; j++) sum += (j % 2 === 1 ? 4 : 2) * samples[j]!;
			const tMean = (sum * (h / 2)) / 3 / span;
			let eCur = 0;
			let eMax = 0;
			let eMin = 0;
			for (let k = 0; k < N; k++) {
				const a = samples[2 * k]! - tMean;
				const m = samples[2 * k + 1]! - tMean;
				const b = samples[2 * k + 2]! - tMean;
				eCur += (h / 6) * (a + 4 * m + b);
				if (eCur > eMax) eMax = eCur;
				if (eCur < eMin) eMin = eCur;
			}
			const perUnit = radiansPer(s.x);
			eMax *= perUnit;
			eMin *= perUnit;
			const dE = eMax - eMin;
			const omega = (s.flywheel.rpm * 2 * Math.PI) / 60;
			const I = dE / (omega * omega * s.flywheel.Cs);
			values.T_mean = tMean;
			values.E_max = eMax;
			values.E_min = eMin;
			values.dE = dE;
			values.I = I;
		} else {
			warnings.push(`Could not compute flywheel energy because curve 0 is not finite over the crank range.`);
		}
	}

	const xu = unitSuffix(s.x.unit);
	const yu = unitSuffix(s.y.unit);
	if (values.ymax !== undefined && values.x_at_ymax !== undefined) {
		lines.push(`peak ${s.y.label} = ${sig(values.ymax)}${yu} at ${s.x.label} = ${sig(values.x_at_ymax)}${xu}`);
	}
	if (values.root !== undefined) {
		lines.push(`crosses zero at ${s.x.label} = ${sig(values.root)}${xu}`);
	}
	if (values.intersect_x !== undefined && values.intersect_y !== undefined) {
		lines.push(`crosses at ${s.x.label} = ${sig(values.intersect_x)}${xu}, ${s.y.label} = ${sig(values.intersect_y)}${yu}`);
	}
	if (values.area !== undefined && s.area) {
		lines.push(`area (${sig(s.area.from)} to ${sig(s.area.to)}) = ${sig(values.area)}`);
	}
	if (values.T_mean !== undefined && values.dE !== undefined && values.I !== undefined) {
		lines.push(`mean torque = ${sig(values.T_mean)}${yu}, ΔE = ${sig(values.dE)} J, I = ${sig(values.I)} kg·m²`);
	}
	for (const m of s.marks) {
		const y = values[m.key];
		if (y !== undefined) lines.push(`${m.label} = ${sig(y)}${yu} at ${s.x.label} = ${sig(m.x)}${xu}`);
	}
	if (!lines.length) {
		lines.push(`${s.curves[0]!.label} over ${s.x.label} = ${sig(s.x.min)}..${sig(s.x.max)}${xu}`);
	}

	return { values, lines, warnings };
}

function computeYRange(s: GraphSpec, allYs: number[][], extras: number[]): { yMin: number; yMax: number } {
	const finite: number[] = [];
	for (const ys of allYs) {
		for (const y of ys) if (isValidY(y)) finite.push(y);
	}
	for (const y of extras) if (isValidY(y)) finite.push(y);

	let lo: number;
	let hi: number;
	if (!finite.length) {
		lo = -1;
		hi = 1;
	} else {
		finite.sort((a, b) => a - b);
		lo = finite[0]!;
		hi = finite[finite.length - 1]!;
		if (finite.length >= 20) {
			const p05 = finite[Math.floor(finite.length * 0.05)]!;
			const p95 = finite[Math.floor(finite.length * 0.95)]!;
			const s90 = p95 - p05;
			if (s90 > 1e-12) {
				const fence = 3 * s90;
				if (hi > p95 + fence) hi = p95 + 0.5 * s90;
				if (lo < p05 - fence) lo = p05 - 0.5 * s90;
			}
		}
	}

	if (s.y.min !== undefined) lo = s.y.min;
	if (s.y.max !== undefined) hi = s.y.max;
	if (hi - lo < 1e-12 && (s.y.min !== undefined || s.y.max !== undefined)) {
		const pad = Math.max(1, Math.abs(lo) * 0.2);
		if (s.y.min === undefined) lo -= pad;
		if (s.y.max === undefined) hi += pad;
	}
	if (hi < lo) hi = lo + 1;

	const nr = niceRange(lo, hi, 5);
	const yMin = s.y.min !== undefined ? s.y.min : nr.lo;
	const yMax = s.y.max !== undefined ? s.y.max : nr.hi;
	return yMax > yMin ? { yMin, yMax } : { yMin: lo, yMax: hi };
}

function clipCurve(
	pts: [number, number][],
	xMin: number,
	xMax: number,
	yMin: number,
	yMax: number,
	X: (x: number) => number,
	Y: (y: number) => number,
): [number, number][][] {
	const pieces: [number, number][][] = [];
	for (const piece of clipPolyline(pts, { x0: xMin, y0: yMin, x1: xMax, y1: yMax }, { maxJumpY: 5 * (yMax - yMin) })) {
		const screen: [number, number][] = [];
		for (const [x, y] of piece) {
			const sx = X(x);
			const sy = Y(y);
			const prev = screen[screen.length - 1];
			if (prev && Math.abs(prev[0] - sx) < 0.05 && Math.abs(prev[1] - sy) < 0.05) continue;
			screen.push([sx, sy]);
		}
		if (screen.length >= 2) pieces.push(screen);
	}
	return pieces;
}

const DASH = ["", "", "stroke-dasharray:8 4;", "stroke-dasharray:8 4;"];
const KLASS = ["body", "curve", "body", "curve"] as const;

export function drawGraph(s: GraphSpec, sol: Solution, theme: Theme, id: string): Figure {
	const sc = new Scene();
	const x0 = 64;
	const W = 384;
	const x1 = x0 + W;
	const H = 236;

	const yAxisLabel = s.y.unit ? `${s.y.label} (${s.y.unit})` : s.y.label;
	const xAxisLabel = s.x.unit ? `${s.x.label} (${s.x.unit})` : s.x.label;

	// Lay out legend / title rows so we know yTop cleanly
	interface LegendItem {
		x: number;
		y: number;
		i: number;
		label: string;
	}
	const legendItems: LegendItem[] = [];
	let yTop = 38;
	const multi = s.curves.length > 1;
	if (multi) {
		let lx = x0;
		let row = 0;
		for (let i = 0; i < s.curves.length; i++) {
			const label = s.curves[i]!.label;
			const w = 24 + label.length * 8.4 + 14;
			if (lx > x0 && lx + w > x1 + 6) {
				row++;
				lx = x0;
			}
			legendItems.push({ x: lx, y: 14 + row * 18, i, label });
			lx += w;
		}
		yTop = 36 + (row + 1) * 18;
	} else if (yAxisLabel.length + s.curves[0]!.label.length > 36) {
		yTop = 52;
	}

	const yBot = yTop + H;
	const xs: number[] = [];
	for (let k = 0; k <= SAMPLE_N; k++) {
		xs.push(s.x.min + ((s.x.max - s.x.min) * k) / SAMPLE_N);
	}
	const fns = s.curves.map((c) => makeEvaluator(c, s.params));
	const allYs = fns.map((f) => xs.map((x) => f(x)));

	const extras: number[] = [];
	for (const m of s.marks) {
		const y = sol.values[m.key];
		if (y !== undefined) extras.push(y);
	}
	if (sol.values.T_mean !== undefined) extras.push(sol.values.T_mean);
	for (const c of s.curves) {
		if (c.kind === "points") {
			for (const [px, py] of c.points) {
				if (px >= s.x.min && px <= s.x.max) extras.push(py);
			}
		}
	}

	const { yMin, yMax } = computeYRange(s, allYs, extras);
	const X = scale(s.x.min, s.x.max, x0, x1);
	const Y = scale(yMin, yMax, yBot, yTop);

	// Legend or single-curve header
	if (multi) {
		for (const item of legendItems) {
			styledLine(sc, item.x, item.y, item.x + 18, item.y, KLASS[item.i]!, `${DASH[item.i]}stroke-width:2.2`);
			sc.text(item.x + 23, item.y, item.label, { anchor: "start", small: true, accent: item.i % 2 === 1 });
		}
		sc.text(x0, yTop - 13, yAxisLabel, { anchor: "start", small: true });
	} else {
		const c0Label = s.curves[0]!.label;
		sc.text(x0, yTop - 13, yAxisLabel, { anchor: "start", small: true });
		if (yTop > 40) sc.text(x0, yTop - 31, c0Label, { anchor: "start", small: true });
		else sc.text(x1, yTop - 13, c0Label, { anchor: "end", small: true });
	}

	// Plot frame, grid, zero lines and ticks
	sc.rect(x0, yTop, W, H, "axis");
	const dotted = "stroke-width:1;stroke-dasharray:1 5";

	const yStep = niceStep(yMax - yMin, 6);
	for (const v of ticks(yMin, yMax, 6)) {
		const py = Y(v);
		if (py > yTop + 1 && py < yBot - 1) styledLine(sc, x0, py, x1, py, "ghost", dotted);
		sc.line(x0 - 4, py, x0, py, "axis");
		sc.text(x0 - 8, py, tickLabel(v, yStep), { anchor: "end", small: true });
	}

	const xStep = niceStep(s.x.max - s.x.min, 6);
	let lastTickX = -Infinity;
	for (const v of ticks(s.x.min, s.x.max, 6)) {
		const px = X(v);
		if (px > x0 + 1 && px < x1 - 1) styledLine(sc, px, yTop, px, yBot, "ghost", dotted);
		sc.line(px, yBot, px, yBot + 5, "axis");
		const txt = tickLabel(v, xStep);
		const minGap = txt.length * 8.4 + 8;
		if (px - lastTickX >= minGap) {
			sc.text(px, yBot + 17, txt, { small: true });
			lastTickX = px;
		}
	}

	if (yMin < 0 && yMax > 0) sc.line(x0, Y(0), x1, Y(0), "thin");
	if (s.x.min < 0 && s.x.max > 0) sc.line(X(0), yTop, X(0), yBot, "thin");
	sc.text((x0 + x1) / 2, yBot + 36, xAxisLabel, { small: true });

	// Shaded area under curve
	if (s.area) {
		const aLo = Math.max(s.x.min, Math.min(s.area.from, s.area.to));
		const aHi = Math.min(s.x.max, Math.max(s.area.from, s.area.to));
		if (aHi > aLo) {
			const fArea = fns[s.area.curve]!;
			const aPts: [number, number][] = [];
			const A_N = 120;
			for (let k = 0; k <= A_N; k++) {
				const x = aLo + ((aHi - aLo) * k) / A_N;
				aPts.push([x, fArea(x)]);
			}
			const yBase = Y(Math.max(yMin, Math.min(yMax, 0)));
			for (const piece of clipCurve(aPts, aLo, aHi, yMin, yMax, X, Y)) {
				const firstX = piece[0]![0];
				const lastX = piece[piece.length - 1]![0];
				sc.poly([[firstX, yBase], ...piece, [lastX, yBase]], "fill", true);
			}
		}
	}

	// Flywheel mean-torque horizontal line
	if (s.flywheel && sol.values.T_mean !== undefined) {
		const tm = sol.values.T_mean;
		if (tm >= yMin && tm <= yMax) {
			const py = Y(tm);
			styledLine(sc, x0, py, x1, py, "ghost", "stroke-width:1.6;stroke-dasharray:6 4");
			const dy = py < yTop + 22 ? 13 : -11;
			sc.text(x1 - 6, py + dy, `mean ${minus(sig(tm))}${unitSuffix(s.y.unit)}`, { anchor: "end", small: true });
		}
	}

	// Curves
	s.curves.forEach((curve, i) => {
		const rawPts: [number, number][] =
			curve.kind === "points" ? curve.points : xs.map((x, k) => [x, allYs[i]![k]!] as [number, number]);
		const pieces = clipCurve(rawPts, s.x.min, s.x.max, yMin, yMax, X, Y);
		for (const piece of pieces) {
			styledPath(sc, piece, KLASS[i]!, `${DASH[i]}stroke-width:2.2`);
		}
	});

	// Peak marker on curve 0
	const placedLabels: [number, number][] = [];
	if (sol.values.ymax !== undefined && sol.values.x_at_ymax !== undefined) {
		const pxVal = sol.values.x_at_ymax;
		const pyVal = sol.values.ymax;
		const coveredByMark = s.marks.some((m) => m.curve === 0 && Math.abs(m.x - pxVal) <= (s.x.max - s.x.min) * 0.02);
		if (!coveredByMark && pxVal >= s.x.min && pxVal <= s.x.max && pyVal >= yMin && pyVal <= yMax) {
			const px = X(pxVal);
			const py = Y(pyVal);
			sc.dot(px, py, 3.8);
			const anchor = px > x1 - 95 ? "end" : px < x0 + 95 ? "start" : "middle";
			const dx = anchor === "end" ? -8 : anchor === "start" ? 8 : 0;
			const dy = py < yTop + 26 ? 15 : -12;
			sc.text(px + dx, py + dy, `peak ${minus(sig(pyVal))}${unitSuffix(s.y.unit)}`, { anchor, small: true });
			placedLabels.push([px + dx, py + dy]);
		}
	}

	// Intersection dot (curves 0 and 1)
	if (sol.values.intersect_x !== undefined && sol.values.intersect_y !== undefined) {
		const ix = sol.values.intersect_x;
		const iy = sol.values.intersect_y;
		if (ix >= s.x.min && ix <= s.x.max && iy >= yMin && iy <= yMax) {
			sc.dot(X(ix), Y(iy), 3.5);
		}
	}

	// Marks as dots with labels
	for (const m of s.marks) {
		const my = sol.values[m.key];
		if (my === undefined || m.x < s.x.min || m.x > s.x.max || my < yMin || my > yMax) continue;
		const px = X(m.x);
		const py = Y(my);
		sc.dot(px, py, 4);
		const anchor = px > x1 - 80 ? "end" : px < x0 + 80 ? "start" : "middle";
		const dx = anchor === "end" ? -8 : anchor === "start" ? 8 : 0;
		let dy = py < yTop + 26 ? 15 : -13;
		if (placedLabels.some(([lx, ly]) => Math.abs(lx - (px + dx)) < 70 && Math.abs(ly - (py + dy)) < 18)) {
			dy = dy < 0 ? 15 : -13;
		}
		sc.text(px + dx, py + dy, `${m.label} (${minus(sig(my))})`, { anchor, small: true, accent: m.curve % 2 === 1 });
		placedLabels.push([px + dx, py + dy]);
	}

	return sc.finish(theme, id);
}

export function graphControls(s: GraphSpec): Control[] {
	return s.params.map((p) => ({
		key: p.name,
		label: p.label,
		min: p.min,
		max: p.max,
		step: p.step,
		value: p.value,
		unit: p.unit,
		try: p.try,
		notice: p.notice,
		goal: p.goal,
	}));
}

export function applyGraph(s: GraphSpec, key: string, v: number): GraphSpec {
	if (!Number.isFinite(v)) return s;
	if (!s.params.some((p) => p.name === key)) return s;
	return {
		...s,
		params: s.params.map((p) => (p.name === key ? { ...p, value: v } : p)),
	};
}

export const graphDef: KindDef<GraphSpec> = {
	kind: "graph",
	parse: parseGraph,
	solve: solveGraph,
	draw: drawGraph,
	controls: graphControls,
	apply: applyGraph,
	summary: "graph: x-y curves from formulas or points with roots, area, marks, flywheel",
	valueNames: ["ymax", "x_at_ymax", "ymin", "x_at_ymin", "root", "root_*", "c1_*", "c2_*", "c3_*", "intersect_x", "intersect_y", "area", "T_mean", "E_max", "E_min", "dE", "I"],
	topics: ["graphs", "functions", "calculus", "curves", "flywheel", "turning moment"],
};

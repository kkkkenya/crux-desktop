/**
 * Digital logic figure `logic`: combinational boolean algebra (expression parser,
 * truth table, Quine-McCluskey minimal SOP & POS, NAND/NOR conversion, K-map with
 * colour-blind-safe patterns, ANSI gate network) and sequential logic (counters
 * and flip-flop timing diagrams with excitation equations).
 */
import { styledPath } from "./plot.ts";
import type { KindDef } from "./registry.ts";
import { Scene, sig } from "./scene.ts";
import type { Control, Figure, Solution, Theme } from "./types.ts";
import { SpecError } from "./types.ts";
import { isObj, num, oneOf, optNum, str } from "./util.ts";
import type { Raw } from "./util.ts";

const MAX_VARS = 6;
const MAX_EXPR_LEN = 256;
const MAX_SEQ_BITS = 4;
const MIN_CLOCK_CYCLES = 2;
const MAX_CLOCK_CYCLES = 16;
const MAX_BRANCH_NODES = 5000;
const MAX_LINES = 6;

const SHOW_OPTIONS = ["gates", "truth", "kmap", "minimal", "nand", "nor"] as const;
export type LogicView = (typeof SHOW_OPTIONS)[number];

const FF_TYPES = ["JK", "D", "T", "SR"] as const;
export type FlipFlopType = (typeof FF_TYPES)[number];

type BoolAst =
	| { op: "const"; val: 0 | 1 }
	| { op: "var"; name: string }
	| { op: "not"; arg: BoolAst }
	| { op: "and" | "or" | "xor"; left: BoolAst; right: BoolAst };

export interface CombLogicSpec {
	kind: "logic";
	mode: "comb";
	expr?: string;
	ast?: BoolAst;
	vars: string[];
	minterms?: number[];
	dontCare: number[];
	show: LogicView[];
	probe?: number;
}

export interface SeqCounterSpec {
	type: "counter";
	ff: FlipFlopType;
	n: number;
	mode: "up" | "down";
	mod: number;
	edge: "rising" | "falling";
}

export interface SeqCustomSpec {
	type: "custom";
	ff: FlipFlopType;
	n: 1;
	inputs: Record<string, string>;
	edge: "rising" | "falling";
}

export interface SeqLogicSpec {
	kind: "logic";
	mode: "seq";
	seq: SeqCounterSpec | SeqCustomSpec;
	clock: number;
	init: number;
}

export type LogicSpec = CombLogicSpec | SeqLogicSpec;

// ---------------------------------------------------------------------------
// Dedicated Boolean Expression Parser (no eval / Function)
// Tokens: A-Z, 0, 1, ', ¬, !, ~, ·, *, &, ∧, +, |, ∨, ⊕, ^, (, )
// ---------------------------------------------------------------------------

type TokKind = "VAR" | "CONST" | "NOT_PRE" | "NOT_POST" | "AND" | "OR" | "XOR" | "LP" | "RP" | "EOF";
interface Token {
	kind: TokKind;
	text: string;
}

function tokenizeBool(src: string): Token[] {
	if (src.length > MAX_EXPR_LEN) {
		throw new SpecError(`"expr" is too long (at most ${MAX_EXPR_LEN} characters).`);
	}
	const out: Token[] = [];
	for (let i = 0; i < src.length; i++) {
		const ch = src[i]!;
		if (/\s/.test(ch)) continue;
		if (ch >= "A" && ch <= "Z") {
			out.push({ kind: "VAR", text: ch });
		} else if (ch === "0" || ch === "1") {
			out.push({ kind: "CONST", text: ch });
		} else if (ch === "'" || ch === "\u2019") {
			out.push({ kind: "NOT_POST", text: "'" });
		} else if (ch === "¬" || ch === "!" || ch === "~") {
			out.push({ kind: "NOT_PRE", text: ch });
		} else if (ch === "·" || ch === "*" || ch === "&" || ch === "∧") {
			out.push({ kind: "AND", text: ch });
		} else if (ch === "+" || ch === "|" || ch === "∨") {
			out.push({ kind: "OR", text: ch });
		} else if (ch === "⊕" || ch === "^") {
			out.push({ kind: "XOR", text: ch });
		} else if (ch === "(") {
			out.push({ kind: "LP", text: ch });
		} else if (ch === ")") {
			out.push({ kind: "RP", text: ch });
		} else {
			throw new SpecError(`Unknown symbol "${ch}" in "expr".`);
		}
	}
	out.push({ kind: "EOF", text: "" });
	return out;
}

function parseBoolExpr(src: string): { ast: BoolAst; usedVars: string[] } {
	const toks = tokenizeBool(src);
	if (toks[0]!.kind === "EOF") throw new SpecError(`"expr" cannot be empty.`);
	let pos = 0;
	const used = new Set<string>();
	const peek = () => toks[pos]!;
	const next = () => toks[pos++]!;

	const startsFactor = (k: TokKind) => k === "VAR" || k === "CONST" || k === "NOT_PRE" || k === "LP";

	function parseOr(): BoolAst {
		let left = parseXor();
		while (peek().kind === "OR") {
			next();
			left = { op: "or", left, right: parseXor() };
		}
		return left;
	}

	function parseXor(): BoolAst {
		let left = parseAnd();
		while (peek().kind === "XOR") {
			next();
			left = { op: "xor", left, right: parseAnd() };
		}
		return left;
	}

	function parseAnd(): BoolAst {
		let left = parseUnary();
		while (peek().kind === "AND" || startsFactor(peek().kind)) {
			if (peek().kind === "AND") next();
			left = { op: "and", left, right: parseUnary() };
		}
		return left;
	}

	function parseUnary(): BoolAst {
		if (peek().kind === "NOT_PRE") {
			next();
			return { op: "not", arg: parseUnary() };
		}
		return parsePostfix();
	}

	function parsePostfix(): BoolAst {
		let node = parsePrimary();
		while (peek().kind === "NOT_POST") {
			next();
			node = { op: "not", arg: node };
		}
		return node;
	}

	function parsePrimary(): BoolAst {
		const t = peek();
		if (t.kind === "VAR") {
			next();
			used.add(t.text);
			return { op: "var", name: t.text };
		}
		if (t.kind === "CONST") {
			next();
			return { op: "const", val: t.text === "1" ? 1 : 0 };
		}
		if (t.kind === "LP") {
			next();
			const inner = parseOr();
			if (peek().kind !== "RP") throw new SpecError(`Unmatched "(" in "expr".`);
			next();
			return inner;
		}
		if (t.kind === "EOF") throw new SpecError(`Unexpected end of "expr".`);
		throw new SpecError(`Unexpected token "${t.text}" in "expr".`);
	}

	const ast = parseOr();
	if (peek().kind !== "EOF") {
		throw new SpecError(`Unexpected token "${peek().text}" in "expr".`);
	}
	return { ast, usedVars: [...used].sort() };
}

function evalBoolAst(ast: BoolAst, env: Record<string, 0 | 1>): 0 | 1 {
	switch (ast.op) {
		case "const":
			return ast.val;
		case "var":
			return env[ast.name] ?? 0;
		case "not":
			return evalBoolAst(ast.arg, env) === 1 ? 0 : 1;
		case "and":
			return evalBoolAst(ast.left, env) === 1 && evalBoolAst(ast.right, env) === 1 ? 1 : 0;
		case "or":
			return evalBoolAst(ast.left, env) === 1 || evalBoolAst(ast.right, env) === 1 ? 1 : 0;
		case "xor":
			return evalBoolAst(ast.left, env) !== evalBoolAst(ast.right, env) ? 1 : 0;
	}
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

function parseVarList(raw: unknown): string[] {
	if (!Array.isArray(raw) || raw.length === 0) {
		throw new SpecError(`"vars" must be a non-empty list of single uppercase variable letters like ["A","B","C"].`);
	}
	if (raw.length > MAX_VARS) {
		throw new SpecError(`"vars" has ${raw.length} variables; at most ${MAX_VARS} variables are supported for minimisation.`);
	}
	const out: string[] = [];
	const seen = new Set<string>();
	for (const v of raw) {
		if (typeof v !== "string" || !/^[A-Z]$/.test(v)) {
			throw new SpecError(`"vars" entries must be single uppercase letters A-Z, got ${JSON.stringify(v)}.`);
		}
		if (seen.has(v)) throw new SpecError(`"vars" contains duplicate variable "${v}".`);
		seen.add(v);
		out.push(v);
	}
	return out;
}

function parseIndexList(raw: unknown, key: string, maxVal: number): number[] {
	if (!Array.isArray(raw)) throw new SpecError(`"${key}" must be a list of integers.`);
	const seen = new Set<number>();
	const out: number[] = [];
	for (const v of raw) {
		if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > maxVal) {
			throw new SpecError(`"${key}" entries must be integers from 0 to ${maxVal}, got ${JSON.stringify(v)}.`);
		}
		if (!seen.has(v)) {
			seen.add(v);
			out.push(v);
		}
	}
	out.sort((a, b) => a - b);
	return out;
}

function parseBitString(raw: unknown, key: string): string {
	if (typeof raw !== "string" || raw.length === 0 || !/^[01]+$/.test(raw)) {
		throw new SpecError(`"${key}" must be a non-empty binary string of 0 and 1, got ${JSON.stringify(raw)}.`);
	}
	if (raw.length > MAX_CLOCK_CYCLES) {
		throw new SpecError(`"${key}" has ${raw.length} bits; at most ${MAX_CLOCK_CYCLES} clock cycles are supported.`);
	}
	return raw;
}

function parseSeqSpec(raw: Raw): SeqLogicSpec {
	let seqRaw: Raw = {};
	if (raw.seq !== undefined && raw.seq !== null) {
		if (!isObj(raw.seq)) throw new SpecError(`"seq" must be an object describing the flip-flop or counter.`);
		seqRaw = raw.seq;
	}
	const rawInputs = seqRaw.inputs !== undefined ? seqRaw.inputs : raw.inputs;
	const ff = oneOf(seqRaw, "ff", FF_TYPES, "JK");
	const edge = oneOf(seqRaw, "edge", ["rising", "falling"] as const, "rising");

	const hasInputs = rawInputs !== undefined && rawInputs !== null;
	const type = oneOf(seqRaw, "type", ["counter", "custom"] as const, hasInputs ? "custom" : "counter");

	if (type === "custom" || hasInputs) {
		if (!isObj(rawInputs)) {
			throw new SpecError(`"inputs" must be an object of binary strings (e.g. {"J":"0101","K":"0011"}).`);
		}
		const n = optNum(seqRaw, "n", { min: 1, max: 1 });
		if (n !== undefined && n !== 1) {
			throw new SpecError(`"seq.n" must be 1 for custom flip-flop input timing.`);
		}
		const requiredKeys: readonly string[] =
			ff === "JK" ? ["J", "K"] : ff === "SR" ? ["S", "R"] : ff === "D" ? ["D"] : ["T"];
		const inputs: Record<string, string> = {};
		for (const k of Object.keys(rawInputs)) {
			if (!requiredKeys.includes(k)) {
				throw new SpecError(`"inputs" key "${k}" is inconsistent with flip-flop type "${ff}" (expected ${requiredKeys.join(", ")}).`);
			}
		}
		let expectedLen = -1;
		for (const k of requiredKeys) {
			if (rawInputs[k] === undefined) {
				throw new SpecError(`"inputs.${k}" is required for a ${ff} flip-flop.`);
			}
			const bits = parseBitString(rawInputs[k], `inputs.${k}`);
			if (expectedLen === -1) expectedLen = bits.length;
			else if (bits.length !== expectedLen) {
				throw new SpecError(`"inputs" bit strings must have the same length (${requiredKeys.join(" and ")} differ).`);
			}
			inputs[k] = bits;
		}
		if (ff === "SR") {
			for (let i = 0; i < expectedLen; i++) {
				if (inputs.S![i] === "1" && inputs.R![i] === "1") {
					throw new SpecError(`"inputs" has forbidden S=1, R=1 state at clock cycle ${i + 1}.`);
				}
			}
		}
		const clock = optNum(raw, "clock", { min: 1, max: expectedLen }) ?? expectedLen;
		if (!Number.isInteger(clock)) throw new SpecError(`"clock" must be an integer.`);
		const init = num(raw, "init", { min: 0, max: 1, def: 0 });
		if (!Number.isInteger(init)) throw new SpecError(`"init" must be 0 or 1.`);
		return {
			kind: "logic",
			mode: "seq",
			seq: { type: "custom", ff, n: 1, inputs, edge },
			clock,
			init,
		};
	}

	const n = num(seqRaw, "n", { min: 1, max: MAX_SEQ_BITS, def: 3 });
	if (!Number.isInteger(n)) throw new SpecError(`"seq.n" must be an integer between 1 and ${MAX_SEQ_BITS}.`);
	const maxStates = 1 << n;
	const mod = num(seqRaw, "mod", { min: 2, max: maxStates, def: maxStates });
	if (!Number.isInteger(mod)) {
		throw new SpecError(`"seq.mod" must be an integer between 2 and ${maxStates} for ${n} flip-flops.`);
	}
	const mode = oneOf(seqRaw, "mode", ["up", "down"] as const, "up");
	const clock = num(raw, "clock", { min: MIN_CLOCK_CYCLES, max: MAX_CLOCK_CYCLES, def: Math.min(mod + 2, 10) });
	if (!Number.isInteger(clock)) throw new SpecError(`"clock" must be an integer between ${MIN_CLOCK_CYCLES} and ${MAX_CLOCK_CYCLES}.`);
	const init = num(raw, "init", { min: 0, max: mod - 1, def: 0 });
	if (!Number.isInteger(init)) throw new SpecError(`"init" must be an integer from 0 to ${mod - 1}.`);
	return {
		kind: "logic",
		mode: "seq",
		seq: { type: "counter", ff, n, mode, mod, edge },
		clock,
		init,
	};
}

export function parseLogic(raw: Raw): LogicSpec {
	const hasSeq = raw.seq !== undefined || raw.inputs !== undefined;
	const hasExpr = raw.expr !== undefined;
	const hasMinterms = raw.minterms !== undefined;

	if (hasSeq && (hasExpr || hasMinterms)) {
		throw new SpecError(`Specify either sequential ("seq"/"inputs") or combinational ("expr"/"minterms"), not both.`);
	}
	if (hasSeq) return parseSeqSpec(raw);

	if (!hasExpr && !hasMinterms) {
		throw new SpecError(`Specify "expr", "minterms", or "seq" for a logic figure.`);
	}
	if (hasExpr && hasMinterms) {
		throw new SpecError(`Specify either "expr" or "minterms", not both.`);
	}

	let expr: string | undefined;
	let ast: BoolAst | undefined;
	let vars: string[];
	let minterms: number[] | undefined;

	if (hasExpr) {
		expr = str(raw, "expr");
		const parsed = parseBoolExpr(expr);
		ast = parsed.ast;
		if (raw.vars !== undefined) {
			vars = parseVarList(raw.vars);
			for (const uv of parsed.usedVars) {
				if (!vars.includes(uv)) {
					throw new SpecError(`Variable "${uv}" in "expr" is not listed in "vars" (${vars.join(", ")}).`);
				}
			}
		} else {
			if (parsed.usedVars.length === 0) {
				throw new SpecError(`"vars" is required when "expr" has no variables.`);
			}
			if (parsed.usedVars.length > MAX_VARS) {
				throw new SpecError(`"expr" uses ${parsed.usedVars.length} variables; at most ${MAX_VARS} are supported for minimisation.`);
			}
			vars = parsed.usedVars;
		}
	} else {
		vars = parseVarList(raw.vars);
		minterms = parseIndexList(raw.minterms, "minterms", (1 << vars.length) - 1);
	}

	const maxIdx = (1 << vars.length) - 1;
	const dontCare = raw.dont_care !== undefined ? parseIndexList(raw.dont_care, "dont_care", maxIdx) : [];
	if (minterms) {
		const mSet = new Set(minterms);
		for (const d of dontCare) {
			if (mSet.has(d)) {
				throw new SpecError(`Index ${d} appears in both "minterms" and "dont_care".`);
			}
		}
	}

	let show: LogicView[];
	if (raw.show !== undefined) {
		if (!Array.isArray(raw.show) || raw.show.length === 0) {
			throw new SpecError(`"show" must be a non-empty list of views (${SHOW_OPTIONS.join(", ")}).`);
		}
		show = raw.show.map((s) => {
			if (typeof s !== "string" || !(SHOW_OPTIONS as readonly string[]).includes(s)) {
				throw new SpecError(`"show" entries must be one of ${SHOW_OPTIONS.join(", ")}, got ${JSON.stringify(s)}.`);
			}
			return s as LogicView;
		});
	} else {
		show = vars.length >= 2 && vars.length <= 4 ? ["kmap", "gates"] : ["gates"];
	}

	const probe = optNum(raw, "probe", { min: 0, max: maxIdx });
	return {
		kind: "logic",
		mode: "comb",
		expr,
		ast,
		vars,
		minterms,
		dontCare,
		show,
		probe: probe !== undefined ? Math.round(probe) : undefined,
	};
}

// ---------------------------------------------------------------------------
// Quine-McCluskey Minimiser (exact for n <= 6)
// ---------------------------------------------------------------------------

interface Implicant {
	bits: number;
	mask: number; // 1 = don't-care bit
	literals: number;
}

function popcount(x: number): number {
	let c = 0;
	let v = x >>> 0;
	while (v) {
		v &= v - 1;
		c++;
	}
	return c;
}

function covers(imp: Implicant, m: number): boolean {
	return (m & ~imp.mask) === imp.bits;
}

function quineMcCluskey(nVars: number, ones: number[], dontCares: number[]): Implicant[] {
	if (ones.length === 0) return [];
	const allCount = 1 << nVars;
	if (ones.length + dontCares.length === allCount) {
		return [{ bits: 0, mask: allCount - 1, literals: 0 }];
	}

	const startSet = [...new Set([...ones, ...dontCares])];
	let current = new Map<string, Implicant>();
	for (const m of startSet) {
		current.set(`${m}:0`, { bits: m, mask: 0, literals: nVars });
	}

	const primes = new Map<string, Implicant>();

	for (let step = 0; step < nVars; step++) {
		const groups = new Map<number, Implicant[]>();
		for (const imp of current.values()) {
			const pc = popcount(imp.bits);
			const arr = groups.get(pc) ?? [];
			arr.push(imp);
			groups.set(pc, arr);
		}
		const used = new Set<string>();
		const nextMap = new Map<string, Implicant>();

		for (const [pc, g0] of groups.entries()) {
			const g1 = groups.get(pc + 1);
			if (!g1) continue;
			for (const a of g0) {
				for (const b of g1) {
					if (a.mask !== b.mask) continue;
					const diff = a.bits ^ b.bits;
					if (diff !== 0 && (diff & (diff - 1)) === 0) {
						used.add(`${a.bits}:${a.mask}`);
						used.add(`${b.bits}:${b.mask}`);
						const nMask = a.mask | diff;
						const nBits = a.bits & ~nMask;
						const key = `${nBits}:${nMask}`;
						if (!nextMap.has(key)) {
							nextMap.set(key, { bits: nBits, mask: nMask, literals: nVars - popcount(nMask) });
						}
					}
				}
			}
		}

		for (const [k, imp] of current.entries()) {
			if (!used.has(k)) primes.set(k, imp);
		}
		if (nextMap.size === 0) break;
		current = nextMap;
	}
	for (const [k, imp] of current.entries()) primes.set(k, imp);

	// Keep only PIs covering at least one required minterm
	const piList = [...primes.values()].filter((pi) => ones.some((m) => covers(pi, m)));
	piList.sort((a, b) => a.literals - b.literals || a.bits - b.bits || a.mask - b.mask);

	// Essential prime implicants
	const chosen: Implicant[] = [];
	const covered = new Set<number>();

	let progress = true;
	while (progress) {
		progress = false;
		for (const m of ones) {
			if (covered.has(m)) continue;
			const covering = piList.filter((pi) => covers(pi, m));
			if (covering.length === 1) {
				const epi = covering[0]!;
				if (!chosen.includes(epi)) {
					chosen.push(epi);
					for (const x of ones) if (covers(epi, x)) covered.add(x);
					progress = true;
				}
			}
		}
	}

	const remMinterms = ones.filter((m) => !covered.has(m));
	if (remMinterms.length === 0) return chosen;

	// Branch-and-bound for remaining uncovered minterms (exact minimum terms, then literals)
	const remPIs = piList.filter((pi) => !chosen.includes(pi) && remMinterms.some((m) => covers(pi, m)));
	let bestSet: Implicant[] | null = null;
	let bestTerms = Infinity;
	let bestLits = Infinity;
	let nodes = 0;

	function search(uncovered: number[], picked: Implicant[], litCount: number) {
		nodes++;
		if (nodes > MAX_BRANCH_NODES) return;
		if (picked.length > bestTerms || (picked.length === bestTerms && litCount >= bestLits)) return;
		if (uncovered.length === 0) {
			bestTerms = picked.length;
			bestLits = litCount;
			bestSet = [...picked];
			return;
		}
		// Pick the uncovered minterm with the fewest covering PIs
		let pivot = uncovered[0]!;
		let pivotOpts: Implicant[] = [];
		let minOpts = Infinity;
		for (const m of uncovered) {
			const opts = remPIs.filter((pi) => covers(pi, m));
			if (opts.length < minOpts) {
				minOpts = opts.length;
				pivot = m;
				pivotOpts = opts;
			}
		}
		void pivot;
		for (const pi of pivotOpts) {
			const nextUncov = uncovered.filter((m) => !covers(pi, m));
			picked.push(pi);
			search(nextUncov, picked, litCount + pi.literals);
			picked.pop();
		}
	}

	search(remMinterms, [], 0);
	if (bestSet) return [...chosen, ...bestSet];
	// Greedy fallback if node budget exceeded
	const left = new Set(remMinterms);
	while (left.size > 0) {
		let bestPi = remPIs[0]!;
		let bestGain = -1;
		for (const pi of remPIs) {
			let gain = 0;
			for (const m of left) if (covers(pi, m)) gain++;
			if (gain > bestGain) {
				bestGain = gain;
				bestPi = pi;
			}
		}
		chosen.push(bestPi);
		for (const m of [...left]) if (covers(bestPi, m)) left.delete(m);
	}
	return chosen;
}

function formatSopTerm(imp: Implicant, vars: string[]): string {
	const n = vars.length;
	const lits: string[] = [];
	for (let i = 0; i < n; i++) {
		const bitPos = n - 1 - i;
		if ((imp.mask >> bitPos) & 1) continue;
		const val = (imp.bits >> bitPos) & 1;
		lits.push(val === 1 ? vars[i]! : `${vars[i]}'`);
	}
	return lits.length === 0 ? "1" : lits.join("·");
}

function formatPosTerm(imp: Implicant, vars: string[]): string {
	const n = vars.length;
	const lits: string[] = [];
	for (let i = 0; i < n; i++) {
		const bitPos = n - 1 - i;
		if ((imp.mask >> bitPos) & 1) continue;
		const val = (imp.bits >> bitPos) & 1;
		// De Morgan dual: 0 -> A, 1 -> A'
		lits.push(val === 0 ? vars[i]! : `${vars[i]}'`);
	}
	if (lits.length === 0) return "0";
	return lits.length === 1 ? lits[0]! : `(${lits.join(" + ")})`;
}

function formatSopExpr(imps: Implicant[], vars: string[]): string {
	if (imps.length === 0) return "0";
	return imps.map((imp) => formatSopTerm(imp, vars)).join(" + ");
}

function formatPosExpr(imps: Implicant[], vars: string[]): string {
	if (imps.length === 0) return "1";
	return imps.map((imp) => formatPosTerm(imp, vars)).join("·");
}

function formatNandOnly(sop: Implicant[], vars: string[]): string {
	if (sop.length === 0) return "0";
	if (sop.length === 1 && sop[0]!.literals === 0) return "1";
	if (sop.length === 1) {
		const t = formatSopTerm(sop[0]!, vars);
		return sop[0]!.literals === 1 ? t : `((${t})')'`;
	}
	const parts = sop.map((imp) => {
		const t = formatSopTerm(imp, vars);
		return imp.literals === 1 ? (t.endsWith("'") ? t.slice(0, -1) : `${t}'`) : `(${t})'`;
	});
	return `(${parts.join("·")})'`;
}

function formatNorOnly(pos: Implicant[], vars: string[]): string {
	if (pos.length === 0) return "1";
	if (pos.length === 1 && pos[0]!.literals === 0) return "0";
	if (pos.length === 1) {
		const t = formatPosTerm(pos[0]!, vars);
		return pos[0]!.literals === 1 ? t : `(${t}')'`;
	}
	const parts = pos.map((imp) => {
		const t = formatPosTerm(imp, vars);
		return imp.literals === 1 ? (t.endsWith("'") ? t.slice(0, -1) : `${t}'`) : `${t}'`;
	});
	return `(${parts.join(" + ")})'`;
}

function countSopGates(sop: Implicant[], vars: string[]): number {
	if (sop.length === 0) return 0;
	if (sop.length === 1 && sop[0]!.literals === 0) return 0;
	const n = vars.length;
	const negatedVars = new Set<number>();
	let andGates = 0;
	for (const imp of sop) {
		if (imp.literals >= 2) andGates++;
		for (let i = 0; i < n; i++) {
			const bitPos = n - 1 - i;
			if (!((imp.mask >> bitPos) & 1) && !((imp.bits >> bitPos) & 1)) {
				negatedVars.add(i);
			}
		}
	}
	const orGates = sop.length >= 2 ? 1 : 0;
	return negatedVars.size + andGates + orGates;
}

// ---------------------------------------------------------------------------
// Internal Solved Representations
// ---------------------------------------------------------------------------

interface CombSolved {
	mode: "comb";
	vars: string[];
	table: (0 | 1 | "X")[];
	ones: number[];
	dontCares: number[];
	sop: Implicant[];
	pos: Implicant[];
	sopText: string;
	posText: string;
	nandText: string;
	norText: string;
	nTerms: number;
	nLiterals: number;
	nGates: number;
}

interface SeqSolved {
	mode: "seq";
	states: number[];
	ff: FlipFlopType;
	nBits: number;
	excitations: string[];
	bitNames: string[];
}

function solveCombInternal(s: CombLogicSpec): CombSolved {
	const n = s.vars.length;
	const total = 1 << n;
	const dcSet = new Set(s.dontCare);
	const table: (0 | 1 | "X")[] = [];
	const ones: number[] = [];
	const zeros: number[] = [];

	if (s.ast) {
		for (let idx = 0; idx < total; idx++) {
			if (dcSet.has(idx)) {
				table.push("X");
				continue;
			}
			const env: Record<string, 0 | 1> = {};
			for (let i = 0; i < n; i++) {
				env[s.vars[i]!] = ((idx >> (n - 1 - i)) & 1) as 0 | 1;
			}
			const v = evalBoolAst(s.ast, env);
			table.push(v);
			if (v === 1) ones.push(idx);
			else zeros.push(idx);
		}
	} else {
		const mSet = new Set(s.minterms ?? []);
		for (let idx = 0; idx < total; idx++) {
			if (dcSet.has(idx)) {
				table.push("X");
			} else if (mSet.has(idx)) {
				table.push(1);
				ones.push(idx);
			} else {
				table.push(0);
				zeros.push(idx);
			}
		}
	}

	const sop = quineMcCluskey(n, ones, s.dontCare);
	const pos = quineMcCluskey(n, zeros, s.dontCare);
	const nTerms = sop.length;
	const nLiterals = sop.reduce((acc, imp) => acc + imp.literals, 0);
	const nGates = countSopGates(sop, s.vars);

	return {
		mode: "comb",
		vars: s.vars,
		table,
		ones,
		dontCares: s.dontCare,
		sop,
		pos,
		sopText: formatSopExpr(sop, s.vars),
		posText: formatPosExpr(pos, s.vars),
		nandText: formatNandOnly(sop, s.vars),
		norText: formatNorOnly(pos, s.vars),
		nTerms,
		nLiterals,
		nGates,
	};
}

function solveSeqInternal(s: SeqLogicSpec): SeqSolved {
	const states: number[] = [s.init];
	const excitations: string[] = [];

	if (s.seq.type === "custom") {
		const { ff, inputs } = s.seq;
		let q = s.init;
		for (let k = 0; k < s.clock; k++) {
			if (ff === "JK") {
				const j = inputs.J![k] === "1" ? 1 : 0;
				const kk = inputs.K![k] === "1" ? 1 : 0;
				q = j === 0 && kk === 0 ? q : j === 0 && kk === 1 ? 0 : j === 1 && kk === 0 ? 1 : 1 - q;
			} else if (ff === "D") {
				q = inputs.D![k] === "1" ? 1 : 0;
			} else if (ff === "T") {
				const t = inputs.T![k] === "1" ? 1 : 0;
				q = t === 1 ? 1 - q : q;
			} else {
				const sv = inputs.S![k] === "1" ? 1 : 0;
				const rv = inputs.R![k] === "1" ? 1 : 0;
				q = sv === 1 ? 1 : rv === 1 ? 0 : q;
			}
			states.push(q);
		}
		return { mode: "seq", states, ff, nBits: 1, excitations, bitNames: ["Q"] };
	}

	const { ff, n, mode, mod } = s.seq;
	const nextState = (st: number) => (mode === "up" ? (st + 1) % mod : (st - 1 + mod) % mod);
	let cur = s.init;
	for (let k = 0; k < s.clock; k++) {
		cur = nextState(cur);
		states.push(cur);
	}

	// Build excitation equations for each bit Q_{n-1}..Q_0
	const bitNames: string[] = [];
	for (let i = 0; i < n; i++) bitNames.push(`Q${n - 1 - i}`);
	const total = 1 << n;
	const unused: number[] = [];
	for (let st = mod; st < total; st++) unused.push(st);

	for (let bit = n - 1; bit >= 0; bit--) {
		const qLabel = `Q${bit}`;
		if (ff === "D") {
			const ones: number[] = [];
			for (let st = 0; st < mod; st++) {
				if ((nextState(st) >> bit) & 1) ones.push(st);
			}
			const imp = quineMcCluskey(n, ones, unused);
			excitations.push(`D${bit} = ${formatSopExpr(imp, bitNames)}`);
		} else if (ff === "T") {
			const ones: number[] = [];
			for (let st = 0; st < mod; st++) {
				const q0 = (st >> bit) & 1;
				const q1 = (nextState(st) >> bit) & 1;
				if (q0 !== q1) ones.push(st);
			}
			const imp = quineMcCluskey(n, ones, unused);
			excitations.push(`T${bit} = ${formatSopExpr(imp, bitNames)}`);
		} else if (ff === "JK") {
			const jOnes: number[] = [];
			const jDc: number[] = [...unused];
			const kOnes: number[] = [];
			const kDc: number[] = [...unused];
			for (let st = 0; st < mod; st++) {
				const q0 = (st >> bit) & 1;
				const q1 = (nextState(st) >> bit) & 1;
				if (q0 === 0) {
					if (q1 === 1) jOnes.push(st);
					kDc.push(st);
				} else {
					jDc.push(st);
					if (q1 === 0) kOnes.push(st);
				}
			}
			const jImp = quineMcCluskey(n, jOnes, jDc);
			const kImp = quineMcCluskey(n, kOnes, kDc);
			excitations.push(`${qLabel}: J${bit} = ${formatSopExpr(jImp, bitNames)}, K${bit} = ${formatSopExpr(kImp, bitNames)}`);
		} else {
			const sOnes: number[] = [];
			const sDc: number[] = [...unused];
			const rOnes: number[] = [];
			const rDc: number[] = [...unused];
			for (let st = 0; st < mod; st++) {
				const q0 = (st >> bit) & 1;
				const q1 = (nextState(st) >> bit) & 1;
				if (q0 === 0 && q1 === 1) sOnes.push(st);
				else if (q0 === 1 && q1 === 1) sDc.push(st);
				if (q0 === 1 && q1 === 0) rOnes.push(st);
				else if (q0 === 0 && q1 === 0) rDc.push(st);
			}
			const sImp = quineMcCluskey(n, sOnes, sDc);
			const rImp = quineMcCluskey(n, rOnes, rDc);
			excitations.push(`${qLabel}: S${bit} = ${formatSopExpr(sImp, bitNames)}, R${bit} = ${formatSopExpr(rImp, bitNames)}`);
		}
	}

	return { mode: "seq", states, ff, nBits: n, excitations, bitNames };
}

// ---------------------------------------------------------------------------
// solveLogic
// ---------------------------------------------------------------------------

export function solveLogic(s: LogicSpec): Solution {
	const values: Record<string, number> = {};
	const lines: string[] = [];
	const warnings: string[] = [];

	if (s.mode === "comb") {
		const res = solveCombInternal(s);
		for (let i = 0; i < res.table.length; i++) {
			const v = res.table[i]!;
			if (v !== "X") values[`m_${i}`] = v;
		}
		values.n_minterms = res.ones.length;
		values.n_terms = res.nTerms;
		values.n_literals = res.nLiterals;
		values.n_gates = res.nGates;
		values.n_pos_terms = res.pos.length;

		const mList = res.ones.length <= 16 ? res.ones.join(",") : `${res.ones.slice(0, 12).join(",")},…`;
		const dcStr = res.dontCares.length ? ` + d(${res.dontCares.join(",")})` : "";
		lines.push(`MSB first (${res.vars.join(",")}): Σm(${mList})${dcStr}`);
		lines.push(`Minimal SOP: F = ${res.sopText} (${sig(res.nTerms)} terms, ${sig(res.nLiterals)} literals, ${sig(res.nGates)} gates)`);
		lines.push(`Minimal POS: F = ${res.posText}`);
		lines.push(`NAND-only: F = ${res.nandText}`);
		lines.push(`NOR-only: F = ${res.norText}`);
		if (s.show.includes("kmap") && (s.vars.length < 2 || s.vars.length > 4)) {
			warnings.push(`K-map is only drawn for 2 to 4 variables (got ${s.vars.length}).`);
		}
		return { values, lines: lines.slice(0, MAX_LINES), warnings };
	}

	const res = solveSeqInternal(s);
	for (let k = 0; k < res.states.length; k++) {
		values[`state_${k}`] = res.states[k]!;
	}
	values.n_states = s.seq.type === "counter" ? s.seq.mod : 2;

	const edgeWord = s.seq.edge === "rising" ? "Rising-edge" : "Falling-edge";
	if (s.seq.type === "counter") {
		const seqPreview = res.states.slice(0, Math.min(res.states.length, 9)).join("→");
		lines.push(`${edgeWord} ${s.seq.n}-bit ${s.seq.ff} mod-${s.seq.mod} ${s.seq.mode} counter (${res.bitNames[0]} MSB): ${seqPreview}`);
		for (const eq of res.excitations) lines.push(eq);
	} else {
		const inSummary = Object.entries(s.seq.inputs)
			.map(([k, v]) => `${k}=${v.slice(0, s.clock)}`)
			.join(", ");
		lines.push(`${edgeWord} ${s.seq.ff} flip-flop (Q0 = ${s.init}): ${inSummary}`);
		lines.push(`Q sequence: ${res.states.join("→")}`);
	}
	return { values, lines: lines.slice(0, MAX_LINES), warnings };
}

// ---------------------------------------------------------------------------
// Drawing Helpers (Scene-only, Theme colours only, phone-width <= 560)
// ---------------------------------------------------------------------------

const GRAY2 = [0, 1];
const GRAY4 = [0, 1, 3, 2];

function clipLabel(text: string, maxChars: number): string {
	return text.length <= maxChars ? text : `${text.slice(0, maxChars - 1)}…`;
}

function groupStyle(idx: number, theme: Theme): string {
	const styles = [
		`stroke:${theme.accent};stroke-width:2;fill:none`,
		`stroke:${theme.fg};stroke-width:1.8;stroke-dasharray:6 3;fill:none`,
		`stroke:${theme.accent};stroke-width:2;stroke-dasharray:2 2.5;fill:none`,
		`stroke:${theme.muted};stroke-width:1.8;stroke-dasharray:7 3 2 3;fill:none`,
	];
	return styles[idx % styles.length]!;
}

/** Find contiguous spans (handling wrap-around [0, n-1]) for a set of sorted indices in 0..len-1. */
function axisSpans(indices: number[], len: number): { start: number; end: number; wrapLeft: boolean; wrapRight: boolean }[] {
	if (indices.length === 0) return [];
	if (indices.length === len) return [{ start: 0, end: len - 1, wrapLeft: false, wrapRight: false }];
	if (len === 4 && indices.length === 2 && indices[0] === 0 && indices[1] === 3) {
		return [
			{ start: 0, end: 0, wrapLeft: true, wrapRight: false },
			{ start: 3, end: 3, wrapLeft: false, wrapRight: true },
		];
	}
	return [{ start: indices[0]!, end: indices[indices.length - 1]!, wrapLeft: false, wrapRight: false }];
}

function drawLoopBox(
	sc: Scene,
	x0: number,
	y0: number,
	x1: number,
	y1: number,
	wrapL: boolean,
	wrapR: boolean,
	wrapT: boolean,
	wrapB: boolean,
	style: string,
) {
	if (!wrapL && !wrapR && !wrapT && !wrapB) {
		styledPath(
			sc,
			[
				[x0, y0],
				[x1, y0],
				[x1, y1],
				[x0, y1],
				[x0, y0],
			],
			"curve",
			style,
		);
		return;
	}
	// Draw open-sided bracket edges for wrap-around cells
	if (!wrapT) styledPath(sc, [[x0, y0], [x1, y0]], "curve", style);
	if (!wrapB) styledPath(sc, [[x0, y1], [x1, y1]], "curve", style);
	if (!wrapL) styledPath(sc, [[x0, y0], [x0, y1]], "curve", style);
	if (!wrapR) styledPath(sc, [[x1, y0], [x1, y1]], "curve", style);
}

function drawKmap(sc: Scene, res: CombSolved, topY: number, theme: Theme, probe?: number): number {
	const n = res.vars.length;
	if (n < 2 || n > 4) return topY;

	const rowVars = n === 4 ? 2 : 1;
	const colVars = n - rowVars;
	const rowCodes = rowVars === 2 ? GRAY4 : GRAY2;
	const colCodes = colVars === 2 ? GRAY4 : GRAY2;
	const rows = rowCodes.length;
	const cols = colCodes.length;

	const cellW = 44;
	const cellH = 32;
	const gridX = 64;
	const titleY = topY + 10;
	sc.text(gridX, titleY, `K-Map (${res.vars.slice(0, rowVars).join("")}\\${res.vars.slice(rowVars).join("")})`, {
		anchor: "start",
	});

	const gridY = titleY + 34;
	const gridW = cols * cellW;
	const gridH = rows * cellH;

	// Column headers
	for (let c = 0; c < cols; c++) {
		const lbl = colCodes[c]!.toString(2).padStart(colVars, "0");
		sc.text(gridX + (c + 0.5) * cellW, gridY - 14, lbl, { small: true });
	}
	// Row headers
	for (let r = 0; r < rows; r++) {
		const lbl = rowCodes[r]!.toString(2).padStart(rowVars, "0");
		sc.text(gridX - 12, gridY + (r + 0.5) * cellH, lbl, { anchor: "end", small: true });
	}

	// Grid frame & inner lines
	sc.rect(gridX, gridY, gridW, gridH, "body");
	for (let c = 1; c < cols; c++) sc.line(gridX + c * cellW, gridY, gridX + c * cellW, gridY + gridH, "thin");
	for (let r = 1; r < rows; r++) sc.line(gridX, gridY + r * cellH, gridX + gridW, gridY + r * cellH, "thin");

	// Cell values
	for (let r = 0; r < rows; r++) {
		for (let c = 0; c < cols; c++) {
			const idx = (rowCodes[r]! << colVars) | colCodes[c]!;
			const val = res.table[idx]!;
			const cx = gridX + (c + 0.5) * cellW;
			const cy = gridY + (r + 0.5) * cellH;
			if (probe === idx) {
				sc.rect(gridX + c * cellW + 2, gridY + r * cellH + 2, cellW - 4, cellH - 4, "fill");
			}
			sc.text(cx, cy, String(val), { small: true, accent: val === 1 });
		}
	}

	// K-map group loops (colour + dash pattern for colour-blind accessibility)
	const legendX = gridX + gridW + 20;
	let legendY = gridY + 12;
	res.sop.forEach((imp, gi) => {
		const rIdx: number[] = [];
		const cIdx: number[] = [];
		for (let r = 0; r < rows; r++) {
			for (let c = 0; c < cols; c++) {
				const idx = (rowCodes[r]! << colVars) | colCodes[c]!;
				if (covers(imp, idx)) {
					if (!rIdx.includes(r)) rIdx.push(r);
					if (!cIdx.includes(c)) cIdx.push(c);
				}
			}
		}
		rIdx.sort((a, b) => a - b);
		cIdx.sort((a, b) => a - b);
		const pad = 4 + (gi % 3) * 2.5;
		const style = groupStyle(gi, theme);
		const rSpans = axisSpans(rIdx, rows);
		const cSpans = axisSpans(cIdx, cols);

		for (const rs of rSpans) {
			for (const cs of cSpans) {
				const bx0 = gridX + cs.start * cellW + (cs.wrapLeft ? 0 : pad);
				const bx1 = gridX + (cs.end + 1) * cellW - (cs.wrapRight ? 0 : pad);
				const by0 = gridY + rs.start * cellH + (rs.wrapLeft ? 0 : pad);
				const by1 = gridY + (rs.end + 1) * cellH - (rs.wrapRight ? 0 : pad);
				drawLoopBox(sc, bx0, by0, bx1, by1, cs.wrapLeft, cs.wrapRight, rs.wrapLeft, rs.wrapRight, style);
			}
		}

		// Legend entry on the right
		styledPath(sc, [[legendX, legendY], [legendX + 20, legendY]], "curve", style);
		sc.text(legendX + 26, legendY, clipLabel(formatSopTerm(imp, res.vars), 16), { anchor: "start", small: true });
		legendY += 20;
	});

	return Math.max(gridY + gridH, legendY) + 18;
}

// ANSI gate primitives
function drawNotGate(sc: Scene, x: number, y: number) {
	sc.poly(
		[
			[x, y - 9],
			[x + 18, y],
			[x, y + 9],
		],
		"body",
		true,
	);
	sc.circle(x + 21.5, y, 3.5, "body");
}

function drawAndGate(sc: Scene, x: number, y: number, inverted = false) {
	const r = 13;
	const bodyW = 16;
	sc.poly(
		[
			[x + bodyW, y - r],
			[x, y - r],
			[x, y + r],
			[x + bodyW, y + r],
		],
		"body",
	);
	sc.arc(x + bodyW, y, r, -90, 90, "body");
	if (inverted) sc.circle(x + bodyW + r + 3.5, y, 3.5, "body");
}

function drawOrGate(sc: Scene, x: number, y: number, inverted = false) {
	const h = 14;
	const pts: [number, number][] = [
		[x, y - h],
		[x + 12, y - h],
		[x + 24, y - h * 0.55],
		[x + 32, y],
		[x + 24, y + h * 0.55],
		[x + 12, y + h],
		[x, y + h],
		[x + 6, y + h * 0.45],
		[x + 7.5, y],
		[x + 6, y - h * 0.45],
	];
	sc.poly(pts, "body", true);
	if (inverted) sc.circle(x + 35.5, y, 3.5, "body");
}

function drawGates(sc: Scene, res: CombSolved, topY: number, kind: "sop" | "nand" | "nor"): number {
	const titlePrefix = kind === "nand" ? "NAND-only" : kind === "nor" ? "NOR-only" : "Minimal SOP";
	const exprStr = kind === "nand" ? res.nandText : kind === "nor" ? res.norText : res.sopText;
	const titleY = topY + 10;
	sc.text(16, titleY, clipLabel(`${titlePrefix}: F = ${exprStr}`, 48), { anchor: "start" });

	const terms = kind === "nor" ? res.pos : res.sop;
	const baseY = titleY + 28;

	// Constant 0 or 1
	if (terms.length === 0 || (terms.length === 1 && terms[0]!.literals === 0)) {
		const constVal = kind === "nor" ? (terms.length === 0 ? "1" : "0") : terms.length === 0 ? "0" : "1";
		sc.text(44, baseY + 12, constVal, { anchor: "end", small: true });
		sc.line(52, baseY + 12, 180, baseY + 12, "body");
		sc.text(188, baseY + 12, "F", { anchor: "start", accent: true });
		return baseY + 34;
	}

	const n = res.vars.length;
	const isNand = kind === "nand";
	const isNor = kind === "nor";

	// Determine which variables need inverters
	const needInv = new Set<number>();
	for (const imp of terms) {
		for (let i = 0; i < n; i++) {
			const bitPos = n - 1 - i;
			if ((imp.mask >> bitPos) & 1) continue;
			const bitVal = (imp.bits >> bitPos) & 1;
			// In SOP/NAND: bit 0 is complemented; in POS/NOR: bit 1 is complemented
			if ((!isNor && bitVal === 0) || (isNor && bitVal === 1)) needInv.add(i);
		}
	}

	const inSpacing = 26;
	const gateSpacing = 40;
	const inX = 32;
	const notX = 76;
	const busStartX = 118;
	const layer1X = 186;
	const layer2X = 286;
	const outX = 342;

	// Draw input labels and vertical bus rails
	const varY: number[] = [];
	const varBusX: number[] = [];
	const invBusX: number[] = [];
	let curBusX = busStartX;

	const totalH = Math.max(n * inSpacing, terms.length * gateSpacing);
	const busBottomY = baseY + totalH;

	for (let i = 0; i < n; i++) {
		const y = baseY + i * inSpacing + 10;
		varY.push(y);
		sc.text(inX - 6, y, res.vars[i]!, { anchor: "end", small: true });
		varBusX.push(curBusX);
		sc.line(inX, y, curBusX, y, "thin");
		curBusX += 8;

		if (needInv.has(i)) {
			drawNotGate(sc, notX, y);
			sc.line(inX + 18, y, notX, y, "thin");
			sc.dot(inX + 18, y, 2.2);
			invBusX.push(curBusX);
			sc.line(notX + 25, y, curBusX, y, "thin");
			curBusX += 8;
		} else {
			invBusX.push(-1);
		}
	}

	// Draw vertical rails down to the lowest tap
	const railMaxY = Math.max(baseY + (terms.length - 1) * gateSpacing + 28, baseY + (n - 1) * inSpacing + 16);
	for (let i = 0; i < n; i++) {
		sc.line(varBusX[i]!, varY[i]!, varBusX[i]!, railMaxY, "thin");
		if (invBusX[i]! > 0) sc.line(invBusX[i]!, varY[i]!, invBusX[i]!, railMaxY, "thin");
	}

	// Layer 1: Product (AND/NAND) or Sum (OR/NOR) gates
	const termOutPts: [number, number][] = [];
	const g1X = Math.max(layer1X, curBusX + 14);
	const g2X = g1X + 94;
	const finalOutX = g2X + 56;

	for (let ti = 0; ti < terms.length; ti++) {
		const imp = terms[ti]!;
		const gy = baseY + ti * gateSpacing + 16;
		const taps: { railX: number }[] = [];
		for (let i = 0; i < n; i++) {
			const bitPos = n - 1 - i;
			if ((imp.mask >> bitPos) & 1) continue;
			const bitVal = (imp.bits >> bitPos) & 1;
			const useInv = (!isNor && bitVal === 0) || (isNor && bitVal === 1);
			taps.push({ railX: useInv ? invBusX[i]! : varBusX[i]! });
		}

		if (taps.length === 1) {
			// Direct wire through
			const rx = taps[0]!.railX;
			sc.dot(rx, gy, 2.2);
			sc.line(rx, gy, g1X + 34, gy, "body");
			termOutPts.push([g1X + 34, gy]);
		} else {
			if (isNor) drawOrGate(sc, g1X, gy, true);
			else drawAndGate(sc, g1X, gy, isNand);
			const span = 20;
			for (let k = 0; k < taps.length; k++) {
				const py = gy - span / 2 + (span * k) / Math.max(1, taps.length - 1);
				const rx = taps[k]!.railX;
				sc.dot(rx, py, 2.2);
				sc.line(rx, py, g1X + (isNor ? 5 : 0), py, "thin");
			}
			const ox = isNor ? g1X + 39 : isNand ? g1X + 36 : g1X + 29;
			termOutPts.push([ox, gy]);
		}
	}

	// Layer 2: Final combining gate (if >= 2 terms)
	if (terms.length === 1) {
		const [ox, oy] = termOutPts[0]!;
		sc.line(ox, oy, Math.min(outX, ox + 50), oy, "body");
		sc.text(Math.min(outX, ox + 50) + 8, oy, "F", { anchor: "start", accent: true });
	} else {
		const midY = (termOutPts[0]![1] + termOutPts[termOutPts.length - 1]![1]) / 2;
		if (isNand) drawAndGate(sc, g2X, midY, true);
		else if (isNor) drawOrGate(sc, g2X, midY, true);
		else drawOrGate(sc, g2X, midY, false);

		const span = 20;
		for (let ti = 0; ti < termOutPts.length; ti++) {
			const [ox, oy] = termOutPts[ti]!;
			const py = midY - span / 2 + (span * ti) / Math.max(1, termOutPts.length - 1);
			const jogX = ox + 14 + (ti % 3) * 6;
			sc.poly(
				[
					[ox, oy],
					[jogX, oy],
					[jogX, py],
					[g2X + (isNand ? 0 : 5), py],
				],
				"thin",
			);
		}
		const outStart = isNand ? g2X + 36 : isNor ? g2X + 39 : g2X + 32;
		sc.line(outStart, midY, finalOutX, midY, "body");
		sc.text(finalOutX + 8, midY, "F", { anchor: "start", accent: true });
	}

	return Math.max(busBottomY, railMaxY) + 22;
}

function drawTruthTable(sc: Scene, res: CombSolved, topY: number, probe?: number): number {
	const n = res.vars.length;
	const maxRows = Math.min(res.table.length, 16);
	const colW = 34;
	const rowH = 20;
	const startX = 24;
	const titleY = topY + 10;
	sc.text(startX, titleY, n <= 4 ? "Truth Table" : "Truth Table (first 16 rows)", { anchor: "start" });

	const tableY = titleY + 18;
	const headers = ["m", ...res.vars, "F"];
	const totalW = headers.length * colW;

	// Header row
	for (let c = 0; c < headers.length; c++) {
		sc.text(startX + (c + 0.5) * colW, tableY + rowH / 2, headers[c]!, { small: true });
	}
	sc.line(startX, tableY + rowH, startX + totalW, tableY + rowH, "body");

	// Data rows
	for (let r = 0; r < maxRows; r++) {
		const ry = tableY + (r + 1) * rowH;
		if (probe === r) {
			sc.rect(startX, ry, totalW, rowH, "fill");
		}
		sc.text(startX + 0.5 * colW, ry + rowH / 2, String(r), { small: true });
		for (let i = 0; i < n; i++) {
			const b = (r >> (n - 1 - i)) & 1;
			sc.text(startX + (i + 1.5) * colW, ry + rowH / 2, String(b), { small: true });
		}
		const fv = res.table[r]!;
		sc.text(startX + (n + 1.5) * colW, ry + rowH / 2, String(fv), { small: true, accent: fv === 1 });
		if (r < maxRows - 1) sc.line(startX, ry + rowH, startX + totalW, ry + rowH, "thin");
	}

	sc.rect(startX, tableY, totalW, (maxRows + 1) * rowH, "body");
	for (let c = 1; c < headers.length; c++) {
		sc.line(startX + c * colW, tableY, startX + c * colW, tableY + (maxRows + 1) * rowH, "thin");
	}
	return tableY + (maxRows + 1) * rowH + 18;
}

function drawTimingDiagram(sc: Scene, s: SeqLogicSpec, res: SeqSolved): void {
	const numCycles = s.clock;
	const leftX = 52;
	const waveW = 340;
	const cw = waveW / numCycles;
	const rowH = 34;
	const waveH = 18;

	const title =
		s.seq.type === "counter"
			? `Mod-${s.seq.mod} ${s.seq.mode === "up" ? "Up" : "Down"} Counter (${s.seq.n}-bit ${s.seq.ff})`
			: `${s.seq.ff} Flip-Flop Timing (${s.seq.edge} edge)`;
	sc.text(leftX, 12, title, { anchor: "start" });

	const startY = 38;
	const signals: { label: string; bits: number[]; isClock?: boolean; accent?: boolean }[] = [];
	signals.push({ label: "CLK", bits: [], isClock: true });

	if (s.seq.type === "custom") {
		for (const [k, strBits] of Object.entries(s.seq.inputs)) {
			const arr: number[] = [];
			for (let c = 0; c < numCycles; c++) arr.push(strBits[c] === "1" ? 1 : 0);
			signals.push({ label: k, bits: arr });
		}
		signals.push({ label: "Q", bits: res.states.slice(0, numCycles), accent: true });
	} else {
		for (let i = 0; i < res.nBits; i++) {
			const bitPos = res.nBits - 1 - i;
			const arr: number[] = [];
			for (let c = 0; c < numCycles; c++) arr.push((res.states[c]! >> bitPos) & 1);
			signals.push({ label: res.bitNames[i]!, bits: arr, accent: i === 0 });
		}
	}

	const totalH = signals.length * rowH + (s.seq.type === "counter" ? 28 : 0);

	// Vertical clock-edge guide lines and cycle numbers
	const labelEvery = cw < 20 ? 2 : 1;
	for (let c = 0; c <= numCycles; c++) {
		const x = leftX + c * cw;
		if (c > 0 && c < numCycles) {
			sc.line(x, startY - 4, x, startY + totalH - 6, "ghost");
		}
		if (c < numCycles && c % labelEvery === 0) {
			sc.text(x + cw / 2, startY - 12, String(c), { small: true });
		}
	}

	// Draw each waveform row
	for (let ri = 0; ri < signals.length; ri++) {
		const sigRow = signals[ri]!;
		const yTop = startY + ri * rowH;
		const yBot = yTop + waveH;
		sc.text(leftX - 8, (yTop + yBot) / 2, sigRow.label, { anchor: "end", small: true, accent: sigRow.accent });

		if (sigRow.isClock) {
			const pts: [number, number][] = [];
			const rising = s.seq.edge === "rising";
			for (let c = 0; c < numCycles; c++) {
				const x0 = leftX + c * cw;
				const xm = x0 + cw * 0.5;
				const x1 = x0 + cw;
				const yFirst = rising ? yBot : yTop;
				const ySecond = rising ? yTop : yBot;
				if (c === 0) pts.push([x0, yFirst]);
				else pts.push([x0, yFirst]);
				pts.push([xm, yFirst], [xm, ySecond], [x1, ySecond]);
			}
			sc.poly(pts, "body");
		} else {
			const pts: [number, number][] = [];
			for (let c = 0; c < numCycles; c++) {
				const x0 = leftX + c * cw;
				const x1 = x0 + cw;
				const y = sigRow.bits[c] === 1 ? yTop : yBot;
				if (c === 0) pts.push([x0, y]);
				else pts.push([x0, y]);
				pts.push([x1, y]);
			}
			sc.poly(pts, sigRow.accent ? "curve" : "body");
		}
	}

	// State bus row at bottom for counters
	if (s.seq.type === "counter") {
		const busY = startY + signals.length * rowH;
		const busH = 22;
		sc.text(leftX - 8, busY + busH / 2, "State", { anchor: "end", small: true, accent: true });
		for (let c = 0; c < numCycles; c++) {
			const x0 = leftX + c * cw;
			sc.rect(x0, busY, cw, busH, "thin");
			if (c % labelEvery === 0) {
				sc.text(x0 + cw / 2, busY + busH / 2, String(res.states[c]!), { small: true, accent: true });
			}
		}
	}
}

export function drawLogic(s: LogicSpec, _sol: Solution, theme: Theme, id: string): Figure {
	const sc = new Scene();
	if (s.mode === "seq") {
		const res = solveSeqInternal(s);
		drawTimingDiagram(sc, s, res);
		return sc.finish(theme, id);
	}

	const res = solveCombInternal(s);
	let y = 0;
	const drawn = new Set<string>();
	for (const view of s.show) {
		if (view === "kmap" && !drawn.has("kmap") && res.vars.length >= 2 && res.vars.length <= 4) {
			y = drawKmap(sc, res, y, theme, s.probe);
			drawn.add("kmap");
		} else if ((view === "gates" || view === "minimal") && !drawn.has("gates")) {
			y = drawGates(sc, res, y, "sop");
			drawn.add("gates");
		} else if (view === "nand" && !drawn.has("nand")) {
			y = drawGates(sc, res, y, "nand");
			drawn.add("nand");
		} else if (view === "nor" && !drawn.has("nor")) {
			y = drawGates(sc, res, y, "nor");
			drawn.add("nor");
		} else if (view === "truth" && !drawn.has("truth")) {
			y = drawTruthTable(sc, res, y, s.probe);
			drawn.add("truth");
		}
	}
	if (drawn.size === 0) {
		drawGates(sc, res, 0, "sop");
	}
	return sc.finish(theme, id);
}

// ---------------------------------------------------------------------------
// Interactive Sliders (at most 3, bounded so every position solves)
// ---------------------------------------------------------------------------

export function logicControls(s: LogicSpec): Control[] {
	if (s.mode === "comb") {
		const maxIdx = (1 << s.vars.length) - 1;
		return [
			{
				key: "probe",
				label: "Input row",
				min: 0,
				max: maxIdx,
				step: 1,
				value: s.probe ?? 0,
				unit: "",
				choices: Array.from({ length: maxIdx + 1 }, (_, m) => s.vars.map((v, i) => `${v}=${(m >> (s.vars.length - 1 - i)) & 1}`).join(" ")),
			},
		];
	}
	if (s.seq.type === "counter") {
		const out: Control[] = [];
		const maxMod = 1 << s.seq.n;
		if (maxMod > 2) {
			out.push({
				key: "mod",
				label: "Counts before it restarts",
				min: 2,
				max: maxMod,
				step: 1,
				value: s.seq.mod,
				unit: "",
			});
		}
		return out;
	}
	return [
		{
			key: "init",
			label: "Starting Q0",
			min: 0,
			max: 1,
			step: 1,
			value: s.init,
			unit: "",
			choices: ["0", "1"],
		},
	];
}

export function applyLogic(s: LogicSpec, key: string, v: number): LogicSpec {
	const iv = Math.round(v);
	if (s.mode === "comb" && key === "probe") {
		const maxIdx = (1 << s.vars.length) - 1;
		return { ...s, probe: Math.max(0, Math.min(maxIdx, iv)) };
	}
	if (s.mode === "seq") {
		if (key === "clock" && s.seq.type === "counter") {
			return { ...s, clock: Math.max(MIN_CLOCK_CYCLES, Math.min(MAX_CLOCK_CYCLES, iv)) };
		}
		if (key === "mod" && s.seq.type === "counter") {
			const maxMod = 1 << s.seq.n;
			const mod = Math.max(2, Math.min(maxMod, iv));
			// one full count plus one clock, so the restart is always in the picture
			return { ...s, seq: { ...s.seq, mod }, init: Math.min(s.init, mod - 1), clock: Math.max(MIN_CLOCK_CYCLES, Math.min(MAX_CLOCK_CYCLES, mod + 1)) };
		}
		if (key === "init") {
			const maxInit = s.seq.type === "counter" ? s.seq.mod - 1 : 1;
			return { ...s, init: Math.max(0, Math.min(maxInit, iv)) };
		}
	}
	return s;
}

// ---------------------------------------------------------------------------
// Registry Entry
// ---------------------------------------------------------------------------

export const logicDef: KindDef<LogicSpec> = {
	kind: "logic",
	parse: parseLogic,
	solve: solveLogic,
	draw: drawLogic,
	controls: logicControls,
	apply: applyLogic,
	summary: "logic: boolean algebra, truth tables, K-maps, ANSI gates, and sequential timing",
	valueNames: ["m_*", "n_minterms", "n_terms", "n_literals", "n_gates", "n_pos_terms", "state_*", "n_states"],
	topics: [
		"digital logic",
		"boolean algebra",
		"truth table",
		"karnaugh map",
		"k-map",
		"quine-mccluskey",
		"logic gates",
		"nand",
		"nor",
		"flip-flop",
		"counter",
		"sequential logic",
		"timing diagram",
	],
};

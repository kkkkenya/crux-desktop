/**
 * Safe mathematical expression compiler for the `graph` figure kind.
 * Parses a formula with recursive descent into a small AST and evaluates it
 * without eval or new Function. Throws SpecError for anything invalid.
 */
import { SpecError } from "./types.ts";

export interface CompiledExpr {
	evaluate(values: Record<string, number>): number;
}

const MAX_CHARS = 160;
const MAX_DEPTH = 16;
const MAX_NODES = 64;
const ALLOWED_RE = /^[0-9.a-zA-Z_+\-*/^(),\s]+$/;

interface FnDef {
	arity: number;
	fn: (...args: number[]) => number;
}

const degToRad = (d: number) => (d * Math.PI) / 180;

const CONSTS: Record<string, number> = Object.assign(Object.create(null), {
	pi: Math.PI,
	e: Math.E,
});

const FUNCS: Record<string, FnDef> = Object.assign(Object.create(null), {
	sin: { arity: 1, fn: Math.sin },
	cos: { arity: 1, fn: Math.cos },
	tan: { arity: 1, fn: Math.tan },
	asin: { arity: 1, fn: Math.asin },
	acos: { arity: 1, fn: Math.acos },
	atan: { arity: 1, fn: Math.atan },
	sinh: { arity: 1, fn: Math.sinh },
	cosh: { arity: 1, fn: Math.cosh },
	tanh: { arity: 1, fn: Math.tanh },
	exp: { arity: 1, fn: Math.exp },
	ln: { arity: 1, fn: Math.log },
	log10: { arity: 1, fn: Math.log10 },
	sqrt: { arity: 1, fn: Math.sqrt },
	abs: { arity: 1, fn: Math.abs },
	sign: { arity: 1, fn: Math.sign },
	floor: { arity: 1, fn: Math.floor },
	ceil: { arity: 1, fn: Math.ceil },
	sind: { arity: 1, fn: (x: number) => Math.sin(degToRad(x)) },
	cosd: { arity: 1, fn: (x: number) => Math.cos(degToRad(x)) },
	tand: { arity: 1, fn: (x: number) => Math.tan(degToRad(x)) },
	step: { arity: 1, fn: (x: number) => (Number.isNaN(x) ? NaN : x >= 0 ? 1 : 0) },
	ramp: { arity: 1, fn: (x: number) => Math.max(0, x) },
	atan2: { arity: 2, fn: Math.atan2 },
	min: { arity: 2, fn: (a: number, b: number) => Math.min(a, b) },
	max: { arity: 2, fn: (a: number, b: number) => Math.max(a, b) },
	clamp: { arity: 3, fn: (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v)) },
});

export function isFunctionName(name: string): boolean {
	return FUNCS[name] !== undefined;
}

type Token =
	| { type: "num"; value: number }
	| { type: "ident"; value: string }
	| { type: "op"; value: "+" | "-" | "*" | "/" | "^" }
	| { type: "lparen" }
	| { type: "rparen" }
	| { type: "comma" };

function tokenize(src: string): Token[] {
	const tokens: Token[] = [];
	let i = 0;
	while (i < src.length) {
		const ch = src[i]!;
		if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
			i++;
			continue;
		}
		if ((ch >= "0" && ch <= "9") || (ch === "." && i + 1 < src.length && src[i + 1]! >= "0" && src[i + 1]! <= "9")) {
			let j = i;
			let hasDot = false;
			while (j < src.length) {
				const c = src[j]!;
				if (c >= "0" && c <= "9") j++;
				else if (c === "." && !hasDot) {
					hasDot = true;
					j++;
				} else break;
			}
			if (src[j] === ".") throw new SpecError(`invalid number in "${src}".`);
			if (j < src.length && (src[j] === "e" || src[j] === "E")) {
				let k = j + 1;
				if (k < src.length && (src[k] === "+" || src[k] === "-")) k++;
				if (k < src.length && src[k]! >= "0" && src[k]! <= "9") {
					while (k < src.length && src[k]! >= "0" && src[k]! <= "9") k++;
					j = k;
				}
			}
			const raw = src.slice(i, j);
			const value = Number(raw);
			if (!Number.isFinite(value)) throw new SpecError(`number "${raw}" is out of range in "${src}".`);
			tokens.push({ type: "num", value });
			i = j;
			continue;
		}
		if ((ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_") {
			let j = i + 1;
			while (j < src.length) {
				const c = src[j]!;
				if ((c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || (c >= "0" && c <= "9") || c === "_") j++;
				else break;
			}
			tokens.push({ type: "ident", value: src.slice(i, j) });
			i = j;
			continue;
		}
		if (ch === "+" || ch === "-" || ch === "*" || ch === "/" || ch === "^") {
			tokens.push({ type: "op", value: ch });
			i++;
			continue;
		}
		if (ch === "(") {
			tokens.push({ type: "lparen" });
			i++;
			continue;
		}
		if (ch === ")") {
			tokens.push({ type: "rparen" });
			i++;
			continue;
		}
		if (ch === ",") {
			tokens.push({ type: "comma" });
			i++;
			continue;
		}
		throw new SpecError(`unexpected "${ch}" in "${src}".`);
	}
	return tokens;
}

type Node =
	| { kind: "num"; value: number }
	| { kind: "var"; name: string }
	| { kind: "neg"; arg: Node }
	| { kind: "bin"; op: "+" | "-" | "*" | "/" | "^"; left: Node; right: Node }
	| { kind: "call"; def: FnDef; args: Node[] };

function evalNode(node: Node, values: Record<string, number>): number {
	switch (node.kind) {
		case "num":
			return node.value;
		case "var": {
			if (!Object.prototype.hasOwnProperty.call(values, node.name)) return NaN;
			const v = values[node.name];
			return typeof v === "number" ? v : NaN;
		}
		case "neg":
			return -evalNode(node.arg, values);
		case "bin": {
			const a = evalNode(node.left, values);
			const b = evalNode(node.right, values);
			switch (node.op) {
				case "+":
					return a + b;
				case "-":
					return a - b;
				case "*":
					return a * b;
				case "/":
					return a / b;
				case "^":
					return a ** b;
			}
		}
		case "call": {
			const args = node.args.map((arg) => evalNode(arg, values));
			return node.def.fn(...args);
		}
	}
}

export function compileExpr(src: string, vars: string[]): CompiledExpr {
	if (typeof src !== "string") throw new SpecError("formula must be text.");
	const trimmed = src.trim();
	if (!trimmed) throw new SpecError("formula is empty.");
	if (src.length > MAX_CHARS) throw new SpecError(`formula is too long (${src.length} characters; max ${MAX_CHARS}).`);
	if (!ALLOWED_RE.test(src)) throw new SpecError(`formula "${trimmed}" contains an unsupported character.`);

	const tokens = tokenize(trimmed);
	if (!tokens.length) throw new SpecError("formula is empty.");

	const allowedVars: Record<string, true> = Object.create(null);
	for (const v of vars) allowedVars[v] = true;

	let pos = 0;
	let depth = 0;
	let nodes = 0;

	const peek = (): Token | undefined => tokens[pos];
	const next = (): Token | undefined => tokens[pos++];

	const addNode = <T extends Node>(node: T): T => {
		nodes++;
		if (nodes > MAX_NODES) throw new SpecError(`formula is too complex (more than ${MAX_NODES} operations).`);
		return node;
	};

	const enterDepth = () => {
		depth++;
		if (depth > MAX_DEPTH) throw new SpecError(`formula is nested too deeply (max depth ${MAX_DEPTH}).`);
	};

	const leaveDepth = () => {
		depth--;
	};

	const parseAddSub = (): Node => {
		let left = parseMulDiv();
		while (true) {
			const t = peek();
			if (t?.type === "op" && (t.value === "+" || t.value === "-")) {
				next();
				const right = parseMulDiv();
				left = addNode({ kind: "bin", op: t.value, left, right });
			} else break;
		}
		return left;
	};

	const parseMulDiv = (): Node => {
		let left = parseUnary();
		while (true) {
			const t = peek();
			if (!t) break;
			if (t.type === "op" && (t.value === "*" || t.value === "/")) {
				next();
				const right = parseUnary();
				left = addNode({ kind: "bin", op: t.value, left, right });
			} else if (t.type === "ident" || t.type === "lparen") {
				const right = parsePower();
				left = addNode({ kind: "bin", op: "*", left, right });
			} else break;
		}
		return left;
	};

	const parseUnary = (): Node => {
		const t = peek();
		if (t?.type === "op" && (t.value === "+" || t.value === "-")) {
			next();
			enterDepth();
			const arg = parseUnary();
			leaveDepth();
			return t.value === "-" ? addNode({ kind: "neg", arg }) : arg;
		}
		return parsePower();
	};

	const parsePower = (): Node => {
		const base = parsePrimary();
		const t = peek();
		if (t?.type === "op" && t.value === "^") {
			next();
			enterDepth();
			const exp = parseUnary();
			leaveDepth();
			return addNode({ kind: "bin", op: "^", left: base, right: exp });
		}
		return base;
	};

	const parsePrimary = (): Node => {
		const t = next();
		if (!t) throw new SpecError(`formula "${trimmed}" ends unexpectedly.`);
		if (t.type === "num") return addNode({ kind: "num", value: t.value });
		if (t.type === "lparen") {
			enterDepth();
			const inner = parseAddSub();
			const close = next();
			if (close?.type !== "rparen") throw new SpecError(`missing ")" in "${trimmed}".`);
			leaveDepth();
			return inner;
		}
		if (t.type === "ident") {
			const name = t.value;
			const fnDef = FUNCS[name];
			if (fnDef !== undefined) {
				if (peek()?.type !== "lparen") throw new SpecError(`function "${name}" needs parentheses in "${trimmed}".`);
				next(); // consume "("
				enterDepth();
				const args: Node[] = [];
				if (peek()?.type !== "rparen") {
					args.push(parseAddSub());
					while (peek()?.type === "comma") {
						next();
						args.push(parseAddSub());
					}
				}
				const close = next();
				if (close?.type !== "rparen") throw new SpecError(`missing ")" after "${name}(..." in "${trimmed}".`);
				leaveDepth();
				if (args.length !== fnDef.arity) {
					const w = fnDef.arity === 1 ? "1 argument" : `${fnDef.arity} arguments`;
					throw new SpecError(`"${name}" takes ${w}, got ${args.length} in "${trimmed}".`);
				}
				return addNode({ kind: "call", def: fnDef, args });
			}
			if (allowedVars[name] === true) return addNode({ kind: "var", name });
			const c = CONSTS[name];
			if (c !== undefined) return addNode({ kind: "num", value: c });
			throw new SpecError(`unknown name "${name}" in "${trimmed}".`);
		}
		throw new SpecError(`unexpected syntax in "${trimmed}".`);
	};

	const ast = parseAddSub();
	if (pos < tokens.length) throw new SpecError(`unexpected trailing syntax in "${trimmed}".`);
	return {
		evaluate(values: Record<string, number>): number {
			return evalNode(ast, values);
		},
	};
}

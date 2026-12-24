/** Method of sections, done by the student: every check the tool makes is held against the solver. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { analyze, parseFbd, runFbd, solve } from "../lib/mechanics/index.ts";
import type { TrussSpec } from "../lib/mechanics/truss.ts";
import { bodyForces, checkAnswer, checkCut, checkForces, checkTerm, crossed, equationsFor, forceChoices, judge, sidesOf, termsOf, workingLines } from "../lib/mechanics/truss-cut.ts";

const BRIDGE = {
	kind: "truss", nodes: { A: [0, 0], B: [4, 0], C: [8, 0], D: [12, 0], E: [4, 3], F: [8, 3] },
	members: ["AB", "BC", "CD", "AE", "BE", "EF", "BF", "CF", "DF"], supports: { A: "pin", D: "roller" },
	loads: [{ node: "B", Fy: -20 }, { node: "C", Fy: -10 }],
};
/** Sloping top chord: the two chords meet outside the truss. */
const SLOPED = {
	kind: "truss", nodes: { A: [0, 0], B: [4, 0], C: [8, 0], D: [12, 0], E: [4, 3], F: [8, 4] },
	members: ["AB", "BC", "CD", "AE", "BE", "EF", "BF", "CF", "DF"], supports: { A: "pin", D: "roller" },
	loads: [{ node: "B", Fy: -20 }, { node: "C", Fx: 6, Fy: -10 }],
};
const spec = (o: object) => {
	const r = parseFbd(JSON.stringify(o));
	assert.ok(r.ok, r.ok ? "" : r.error);
	return r.parsed.spec as TrussSpec;
};

describe("the cut", () => {
	const s = spec(BRIDGE);
	it("takes a cut right across the truss through the wanted member", () => {
		assert.equal(checkCut(s, ["EF", "BF", "BC"], "BC").ok, true);
	});
	it("says what is wrong with a cut that will not work", () => {
		assert.match(checkCut(s, [], "BC").note, /Cut/);
		assert.match(checkCut(s, ["AB", "AE"], "BC").note, /BC/);
		assert.match(checkCut(s, ["EF", "BC"], "BC").note, /still joined/);
		assert.match(checkCut(s, ["EF", "BF", "BC", "CD"], "BC").note, /CD/);
	});
	it("refuses a cut whose three equations cannot give the wanted member", () => {
		// round joint F: four unknowns, and no one equation leaves only BF
		const r = checkCut(s, ["EF", "BF", "CF", "DF"], "BF");
		assert.equal(r.ok, false);
		assert.match(r.note, /4 /);
	});
	it("finds the members a drawn line crosses", () => {
		assert.deepEqual(crossed(s, [6, 5], [6, -2]).sort(), ["BC", "BF", "EF"]);
		assert.deepEqual(crossed(s, [6, 5], [6, 4]), []);
	});
});

describe("the part that is kept", () => {
	const s = spec(BRIDGE);
	const sides = sidesOf(s, ["EF", "BF", "BC"]);
	it("names both parts and counts their outside forces", () => {
		assert.deepEqual(sides.map((x) => x.name), ["Left part", "Right part"]);
		assert.deepEqual(sides[0]!.nodes.sort(), ["A", "B", "E"]);
	});
	it("asks for every force on it, and explains the wrong ones", () => {
		const left = sides[0]!;
		const all = forceChoices(s, solve(s), ["EF", "BF", "BC"], left);
		const right = all.filter((f) => f.on).map((f) => f.id);
		assert.equal(checkForces(all, right).ok, true);
		assert.ok(all.some((f) => !f.on), "there is something to rule out");
		const missing = checkForces(all, right.slice(1));
		assert.equal(missing.ok, false);
		const extra = checkForces(all, [...right, all.find((f) => !f.on)!.id]);
		assert.equal(extra.ok, false);
		assert.ok(extra.note.length > 10);
	});
});

describe("the equation", () => {
	for (const [name, raw] of [["parallel chords", BRIDGE], ["sloping chord", SLOPED]] as const) {
		const s = spec(raw);
		const sol = solve(s);
		const cut = ["EF", "BF", "BC"];
		for (const side of sidesOf(s, cut))
			for (const target of cut)
				it(`${name}: ${target} from the ${side.name.toLowerCase()} matches the solver by every valid equation`, () => {
					const forces = bodyForces(s, sol, cut, side);
					const good = equationsFor(s, cut).filter((e) => judge(forces, e, target).ok);
					assert.ok(good.length > 0, "one equation gives it");
					for (const e of good) {
						const terms = termsOf(forces, e);
						const t = terms.find((x) => x.force.id === target)!;
						const known = terms.filter((x) => x.force.size !== undefined).reduce((a, x) => a + x.sign * x.factor * x.force.size!, 0);
						assert.ok(Math.abs(-known / (t.sign * t.factor) - sol.values[`F_${target}`]!) < 1e-6, `${e.name}`);
						assert.ok(workingLines(forces, e, target, s).at(-1)!.includes(target));
					}
				});
	}
	it("uses the point outside the truss where sloping chords meet", () => {
		const s = spec(SLOPED);
		const cut = ["EF", "BF", "BC"];
		const forces = bodyForces(s, solve(s), cut, sidesOf(s, cut)[0]!);
		const e = equationsFor(s, cut).find((x) => x.kind === "M" && !s.nodes[x.id.slice(2)] && judge(forces, x, "BF").ok);
		assert.ok(e, "a named point off the truss");
		assert.deepEqual(e.point!.map((v) => Math.round(v * 100) / 100), [-8, 0]);
	});
	it("says which unknowns are left in the way", () => {
		const s = spec(BRIDGE);
		const cut = ["EF", "BF", "BC"];
		const forces = bodyForces(s, solve(s), cut, sidesOf(s, cut)[0]!);
		const about = (id: string) => equationsFor(s, cut).find((e) => e.id === `M:${id}`)!;
		assert.match(judge(forces, about("A"), "BF").note, /^EF also has/);
		assert.match(judge(forces, about("B"), "BC").note, /BC passes through B/);
		assert.equal(judge(forces, about("F"), "BC").ok, true);
	});
	it("a member already found counts as known", () => {
		const s = spec(BRIDGE);
		const sol = solve(s);
		const cut = ["EF", "BF", "BC"];
		const side = sidesOf(s, cut)[0]!;
		const x = equationsFor(s, cut).find((e) => e.id === "Fx")!;
		assert.equal(judge(bodyForces(s, sol, cut, side), x, "BF").ok, false);
		assert.equal(judge(bodyForces(s, sol, cut, side, ["EF", "BC"]), x, "BF").ok, true);
	});
});

describe("the student's numbers", () => {
	const s = spec(BRIDGE);
	const sol = solve(s);
	const cut = ["EF", "BF", "BC"];
	const forces = bodyForces(s, sol, cut, sidesOf(s, cut)[0]!);
	const e = equationsFor(s, cut).find((x) => x.id === "M:E")!;
	const bc = termsOf(forces, e).find((t) => t.force.id === "BC")!;
	it("checks turning direction and distance apart", () => {
		assert.equal(bc.sign, 1);
		assert.equal(checkTerm(bc, e, 1, "3").ok, true);
		assert.match(checkTerm(bc, e, -1, "3").note, /other way/);
		assert.match(checkTerm(bc, e, 1, "5").note, /right angles/);
		assert.match(checkTerm(bc, e, 1, "").note, /distance/);
	});
	it("checks the size and tension or compression apart", () => {
		const v = sol.values.F_BC!;
		assert.ok(v > 0);
		assert.equal(checkAnswer(v, v.toFixed(1), "T").ok, true);
		assert.match(checkAnswer(v, v.toFixed(1), "C").note, /size is right/i);
		assert.equal(checkAnswer(v, "3", "T").ok, false);
		assert.equal(checkAnswer(v, `${v.toFixed(2)} kN`, "T").ok, true);
		assert.equal(checkAnswer(0, "0", "0").ok, true);
	});
});

describe("a truss the student still has to solve", () => {
	it("draws with no member force, reaction or result in it", () => {
		const r = runFbd(JSON.stringify({ ...BRIDGE, practice: true, find: "BC" }));
		assert.ok(r.ok);
		assert.ok(!/\((T|C)\)|Ay = |Tension/.test(r.figure.svg), "no answers in the drawing");
		assert.ok(!/Ay|\((T|C)\)/.test(r.solution.lines.join(" ")), "no answers in the lines");
		assert.ok(r.figure.svg.includes("20 kN"), "the loads stay");
	});
	it("refuses a wanted member that is not there", () => {
		const r = parseFbd(JSON.stringify({ ...BRIDGE, find: "XY" }));
		assert.equal(r.ok, false);
	});
	it("still draws the answers without the field", () => {
		const r = parseFbd(JSON.stringify(BRIDGE));
		assert.ok(r.ok);
		assert.match(analyze(r.parsed).figure.svg, /\(T\)/);
	});
});

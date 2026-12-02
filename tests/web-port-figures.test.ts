/**
 * fixplan-j U6 (D13): every agent, practice included, is told how to draw fbd figures and never to deny it.
 * The owner's transcript (2026-12-02): a practice session answered "No interactive-model tool exists in this
 * session" because PRACTICE_SHARED_FRAGMENTS never composed the fbd section (shared/36-marking-scheme.md).
 * Written by the orchestrator; the builder makes it pass without editing it.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { composeInstructions, type AgentKind } from "../src/agent/teacher-agent.ts";

const KINDS: AgentKind[] = ["prober", "teacher", "practice"];

describe("figures in every session", () => {
	it("has its own shared fragment, 34-figures.md", () => {
		assert.ok(existsSync("src/agent/prompts/shared/34-figures.md"));
	});

	for (const kind of KINDS) {
		it(`${kind}: the fbd authoring section, a beam example and the never-deny rule`, () => {
			const p = composeInstructions(kind);
			assert.ok(p.includes("```fbd"), "no fbd fence instructions");
			assert.match(p, /"kind":"beam"/);
			assert.match(p, /never say you (can't|cannot) draw/i);
			assert.match(p, /visuali[sz]e|diagram/i, "no trigger words for when to draw");
			assert.match(p, /every diagram goes inside a fence/i, "no rule that diagrams go in fences (unfenced ASCII and mermaid show as a jumble)");
		});
	}

	it("practice may hide the shear and moment diagrams so the figure does not give the answer away", async () => {
		const { runFbd } = await import("../lib/mechanics/index.ts");
		const spec = '{"kind":"beam","length":6,"unit":"m","force_unit":"kN","loads":[{"type":"point","x":2,"value":12}]';
		const full = runFbd(spec + "}");
		const hidden = runFbd(spec + ',"diagrams":false}');
		assert.ok(full.ok && hidden.ok);
		if (!full.ok || !hidden.ok) return;
		assert.match(full.figure.svg, /max \|M\|/);
		assert.doesNotMatch(hidden.figure.svg, /max \|M\|/, "the hidden figure still shows the moment");
		assert.match(hidden.figure.svg, /8 kN/, "the reaction R_A = 8 kN is still drawn");
		const p = composeInstructions("practice");
		assert.match(p, /"diagrams":false/, "practice is not told how to hide the diagrams");
		assert.match(p, /never a cue to set a new problem/i, "practice may still answer a diagram request with a problem");
	});

	it("the fbd section lives in one place (no copy left in the marking-scheme fragment)", () => {
		const scheme = readFileSync("src/agent/prompts/shared/36-marking-scheme.md", "utf8");
		assert.ok(!scheme.includes('"kind":"beam"'), "beam spec still duplicated in 36-marking-scheme.md");
	});
});

describe("a practice turn answers a request to see with the figure (fixplan-j U6)", () => {
	it("recognises a request to see, and not ordinary working", async () => {
		const { asksToSee } = await import("../src/agent/tools/practice.ts");
		for (const t of ["can you give me diagrams to help visualize", "draw the free body diagram", "show me a sketch", "I can't visualise it"]) assert.ok(asksToSee(t), t);
		for (const t of ["V = 8 - 12 = -4 kN", "next problem please", "I think the moment is 16 kN m", "I can't figure out the moment", "give me a problem on drawing SFDs"]) assert.ok(!asksToSee(t), t);
	});

	it("the problem tool refuses one pose after a request to see, then lets the next one through", async () => {
		const { practiceTools, SEE_FIRST } = await import("../src/agent/tools/practice.ts");
		const messages = [{ id: "u1", role: "user", content: "can you give me diagrams to help visualize", timestamp: 1 }];
		const tools = practiceTools({ chatId: "c", chatStore: { getChat: () => ({ messages: messages as never, kind: "practice" }) } } as never) as Record<string, { execute: (id: string, input: unknown) => Promise<{ content: { text: string }[]; details?: unknown }> }>;
		const input = { statement: "Find V at x = 4 m.", modelSolution: "V = -4 kN" };
		const first = await tools.problem!.execute("t1", input);
		assert.ok(JSON.stringify(first).includes(SEE_FIRST.slice(0, 40)), "the first pose was not refused");
		const second = await tools.problem!.execute("t2", input);
		assert.ok(!JSON.stringify(second).includes(SEE_FIRST.slice(0, 40)), "the model is stuck: the second pose was refused too");
	});
});

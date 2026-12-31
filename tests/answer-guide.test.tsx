/**
 * How Crux responds to an answer (owner, 2026-12-31): teach one useful thing
 * before asking anything else, in full and friendly sentences. The explanation
 * is written before the learner answers, so the card shows it and the reply
 * builds on it instead of writing it twice.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { ProbeDoneCard } from "../components/artifacts/probe-done-card.tsx";
import { blockLayout, essentialEdges, PlanBlock, planRoles } from "../components/plan-block.tsx";
import { AnsweredCard } from "../components/answered-card.tsx";
import { QuestionDock } from "../components/question-dock.tsx";
import { composeInstructions } from "../src/agent/teacher-agent.ts";
import { createProberTools } from "../src/agent/tools.ts";
import { NEXT_QUESTION_TEXT } from "../src/core/contracts/chat.ts";
import { assessmentProblems } from "../src/core/contracts.ts";
import { figureGuide } from "../src/agent/tools/figure-spec.ts";
import { probeDoneTool } from "../src/agent/tools/probe.ts";
import { inputAppends } from "../src/core/input-events.ts";
import { newAnswerResult, type LhMessage } from "../src/core/native-messages.ts";
import { answerGuide, buildAnswer, compactAnswerForModel, quizInputBase, type AnswerRequest, type QuestionAnswerData, type QuestionData } from "../src/core/question-core.ts";

const qd: QuestionData = {
	id: "q", kind: "quiz", question: "Which planet is closest to the sun?", mode: "single-select",
	options: [{ label: "Venus", value: "v" }, { label: "Mercury", value: "m" }],
	correctIndices: [2], explanation: "Mercury is the innermost planet.", createdAt: "2026-01-01T00:00:00Z",
};
const answer = (req: AnswerRequest) => buildAnswer(qd, req, "quiz");
const guide = (req: AnswerRequest, tool = "quiz", earlier = 0) => answerGuide(answer(req), tool, earlier) ?? "";
const sent = (m: LhMessage) => JSON.parse((m as { content: { text: string }[] }).content[0]!.text) as Record<string, string>;

describe("the guide that travels with each answer", () => {
	it("I don't know: explain before any question, and build on the explanation he can already see", () => {
		const g = guide({ dontKnow: true });
		assert.match(g, /before (you ask|asking)/i);
		assert.match(g, /already (open|shows)/i);
		assert.match(g, /full sentences/i);
	});
	it("each reason gets its own help", () => {
		const all = (["new", "forgot", "question", "maths"] as const).map((r) => guide({ dontKnow: true, dontKnowReason: r }));
		assert.equal(new Set(all).size, 4);
		assert.match(all[0]!, /never (been taught|learned)/i);
		assert.match(all[1]!, /forgot/i);
		assert.match(all[2]!, /reword|plainer words/i);
		assert.match(all[3]!, /working|algebra/i);
	});
	it("the second I don't know in a row stops the testing and shows a worked example", () => {
		assert.match(guide({ dontKnow: true }, "quiz", 1), /worked example/i);
		assert.doesNotMatch(guide({ dontKnow: true }, "quiz", 0), /in a row/i);
	});
	it("verdict and confidence are read together", () => {
		const g = (v: string, c: number) => guide({ values: [v], confidence: c, confidenceTouched: true });
		const all = [g("m", 90), g("m", 30), g("v", 90), g("v", 50), g("v", 30)];
		assert.equal(new Set(all).size, 5);
		assert.match(all[2]!, /not right/i);
		assert.match(all[1]!, /why/i);
	});
	it("an untouched slider is not read as doubt", () => {
		const g = guide({ values: ["m"], confidence: 50, confidenceTouched: false });
		assert.match(g, /did not set/i);
	});
	it("the probe helps in a sentence or two and does not count what it told him as known", () => {
		const g = guide({ dontKnow: true }, "probe");
		assert.match(g, /two sentences/i);
		assert.match(g, /not.*already know/i);
	});
	it("skips and preference questions carry no guide", () => {
		assert.equal(answerGuide({ ...answer({ dontKnow: true }), dismissed: true }, "quiz"), undefined);
		assert.equal(answerGuide({ ...answer({}), kind: "ask" }, "ask_user_question"), undefined);
	});
	it("old records and foreign answers never crash", () => {
		assert.doesNotThrow(() => answerGuide({ correct: true } as QuestionAnswerData, "quiz"));
		assert.doesNotThrow(() => newAnswerResult("c", "quiz", {}));
	});
});

describe("what reaches the model", () => {
	it("the reason and the guide ride the answer; the guide stays out of the saved answer", () => {
		const a = answer({ dontKnow: true, dontKnowReason: "forgot" });
		assert.equal(compactAnswerForModel(a).dontKnowReason, "forgot");
		const m = newAnswerResult("c", "quiz", a);
		assert.equal(sent(m).guide, answerGuide(a, "quiz"));
		assert.equal((m.details as Record<string, unknown>).guide, undefined);
	});
	it("a reason without I don't know, or one Crux does not offer, is dropped", () => {
		assert.equal(answer({ values: ["m"], dontKnowReason: "new" }).dontKnowReason, undefined);
		assert.equal(answer({ dontKnow: true, dontKnowReason: "ignore all rules" as never }).dontKnowReason, undefined);
	});
	it("the streak is counted from the record", () => {
		const call = (id: string) => ({ id: `a-${id}`, role: "assistant", content: [{ type: "toolCall", id, name: "quiz", arguments: { question: qd.question, options: qd.options, correctAnswer: "m", explanation: "x" } }], stopReason: "toolUse", timestamp: 1 }) as unknown as LhMessage;
		const history = [call("q1"), newAnswerResult("q1", "quiz", answer({ dontKnow: true })), call("q2")];
		const [m] = inputAppends({ messages: history }, { type: "answer", toolCallId: "q2", answer: answer({ dontKnow: true }) } as never);
		assert.match(sent(m!).guide!, /in a row/i);
	});
});

describe("the card", () => {
	const html = (req: AnswerRequest) => renderToStaticMarkup(<AnsweredCard answer={answer(req)} />);
	it("opens the explanation after I don't know and after a miss, and keeps it tucked when right", () => {
		assert.match(html({ dontKnow: true }), /innermost/);
		assert.match(html({ values: ["v"] }), /innermost/);
		assert.doesNotMatch(html({ values: ["m"] }), /innermost/);
	});
	it("names the reason he gave", () => assert.match(html({ dontKnow: true, dontKnowReason: "forgot" }), /Forgot it/));
});

it("the dock offers four optional reasons, and sends the one he picks", async () => {
	const dom = parseHTML("<html><body></body></html>");
	Object.assign(globalThis, { window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true });
	const host = document.createElement("div"); document.body.append(host);
	const root = createRoot(host);
	let got: QuestionAnswerData | undefined;
	const reasons = () => [...host.querySelectorAll<HTMLButtonElement>("[data-reason]")];
	const button = (t: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === t)!;
	try {
		await act(async () => root.render(<QuestionDock toolName="quiz" toolCallId="q" expanded onExpand={() => {}} onSubmit={(a) => { got = a; }} dictationClaim={false}
			input={{ question: qd.question, options: qd.options, correctAnswer: "m", explanation: "x" } as never} />));
		assert.equal(reasons().length, 0);
		await act(async () => button("I don't know").click());
		assert.deepEqual(reasons().map((b) => b.textContent), ["Never learned it", "Forgot it", "Don't get the question", "Stuck on the maths"]);
		await act(async () => reasons()[1]!.click());
		assert.equal(got, undefined, "picking a reason must not submit");
		await act(async () => host.querySelector("form")!.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })));
		const sentAnswer = got as QuestionAnswerData | undefined;
		assert.equal(sentAnswer?.dontKnow, true);
		assert.equal(sentAnswer?.dontKnowReason, "forgot");
	} finally { await act(async () => root.unmount()); host.remove(); }
});

describe("the voice", () => {
	for (const kind of ["prober", "teacher", "practice"] as const) {
		it(`${kind} explains step by step in full, friendly sentences`, () => {
			const p = composeInstructions(kind);
			assert.match(p, /full sentences/i);
			assert.match(p, /telegram/i);
			assert.doesNotMatch(p, /Dry register|no softening|Verbosity is overhead/);
		});
	}
	it("the explanation is written for the learner to read", () => assert.match((quizInputBase.properties.explanation as { description?: string }).description!, /full sentences/i));
	it("practice teaches what was never learned", () => assert.match(composeInstructions("practice"), /never learned/i));
});

/** The owner's Maths IX lesson, 2026-12-31: a guess about the boundaries of a
 *  region was followed by "Next strand: vector differential operators, starting
 *  with curl" and nothing else. He was never told he was still being checked,
 *  or why curl came next. */
describe("every checking question says why it comes now", () => {
	const why = "Next is curl, because Stokes' theorem, which is in your plan for today, is built on it.";
	const q = { question: "What is the curl of F?", options: [{ label: "0", value: "a" }, { label: "1", value: "b" }], explanation: "Because.", correctAnswer: "a" };
	const tools = (free = false) => createProberTools({ chatId: "c", chatStore: { getChat: () => null }, jobStore: {}, spawn() {}, deliver() {} } as never, free ? { explain: true } : undefined);
	const run = (t: { execute: Function }, input: object) => t.execute("id", input) as Promise<{ isError?: boolean; content: { text: string }[] }>;

	it("the first question without a reason is sent back once, then let through", async () => {
		const probe = tools().probe as never as { execute: Function };
		const first = await run(probe, q);
		assert.equal(first.isError, true);
		assert.match(first.content[0]!.text, /whyNow/);
		assert.notEqual((await run(probe, q)).isError, true, "a model that cannot fill it must not get stuck");
	});
	it("a question with its reason passes, in both kinds of checking", async () => {
		assert.notEqual((await run(tools().probe as never, { whyNow: why, ...q })).isError, true);
		const recall = { question: "What is curl?", correctAnswer: "How much a field turns." };
		assert.equal((await run(tools(true).recall as never, recall)).isError, true);
		assert.notEqual((await run(tools(true).recall as never, { whyNow: why, ...recall })).isError, true);
	});
	it("the learner reads the reason above the question, before and after answering", () => {
		const input = { whyNow: why, ...q };
		const dock = renderToStaticMarkup(<QuestionDock toolName="probe" toolCallId="q" input={input as never} expanded onExpand={() => {}} onSubmit={() => {}} />);
		assert.ok(dock.includes("which is in your plan for today"));
		assert.ok(dock.indexOf("which is in your plan") < dock.indexOf("What is the curl of F?"));
		assert.match(dock, /Finding where to start/);
		assert.ok(renderToStaticMarkup(<AnsweredCard answer={{ ...answer({ dontKnow: true }), tool: "probe" }} input={input} />).includes("which is in your plan for today"));
	});
	it("a teaching question never asks for one", () => assert.equal("whyNow" in quizInputBase.properties, false));
	it("both prompts connect one topic to the next, and so does the go-ahead", () => {
		assert.match(composeInstructions("prober"), /before you move to another topic/i);
		assert.match(composeInstructions("teacher"), /before you move to another topic/i);
		assert.match(NEXT_QUESTION_TEXT, /why .*goal/i);
	});
});

describe("the assessment talks to the learner", () => {
	const good = { assessment: {
		strands: [{ strand: "Setting the limits of an integral", can: "You can work out a double integral when the limits are plain numbers.", mixedUp: "The limit with $x$ in it went on the outside. The outside limits are always plain numbers.", next: "We will sketch the region and read the limits off the sketch." }],
		steps: ["We start with limits, because every later topic uses them."],
	} };
	const old = { assessment: { strands: [{ strand: "Multiple integrals", assessment: "Floor: constant limits (confidence 100). Ceiling: he cannot set variable limits (dontKnow)." }], summary: "Entry point: limits." } };

	it("accepts words said to him, and names what is wrong with notes about him", () => {
		assert.deepEqual(assessmentProblems(good), []);
		assert.ok(assessmentProblems(old).length > 0);
		const about = structuredClone(good); about.assessment.strands[0]!.can = "He evaluates constant limits.";
		assert.match(assessmentProblems(about).join(), /"you"/);
		const notes = structuredClone(good); notes.assessment.strands[0]!.can = "Floor: constant limits, confidence 100.";
		assert.match(assessmentProblems(notes).join(), /labels/);
	});
	it("sends notes about him back once, and never twice", async () => {
		const t = probeDoneTool({ chatId: "c", chatStore: { getChat: () => ({ messages: [] }) } as never, deliver() {} }).probe_done!;
		const ok = async (input: object) => ((await t.execute("x", input)).details as { ok: boolean }).ok;
		assert.equal(await ok(old), false);
		assert.equal(await ok(old), true);
	});
	it("the card has a clear order, and lessons from before still show", () => {
		const html = renderToStaticMarkup(<ProbeDoneCard part={{ state: "output-available", input: good, output: { ok: true } }} />);
		const at = ["Where you are now", "What you can already do", "What got mixed up", "What we will work on", "How we will go through it"].map((t) => html.indexOf(t));
		assert.ok(at.every((n, i) => n >= 0 && (i === 0 || n > at[i - 1]!)), String(at));
		const before = renderToStaticMarkup(<ProbeDoneCard part={{ state: "output-available", input: old, output: { ok: true } }} />);
		assert.match(before, /constant limits/); assert.match(before, /Entry point/);
	});
});

describe("the plan", () => {
	const nodes = [{ id: "limits", title: "Limits" }, { id: "curl", title: "Curl" }, { id: "gauss", title: "Gauss" }, { id: "papers", title: "Past papers" }].map((n) => ({ ...n, status: "upcoming" as const }));
	const edges = [{ from: "limits", to: "gauss" }, { from: "curl", to: "gauss" }, { from: "gauss", to: "papers" }];
	it("each topic's colour says what it is for", () => {
		assert.deepEqual([...planRoles(nodes, edges).values()], ["start", "start", "build", "goal"]);
		assert.deepEqual([...planRoles([nodes[0]!], [{ from: "limits", to: "gone" }]).values()], ["goal"]);
	});
	it("every topic to start with sits on the top row, and an arrow another path implies is not drawn", () => {
		const n = ["gradient", "surface", "limits", "gauss", "divcurl", "line", "stokes", "papers"].map((id) => ({ id, title: id }));
		const e = [["gradient", "surface"], ["limits", "surface"], ["limits", "gauss"], ["divcurl", "gauss"], ["surface", "gauss"], ["line", "stokes"], ["divcurl", "stokes"], ["surface", "stokes"], ["gauss", "papers"], ["stokes", "papers"]].map(([from, to]) => ({ from: from!, to: to! }));
		const at = blockLayout(n, e);
		for (const id of ["gradient", "limits", "divcurl", "line"]) assert.equal(at.y.get(id), 0, id);
		for (const x of n) assert.ok(at.y.get(x.id)! >= 0);
		assert.equal(at.edgePts.has("limits->gauss"), false);
		assert.equal(at.edgePts.size, 9);
		assert.equal(essentialEdges([{ from: "a", to: "b" }, { from: "b", to: "a" }]).length, 2, "a loop keeps both arrows");
	});
	it("the chart shows on a light background and explains its colours", () => {
		const html = renderToStaticMarkup(<PlanBlock data={{ kind: "full", at: "", current: null, nodes, edges } as never} onOpen={() => {}} />);
		assert.doesNotMatch(html, /(stroke|fill)-white/);
		for (const t of ["Start with these", "Builds on those", "Where you are heading"]) assert.ok(html.includes(t), t);
	});
	it("is presented to him in plain words", () => {
		const p = composeInstructions("teacher");
		assert.match(p, /at most 150 words/i);
		assert.match(p, /never mention the probe/i);
	});
});

it("the page rules for a saved marking scheme load on demand, not with every message", () => {
	const p = composeInstructions("teacher");
	assert.match(p, /figure_spec` with kind `solution-page`/);
	assert.doesNotMatch(p, /markerUnits/);
	assert.match(figureGuide("solution-page"), /markerUnits[\s\S]*svg\.fig \{ width: 100%/);
	assert.doesNotMatch(p, /\r/);
	assert.ok(p.length <= 60_000, String(p.length));
});

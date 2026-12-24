// The Hub-backed extras: the past-paper question, Surprise me, the trial's end over the bridge, and the after-exam question.
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { paperPrompt, type PaperQuestion } from "../lib/crux-web.ts";
import { pickSurprise } from "../components/crux-rail.tsx";
import { accountFrom } from "../components/crux-account.tsx";
import { TrialNote } from "../components/crux-extras.tsx";

const q: PaperQuestion = { id: "10-2", unit: "EMM 302", title: "Strength", topic: "Torsion", source: "Exam 2024", number: 2, marks: 20, text: "Derive the torsion equation.", figure: false };
const none = (async () => new Response("{}", { status: 404 })) as unknown as typeof fetch;

test("a past-paper question starts a practice session with the paper named and the student trying first", () => {
	const text = paperPrompt(q);
	assert.match(text, /EMM 302, Exam 2024, question 2 \(20 marks\)/);
	assert.match(text, /Derive the torsion equation\./);
	assert.match(text, /Let me try/);
	assert.match(paperPrompt({ ...q, figure: true }), /figure/);
});
test("Surprise me is a past-paper question half the time, and always when there is nothing else to go on", async () => {
	assert.equal((await pickSurprise(none, () => 0.9, async () => q)).mode, "practice");
	assert.equal((await pickSurprise(none, () => 0.9, async () => null)).mode, "teach");
	const graph = (async (url: string) => new Response(JSON.stringify(url.endsWith("/graph") ? { nodes: [{ name: "Beams" }] } : { due: [] }))) as unknown as typeof fetch;
	assert.match((await pickSurprise(graph, () => 0.2, async () => q)).text, /torsion equation/);
	assert.match((await pickSurprise(graph, () => 0.7, async () => q)).text, /Beams/);
});
test("what is due for review still comes first", async () => {
	const due = (async () => new Response(JSON.stringify({ due: [{ name: "Beams" }] }))) as unknown as typeof fetch;
	assert.match((await pickSurprise(due, () => 0, async () => q)).text, /Review what is due/);
});
test("the account carries the trial's end for a trial only", () => {
	const ends = "2026-12-26T09:00:00.000Z";
	assert.equal(accountFrom({ signedIn: true, name: "A", tier: "trial", trialEnds: ends })!.trialEnds, ends);
	assert.equal(accountFrom({ signedIn: true, name: "A", tier: "basic", trialEnds: ends })!.trialEnds, null);
});
test("the trial note says so in the last three days, and nothing before", () => {
	const at = (days: number) => new Date(Date.now() + days * 864e5).toISOString();
	assert.match(renderToStaticMarkup(<TrialNote tier="trial" trialEnds={at(2)} />), /ends in 2 days/);
	assert.equal(renderToStaticMarkup(<TrialNote tier="trial" trialEnds={at(6)} />), "");
	assert.equal(renderToStaticMarkup(<TrialNote tier="premium" trialEnds={null} />), "");
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { SkillChart } from "../components/skill-chart.tsx";
import { armPoint, headline, outline, SIZE, type Progress } from "../lib/skills/chart.ts";
import { trialLine, trialView } from "../lib/crux-trial.ts";

const skill = (id: string, now: number | null, before: number | null = null) => ({ id, name: id, mistake: `${id} error`, now, before, change: now !== null && before !== null ? now - before : null, answers: 8, slips: 2, history: [] });
const data = (skills: Progress["skills"], more: Partial<Progress> = {}): Progress => ({ skills, strongest: { id: "Units", name: "Units", now: 90 }, weakest: { id: "Signs", name: "Signs", mistake: "Sign error", now: 40 }, units: [], needed: 5, since: null, ...more });

test("the first arm points up; 0 is the middle and 100 the rim", () => {
	assert.deepEqual(armPoint(0, 7, 100), { x: SIZE.w / 2, y: SIZE.h / 2 - SIZE.r });
	assert.deepEqual(armPoint(3, 7, 0), { x: SIZE.w / 2, y: SIZE.h / 2 });
});
test("a skill with no score is left out of the outline, never drawn as zero", () => {
	assert.equal(outline([50, null, 50, 50])!.split("L").length, 3);
	assert.equal(outline([50, null, 50, null]), null);
});
test("two scores give the list and no chart; an empty start says what to do", () => {
	const few = renderToStaticMarkup(<SkillChart data={data([skill("Units", 90), skill("Signs", 40), skill("Maths", null)])} />);
	assert.doesNotMatch(few, /<svg/);
	assert.match(few, /Not enough answers yet/);
	assert.match(headline(data([], { strongest: null, weakest: null })), /at least 5 answers/);
});
test("before is drawn only when there is one", () => {
	const three = [skill("Units", 90, 60), skill("Signs", 40, 50), skill("Maths", 70, 70)];
	const html = renderToStaticMarkup(<SkillChart data={data(three)} />);
	assert.match(html, /sk-was/); assert.match(html, /up 30/); assert.match(html, /down 10/); assert.match(html, /no change/);
	assert.doesNotMatch(renderToStaticMarkup(<SkillChart data={data(three.map((s) => ({ ...s, before: null, change: null })))} />), /Before that/);
});
test("the trial line in words", () => {
	const now = Date.parse("2026-12-20T09:00:00Z");
	const line = (ends: string) => trialLine(trialView({ tier: "trial", trialEnds: ends }, now)!);
	assert.equal(line("2026-12-20T12:00:00Z"), "Your free trial ends today.");
	assert.equal(line("2026-12-21T12:00:00Z"), "Your free trial ends tomorrow.");
	assert.equal(line("2026-12-22T12:00:00Z"), "Your free trial ends in 2 days, on Tuesday 22 December.");
});

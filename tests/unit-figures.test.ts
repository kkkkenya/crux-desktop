/**
 * fixplan-k F0.9: a session that knows its unit gets the figure guides that unit needs (at most 3), appended like
 * the source-documents segment, so the tutor writes correct specs without first calling figure_spec. A session with
 * no unit is unchanged. Only kinds the engine has (KINDS) are ever preloaded.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-unit-figures-"));
process.env.LH_DATA_DIR = TMP_DATA;
process.env.OPENROUTER_API_KEY ??= "test-key-presence-gate";

const { KINDS } = await import("../lib/mechanics/index.ts");
const { kindsForUnit } = await import("../lib/mechanics/unit-kinds.ts");
const { figureGuidesSegment } = await import("../src/agent/tools/figure-spec.ts");
const { createPracticeAgent, createTeacherAgent, createProberAgent } = await import("../src/agent/teacher-agent.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { jobStore } = await import("../src/store/jobs.ts");
import type { PiEngine } from "../src/agent/models.ts";

after(() => fs.rmSync(TMP_DATA, { recursive: true, force: true }));

const guide = (k: string) => fs.readFileSync(path.join(import.meta.dirname, "..", "src/agent/prompts/figures", `${k}.md`), "utf8").replaceAll("\r\n", "\n");
const system = (agent: { state: { messages: Array<{ role: string; content: unknown }> } }) => JSON.stringify(agent.state.messages[0]!.content);
function fauxEngine(): PiEngine {
	const faux = createFauxCore({});
	faux.setResponses([() => fauxAssistantMessage([fauxText("Reply.")])]);
	return { model: faux.getModel(), streamFn: faux.streamSimple };
}

describe("kindsForUnit", () => {
	it("maps a unit's code and title to built kinds, most useful first, at most 3", () => {
		assert.equal(kindsForUnit("EMM 302 Strength of Materials")[0], "beam");
		assert.ok(kindsForUnit("EEE 203 Circuit Theory I").includes("circuit"));
		assert.ok(kindsForUnit("EAR 307 Mechanics of Machines").includes("mechanism"));
		assert.ok(kindsForUnit("ECV 204 Theory of Structures I").includes("beam"));
		for (const t of ["EMM 302 Strength of Materials", "EEE 404 Power Systems II", "ECV 302 Hydraulics I", "EAR 402 Control Systems II", "ECU 106 Vectors"]) {
			const ks = kindsForUnit(t);
			assert.ok(ks.length <= 3, `${t}: ${ks}`);
			for (const k of ks) assert.ok((KINDS as readonly string[]).includes(k), `${t}: ${k} is not built`);
		}
	});
	it("nothing for an unknown unit, a bare code, or no unit", () => {
		assert.deepEqual(kindsForUnit("ECU 500 Research Methods"), []);
		assert.deepEqual(kindsForUnit("EMM 302"), []);
		assert.deepEqual(kindsForUnit(""), []);
		assert.deepEqual(kindsForUnit(undefined), []);
	});
});

describe("figureGuidesSegment", () => {
	it("null without a unit or without matching kinds", () => {
		assert.equal(figureGuidesSegment(undefined), null);
		assert.equal(figureGuidesSegment("ECU 500 Research Methods"), null);
	});
	it("holds the unit's guides, each once, and names the unit", () => {
		const s = figureGuidesSegment("EMM 302 Strength of Materials")!;
		assert.ok(s.includes(guide("beam")));
		assert.match(s, /EMM 302/);
		assert.ok(s.split(guide("beam")).length === 2);
		assert.ok(Buffer.byteLength(s) <= 3 * 3000 + 600, `${Buffer.byteLength(s)} bytes`);
	});
});

describe("agents", () => {
	const unit = "EMM 302 Strength of Materials";
	it("teacher and prober with a unit get its guides; without a unit they do not", () => {
		assert.ok(system(createTeacherAgent(undefined, { engine: fauxEngine(), messages: [], unit })).includes(JSON.stringify(guide("beam")).slice(1, 120)));
		assert.ok(!system(createTeacherAgent(undefined, { engine: fauxEngine(), messages: [] })).includes(JSON.stringify(guide("beam")).slice(1, 120)));
		const ctx = { chatId: "chat_unit", chatStore, deliver: () => {}, jobStore, spawn: () => {} };
		assert.ok(system(createProberAgent(ctx, { engine: fauxEngine(), messages: [], unit })).includes(JSON.stringify(guide("beam")).slice(1, 120)));
	});
	it("practice with a unit gets them too (practice draws figures)", () => {
		const s = system(createPracticeAgent(undefined as never, { engine: fauxEngine(), messages: [], unit, tools: {} }));
		assert.ok(s.includes(JSON.stringify(guide("beam")).slice(1, 120)));
	});
});

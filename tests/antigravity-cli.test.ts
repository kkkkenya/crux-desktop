import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test, { after, describe, it, type TestContext } from "node:test";
import { Type } from "typebox";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const testData = mkdtempSync(join(tmpdir(), "lh-agy-cli-data-"));
process.env.LH_DATA_DIR = testData;
after(() => rmSync(testData, { recursive: true, force: true }));

const { SETTINGS_FILE } = await import("../config.ts");
const { PUT } = await import("../app/api/settings/[section]/route.ts");
const { ANTIGRAVITY_CLI_PROVIDER, ANTIGRAVITY_CLI_MINIMUM_VERSION } = await import("../src/core/contracts/antigravity-cli.ts");
const { sanitizeUserSettings, providerKeyMissing, isProviderKeyRefusal } = await import("../src/core/settings.ts");
const { resolveAgyBinary } = await import("../src/agent/antigravity-cli/binary.ts");
const { inspectAgyInstallation } = await import("../src/agent/antigravity-cli/installation.ts");
const {
	DEFAULT_ANTIGRAVITY_CLI_MODELS,
	parseAgyModelsOutput,
	toAntigravityCliModels,
	setAntigravityCliModelsForTest,
} = await import("../src/agent/antigravity-cli/provider.ts");
const { parseAgyCliLine } = await import("../src/agent/antigravity-cli/cli-events.ts");
const { toAgyInput, toAgyStreamJsonLine } = await import("../src/agent/antigravity-cli/transcript.ts");
const { createAntigravityCliStreamFunction, toAgyArgs, toAgyEffort } = await import("../src/agent/antigravity-cli/stream.ts");
const { antigravityCliAvailable, antigravityCliEnabled } = await import("../src/server/antigravity-cli-config.ts");
const { antigravityCliInstallationResponse } = await import("../src/server/antigravity-cli.ts");
const { modelCatalog, catalogProviders, catalogContextLimits, validateChatSettings } = await import("../src/server/model-catalog.ts");
const { providerKeyPresent } = await import("../src/server/keys.ts");
const { readSettings, writeSettings } = await import("../src/store/settings.ts");
const { rankModels } = await import("../components/model-rank.ts");

describe("resolveAgyBinary", () => {
	it("discovers agy.exe in Windows AppData\\Local\\agy\\bin when off PATH", () => {
		const found = resolveAgyBinary({
			env: { PATH: "C:\\Windows\\System32", LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local" },
			platform: "win32",
			homeDir: "C:\\Users\\alice",
			cwd: "C:\\work",
			isExecutable: (p) => p === "C:\\Users\\alice\\AppData\\Local\\agy\\bin\\agy.exe",
		});
		assert.equal(found, "C:\\Users\\alice\\AppData\\Local\\agy\\bin\\agy.exe");
	});

	it("discovers agy in ~/.local/bin on POSIX", () => {
		const found = resolveAgyBinary({
			env: { PATH: "/usr/bin" },
			platform: "linux",
			homeDir: "/home/alice",
			cwd: "/work",
			isExecutable: (p) => p === "/home/alice/.local/bin/agy",
		});
		assert.equal(found, "/home/alice/.local/bin/agy");
	});
});

describe("inspectAgyInstallation", () => {
	it("classifies not-found, meets-minimum, update-required, and malformed version strings", async () => {
		assert.deepEqual(
			await inspectAgyInstallation(() => null, async () => "1.5.16"),
			{ state: "not-found", version: null, minimumVersion: ANTIGRAVITY_CLI_MINIMUM_VERSION },
		);
		assert.deepEqual(
			await inspectAgyInstallation(() => "/bin/agy", async () => "1.4.10\n"),
			{ state: "meets-minimum", version: "1.4.10", minimumVersion: ANTIGRAVITY_CLI_MINIMUM_VERSION },
		);
		assert.deepEqual(
			await inspectAgyInstallation(() => "/bin/agy", async () => "agy version 1.5.16"),
			{ state: "meets-minimum", version: "1.5.16", minimumVersion: ANTIGRAVITY_CLI_MINIMUM_VERSION },
		);
		assert.deepEqual(
			await inspectAgyInstallation(() => "/bin/agy", async () => "1.3.9"),
			{ state: "update-required", version: "1.3.9", minimumVersion: ANTIGRAVITY_CLI_MINIMUM_VERSION },
		);
		assert.deepEqual(
			await inspectAgyInstallation(() => "/bin/agy", async () => "unexpected banner"),
			{ state: "version-unchecked", version: null, minimumVersion: ANTIGRAVITY_CLI_MINIMUM_VERSION },
		);
	});
});

describe("dynamic agy models deduplication and Orchestrator support", () => {
	const sampleOutput = [
		"gemini-4-neon-high\tGemini 4 Neon (High)",
		"gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)",
		"gemini-4-neon-medium\tGemini 4 Neon (Medium)",
		"gemini-4-neon-low\tGemini 4 Neon (Low)",
		"gemini-4-carbon-medium\tGemini 4 Carbon (Medium)",
		"gemini-4-carbon-high\tGemini 4 Carbon (High)",
		"gemini-4-carbon-low\tGemini 4 Carbon (Low)",
		"gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)",
		"gemini-4-hydrogen-xhigh\tGemini 4 Hydrogen (XHigh)",
		"gemini-4-hydrogen-medium\tGemini 4 Hydrogen (Medium)",
		"gemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)",
		"gemini-pro-orchestrator-neon\tOrchestrator (Neon)",
		"gemini-pro-orchestrator\tOrchestrator (Carbon)",
		"claude-opus-5-5-low\tClaude Opus 5.5 (Low)",
		"claude-opus-5-5-medium\tClaude Opus 5.5 (Medium)",
		"claude-opus-5-5-high\tClaude Opus 5.5 (High)",
		"claude-sonnet-5-5-low\tClaude Sonnet 5.5 (Low)",
		"claude-sonnet-5-5-medium\tClaude Sonnet 5.5 (Medium)",
		"claude-sonnet-5-5-high\tClaude Sonnet 5.5 (High)",
	].join("\n");

	it("deduplicates effort suffixes into base models and preserves Orchestrator rows without --effort", () => {
		const rows = parseAgyModelsOutput(sampleOutput);
		const models = toAntigravityCliModels(rows);
		assert.deepEqual(
			models.map((m) => ({ id: m.id, name: m.name, reasoning: m.reasoning, levels: getSupportedThinkingLevels(m) })),
			[
				{ id: "gemini-4-neon", name: "Gemini 4 Neon", reasoning: true, levels: ["low", "medium", "high", "xhigh"] },
				{ id: "gemini-4-carbon", name: "Gemini 4 Carbon", reasoning: true, levels: ["low", "medium", "high"] },
				{ id: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen", reasoning: true, levels: ["low", "medium", "high", "xhigh"] },
				{ id: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)", reasoning: false, levels: ["off"] },
				{ id: "gemini-pro-orchestrator", name: "Orchestrator (Carbon)", reasoning: false, levels: ["off"] },
				{ id: "claude-opus-5-5", name: "Claude Opus 5.5", reasoning: true, levels: ["low", "medium", "high"] },
				{ id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", reasoning: true, levels: ["low", "medium", "high"] },
			],
		);
		const orchestrator = models.find((m) => m.id === "gemini-pro-orchestrator-neon")!;
		assert.equal(toAgyEffort(orchestrator, "high"), undefined);
		const args = toAgyArgs({ model: orchestrator.id, effort: toAgyEffort(orchestrator, "high"), agentName: "crux-tutor", settingsFile: "/tmp/s.json" });
		assert.ok(!args.includes("--effort"), "Orchestrator runs must omit --effort");

		// Ranking places Neon and Orchestrator above Carbon, and Carbon above Hydrogen.
		const ranked = rankModels(models.filter((m) => m.id.startsWith("gemini-4-"))).map((m) => m.id);
		assert.deepEqual(ranked, ["gemini-4-neon", "gemini-4-carbon", "gemini-4-hydrogen"]);
	});
});

describe("transcript and CLI event parsing", () => {
	it("stages inline base64 images as workspace files and serializes stream-json user events", () => {
		const input = toAgyInput([
			{ role: "system", content: "You are a tutor.", timestamp: 0 },
			{
				role: "user",
				timestamp: 1,
				content: [
					{ type: "text", text: "Solve this circuit:" },
					{ type: "image", mimeType: "image/png", data: "YWJj" },
				],
			},
		]);
		assert.equal(input.systemPrompt, "You are a tutor.");
		assert.equal(input.images.length, 1);
		assert.equal(input.images[0]?.filename, ".crux-image-1.png");
		assert.match(input.promptText, /@\.crux-image-1\.png/);
		const wire = JSON.parse(toAgyStreamJsonLine(input.promptText));
		assert.equal(wire.event, "user");
		assert.equal(typeof wire.message.content, "string");
	});

	it("parses init, streaming agent_response deltas, tool steps, and terminal result lines", () => {
		const init = parseAgyCliLine('{"event":"init","conversation_id":"abc-123","init":{"model":"gemini-4-neon"}}');
		assert.deepEqual(init, { type: "init", conversationId: "abc-123" });

		const delta = parseAgyCliLine('{"event":"step_update","step_update":{"step_index":2,"state":"ACTIVE","step_type":"agent_response","text_delta":"Hello "}}');
		assert.deepEqual(delta, { type: "textDelta", stepIndex: 2, text: "Hello ", done: false });

		const res = parseAgyCliLine('{"event":"result","result":{"status":"SUCCESS","response":"Hello world","usage":{"input_tokens":500,"output_tokens":20,"thinking_tokens":10,"cache_read_tokens":200,"total_tokens":720}}}');
		assert.equal(res?.type, "result");
		if (res?.type === "result") {
			assert.equal(res.status, "SUCCESS");
			assert.deepEqual(res.usage, { input: 500, output: 20, cacheRead: 200, cacheWrite: 0, thinking: 10 });
		}
	});
});

describe("streamAntigravityCli + multi-session MCP bridge + live process reuse", () => {
	function makeFakeChild() {
		const emitter = new EventEmitter();
		const stdin = new PassThrough();
		const stdout = new PassThrough();
		const stderr = new PassThrough();
		let killed = false;
		return Object.assign(emitter, {
			stdin,
			stdout,
			stderr,
			get killed() { return killed; },
			kill() {
				if (killed) return true;
				killed = true;
				setImmediate(() => emitter.emit("close", 0));
				return true;
			},
		});
	}

	it("streams text and admits + resolves MCP tool calls across a held live process", async () => {
		let spawnCount = 0;
		let capturedCwd = "";
		let activeChild = makeFakeChild();

		const tool = {
			name: "ask_quiz",
			description: "Ask the learner a question",
			parameters: Type.Object({ prompt: Type.String() }),
		};

		const streamFn = createAntigravityCliStreamFunction(async (args, options) => {
			spawnCount++;
			capturedCwd = options.cwd;
			assert.ok(args.includes("--agent") && args.includes("crux-tutor"));
			activeChild = makeFakeChild();

			const mcpConfig = JSON.parse(readFileSync(join(options.cwd, ".agents", "mcp_config.json"), "utf8")) as {
				mcpServers: { learnharness: { serverUrl: string; headers: { Authorization: string }; tools: Record<string, { eager: boolean }> } };
			};
			assert.equal(mcpConfig.mcpServers.learnharness.tools.ask_quiz?.eager, true);
			const agentMd = readFileSync(join(options.cwd, ".agents", "agents", "crux-tutor.md"), "utf8");
			assert.match(agentMd, /tools: \[\]/);
			assert.match(agentMd, /Custom tutor instructions/);

			// Simulate Antigravity CLI's unauthenticated probe followed by an authenticated MCP session.
			const probeRes = await fetch(mcpConfig.mcpServers.learnharness.serverUrl, { method: "POST" });
			assert.equal(probeRes.status, 401);

			activeChild.stdin.once("data", () => {
				void (async () => {
					activeChild.stdout.write('{"event":"init","conversation_id":"00000000-0000-4000-8000-000000000001","init":{}}\n');
					activeChild.stdout.write('{"event":"step_update","step_update":{"step_index":1,"state":"DONE","step_type":"agent_response","text_delta":"Let us check: "}}\n');

					const client = new Client({ name: "agy-fake", version: "1.4.10" });
					const transport = new StreamableHTTPClientTransport(
						new URL(mcpConfig.mcpServers.learnharness.serverUrl),
						{ requestInit: { headers: mcpConfig.mcpServers.learnharness.headers } },
					);
					await client.connect(transport);
					const toolReply = await client.callTool({
						name: "ask_quiz",
						arguments: { prompt: "What is Ohm's law?" },
					});
					await client.close();

					const replyText = ((toolReply.content as { type: string; text?: string }[])[0]?.text) ?? "";
					activeChild.stdout.write(`{"event":"step_update","step_update":{"step_index":3,"state":"DONE","step_type":"agent_response","text_delta":"Learner said: ${replyText}","usage":{"input_tokens":120,"output_tokens":30,"thinking_tokens":10,"cache_read_tokens":40,"total_tokens":190}}}\n`);
					activeChild.stdout.write('{"event":"result","result":{"status":"SUCCESS","response":"done","usage":{"input_tokens":120,"output_tokens":30,"thinking_tokens":10,"cache_read_tokens":40,"total_tokens":190}}}\n');
				})();
			});

			return activeChild as never;
		});

		const model = DEFAULT_ANTIGRAVITY_CLI_MODELS[0]!;
		const initialMessages = [
			{ role: "user" as const, content: "Teach me circuits", timestamp: 1 },
		];

		const firstMsg = await streamFn(model, normalizeContext({ systemPrompt: "Custom tutor instructions", tools: [tool], messages: initialMessages }), { sessionId: "sess-1", reasoning: "low" }).result();
		assert.equal(spawnCount, 1);
		assert.equal(firstMsg.stopReason, "toolUse");
		const toolCall = firstMsg.content.find((b) => b.type === "toolCall");
		assert.ok(toolCall && toolCall.type === "toolCall");
		assert.equal(toolCall.name, "ask_quiz");
		assert.deepEqual(toolCall.arguments, { prompt: "What is Ohm's law?" });

		// Continue in the same held process without respawning agy!
		const secondMessages = [
			...initialMessages,
			firstMsg,
			{
				role: "toolResult" as const,
				toolCallId: toolCall.id,
				toolName: "ask_quiz",
				content: [{ type: "text" as const, text: "V = I * R" }],
				isError: false,
				timestamp: 2,
			},
		];
		const secondMsg = await streamFn(model, normalizeContext({ systemPrompt: "Custom tutor instructions", tools: [tool], messages: secondMessages }), { sessionId: "sess-1", reasoning: "low" }).result();
		assert.equal(spawnCount, 1, "reused live agy process across MCP tool boundary");
		assert.equal(secondMsg.stopReason, "stop");
		const finalText = secondMsg.content.find((b) => b.type === "text");
		assert.ok(finalText && finalText.type === "text");
		assert.match(finalText.text, /Learner said: V = I \* R/);
		assert.equal(secondMsg.usage.totalTokens, 190);
		assert.ok(capturedCwd.length > 0);
	});

	it("permits read_file when images are staged and rejects it when no images are staged", async () => {
		const runWithReadFile = async (withImage: boolean) => {
			let capturedAgentMd = "";
			const streamFn = createAntigravityCliStreamFunction(async (_args, options) => {
				capturedAgentMd = readFileSync(join(options.cwd, ".agents", "agents", "crux-tutor.md"), "utf8");
				const child = makeFakeChild();
				child.stdin.once("data", () => {
					child.stdout.write('{"event":"init","conversation_id":"00000000-0000-4000-8000-000000000002","init":{}}\n');
					child.stdout.write('{"event":"step_update","step_update":{"step_index":1,"state":"ACTIVE","step_type":"tool","tool_name":"read_file"}}\n');
					child.stdout.write('{"event":"step_update","step_update":{"step_index":1,"state":"DONE","step_type":"tool","tool_name":"read_file"}}\n');
					child.stdout.write('{"event":"step_update","step_update":{"step_index":2,"state":"DONE","step_type":"agent_response","text_delta":"I see a red square."}}\n');
					child.stdout.write('{"event":"result","result":{"status":"SUCCESS","response":"I see a red square."}}\n');
				});
				return child as never;
			});
			const model = DEFAULT_ANTIGRAVITY_CLI_MODELS[0]!;
			const content = withImage
				? [
					{ type: "text" as const, text: "What is in this image?" },
					{ type: "image" as const, mimeType: "image/png", data: "YWJj" },
				]
				: "Hello without images";
			const msg = await streamFn(
				model,
				normalizeContext({ systemPrompt: "Tutor", tools: [], messages: [{ role: "user", content, timestamp: 1 }] }),
				{ sessionId: withImage ? "sess-img" : "sess-no-img", reasoning: "low" },
			).result();
			return { msg, capturedAgentMd };
		};

		const withImg = await runWithReadFile(true);
		assert.match(withImg.capturedAgentMd, /tools: \[read_file\]/);
		assert.equal(withImg.msg.stopReason, "stop");
		const textBlock = withImg.msg.content.find((b) => b.type === "text");
		assert.ok(textBlock && textBlock.type === "text");
		assert.match(textBlock.text, /I see a red square\./);

		const withoutImg = await runWithReadFile(false);
		assert.match(withoutImg.capturedAgentMd, /tools: \[\]/);
		assert.equal(withoutImg.msg.stopReason, "error");
		assert.match(withoutImg.msg.errorMessage ?? "", /unsupported native tool call: read_file/);
	});
});

describe("opt-in, HTTP status guard, and catalog federation", () => {
	function setupOptIn(t: TestContext) {
		const previous = readSettings();
		const path = process.env.PATH;
		const dir = mkdtempSync(join(tmpdir(), "agy-opt-in-"));
		writeFileSync(join(dir, process.platform === "win32" ? "agy.exe" : "agy"), "", { mode: 0o755 });
		process.env.PATH = `${dir}${delimiter}${path ?? ""}`;
		t.after(() => {
			setAntigravityCliModelsForTest(null);
			if (previous) writeSettings(previous); else rmSync(SETTINGS_FILE, { force: true });
			if (path === undefined) delete process.env.PATH; else process.env.PATH = path;
			rmSync(dir, { recursive: true, force: true });
		});
		writeSettings({ version: 1 });
	}

	async function save(body: unknown) {
		return PUT(
			new Request("http://test/api/settings/antigravityCli", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			}),
			{ params: Promise.resolve({ section: "antigravityCli" }) },
		);
	}

	test("opt-in defaults off, gates /api/antigravity-cli and modelCatalog(), and matches refusal wording", async (t) => {
		setupOptIn(t);
		assert.equal(antigravityCliEnabled(), false);
		assert.equal(antigravityCliAvailable(), false);
		assert.equal(providerKeyPresent(ANTIGRAVITY_CLI_PROVIDER), false);
		assert.equal(sanitizeUserSettings({ version: 1, antigravityCli: { enabled: "yes" } })?.antigravityCli?.enabled, undefined);

		const missing = providerKeyMissing(ANTIGRAVITY_CLI_PROVIDER, ["strong"]);
		assert.equal(isProviderKeyRefusal(missing.error), true);
		assert.match(missing.error, /Antigravity CLI is unavailable/);

		// Disabled status check fails 403 without running the version probe.
		const disabledRes = await antigravityCliInstallationResponse(
			new Request("http://test/api/antigravity-cli", { headers: { "x-learnharness-antigravity-cli": "1" } }),
			async () => assert.fail("must not probe when disabled"),
		);
		assert.equal(disabledRes.status, 403);

		// Missing custom header fails 403 even when enabled.
		assert.equal((await save({ enabled: true })).status, 200);
		assert.equal(antigravityCliAvailable(), true);
		const missingHeaderRes = await antigravityCliInstallationResponse(new Request("http://test/api/antigravity-cli"));
		assert.equal(missingHeaderRes.status, 403);

		const okRes = await antigravityCliInstallationResponse(
			new Request("http://test/api/antigravity-cli", { headers: { "x-learnharness-antigravity-cli": "1" } }),
			async () => ({ state: "meets-minimum", version: "1.4.10", minimumVersion: ANTIGRAVITY_CLI_MINIMUM_VERSION }),
		);
		assert.equal(okRes.status, 200);

		const providerRow = catalogProviders().find((p) => p.id === ANTIGRAVITY_CLI_PROVIDER);
		assert.deepEqual(providerRow, { id: ANTIGRAVITY_CLI_PROVIDER, envVar: "", keyPresent: true });
		const models = modelCatalog().models.filter((m) => m.provider === ANTIGRAVITY_CLI_PROVIDER);
		assert.ok(models.length >= 5);
		assert.ok(models.every((m) => m.cost === null && m.contextWindow === null));
		assert.equal(catalogContextLimits().has(`${ANTIGRAVITY_CLI_PROVIDER}:gemini-4-neon`), false);
		assert.equal(validateChatSettings({ model: { provider: ANTIGRAVITY_CLI_PROVIDER, id: "gemini-4-neon" } }).ok, true);
	});
});

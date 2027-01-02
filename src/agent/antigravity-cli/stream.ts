import { execFile, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { isDeepStrictEqual } from "node:util";

import {
	createAssistantMessageEventStream,
	type Api,
	type AssistantMessage,
	type AssistantMessageEventStream,
	type Message,
	type Model,
	type SimpleStreamOptions,
	type StreamFunction,
	type ThinkingLevel,
	type ToolCall,
	type ToolResultMessage,
	type TranscriptContext,
} from "@earendil-works/pi-ai";

import { externalCliEnv } from "../../core/auth-env.ts";
import { addLiveProcess, getLiveProcess, removeLiveProcess, type LiveProcess } from "../claude-code/live-processes.ts";
import { configurationForReuse, conversationForReuse } from "../claude-code/reuse-context.ts";
import { parseAgyCliLine, type AgyCliEvent, type AgyUsage } from "./cli-events.ts";
import { AntigravityCliError } from "./constants.ts";
import { AgyLaunchError, createAgyLauncher, type RunAgy } from "./launch.ts";
import { type AgyEffort } from "./provider.ts";
import { AGY_BRIDGE_SERVER_NAME, createAgyToolBridge, type AgyToolBridge, type PendingAgyToolCall } from "./tool-bridge.ts";
import { toAgyInput, toAgyStreamJsonLine, type StagedAgyImage } from "./transcript.ts";

const PRIVATE_FILE_MODE = 0o600;
const CUSTOM_AGENT_NAME = "crux-tutor";
/** Small coalesce window so parallel MCP tool calls started in the same agent step
 *  arrive together before we admit the batch back to Pi's agent loop. */
const TOOL_BATCH_SETTLE_MS = 60;

const EFFORTS: Record<ThinkingLevel, AgyEffort> = {
	minimal: "low",
	low: "low",
	medium: "medium",
	high: "high",
	xhigh: "xhigh",
	max: "max",
};

const ABORT_MESSAGE = "Request was aborted";
const START_FAILED_MESSAGE = "agy CLI failed to start";
const NO_STOP_REASON_MESSAGE = "agy CLI ended the message without a result";

export function toAgyEffort(model: Model<Api>, level: ThinkingLevel | undefined): AgyEffort | undefined {
	if (!model.reasoning) return undefined;
	return level ? EFFORTS[level] : "medium";
}

type AgyArgsInput = {
	model: string;
	effort?: AgyEffort;
	agentName: string;
	settingsFile: string;
};

export function toAgyArgs(input: AgyArgsInput): string[] {
	return [
		"--input-format",
		"stream-json",
		"--output-format",
		"stream-json",
		"--disable-slash-commands",
		"--agent",
		input.agentName,
		"--model",
		input.model,
		...(input.effort ? ["--effort", input.effort] : []),
		"--settings",
		input.settingsFile,
	];
}

function createOutput(model: Model<Api>): AssistantMessage {
	return {
		role: "assistant",
		content: [],
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "pending",
		timestamp: Date.now(),
	};
}

function normalizeErrorMessage(raw: string): string {
	const text = raw.trim();
	if (/authentication required|not signed in|sign in/i.test(text)) {
		return AntigravityCliError.NotSignedIn;
	}
	return text || "agy CLI returned an error";
}

class AgyTurn {
	private readonly output: AssistantMessage;
	private textContentIndex: number | null = null;
	private thinkingContentIndex: number | null = null;
	private allowImageRead = false;
	started = false;
	finished = false;

	constructor(
		private readonly stream: AssistantMessageEventStream,
		model: Model<Api>,
	) {
		this.output = createOutput(model);
	}

	setAllowImageRead(allow: boolean): void {
		this.allowImageRead = allow;
	}

	handle(event: AgyCliEvent): void {
		if (this.finished) return;

		switch (event.type) {
			case "init":
				return;

			case "thinkingDelta": {
				this.closeTextBlock();
				if (event.thinking) {
					const idx = this.ensureThinkingBlock();
					const block = this.output.content[idx];
					if (block?.type === "thinking") {
						block.thinking += event.thinking;
						this.stream.push({ type: "thinking_delta", contentIndex: idx, delta: event.thinking, partial: this.output });
					}
				}
				if (event.done) this.closeThinkingBlock();
				return;
			}

			case "textDelta": {
				this.closeThinkingBlock();
				if (event.usage) this.applyUsage(event.usage);
				if (event.text) {
					const idx = this.ensureTextBlock();
					const block = this.output.content[idx];
					if (block?.type === "text") {
						block.text += event.text;
						this.stream.push({ type: "text_delta", contentIndex: idx, delta: event.text, partial: this.output });
					}
				}
				if (event.done) this.closeTextBlock();
				return;
			}

			case "toolStep": {
				this.closeThinkingBlock();
				this.closeTextBlock();
				// `read_file` (and legacy `view_file`) is permitted solely when images are staged in the isolated workspace.
				// Any harness MCP tool call is admitted exclusively from the authenticated HTTP bridge,
				// never from stdout alone.
				const isStagedImageRead = this.allowImageRead && (event.toolName === "read_file" || event.toolName === "view_file");
				if (!isStagedImageRead && !event.toolName.startsWith(`mcp_${AGY_BRIDGE_SERVER_NAME}_`) && event.toolName !== "call_mcp_tool") {
					this.fail(`agy CLI emitted an unsupported native tool call: ${event.toolName}`, "error");
				}
				return;
			}

			case "result": {
				this.closeThinkingBlock();
				if (event.usage && this.output.usage.totalTokens === 0) {
					this.applyUsage(event.usage);
				}
				if (event.status !== "SUCCESS") {
					if (event.status === "CANCELED" || event.status === "INTERRUPTED") {
						this.fail(event.error ? normalizeErrorMessage(event.error) : ABORT_MESSAGE, "aborted");
					} else {
						this.fail(normalizeErrorMessage(event.error ?? `agy CLI ended with status ${event.status}`), "error");
					}
					return;
				}
				// If a short non-streaming response only populated `result.response` without deltas, emit it now.
				if (this.output.content.length === 0 && event.response) {
					const idx = this.ensureTextBlock();
					const block = this.output.content[idx];
					if (block?.type === "text") {
						block.text = event.response;
						this.stream.push({ type: "text_delta", contentIndex: idx, delta: event.response, partial: this.output });
					}
				}
				this.closeTextBlock();
				this.start();
				this.output.stopReason = event.finishedReason === "print_timeout" ? "length" : "stop";
				this.finished = true;
				this.stream.push({ type: "done", reason: this.output.stopReason, message: this.output });
				this.stream.end();
				return;
			}
		}
	}

	admit(calls: ToolCall[]): void {
		if (this.finished) return;
		this.closeThinkingBlock();
		this.closeTextBlock();
		this.start();
		for (const call of calls) {
			const contentIndex = this.output.content.length;
			this.output.content.push(call);
			this.stream.push({ type: "toolcall_start", contentIndex, partial: this.output });
			this.stream.push({ type: "toolcall_end", contentIndex, toolCall: call, partial: this.output });
		}
		this.output.stopReason = "toolUse";
		this.finished = true;
		this.stream.push({ type: "done", reason: "toolUse", message: this.output });
		this.stream.end();
	}

	fail(message: string, reason: "aborted" | "error"): void {
		if (this.finished) return;
		this.closeThinkingBlock();
		this.closeTextBlock();
		this.finished = true;
		this.output.stopReason = reason;
		this.output.errorMessage = message;
		this.stream.push({ type: "error", reason, error: this.output });
		this.stream.end();
	}

	getMessage(): AssistantMessage {
		return this.output;
	}

	applyUsage(usage: AgyUsage): void {
		this.output.usage.input = usage.input;
		this.output.usage.output = usage.output;
		this.output.usage.cacheRead = usage.cacheRead;
		this.output.usage.cacheWrite = usage.cacheWrite;
		this.output.usage.totalTokens = usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
	}

	private start(): void {
		if (this.started) return;
		this.started = true;
		this.stream.push({ type: "start", partial: this.output });
	}

	private ensureTextBlock(): number {
		this.start();
		if (this.textContentIndex !== null) return this.textContentIndex;
		const contentIndex = this.output.content.length;
		this.output.content.push({ type: "text", text: "" });
		this.textContentIndex = contentIndex;
		this.stream.push({ type: "text_start", contentIndex, partial: this.output });
		return contentIndex;
	}

	private closeTextBlock(): void {
		if (this.textContentIndex === null) return;
		const idx = this.textContentIndex;
		this.textContentIndex = null;
		const block = this.output.content[idx];
		if (block?.type === "text") {
			this.stream.push({ type: "text_end", contentIndex: idx, content: block.text, partial: this.output });
		}
	}

	private ensureThinkingBlock(): number {
		this.start();
		if (this.thinkingContentIndex !== null) return this.thinkingContentIndex;
		const contentIndex = this.output.content.length;
		this.output.content.push({ type: "thinking", thinking: "" });
		this.thinkingContentIndex = contentIndex;
		this.stream.push({ type: "thinking_start", contentIndex, partial: this.output });
		return contentIndex;
	}

	private closeThinkingBlock(): void {
		if (this.thinkingContentIndex === null) return;
		const idx = this.thinkingContentIndex;
		this.thinkingContentIndex = null;
		const block = this.output.content[idx];
		if (block?.type === "thinking") {
			this.stream.push({ type: "thinking_end", contentIndex: idx, content: block.thinking, partial: this.output });
		}
	}
}

type AgyTurnFiles = {
	cwd: string;
	privateDir: string;
	settingsFile: string;
};

function buildAgentMarkdown(systemPrompt: string, hasImages: boolean): string {
	const toolsList = hasImages ? "[read_file]" : "[]";
	return [
		"---",
		`name: ${CUSTOM_AGENT_NAME}`,
		"description: Crux Harness tutor session agent",
		`tools: ${toolsList}`,
		"mainAgent: true",
		"subagent: false",
		"---",
		systemPrompt,
		"",
	].join("\n");
}

function initMinimalGitMarker(cwd: string): Promise<void> {
	// Antigravity CLI discovers `.agents/` by walking from cwd up to the repository root (`.git`).
	// Running `git init -q` (with a fallback `.git/HEAD` marker if git isn't installed) anchors
	// discovery to this isolated temp folder so ancestor directories can never leak rules or agents.
	return new Promise((resolve) => {
		execFile("git", ["init", "-q"], { cwd, windowsHide: true, timeout: 4_000 }, async (err) => {
			if (err) {
				try {
					await mkdir(join(cwd, ".git"), { recursive: true });
					await writeFile(join(cwd, ".git", "HEAD"), "ref: refs/heads/main\n", "utf8");
				} catch {
					// Ignore fallback errors; workspace root falls back to cwd.
				}
			}
			resolve();
		});
	});
}

async function createAgyTurnFiles(
	systemPrompt: string,
	mcpConfig: string,
	images: readonly StagedAgyImage[],
): Promise<AgyTurnFiles> {
	const cwd = await mkdtemp(join(tmpdir(), "agy-cli-cwd-"));
	let privateDir: string | undefined;
	try {
		privateDir = await mkdtemp(join(tmpdir(), "agy-cli-private-"));
		await initMinimalGitMarker(cwd);

		const agentsDir = join(cwd, ".agents", "agents");
		await mkdir(agentsDir, { recursive: true });
		await writeFile(
			join(cwd, ".agents", "mcp_config.json"),
			mcpConfig,
			{ encoding: "utf8", mode: PRIVATE_FILE_MODE },
		);
		await writeFile(
			join(agentsDir, `${CUSTOM_AGENT_NAME}.md`),
			buildAgentMarkdown(systemPrompt, images.length > 0),
			{ encoding: "utf8", mode: PRIVATE_FILE_MODE },
		);

		for (const image of images) {
			await writeFile(join(cwd, image.filename), Buffer.from(image.data, "base64"), { mode: PRIVATE_FILE_MODE });
		}

		const allowRules = [
			`mcp(${AGY_BRIDGE_SERVER_NAME}/*)`,
			...(images.length > 0 ? [`read_file(${cwd.replaceAll("\\", "/")})`] : []),
		];
		const settingsFile = join(privateDir, "settings.json");
		const sessionSettings = {
			disableSlashCommands: true,
			allowNonWorkspaceAccess: false,
			notifications: false,
			showTips: false,
			showFeedbackSurvey: false,
			permissions: {
				allow: allowRules,
			},
		};
		await writeFile(settingsFile, JSON.stringify(sessionSettings), { encoding: "utf8", mode: PRIVATE_FILE_MODE });

		return { cwd, privateDir, settingsFile };
	} catch (error) {
		await Promise.all([
			rm(cwd, { recursive: true, force: true }),
			...(privateDir ? [rm(privateDir, { recursive: true, force: true })] : []),
		]);
		throw error;
	}
}

async function removeAgyTurnResources(bridge: AgyToolBridge, files: AgyTurnFiles, conversationId: string | null): Promise<void> {
	const cleanups: Promise<unknown>[] = [
		bridge.close(),
		rm(files.cwd, { recursive: true, force: true }),
		rm(files.privateDir, { recursive: true, force: true }),
	];
	if (conversationId && /^[0-9a-f-]{36}$/i.test(conversationId)) {
		// Clean up the ephemeral brain folder Antigravity CLI creates for headless turns so we don't clutter disk.
		const brainDir = join(homedir(), ".gemini", "antigravity-cli", "brain", conversationId);
		cleanups.push(rm(brainDir, { recursive: true, force: true }).catch(() => {}));
	}
	await Promise.all(cleanups);
}

class AgyProcess implements LiveProcess {
	toolCallIds: string[] = [];
	private stderr = "";
	private closed = false;
	private stopping = false;
	private killTimer: NodeJS.Timeout | undefined;
	private batchTimer: NodeJS.Timeout | undefined;
	private signal: AbortSignal | undefined;
	private admitted: PendingAgyToolCall[] = [];
	private pendingError: string | undefined;
	private agyConversationId: string | null = null;

	constructor(
		private readonly child: ChildProcessWithoutNullStreams,
		private readonly bridge: AgyToolBridge,
		private readonly files: AgyTurnFiles,
		private turn: AgyTurn,
		readonly owner: symbol,
		readonly sessionId: string | undefined,
		private readonly configuration: unknown,
		private conversation: unknown[],
		private readonly hasImages: boolean,
	) {}

	start(stdinLine: string, signal: AbortSignal | undefined): void {
		this.child.once("close", (code: number | null) => {
			const detail = this.stderr.trim() ? normalizeErrorMessage(this.stderr) : `agy CLI exited with code ${code}`;
			this.handleClose(detail);
		});
		this.child.once("error", (error) => {
			console.error("agy CLI process failed:", error);
			this.turn.fail(START_FAILED_MESSAGE, "error");
			this.handleClose(START_FAILED_MESSAGE);
		});
		this.child.stderr.setEncoding("utf8");
		this.child.stderr.on("data", (chunk: string) => {
			this.stderr = (this.stderr + chunk).slice(-65_536);
		});
		this.child.stdin.on("error", (error) => console.error("agy CLI stdin closed early:", error));

		createInterface({ input: this.child.stdout }).on("line", (line) => {
			try {
				this.handleLine(line);
			} catch {
				this.fail("agy CLI emitted malformed stream output");
			}
		});

		this.setSignal(signal);
		if (!this.stopping) {
			this.child.stdin.write(`${stdinLine}\n`);
		}
	}

	scheduleAdmissionFlush(): void {
		if (this.stopping || this.turn.finished) return;
		clearTimeout(this.batchTimer);
		this.batchTimer = setTimeout(() => {
			this.batchTimer = undefined;
			this.flushAdmissions();
		}, TOOL_BATCH_SETTLE_MS);
		this.batchTimer.unref();
	}

	flushAdmissions(): void {
		if (this.stopping || this.turn.finished) return;
		const pending = this.bridge.getPendingToolCalls();
		if (pending.length === 0) return;

		const calls: ToolCall[] = pending.map((call) => ({
			type: "toolCall",
			id: call.id,
			name: call.name,
			arguments: structuredClone(call.arguments),
		}));

		this.admitted = pending;
		this.toolCallIds = pending.map((call) => call.id);
		this.turn.admit(calls);
		this.conversation.push(...structuredClone(conversationForReuse([this.turn.getMessage()])));
		if (this.sessionId) addLiveProcess(this);
		else this.kill();
	}

	canContinue(
		owner: symbol,
		sessionId: string | undefined,
		configuration: unknown,
		messages: Message[],
		results: ToolResultMessage[],
	): boolean {
		const conversation = conversationForReuse(messages);
		return !this.stopping && owner === this.owner && !!sessionId && sessionId === this.sessionId
			&& isDeepStrictEqual(configuration, this.configuration)
			&& isDeepStrictEqual(conversation.slice(0, this.conversation.length), this.conversation)
			&& conversation.length === this.conversation.length + this.admitted.length
			&& results.length === this.admitted.length
			&& new Set(results.map((result) => result.toolCallId)).size === results.length
			&& this.admitted.every((call) => results.some((result) => result.toolCallId === call.id && result.toolName === call.name));
	}

	continueTurn(turn: AgyTurn, messages: Message[], results: ToolResultMessage[], signal: AbortSignal | undefined): void {
		removeLiveProcess(this);
		const admitted = this.admitted;
		this.admitted = [];
		this.conversation = structuredClone(conversationForReuse(messages));
		this.turn = turn;
		this.turn.setAllowImageRead(this.hasImages);
		this.setSignal(signal);
		if (this.stopping) return;
		for (const call of admitted) {
			const result = results.find((candidate) => candidate.toolCallId === call.id)!;
			this.bridge.resolveToolCall(call, result);
		}
		if (this.bridge.getPendingToolCalls().length > 0) {
			this.scheduleAdmissionFlush();
		}
	}

	kill(): void {
		removeLiveProcess(this);
		clearTimeout(this.batchTimer);
		if (this.stopping || this.closed) return;
		this.stopping = true;
		try {
			this.child.stdin.end();
		} catch {
			// Ignore already-closed stdin.
		}
		this.child.kill();
		this.killTimer = setTimeout(() => this.child.kill("SIGKILL"), 1000);
		this.killTimer.unref();
	}

	fail(message: string): void {
		if (this.sessionId && this.turn.finished && this.toolCallIds.length > 0) {
			this.pendingError = message;
		}
		this.turn.fail(message, "error");
		this.kill();
		if (this.pendingError) addLiveProcess(this);
	}

	consumeFailure(owner: symbol, turn: AgyTurn): boolean {
		if (owner !== this.owner || !this.pendingError) return false;
		const message = this.pendingError;
		this.pendingError = undefined;
		this.kill();
		turn.fail(message, "error");
		return true;
	}

	private readonly abort = () => {
		this.turn.fail(ABORT_MESSAGE, "aborted");
		this.kill();
	};

	private setSignal(signal: AbortSignal | undefined): void {
		this.signal?.removeEventListener("abort", this.abort);
		this.signal = signal;
		signal?.addEventListener("abort", this.abort, { once: true });
		if (signal?.aborted) this.abort();
	}

	private handleLine(line: string): void {
		if (this.stopping || !line.trim()) return;
		const event = parseAgyCliLine(line);
		if (!event) return;

		if (event.type === "init" && event.conversationId) {
			this.agyConversationId = event.conversationId;
			return;
		}

		// When a tool call is waiting on Pi, ignore the CLI's own ACTIVE tool_step echo;
		// any unexpected completion before tool resolution is a protocol violation.
		if (this.turn.finished) {
			if (event.type === "toolStep" && event.state === "ACTIVE") return;
			if (event.type === "result" && event.status !== "SUCCESS") {
				this.fail(normalizeErrorMessage(event.error ?? `agy CLI ended with status ${event.status}`));
				return;
			}
			this.fail("agy CLI moved on while harness tool calls were waiting for results");
			return;
		}

		this.turn.handle(event);
		if (this.turn.finished) {
			this.kill();
		}
	}

	private handleClose(message: string): void {
		if (this.closed) return;
		this.closed = true;
		clearTimeout(this.batchTimer);
		clearTimeout(this.killTimer);
		removeLiveProcess(this);
		if (this.pendingError) addLiveProcess(this);
		this.signal?.removeEventListener("abort", this.abort);
		if (this.stderr.trim() && !this.turn.finished) {
			console.error("agy CLI stderr:", this.stderr.trim());
		}
		this.turn.fail(message || NO_STOP_REASON_MESSAGE, "error");
		removeAgyTurnResources(this.bridge, this.files, this.agyConversationId).catch((error: unknown) => {
			console.error("agy CLI cleanup failed:", error);
		});
	}
}

function continueLiveAgyProcess(
	turn: AgyTurn,
	owner: symbol,
	sessionId: string | undefined,
	configuration: unknown,
	messages: Message[],
	signal: AbortSignal | undefined,
): boolean {
	const assistantIndex = messages.findLastIndex((message) => message.role === "assistant");
	const assistant = messages[assistantIndex];
	if (assistant?.role !== "assistant") return false;
	const ids = assistant.content.flatMap((block) => (block.type === "toolCall" ? [block.id] : []));
	const process = getLiveProcess(ids, owner, sessionId);
	if (!(process instanceof AgyProcess)) return false;
	if (process.consumeFailure(owner, turn)) return true;
	const trailing = messages.slice(assistantIndex + 1);
	const results = trailing.filter((message): message is ToolResultMessage => message.role === "toolResult");
	if (trailing.length !== results.length || !process.canContinue(owner, sessionId, configuration, messages, results)) {
		process.kill();
		return false;
	}
	process.continueTurn(turn, messages, results, signal);
	return true;
}

async function startAgyProcess(
	runAgy: RunAgy,
	turn: AgyTurn,
	model: Model<Api>,
	context: TranscriptContext,
	options: SimpleStreamOptions | undefined,
	owner: symbol,
	configuration: unknown,
	env: NodeJS.ProcessEnv,
): Promise<void> {
	if (options?.signal?.aborted) {
		turn.fail(ABORT_MESSAGE, "aborted");
		return;
	}
	const input = toAgyInput(context.messages);
	const hasImages = input.images.length > 0;
	turn.setAllowImageRead(hasImages);
	let cliProcess: AgyProcess | undefined;
	const bridge = await createAgyToolBridge(input.tools, {
		onCall: () => cliProcess?.scheduleAdmissionFlush(),
		onError: (error) => cliProcess?.fail(error.message),
	});

	let files: AgyTurnFiles;
	try {
		files = await createAgyTurnFiles(input.systemPrompt, bridge.mcpConfig, input.images);
	} catch (error) {
		await bridge.close();
		throw error;
	}

	if (options?.signal?.aborted) {
		turn.fail(ABORT_MESSAGE, "aborted");
		await removeAgyTurnResources(bridge, files, null);
		return;
	}

	let child: ChildProcessWithoutNullStreams | null;
	try {
		const args = toAgyArgs({
			model: model.id,
			effort: toAgyEffort(model, options?.reasoning),
			agentName: CUSTOM_AGENT_NAME,
			settingsFile: files.settingsFile,
		});
		child = await runAgy(args, { cwd: files.cwd, env, signal: options?.signal });
	} catch (error) {
		await removeAgyTurnResources(bridge, files, null);
		throw error;
	}

	if (!child) {
		turn.fail(AntigravityCliError.CliNotFound, "error");
		await removeAgyTurnResources(bridge, files, null);
		return;
	}

	cliProcess = new AgyProcess(
		child,
		bridge,
		files,
		turn,
		owner,
		options?.sessionId,
		configuration,
		structuredClone(conversationForReuse(context.messages)),
		hasImages,
	);
	cliProcess.start(toAgyStreamJsonLine(input.promptText), options?.signal);
}

export function createAntigravityCliStreamFunction(runAgy: RunAgy): StreamFunction<Api, SimpleStreamOptions> {
	const owner = Symbol("antigravity-cli stream owner");
	return (model, context, options) => {
		const stream = createAssistantMessageEventStream();
		const turn = new AgyTurn(stream, model);
		const env = externalCliEnv();
		const effort = toAgyEffort(model, options?.reasoning) ?? "fixed";
		const configuration = { request: configurationForReuse(model, context, effort), env };

		if (continueLiveAgyProcess(turn, owner, options?.sessionId, configuration, context.messages, options?.signal)) {
			return stream;
		}

		startAgyProcess(runAgy, turn, model, context, options, owner, configuration, env).catch((error: unknown) => {
			console.error("agy CLI turn failed:", error);
			turn.fail(
				options?.signal?.aborted
					? ABORT_MESSAGE
					: error instanceof AgyLaunchError
						? error.message
						: START_FAILED_MESSAGE,
				options?.signal?.aborted ? "aborted" : "error",
			);
		});

		return stream;
	};
}

export const streamAntigravityCli = createAntigravityCliStreamFunction(createAgyLauncher());

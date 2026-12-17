export type AgyUsage = {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	thinking: number;
};

export type AgyCliEvent =
	| { type: "init"; conversationId: string }
	| { type: "textDelta"; stepIndex: number; text: string; done: boolean; usage?: AgyUsage }
	| { type: "thinkingDelta"; stepIndex: number; thinking: string; done: boolean }
	| { type: "toolStep"; stepIndex: number; state: "ACTIVE" | "DONE"; toolName: string; parameters?: Record<string, unknown>; errorMessage?: string }
	| { type: "result"; status: string; response: string; error?: string; finishedReason?: string; usage?: AgyUsage };

function asRecord(value: unknown): Record<string, unknown> | null {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

function toSafeNonNegative(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}

function parseUsage(raw: unknown): AgyUsage | undefined {
	const record = asRecord(raw);
	if (!record) return undefined;
	const rawInput = toSafeNonNegative(record.input_tokens);
	const cacheRead = toSafeNonNegative(record.cache_read_tokens);
	// Antigravity CLI reports uncached input_tokens alongside cache_read_tokens when cache hits occur,
	// or total input_tokens with cache_read_tokens <= input_tokens on initial cache reads. Keep Pi's
	// convention (input = non-cached input tokens, cacheRead = cached input tokens) without negative underflow.
	const total = toSafeNonNegative(record.total_tokens);
	const output = toSafeNonNegative(record.output_tokens);
	const input = total > 0 && rawInput + output === total && cacheRead > 0 && rawInput >= cacheRead
		? rawInput - cacheRead
		: rawInput;
	return {
		input,
		output,
		cacheRead,
		cacheWrite: toSafeNonNegative(record.cache_write_tokens),
		thinking: toSafeNonNegative(record.thinking_tokens),
	};
}

export function parseAgyCliLine(line: string): AgyCliEvent | null {
	const parsed = asRecord(JSON.parse(line));
	if (!parsed || typeof parsed.event !== "string") return null;

	switch (parsed.event) {
		case "init": {
			const conversationId = typeof parsed.conversation_id === "string" ? parsed.conversation_id : "";
			return { type: "init", conversationId };
		}

		case "step_update": {
			const step = asRecord(parsed.step_update);
			if (!step) return null;
			const stepIndex = typeof step.step_index === "number" ? step.step_index : 0;
			const state = step.state === "DONE" ? "DONE" : "ACTIVE";
			const stepType = typeof step.step_type === "string" ? step.step_type : "";
			const usage = parseUsage(step.usage);

			if (stepType === "agent_response") {
				const text = typeof step.text_delta === "string" ? step.text_delta : "";
				const thinking = typeof step.thinking_delta === "string"
					? step.thinking_delta
					: typeof step.thought_delta === "string"
						? step.thought_delta
						: "";
				if (thinking) {
					return { type: "thinkingDelta", stepIndex, thinking, done: state === "DONE" && !text };
				}
				return { type: "textDelta", stepIndex, text, done: state === "DONE", ...(usage ? { usage } : {}) };
			}

			if (stepType === "thinking" || stepType === "thought") {
				const thinking = typeof step.thinking_delta === "string"
					? step.thinking_delta
					: typeof step.text_delta === "string"
						? step.text_delta
						: "";
				return { type: "thinkingDelta", stepIndex, thinking, done: state === "DONE" };
			}

			if (stepType === "tool") {
				const toolInfo = asRecord(step.tool_info);
				const toolName = typeof step.tool_name === "string"
					? step.tool_name
					: typeof toolInfo?.name === "string"
						? toolInfo.name
						: "";
				const params = asRecord(toolInfo?.parameters) ?? undefined;
				const errObj = asRecord(toolInfo?.error);
				const errorMessage = typeof errObj?.message === "string" ? errObj.message : undefined;
				return {
					type: "toolStep",
					stepIndex,
					state,
					toolName,
					...(params ? { parameters: params } : {}),
					...(errorMessage ? { errorMessage } : {}),
				};
			}

			return null;
		}

		case "result": {
			const res = asRecord(parsed.result);
			if (!res) return null;
			return {
				type: "result",
				status: typeof res.status === "string" ? res.status : "ERROR",
				response: typeof res.response === "string" ? res.response : "",
				...(typeof res.error === "string" && res.error ? { error: res.error } : {}),
				...(typeof res.finished_reason === "string" ? { finishedReason: res.finished_reason } : {}),
				...(parseUsage(res.usage) ? { usage: parseUsage(res.usage) } : {}),
			};
		}

		default:
			return null;
	}
}

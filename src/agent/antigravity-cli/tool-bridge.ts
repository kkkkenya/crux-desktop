import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import * as http from "node:http";
import type { AddressInfo } from "node:net";

import type { ImageContent, JsonObject, TextContent, Tool, ToolResultMessage } from "@earendil-works/pi-ai";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
	CallToolRequestSchema,
	ErrorCode,
	ListToolsRequestSchema,
	McpError,
	type CallToolResult,
	type Tool as McpTool,
} from "@modelcontextprotocol/sdk/types.js";

export const AGY_BRIDGE_SERVER_NAME = "learnharness";
export const AGY_EAGER_TOOL_PREFIX = `mcp_${AGY_BRIDGE_SERVER_NAME}_`;

const LOOPBACK_HOST = "127.0.0.1";
const TOKEN_BYTES = 32;

export type PendingAgyToolCall = { id: string; name: string; arguments: JsonObject };

type BridgeCallbacks = {
	onCall(call: PendingAgyToolCall): void;
	onError(error: Error): void;
	onCancel?(call: PendingAgyToolCall): void;
};

export type AgyToolBridge = {
	/** Workspace `.agents/mcp_config.json` content (eager tools + disabled timeout). */
	mcpConfig: string;
	waitForToolCalls(count: number): Promise<PendingAgyToolCall[]>;
	resolveToolCall(call: PendingAgyToolCall, result: ToolResultMessage): void;
	getPendingToolCalls(): PendingAgyToolCall[];
	close(): Promise<void>;
};

type ToolCallWaiter = {
	count: number;
	resolve: (calls: PendingAgyToolCall[]) => void;
	reject: (error: Error) => void;
};

export function toolNameFromAgyStep(toolName: string): string | null {
	if (toolName.startsWith(AGY_EAGER_TOOL_PREFIX)) {
		return toolName.slice(AGY_EAGER_TOOL_PREFIX.length);
	}
	return null;
}

function toMcpTool(tool: Tool): McpTool {
	return {
		name: tool.name,
		description: tool.description,
		inputSchema: tool.parameters as McpTool["inputSchema"],
	};
}

function toCallToolContent(block: TextContent | ImageContent): CallToolResult["content"][number] {
	if (block.type === "text") return { type: "text", text: block.text };
	return { type: "image", data: block.data, mimeType: block.mimeType };
}

function toCallToolResult(result: ToolResultMessage): CallToolResult {
	const content = result.content.map(toCallToolContent);
	return {
		content: content.length > 0 ? content : [{ type: "text", text: "" }],
		...(result.isError ? { isError: true } : {}),
	};
}

class ToolCallQueue {
	private readonly results = new Map<PendingAgyToolCall, (result: CallToolResult) => void>();
	private waiters: ToolCallWaiter[] = [];

	add(call: PendingAgyToolCall, signal: AbortSignal, onCancel?: (call: PendingAgyToolCall) => void): Promise<CallToolResult> {
		const result = new Promise<CallToolResult>((resolve) => {
			const settle = (value: CallToolResult) => {
				signal.removeEventListener("abort", cancel);
				this.results.delete(call);
				resolve(value);
			};
			const cancel = () => {
				if (!this.results.has(call)) return;
				onCancel?.(call);
				settle({ content: [{ type: "text", text: "MCP request cancelled" }], isError: true });
			};

			this.results.set(call, settle);
			signal.addEventListener("abort", cancel, { once: true });
			if (signal.aborted) cancel();
		});

		this.wakeWaiters();
		return result;
	}

	waitFor(count: number): Promise<PendingAgyToolCall[]> {
		return new Promise((resolve, reject) => {
			this.waiters.push({ count, resolve, reject });
			this.wakeWaiters();
		});
	}

	resolve(call: PendingAgyToolCall, result: ToolResultMessage): void {
		this.results.get(call)?.(toCallToolResult(result));
	}

	list(): PendingAgyToolCall[] {
		return [...this.results.keys()];
	}

	clear(): void {
		for (const settle of this.results.values()) {
			settle({ content: [{ type: "text", text: "MCP bridge closed" }], isError: true });
		}
		for (const waiter of this.waiters) waiter.reject(new Error("antigravity-cli tool bridge closed"));
		this.waiters = [];
	}

	private wakeWaiters(): void {
		const calls = this.list();
		const ready = this.waiters.filter((waiter) => calls.length >= waiter.count);
		this.waiters = this.waiters.filter((waiter) => calls.length < waiter.count);
		for (const waiter of ready) waiter.resolve(calls);
	}
}

function extractCallId(meta: Record<string, unknown> | undefined, seenIds: Set<string>): string {
	const progress = meta?.progressToken;
	if ((typeof progress === "string" || typeof progress === "number") && String(progress).trim()) {
		const candidate = `agy_${String(progress).trim()}`;
		if (!seenIds.has(candidate)) return candidate;
	}
	return `agy_${randomUUID()}`;
}

function createMcpServer(tools: Tool[], queue: ToolCallQueue, seenIds: Set<string>, callbacks?: BridgeCallbacks): Server {
	const server = new Server({ name: AGY_BRIDGE_SERVER_NAME, version: "1.0.0" }, { capabilities: { tools: {} } });

	server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: tools.map(toMcpTool) }));

	server.setRequestHandler(CallToolRequestSchema, (request, extra) => {
		if (!tools.some((tool) => tool.name === request.params.name)) {
			const error = new McpError(ErrorCode.InvalidParams, "agy CLI requested an undeclared harness tool");
			callbacks?.onError(error);
			throw error;
		}
		const id = extractCallId(request.params._meta as Record<string, unknown> | undefined, seenIds);
		seenIds.add(id);
		const call: PendingAgyToolCall = {
			id,
			name: request.params.name,
			arguments: (request.params.arguments ?? {}) as JsonObject,
		};
		const result = queue.add(call, extra.signal, callbacks?.onCancel);
		callbacks?.onCall(call);
		return result;
	});

	return server;
}

function isAuthorized(header: string | undefined, expected: Buffer): boolean {
	if (header === undefined) return false;
	const actual = Buffer.from(header);
	return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function listen(server: http.Server): Promise<AddressInfo> {
	return new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, LOOPBACK_HOST, () => resolve(server.address() as AddressInfo));
	});
}

function closeHttpServer(server: http.Server): Promise<void> {
	server.closeAllConnections();
	return new Promise((resolve, reject) => {
		server.close((error) => {
			if (error) reject(error);
			else resolve();
		});
	});
}

function toAgyMcpConfig(port: number, authorization: string, tools: Tool[]): string {
	const eagerTools: Record<string, { eager: boolean }> = {};
	for (const tool of tools) {
		eagerTools[tool.name] = { eager: true };
	}
	return JSON.stringify({
		mcpServers: {
			[AGY_BRIDGE_SERVER_NAME]: {
				serverUrl: `http://${LOOPBACK_HOST}:${port}/mcp`,
				headers: { Authorization: authorization },
				// Question tools stay open until the learner answers; disable the 3m MCP call timeout.
				timeoutSeconds: -1,
				enabledTools: tools.map((tool) => tool.name),
				tools: eagerTools,
			},
		},
	});
}

export async function createAgyToolBridge(tools: Tool[], callbacks?: BridgeCallbacks): Promise<AgyToolBridge> {
	const authorization = `Bearer ${randomBytes(TOKEN_BYTES).toString("hex")}`;
	const expected = Buffer.from(authorization);
	const queue = new ToolCallQueue();
	const seenIds = new Set<string>();

	// Antigravity CLI sends an unauthenticated probe POST before opening its real
	// authenticated MCP session, so instantiate a fresh Server+Transport per session.
	const sessions = new Map<string, { server: Server; transport: StreamableHTTPServerTransport }>();

	const httpServer = http.createServer(async (req, res) => {
		if (!isAuthorized(req.headers.authorization, expected)) {
			res.writeHead(401).end();
			return;
		}
		try {
			const sidHeader = req.headers["mcp-session-id"];
			const sid = Array.isArray(sidHeader) ? sidHeader[0] : sidHeader;
			let session = sid ? sessions.get(sid) : undefined;
			if (!session) {
				const mcpServer = createMcpServer(tools, queue, seenIds, callbacks);
				let transport!: StreamableHTTPServerTransport;
				transport = new StreamableHTTPServerTransport({
					sessionIdGenerator: () => {
						const id = randomUUID();
						sessions.set(id, { server: mcpServer, transport });
						return id;
					},
					onsessionclosed: (closedId) => {
						sessions.delete(closedId);
					},
				});
				await mcpServer.connect(transport);
				session = { server: mcpServer, transport };
			}
			await session.transport.handleRequest(req, res);
		} catch (error) {
			console.error("antigravity-cli tool bridge request failed", error);
			if (!res.headersSent) res.writeHead(500);
			res.end();
		}
	});

	const { port } = await listen(httpServer);

	return {
		mcpConfig: toAgyMcpConfig(port, authorization, tools),
		waitForToolCalls: (count) => queue.waitFor(count),
		resolveToolCall: (call, result) => queue.resolve(call, result),
		getPendingToolCalls: () => queue.list(),
		close: async () => {
			queue.clear();
			const active = [...sessions.values()];
			sessions.clear();
			await Promise.all(active.map((s) => s.server.close().catch(() => {})));
			await closeHttpServer(httpServer);
		},
	};
}

import type { ImageContent, Message, TextContent, Tool } from "@earendil-works/pi-ai";
import { getCurrentSystemPrompt, getCurrentTools } from "@earendil-works/pi-ai/utils/transcript";

export type StagedAgyImage = {
	filename: string;
	mimeType: string;
	data: string;
};

export type AgyInput = {
	systemPrompt: string;
	tools: Tool[];
	promptText: string;
	images: StagedAgyImage[];
};

function extensionForMime(mimeType: string): string {
	const normalized = mimeType.toLowerCase();
	if (normalized.includes("jpeg") || normalized.includes("jpg")) return "jpg";
	if (normalized.includes("webp")) return "webp";
	if (normalized.includes("gif")) return "gif";
	return "png";
}

function stageBlock(
	block: TextContent | ImageContent,
	images: StagedAgyImage[],
): string {
	if (block.type === "text") return block.text;
	const index = images.length + 1;
	const filename = `.crux-image-${index}.${extensionForMime(block.mimeType)}`;
	images.push({ filename, mimeType: block.mimeType, data: block.data });
	return `[Attached image: @${filename} — call view_file on "${filename}" in the workspace to inspect it.]`;
}

function formatContent(
	content: string | (TextContent | ImageContent)[],
	images: StagedAgyImage[],
): string {
	if (typeof content === "string") return content;
	return content.map((block) => stageBlock(block, images)).filter(Boolean).join("\n");
}

function formatLabelled(
	label: string,
	content: string | (TextContent | ImageContent)[],
	images: StagedAgyImage[],
): string {
	const text = formatContent(content, images);
	return text ? `${label}\n${text}` : label;
}

function getReplayParts(message: Message, images: StagedAgyImage[]): string[] {
	switch (message.role) {
		case "system":
			return [];
		case "user":
			return [formatLabelled("[user]", message.content, images)];
		case "assistant":
			return message.content.flatMap((block) => {
				if (block.type === "text") return [`[assistant]\n${block.text}`];
				if (block.type === "toolCall") return [`[tool call ${block.name}] ${JSON.stringify(block.arguments)}`];
				return [];
			});
		case "toolResult": {
			const label = message.isError ? `[tool result ${message.toolName} error]` : `[tool result ${message.toolName}]`;
			return [formatLabelled(label, message.content, images)];
		}
	}
}

export function toAgyInput(messages: Message[]): AgyInput {
	const conversation = messages.filter((message) => message.role !== "system");
	const images: StagedAgyImage[] = [];
	const [first] = conversation;

	const promptText = conversation.length === 1 && first?.role === "user"
		? formatContent(first.content, images)
		: conversation.flatMap((message) => getReplayParts(message, images)).join("\n\n");

	return {
		systemPrompt: getCurrentSystemPrompt(messages),
		tools: getCurrentTools(messages),
		promptText,
		images,
	};
}

export function toAgyStreamJsonLine(promptText: string): string {
	return JSON.stringify({ event: "user", message: { content: promptText } });
}

"use client";

import { useEffect, useState } from "react";
import { CopyIcon, ExternalLinkIcon } from "lucide-react";
import { copyText, IMAGE_AI_URL } from "@/components/artifacts/image-prompt-action";
import { CHATGPT_URL, IMAGE_TO_TEXT_PROMPT } from "@/src/core/image-ocr-fallback";

/**
 * Shown beneath an image/scan refusal so the learner can transcribe the image
 * into Markdown/text with their own AI (Gemini, ChatGPT, Claude) and share
 * that .md or .txt file back with Crux.
 */
export function ImageOcrHelper() {
	const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");

	useEffect(() => {
		if (status === "idle") return;
		const timer = window.setTimeout(() => setStatus("idle"), 2800);
		return () => window.clearTimeout(timer);
	}, [status]);

	const onCopy = async () => {
		setStatus((await copyText(IMAGE_TO_TEXT_PROMPT)) ? "copied" : "failed");
	};

	return (
		<div
			data-testid="image-ocr-helper"
			className="mb-2 flex flex-col gap-2 rounded-lg border border-border bg-card p-3 text-xs text-muted-foreground"
		>
			<p className="text-foreground">
				Upload your image to Gemini or ChatGPT with this prompt, then save or paste the Markdown (.md or .txt) into Crux.
			</p>
			<div className="flex flex-wrap items-center gap-2">
				<button
					type="button"
					onClick={onCopy}
					data-testid="image-ocr-copy-prompt"
					className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
				>
					<CopyIcon className="size-3.5" aria-hidden="true" />
					Copy transcription prompt
				</button>
				<a
					href={IMAGE_AI_URL}
					target="_blank"
					rel="noopener noreferrer"
					className="inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
				>
					Open Gemini
					<ExternalLinkIcon className="size-3" aria-hidden="true" />
					<span className="sr-only">(opens in a new tab)</span>
				</a>
				<a
					href={CHATGPT_URL}
					target="_blank"
					rel="noopener noreferrer"
					className="inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
				>
					Open ChatGPT
					<ExternalLinkIcon className="size-3" aria-hidden="true" />
					<span className="sr-only">(opens in a new tab)</span>
				</a>
				<span
					role="status"
					aria-live="polite"
					data-testid="image-ocr-copy-toast"
					className={`text-xs text-muted-foreground transition-opacity motion-reduce:transition-none ${status === "idle" ? "opacity-0" : "opacity-100"}`}
				>
					{status === "copied" ? "Copied — paste it with your image" : status === "failed" ? "Could not copy: open the prompt below and copy it" : ""}
				</span>
			</div>
			<details className="text-xs text-muted-foreground">
				<summary className="cursor-pointer select-none hover:text-foreground">Show the prompt</summary>
				<pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap rounded-md border border-border bg-muted p-2.5 font-mono text-[11px] leading-relaxed text-foreground">
					{IMAGE_TO_TEXT_PROMPT}
				</pre>
			</details>
		</div>
	);
}

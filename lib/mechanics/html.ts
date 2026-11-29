import { runFbd } from "./index.ts";

export interface FbdPageResult {
	html: string;
	/** how many fbd blocks were replaced by a figure */
	count: number;
	/** one sentence per block that could not be drawn */
	errors: string[];
}

const unescapeHtml = (s: string) =>
	s
		.replace(/<br\s*\/?>/gi, "\n")
		.replace(/<\/?[a-z][^>]*>/gi, "")
		.replace(/&quot;/g, '"')
		.replace(/&#39;|&apos;/g, "'")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&amp;/g, "&");

/**
 * Replace every fbd block in a saved page (a marking scheme) with the drawn SVG.
 * Accepted forms: a fenced block (three backticks, `fbd`, the JSON, three backticks),
 * with or without a <pre> or <pre><code> around it, and <pre class="fbd"> or
 * <code class="language-fbd"> holding the JSON. The SVG uses plain hex colours on
 * white, the page being a light page.
 */
export function replaceFbdBlocks(html: string): FbdPageResult {
	const errors: string[] = [];
	let count = 0;
	let n = 0;
	const draw = (spec: string) => {
		n++;
		const r = runFbd(unescapeHtml(spec));
		if (!r.ok) {
			errors.push(`figure ${n} (fbd block): ${r.error}`);
			return null;
		}
		count++;
		return r.figure.svg;
	};
	const fence = /(?:<pre\b[^>]*>\s*(?:<code\b[^>]*>)?\s*)?```fbd[ \t]*\r?\n([\s\S]*?)```(?:\s*(?:<\/code>)?\s*<\/pre>)?/g;
	let out = html.replace(fence, (all, spec: string) => draw(spec) ?? all);
	const tagged = /<pre\b[^>]*\bclass="[^"]*\bfbd\b[^"]*"[^>]*>([\s\S]*?)<\/pre>|<pre\b[^>]*>\s*<code\b[^>]*\bclass="[^"]*\blanguage-fbd\b[^"]*"[^>]*>([\s\S]*?)<\/code>\s*<\/pre>/g;
	out = out.replace(tagged, (all, a: string | undefined, b: string | undefined) => draw((a ?? b) as string) ?? all);
	return { html: out, count, errors };
}

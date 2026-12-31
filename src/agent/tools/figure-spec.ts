import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { REGISTRY, kindDef } from "../../../lib/mechanics/registry.ts";
import { kindsForUnit } from "../../../lib/mechanics/unit-kinds.ts";
import { readPromptFile } from "../prompt-segments.ts";
import { serverExecute } from "../tool-execute.ts";

const cache = new Map<string, string>();

function catalog(): string {
	return `Call figure_spec with one of these figure kinds:\n${REGISTRY.map((d) => d.summary).join("\n")}`;
}

/** Return the markdown guide for a REGISTRY figure kind, or the full catalog for any other string. */
/** Page rules, not a figure kind: needed only when a solution is saved, so they
 *  load on demand like the figure guides instead of riding every message. */
const PAGE_GUIDE = "solution-page";

export function figureGuide(kind: string): string {
	const def = kind === PAGE_GUIDE ? { kind } : kindDef(kind);
	if (!def) return catalog();
	const cached = cache.get(def.kind);
	if (cached !== undefined) return cached;
	const text = readPromptFile(`figures/${def.kind}.md`);
	if (text === null) throw new Error(`Missing figure guide: figures/${def.kind}.md`);
	cache.set(def.kind, text);
	return text;
}

/** Return a prompt segment with the unit's figure guides (at most 3), or null when none apply. */
export function figureGuidesSegment(unit: string | undefined): string | null {
	const kinds = kindsForUnit(unit);
	if (kinds.length === 0) return null;
	const header = `## Figure guides for ${unit!.trim()}\n\nThese are the figure kinds this unit uses; follow them directly without calling \`figure_spec\`, and for any other kind call \`figure_spec\`.`;
	return `${header}\n\n${kinds.map((k) => figureGuide(k)).join("\n\n")}`;
}

const input = Type.Object({
	kind: Type.String({
		description: "The figure kind (e.g. beam, incline, circuit, graph), or `solution-page` for the rules of a saved marking scheme page. Any unknown value returns the catalog of all kinds.",
	}),
});

export const figureSpecTool: AgentTool<typeof input> = {
	name: "figure_spec",
	label: "figure_spec",
	description:
		"Return how to write one figure kind's `fbd` spec, with its fields, units, sign conventions, `claimed` value names, and working examples. " +
		"Pass an unknown kind to see the catalog of all available kinds.",
	parameters: input,
	execute: serverExecute("figure_spec", input, ({ kind }) => figureGuide(kind)),
};

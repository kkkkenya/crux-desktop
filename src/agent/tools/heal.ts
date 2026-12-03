/**
 * THE UNIVERSAL ARGUMENT HEAL — the agent-boundary wiring (owner,
 * 2026-10-09 — generalize the 2026-10-04 practice heal).
 *
 * Every weak-model argument wobble incident produced a heal wired ONLY
 * to the tool where it landed — parseOptionsIfString (questions,
 * 2026-09-26), healStringifiedArrays (extraction),
 * healEncodedArguments (practice, 2026-10-04) — and the whitehead death
 * loop (2026-10-09: quiz `type: "\"predict\""` rejected ten times,
 * byte-identical, in a session the lesson never reached) happened
 * precisely because the practice heal never reached the quiz tools. The
 * owner ruling: this is ONE standard pattern, applied at EVERY tool —
 * heal what is mechanically recognizable (a JSON-encoded stand-in for
 * the schema-expected shape; the membership-value debris strip lives in
 * core/value-debris), let validation reject the rest honestly.
 *
 * The pure function lives in core/argument-heal (the display seam needs
 * it too — the tool-parts law); this module is the per-tool/registry
 * wiring at pi's prepareArguments seam — BEFORE TypeBox validation.
 * Well-formed args pass through UNTOUCHED (same reference); heals are
 * idempotent, so a per-tool heal composed under the record-level
 * wrapper is a harmless second pass.
 */

import type { AgentTool } from "@earendil-works/pi-agent-core";
import { healEncodedArguments } from "../../core/argument-heal.ts";
import { repairLatex } from "../../core/math-delims.ts";

export { healEncodedArguments };

/** The tools whose text fields the student reads as maths: LaTeX a JSON reader or a doubling model mangled is put back
 *  before the record is stored (display repairs old records the same way). `figure` is SVG or an fbd spec: skipped. */
const LATEX_TOOLS = new Set(["quiz", "probe", "explain", "recall", "ask_user_question", "problem", "conclude"]);

function repairLatexIn(value: unknown, key?: string): unknown {
	if (typeof value === "string") return key === "figure" ? value : repairLatex(value);
	if (Array.isArray(value)) {
		const mapped = value.map((v) => repairLatexIn(v));
		return mapped.some((v, i) => v !== value[i]) ? mapped : value;
	}
	if (value && typeof value === "object") {
		const entries = Object.entries(value as Record<string, unknown>);
		const mapped = entries.map(([k, v]) => [k, repairLatexIn(v, k)] as const);
		return mapped.some(([, v], i) => v !== entries[i]![1]) ? Object.fromEntries(mapped) : value;
	}
	return value;
}

/** Wrap ONE tool with the standard heal: the tool's own prepareArguments
 *  (options-unwrap, target normalization, …) runs first, then the heal
 *  against the tool's declared schema. Spread-safe (these are plain
 *  object literals) and idempotent. */
export function withArgumentHeal(tool: AgentTool<any>): AgentTool<any> {
	const inner = tool.prepareArguments;
	return {
		...tool,
		prepareArguments: (args: unknown) => {
			const healed = healEncodedArguments(inner ? inner(args) : args, tool.parameters);
			return LATEX_TOOLS.has(tool.name) ? repairLatexIn(healed) : healed;
		},
	};
}

/** The registry-wide form (the owner's "standard pattern everywhere"):
 *  wrap every tool in a tool record. Applied at the registry-assembly
 *  points — createProberTools, createTeacherTools, practiceTools,
 *  bareQuestionTools, the subagent sets — so no tool can ship unwrapped. */
export function healToolRecord(tools: Record<string, AgentTool<any>>): Record<string, AgentTool<any>> {
	return Object.fromEntries(Object.entries(tools).map(([name, tool]) => [name, withArgumentHeal(tool)]));
}

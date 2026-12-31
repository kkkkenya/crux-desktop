/**
 * Probe-phase contracts (the probe→teach split, docs/archive/probe-teach-split.md).
 *
 * The prober concludes its phase with `probe_done` — a server-side tool
 * whose INPUT is the learner assessment (authored by the model, streamed to
 * the learner live, durable in the transcript by the tool result itself).
 * The first `probe_done` in the transcript is the probe→planning seam: the
 * teacher agent is constructed from that point on, and the tool's execute
 * queues the handoff steer through the wake pipeline so the teacher starts
 * immediately after the prober's turn ends (auto-wake, user-decided).
 *
 * Assessment shape (v1 — refine later): the probe was a binary search per
 * dependency strand; the assessment formalizes exactly that. A list of the
 * strands the lesson will depend on, each with a free-form read of where
 * the learner's edge sits.
 */

import { Type, type Static } from "typebox";

/** One dependency strand the planned lesson will rest on. */
export interface ProbeStrand {
	/** Name/description of the strand (e.g. "the derivative as a limit"). */
	strand: string;
	/** To the learner: what he can already do. */
	can?: string;
	/** To the learner: the idea that got mixed up, and how it really goes. */
	mixedUp?: string;
	/** To the learner: what the lesson will teach him here. */
	next?: string;
	/** Older lessons only: one block of notes about him. */
	assessment?: string;
}

/** The prober's read of the learner, carried by probe_done. */
export interface ProbeAssessment {
	strands: ProbeStrand[];
	/** To the learner: the order of the lesson and why each step comes there. */
	steps?: string[];
	/** Older lessons only: the overall synthesis. */
	summary?: string;
}

/** probe_done tool input (the assessment the prober authors). */
export interface ProbeDoneInput {
	assessment: ProbeAssessment;
}

// The TypeBox schema of that input — SINGLE SOURCE OF TRUTH, lived by the
// tool (src/agent/tools/probe.ts) and by the UI parse seam (src/core/tool-parts.ts):
// the boundary validation and the consumer parse run literally the same
// schema, so "schema-valid at the boundary" ⇔ "parseable by a consumer" is
// structural, not a convention. (Live crash 2026-09-12: the model sent
// `assessment` as a STRING; the card cast it and died on `.strands.map`.)
export const probeDoneInputSchema = Type.Object({
	assessment: Type.Object(
		{
			strands: Type.Array(
				Type.Object({
					strand: Type.String({
						description:
							"The topic, in a few everyday words (e.g. 'Setting the limits of an integral') — a name the plan can hang a node on.",
					}),
					can: Type.Optional(Type.String({
						description:
							"REQUIRED. What you saw him do, said to him as \"you\" in one or two full, friendly sentences " +
							"(e.g. 'You can work out a double integral when the limits are plain numbers.'). If he has not shown anything here yet, say that this one is new to him.",
					})),
					mixedUp: Type.Optional(Type.String({
						description:
							"Only when he mixed up one idea with another: say to him, in one or two full sentences, what got mixed up and how it really goes. Leave it out otherwise.",
					})),
					next: Type.Optional(Type.String({
						description: "REQUIRED. What the two of you will work on here, said to him in one or two full sentences, and what it will let him do.",
					})),
					assessment: Type.Optional(Type.String({ description: "Leave this out. Only older lessons have it." })),
				}),
				{ minItems: 1, description: "Every topic the lesson will depend on, in the order you will teach them." },
			),
			steps: Type.Optional(Type.Array(Type.String(), {
				description:
					"REQUIRED. The order of the lesson, in 2 to 5 steps. Each step is one full sentence to him that says what you will do and why it comes there.",
			})),
			summary: Type.Optional(Type.String({ description: "Leave this out. Only older lessons have it." })),
		},
		{
			description:
				"The assessment, written TO the learner. He reads it, and the teacher plans from it. Talk to him as \"you\", never about him. " +
				"Use everyday words: no floor, ceiling, strand or edge, no confidence numbers, no quotes from his typing, no page lists.",
		},
	),
});

/** Schema ↔ interface lock (the old `satisfies z.ZodType` guarantee): the
 *  declaration and ProbeDoneInput can never drift apart — this only compiles
 *  when the schema's static shape IS the interface. */
export const probeDoneSchemaLock = (v: Static<typeof probeDoneInputSchema>): ProbeDoneInput => v;

/** What stops an assessment from reading as something said TO the learner
 *  (owner, 2026-12-31: "it feels like it's talking to someone else but not
 *  me"). Empty = fine. */
export function assessmentProblems({ assessment: a }: ProbeDoneInput): string[] {
	const out: string[] = [];
	if (a.strands.some((s) => !s.can?.trim() || !s.next?.trim())) out.push("every topic needs `can` and `next`");
	if (!a.steps?.length) out.push("`steps` is missing: the order of the lesson, one full sentence for each step");
	const said = [...a.strands.flatMap((s) => [s.strand, s.can, s.mixedUp, s.next]), ...(a.steps ?? [])].filter((t): t is string => !!t);
	if (said.some((t) => /\b(he|him|his|she|her|the learner|the student)\b/i.test(t.replace(/\$[^$]*\$/g, "")))) out.push('talk to him as "you", not about him');
	if (said.some((t) => /dontKnow|\bconfidence\b|\b(floor|ceiling)\s*:|misconception|build from|entry point/i.test(t))) out.push("leave out your own notes and labels (floor, ceiling, misconception, confidence, dontKnow) and use everyday words");
	if (said.some((t) => t.length > 420)) out.push("keep each part to one or two sentences");
	return out;
}

/** probe_done tool output. */
export interface ProbeDoneResult {
	ok: boolean;
	/** Refusal reason when ok === false (open question, already concluded). */
	error?: string;
}

/** The probe_done ack's model-facing text (owner, context diet
 *  2026-10-09): the assessment is the CALL's arguments — durable in the
 *  transcript, streamed to the learner — so echoing it back in the
 *  result would duplicate the probe phase's largest payload in every
 *  future context. The agent sees this fixed line instead; `details`
 *  carries only {ok:true} for the record/UI. Same doctrine as
 *  CONCLUDE_ACK_TEXT. */
export const PROBE_DONE_ACK_TEXT =
	"Assessment recorded — it is shown to the learner now and the teacher plans from it. Say your closing sentence and end your turn; the teaching phase takes over from here.";

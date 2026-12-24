/** The Hub-backed extras' calls to Crux web, through the desktop bridge. In a plain browser there is no bridge, so each answers null. */
import type { CruxBridge } from "@/components/crux-hub";

export interface PaperQuestion { id: string; unit: string; title: string; topic: string; source: string; number: string | number; marks: number | null; text: string; figure: boolean }
export interface RoomQuestionReply { question: PaperQuestion | null; block: number; unit: string | null; units: { code: string; title: string }[] }
export interface ExamToAsk { unit: string; title: string; date: string }

const bridge = (): CruxBridge | undefined => (typeof window === "undefined" ? undefined : window.lh?.crux);

/** The reply's value, or null when there is no bridge, no connection or a refusal: these cards simply stay away then. */
export async function cruxWeb<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T | null> {
	const b = bridge();
	if (!b?.web) return null;
	const reply = await b.web<T>(method, path, body).catch(() => null);
	return reply?.ok ? reply.value : null;
}
export const tryQuestion = async (turn = 0) => (await cruxWeb<{ question: PaperQuestion | null }>("GET", `/api/try?turn=${turn}`))?.question ?? null;

/** The message a past-paper question opens a practice session with. The student sees it in the box and sends it. */
export function paperPrompt(q: PaperQuestion): string {
	const from = `${q.unit}, ${q.source}, question ${q.number}${q.marks ? ` (${q.marks} marks)` : ""}`;
	return `Past paper: ${from}.\n\n${q.text}\n\n${q.figure ? "The question refers to a figure, so ask me about it or draw it first. " : ""}Let me try it first, then mark my method step by step.`;
}

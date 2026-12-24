import Link from "next/link";
import { sessionLabel } from "@/components/session-label";
import type { ChatListItem } from "@/src/core";

export type LastSession = Pick<ChatListItem, "id" | "title" | "pendingQuestion" | "pendingProblem" | "kind" | "updatedAt">;

const CARD = "crux-card crux-focus group flex min-h-32 flex-col p-4 transition-transform hover:-translate-y-0.5";

/** Under the home box: the last session and the map. `topics` is null until the map has loaded. */
export function HomeCards({ last, topics }: { last: LastSession | null; topics: number | null }) {
	const waiting = last?.pendingProblem ? "A problem is waiting for you." : last?.pendingQuestion ? "A question is waiting for you." : null;
	return (
		<div className={`mt-5 grid gap-3.5 ${last ? "sm:grid-cols-2" : ""}`} data-testid="home-cards">
			{last && (
				<Link href={`/chat/${last.id}`} className={CARD}>
					<span className="font-semibold">Carry on</span>
					<span className="mt-1.5 line-clamp-2">{sessionLabel(last.title)}</span>
					<span className="mt-1 text-sm text-muted-foreground">{waiting ?? (last.kind === "practice" ? "Practice" : "Lesson")}</span>
					<span className="mt-auto pt-3 text-sm font-semibold text-link group-hover:underline">{last.kind === "practice" ? "Continue practising" : "Continue the lesson"}</span>
				</Link>
			)}
			<Link href="/map" className={`${CARD} relative overflow-hidden`}>
				<span className="font-semibold">Your map</span>
				{topics !== null && (topics === 0
					? <span className="mt-1.5 max-w-[34ch] text-sm text-muted-foreground">It grows as you learn: each lesson adds what you covered.</span>
					: <span className="mt-1.5">{`${topics} ${topics === 1 ? "topic" : "topics"}`}</span>)}
				<span className="mt-auto pt-3 text-sm font-semibold text-link group-hover:underline">Open the full map</span>
				<svg viewBox="0 0 150 70" className="pointer-events-none absolute bottom-3 right-4 w-24 opacity-70" fill="none" stroke="var(--a2)" strokeWidth="1.5" aria-hidden="true">
					<path d="M10 52 45 24 82 44 118 16M82 44l44 14" opacity=".6" />
					<g fill="var(--a2)" stroke="none"><circle cx="10" cy="52" r="5" /><circle cx="45" cy="24" r="5" /><circle cx="82" cy="44" r="7" /><circle cx="118" cy="16" r="5" /><circle cx="126" cy="58" r="5" /></g>
				</svg>
			</Link>
		</div>
	);
}

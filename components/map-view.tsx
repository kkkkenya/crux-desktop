"use client";

/** The map page: everything the student has covered, with topics to pick for practice. */
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { requestHomeAction } from "@/components/crux-home-actions";
import { GraphView } from "@/components/graph-view";
import { keepHomeDraft, type HomePick } from "@/components/home-draft";
import { Button } from "@/components/ui/button";

export function MapView() {
	const router = useRouter();
	const [picks, setPicks] = useState<HomePick[]>([]);
	const [picking, setPicking] = useState(false);
	const pickedIds = useMemo(() => new Set(picks.map((p) => p.id)), [picks]);
	const practise = () => { keepHomeDraft({ mode: "practice", picks }); router.push("/"); };
	return (
		<div className="graph-chrome-fade-in relative flex h-dvh flex-col gap-2.5 p-2.5" data-testid="map-page">
			<header className="crux-card lh-drag crux-wco-pad flex min-h-14 shrink-0 items-center gap-2 px-4">
				<h1 className="font-title text-2xl tracking-tight">Your map</h1>
				<span className="flex-1" />
				<Button type="button" variant="ghost" size="sm" className="lh-no-drag cursor-pointer" onClick={() => router.push("/strengths")} data-testid="map-strengths">Your strengths</Button>
				<Button type="button" variant="ghost" size="sm" className="lh-no-drag cursor-pointer" onClick={() => requestHomeAction("chains")} data-testid="map-chains">Reasoning chains</Button>
				<Button type="button" variant="ghost" size="sm" className="lh-no-drag cursor-pointer" onClick={() => requestHomeAction("extract-files")} data-testid="map-add-notes">Add notes</Button>
				<Button type="button" variant="ghost" size="sm" className="lh-no-drag cursor-pointer" onClick={() => requestHomeAction("extract-folder")} data-testid="map-add-folder">Add a folder</Button>
				{picks.length > 0 && <Button type="button" variant="ghost" size="sm" className="lh-no-drag cursor-pointer" onClick={() => setPicks([])}>Clear</Button>}
				<Button type="button" variant="outline" size="sm" className="lh-no-drag cursor-pointer" onClick={() => setPicking(true)} data-testid="map-pick">
					{picks.length > 0 ? "Change topics" : "Pick topics to practise"}
				</Button>
				{picks.length > 0 && (
					<Button type="button" size="sm" className="lh-no-drag cursor-pointer" onClick={practise} data-testid="map-practise">
						Practise {picks.length} {picks.length === 1 ? "topic" : "topics"}
					</Button>
				)}
			</header>
			<div className="crux-card relative min-h-0 flex-1 overflow-hidden">
				<GraphView
					chainSelectOpen={picking}
					practiceSelection={pickedIds}
					onPracticeSelectionChange={setPicks}
					onChainSelectClose={() => setPicking(false)}
				/>
			</div>
		</div>
	);
}

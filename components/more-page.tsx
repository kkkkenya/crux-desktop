"use client";

/** Everything that is not used daily enough for the rail. The rail runs each one (runCrux). */
import { useEffect, useState } from "react";
import { DumbbellIcon, GraduationCapIcon, InboxIcon, KeyboardIcon, PanelLeftIcon, SearchIcon, SmartphoneIcon, SparklesIcon, type LucideIcon } from "lucide-react";
import { CruxPage } from "@/components/crux-page";
import { useDeskAccess } from "@/components/crux-desk";
import { MORE, runCrux, type MoreId } from "@/components/crux-nav";

const ICONS: Record<MoreId, LucideIcon> = {
	search: SearchIcon, practise: DumbbellIcon, surprise: SparklesIcon, sessions: PanelLeftIcon,
	setup: GraduationCapIcon, phone: SmartphoneIcon, shortcuts: KeyboardIcon, desk: InboxIcon,
};
const ANIM: Partial<Record<MoreId, string>> = { search: "lens", practise: "lift", surprise: "twinkle", sessions: "slide", phone: "lift", shortcuts: "tap", desk: "lid", setup: "lift" };

export function MorePage() {
	const desk = useDeskAccess();
	const [phone, setPhone] = useState(false); // known only in the desktop app, after mounting
	useEffect(() => setPhone(typeof window.lh?.remote === "object"), []);
	const shown = MORE.filter((item) => (item.id === "desk" ? desk : item.id === "phone" ? phone : true));
	return (
		<CruxPage title="More" testid="more-page">
			<ul className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
				{shown.map((item) => {
					const Icon = ICONS[item.id];
					return (
						<li key={item.id}>
							<button type="button" onClick={() => runCrux(item.id)} data-anim={ANIM[item.id]} data-testid={`more-${item.id}`}
								className="crux-card crux-focus crux-rail-anim flex h-full w-full cursor-pointer items-start gap-3 p-4 text-left transition-transform hover:-translate-y-0.5">
								<Icon className="mt-0.5 size-5 shrink-0 text-wall" strokeWidth={1.75} aria-hidden />
								<span>
									<span className="block font-semibold">{item.label}</span>
									<span className="mt-0.5 block text-sm text-muted-foreground">{item.hint}</span>
								</span>
							</button>
						</li>
					);
				})}
			</ul>
		</CruxPage>
	);
}

import type { ReactNode } from "react";
import Link from "next/link";
import { ChevronLeftIcon } from "lucide-react";

/** A full page beside the rail: title, one line under it, one scroll area. */
export function CruxPage({ title, lead, back, children, testid }: { title: string; lead?: ReactNode; back?: { href: string; label: string }; children: ReactNode; testid?: string }) {
	return (
		<div className="relative h-dvh" data-testid={testid}>
			{/* The window's drag strip comes first: Electron's drag areas follow DOM order. */}
			<div className="lh-drag absolute inset-x-0 top-0 h-10" aria-hidden="true" />
			<div className="h-full overflow-y-auto" data-crux-scroll>
				<div className="graph-chrome-fade-in crux-page mx-auto w-full max-w-[1120px] px-6 pb-10 pt-9">
					{back && <Link href={back.href} className="lh-no-drag crux-focus -ml-1 mb-1 inline-flex items-center gap-0.5 rounded-lg pr-1.5 text-sm font-semibold text-link hover:underline" data-testid="page-back"><ChevronLeftIcon className="size-4" aria-hidden />{back.label}</Link>}
					<h1 className="font-title text-4xl tracking-tight">{title}</h1>
					{lead && <p className="mt-1.5 text-base text-foreground/80">{lead}</p>}
					<div className="mt-5">{children}</div>
				</div>
			</div>
		</div>
	);
}

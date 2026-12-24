"use client";

/**
 * Under a practice figure: a box for each value the figure holds back ("N = ?"), checked against Crux's own solver.
 * It works for every figure kind. Crux Web runs this same file (study/tools/sync-tutor.js copies it), so its imports
 * are relative.
 */
import { useMemo, useState } from "react";
import { CUT_CSS } from "../lib/mechanics/cut-css.ts";
import { checkValue, unknownsOf } from "../lib/mechanics/question-figure.ts";

export function FigureCheck({ spec, onReveal }: { spec: string; onReveal: () => void }) {
	const unknowns = useMemo(() => unknownsOf(spec), [spec]);
	const [typed, setTyped] = useState<Record<string, string>>({});
	const [said, setSaid] = useState<Record<string, { ok: boolean; note: string }>>({});
	const check = () => setSaid(Object.fromEntries(unknowns.filter((u) => typed[u.name]?.trim()).map((u) => [u.name, checkValue(u, typed[u.name]!)])));
	const right = unknowns.filter((u) => said[u.name]?.ok).length;
	const any = unknowns.some((u) => typed[u.name]?.trim());
	return (
		<div className="tc" data-testid="figure-check">
			<style href="crux-truss-cut" precedence="default">{CUT_CSS}</style>
			{unknowns.length > 0 && (
				<>
					<p className="tc-sub">Work out what the question asks for, then check it here. You can leave the rest empty.</p>
					<ul className="tc-vals">
						{unknowns.map((u) => (
							<li key={u.name}>
								<label>{u.name}</label>
								<input
									inputMode="text"
									className={said[u.name]?.ok ? "right" : undefined}
									value={typed[u.name] ?? ""}
									aria-label={`${u.name}${u.unit ? ` in ${u.unit}` : ""}`}
									aria-invalid={said[u.name] ? !said[u.name]!.ok : undefined}
									onChange={(e) => {
										setTyped((t) => ({ ...t, [u.name]: e.target.value }));
										setSaid(({ [u.name]: _old, ...rest }) => rest);
									}}
									onKeyDown={(e) => e.key === "Enter" && check()}
								/>
								<span className="u">{said[u.name]?.ok ? <span className="tc-ok">✓ {u.unit}</span> : u.unit}</span>
								{said[u.name] && !said[u.name]!.ok && <span className="tc-say">{said[u.name]!.note}</span>}
							</li>
						))}
					</ul>
				</>
			)}
			<p className="tc-sub" role="status">
				{right > 0 && right === unknowns.length ? "Every value is right." : ""}
			</p>
			<div className="tc-row">
				{unknowns.length > 0 && (
					<button type="button" className="tc-b go" onClick={check} disabled={!any}>
						Check
					</button>
				)}
				<button type="button" className="tc-l" onClick={onReveal}>
					Show the values
				</button>
			</div>
		</div>
	);
}

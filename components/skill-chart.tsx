"use client";

/**
 * Strengths and weaknesses: a spider chart of how often each skill holds up in checked answers, now against earlier,
 * with the same numbers as a list beside it. Picking a skill shows it half-year by half-year, so three years of study
 * read as one row of bars. Crux Web runs this same file (study/tools/sync-tutor.js), so its imports are relative.
 */
import { useState } from "react";
import { SIZE, armLabel, armPoint, changeText, headline, outline, type Progress } from "../lib/skills/chart.ts";
import { SKILL_CSS } from "../lib/skills/css.ts";

export function SkillChart({ data }: { data: Progress }) {
	const [open, setOpen] = useState<string | null>(null);
	const { skills, units } = data;
	const n = skills.length;
	const now = outline(skills.map((s) => s.now));
	const was = outline(skills.map((s) => s.before));
	return (
		<div className="sk-wrap">
			<style href="crux-skills" precedence="default">{SKILL_CSS}</style>
			<div className="sk">
				<p className="sk-lead">{headline(data)}</p>
				{data.strongest && (
					<div className={`sk-body${now ? " has-plot" : ""}`}>
						{now && (
							<div className="sk-plot">
								<svg viewBox={`0 0 ${SIZE.w} ${SIZE.h}`} role="img" aria-label="Spider chart of your skills. The list has the same scores.">
									{[25, 50, 75, 100].map((level) => <path key={level} className="sk-ring" d={outline(skills.map(() => level))!} />)}
									{skills.map((s, i) => { const a = armPoint(i, n, 0), b = armPoint(i, n, 100); return <line key={s.id} className="sk-ring" x1={a.x} y1={a.y} x2={b.x} y2={b.y} />; })}
									{was && <path className="sk-was" d={was} />}
									<path className="sk-now" d={now} />
									{skills.map((s, i) => {
										const p = s.now === null ? null : armPoint(i, n, s.now);
										const l = armLabel(i, n);
										return (
											<g key={s.id} onClick={() => setOpen(s.id)} style={{ cursor: "pointer" }}>
												<title>{s.now === null ? `${s.name}: not enough answers yet` : `${s.name}: ${s.now} out of 100, from ${s.answers} answers`}</title>
												{p && <circle className="sk-dot" cx={p.x} cy={p.y} r="5" />}
												{p && <circle cx={p.x} cy={p.y} r="16" fill="transparent" />}
												<text className={`sk-arm${s.now === null ? " off" : ""}${open === s.id ? " on" : ""}`} x={l.x} y={l.y} textAnchor={l.anchor}>{s.name}</text>
											</g>
										);
									})}
								</svg>
								<p className="sk-key"><span><i />Last 4 months</span>{was && <span><i className="was" />Before that</span>}</p>
							</div>
						)}
						<ul className="sk-list">
							{skills.map((s) => (
								<li key={s.id}>
									<button type="button" className="sk-row" aria-expanded={open === s.id} onClick={() => setOpen(open === s.id ? null : s.id)}>
										<span className="sk-name">{s.name}</span>
										<span className="sk-sub">{s.now === null ? "Not enough answers yet" : changeText(s.change)}</span>
										<span className="sk-num">{s.now ?? ""}</span>
									</button>
									{open === s.id && (
										<div className="sk-more">
											<p>{s.now === null
												? `Needs ${data.needed} answers that test it. You have ${s.answers}.`
												: s.slips ? `${s.mistake} broke ${s.slips} of your last ${s.answers} answers.` : `No slips in your last ${s.answers} answers.`}</p>
											{s.history.filter((h) => h.score !== null).length > 1 && (
												<ul className="sk-years" tabIndex={0} aria-label={`${s.name} by half-year`}>
													{s.history.map((h) => (
														<li key={h.id}>
															<b>{h.score ?? "–"}</b>
															<span className="sk-bar" aria-hidden="true">{h.score !== null && <i style={{ height: `${Math.max(3, h.score)}%` }} />}</span>
															<span>{h.label}</span>
														</li>
													))}
												</ul>
											)}
										</div>
									)}
								</li>
							))}
						</ul>
					</div>
				)}
				{units.length > 0 && (
					<>
						<h3 className="sk-h">How well you know each unit</h3>
						<ul className="sk-units">
							{units.map((u) => (
								<li key={u.code}>
									<span><span className="sk-name">{u.code}</span> <span className="sk-sub">{u.title}</span></span>
									<span className="sk-sub">{u.before === null ? `${u.tried} of ${u.topics} topics tried` : `${changeText(u.now - u.before)} in 2 months`}</span>
									<span className="sk-num">{u.now}</span>
								</li>
							))}
						</ul>
					</>
				)}
			</div>
		</div>
	);
}

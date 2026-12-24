/** The strengths chart's look (components/skill-chart.tsx). App tokens; "now" is the wallpaper's colour, "before" is neutral. */
export const SKILL_CSS = `.sk{display:grid;gap:12px;min-width:0;color:var(--foreground)}
.sk-lead{margin:0;font-size:15px}
.sk-body{display:grid;gap:16px;align-items:center}
.sk-plot{width:100%;max-width:420px;justify-self:center}
.sk-plot svg{display:block;width:100%;height:auto;overflow:visible}
.sk-ring{fill:none;stroke:color-mix(in srgb,var(--foreground) 14%,transparent);stroke-width:1}
.sk-was{fill:none;stroke:var(--muted-foreground);stroke-width:1.5;stroke-dasharray:4 4;stroke-linejoin:round}
.sk-now{fill:color-mix(in srgb,var(--a2) 24%,transparent);stroke:var(--a2);stroke-width:2;stroke-linejoin:round}
.sk-dot{fill:var(--a2);stroke:var(--card);stroke-width:2}
.sk-arm{font-size:13px;font-weight:600;fill:var(--foreground)}
.sk-arm.off{fill:var(--muted-foreground);font-weight:500}
.sk-arm.on{text-decoration:underline;text-underline-offset:3px}
.sk-key{display:flex;flex-wrap:wrap;justify-content:center;gap:4px 16px;margin:4px 0 0;font-size:13px;color:var(--muted-foreground)}
.sk-key span{display:inline-flex;align-items:center;gap:6px}
.sk-key i{width:18px;height:0;border-top:3px solid var(--a2)}
.sk-key i.was{border-top:2px dashed var(--muted-foreground)}
.sk-list{list-style:none;margin:0;padding:0;display:grid;gap:2px;min-width:0}
.sk-row{display:grid;grid-template-columns:minmax(0,1fr) auto auto;align-items:baseline;gap:12px;width:100%;min-height:40px;padding:6px 10px;border:0;border-radius:8px;background:none;color:inherit;font:inherit;text-align:left;cursor:pointer}
.sk-row:hover{background:color-mix(in srgb,var(--foreground) 6%,transparent)}
.sk-row[aria-expanded=true]{background:color-mix(in srgb,var(--a2) 16%,transparent)}
.sk-row:focus-visible{outline:2px solid var(--a2);outline-offset:-2px}
.sk-name{font-size:15px;font-weight:600}
.sk-sub{font-size:13px;color:var(--muted-foreground)}
.sk-num{min-width:3ch;text-align:right;font-size:17px;font-weight:700;font-variant-numeric:tabular-nums}
.sk-more{display:grid;gap:8px;padding:6px 10px 12px}
.sk-more p{margin:0;font-size:13px;color:var(--muted-foreground)}
.sk-years{display:flex;gap:4px;align-items:flex-start;overflow-x:auto;margin:0;padding:0;list-style:none}
.sk-years li{flex:1 0 54px;max-width:104px;display:grid;gap:4px;justify-items:center;font-size:13px;text-align:center;color:var(--muted-foreground)}
.sk-years b{color:var(--foreground);font-variant-numeric:tabular-nums}
.sk-bar{display:flex;align-items:flex-end;width:24px;height:64px;border-bottom:1px solid color-mix(in srgb,var(--foreground) 30%,transparent)}
.sk-bar i{display:block;width:100%;background:var(--a2);border-radius:4px 4px 0 0}
.sk-units{display:grid;gap:2px;margin:0;padding:0;list-style:none}
.sk-units li{display:grid;grid-template-columns:minmax(0,1fr) auto auto;align-items:baseline;gap:12px;padding:6px 10px}
.sk-h{margin:4px 0 0;font-size:15px;font-weight:700}
@container (min-width:620px){.sk-body.has-plot{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}}
.sk-wrap{container-type:inline-size;min-width:0}`;

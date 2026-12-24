/** The look of the cut-it-yourself tool. Plain CSS on the app's tokens, so the laptop app and Crux Web share it. */
export const CUT_CSS = `.tc{max-width:36rem;margin:0 auto;color:var(--foreground)}
.tc .tc-steps{display:flex;gap:6px;margin:0 0 10px;padding:0;list-style:none;font-size:13px;color:var(--muted-foreground)}
.tc .tc-steps li{flex:1;min-width:0;border-top:3px solid var(--border);padding-top:5px;transition:border-color .2s ease-out}
.tc .tc-steps li[data-done]{border-color:color-mix(in srgb,var(--a2) 55%,transparent)}
.tc .tc-steps li[aria-current]{border-color:var(--a2);color:var(--foreground);font-weight:650}
.tc h4.tc-h{margin:0 0 2px;font-size:16px;font-weight:650;line-height:1.3}
.tc p,.tc p.tc-sub{margin:0}
.tc-sub{font-size:15px;line-height:1.45;color:var(--muted-foreground)}
.tc svg{display:block;width:100%;max-height:24rem;margin:6px 0;user-select:none;-webkit-user-select:none}
.tc svg.tc-draw{touch-action:none;cursor:crosshair}
.tc svg text{font-size:15px;font-weight:600;fill:var(--foreground);stroke:var(--background);stroke-width:4px;paint-order:stroke;stroke-linejoin:round}
.tc svg .sm{font-size:13px;font-weight:500}
.tc-bar{stroke:var(--foreground);stroke-width:3;stroke-linecap:round;transition:opacity .2s ease-out}
.tc-bar.cut{stroke:var(--a2);stroke-width:4;stroke-dasharray:7 6}
.tc-bar.want{stroke:color-mix(in srgb,var(--a2) 62%,var(--foreground));stroke-width:5}
.tc-gone{opacity:.16}
.tc-dim{opacity:.32}
.tc-hit{stroke:transparent;stroke-width:22;stroke-linecap:round;fill:transparent;pointer-events:all;cursor:pointer;outline:none}
.tc-hit:focus-visible{stroke:color-mix(in srgb,var(--a2) 35%,transparent)}
.tc-line{stroke:var(--a2);stroke-width:2.5;stroke-dasharray:8 5}
.tc-pin{fill:var(--card);stroke:var(--foreground);stroke-width:2}
.tc-pin.off{stroke-dasharray:3 3}
.tc-pin.on{fill:var(--a2);stroke:var(--a2);stroke-dasharray:none}
.tc-arrow{stroke:currentColor;stroke-width:2.5;fill:none;transition:opacity .2s ease-out}
.tc-ghost{stroke:var(--muted-foreground);stroke-width:1.2;stroke-dasharray:4 4}
.tc-note{margin:10px 0!important;border-left:3px solid var(--a2);padding:2px 0 2px 12px;font-size:15px;line-height:1.45}
.tc-note.bad{border-color:var(--destructive)}
.tc-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:10px}
.tc button{font:inherit;color:inherit;cursor:pointer}
.tc-b{min-height:38px;padding:6px 14px;border:1px solid var(--border);border-radius:10px;background:var(--card);font-size:15px;font-weight:550}
.tc-b:hover{background:var(--accent)}
.tc-b:active{transform:scale(.97)}
.tc-b[aria-pressed=true]{border-color:var(--a2);background:color-mix(in srgb,var(--a2) 22%,transparent)}
.tc-b.go{border-color:transparent;background:var(--primary);color:var(--primary-foreground)}
.tc-b.go:hover{filter:brightness(.96)}
.tc-b:disabled{opacity:.45;cursor:default}
.tc-l{min-height:38px;border:0;background:none;padding:6px 4px;font-size:15px;color:var(--muted-foreground)!important;text-decoration:underline;text-underline-offset:3px}
.tc-l:hover{color:var(--foreground)!important}
.tc .tc-terms{display:grid;gap:8px;margin:10px 0 0;padding:0;list-style:none}
.tc .tc-terms li{display:grid;grid-template-columns:minmax(7rem,1fr) auto minmax(6.5rem,auto);gap:6px 10px;align-items:center;border-top:1px solid var(--border);padding-top:8px}
.tc .tc-terms .tc-say{grid-column:1/-1;font-size:14px;color:var(--destructive)}
.tc-name{font-size:15px;font-weight:600}
.tc-name small{display:block;font-size:13px;font-weight:500;color:var(--muted-foreground)}
.tc-seg{display:inline-flex;justify-self:start;border:1px solid var(--border);border-radius:10px;overflow:hidden;background:var(--card)}
.tc-seg button{min-width:42px;min-height:38px;padding:4px 10px;border:0;border-left:1px solid var(--border);background:none;font-size:15px}
.tc-seg button:first-child{border-left:0}
.tc-seg button:hover{background:var(--accent)}
.tc-seg button[aria-pressed=true]{background:color-mix(in srgb,var(--a2) 26%,transparent);font-weight:650}
.tc input{width:6.5rem;min-height:38px;border:1px solid var(--border);border-radius:10px;background:var(--card);color:inherit;font:inherit;font-size:16px;padding:4px 10px;font-variant-numeric:tabular-nums}
.tc input:focus-visible,.tc button:focus-visible{outline:2px solid var(--a2);outline-offset:2px}
.tc .tc-hints{display:grid;gap:8px;margin:12px 0 0;padding:10px 12px 10px 30px;list-style:decimal;border-left:2px solid var(--a2);font-size:15px;line-height:1.5}
.tc .tc-hints li{margin:0;padding-left:2px}
.tc .tc-vals{display:grid;grid-template-columns:repeat(auto-fit,minmax(13rem,1fr));gap:10px 18px;margin:10px 0 0;padding:0;list-style:none}
.tc .tc-vals li{display:grid;grid-template-columns:1fr auto auto;gap:2px 8px;align-items:center;margin:0}
.tc .tc-vals label{font-size:15px;font-weight:600}
.tc .tc-vals .u{min-width:2.6rem;font-size:14px;color:var(--muted-foreground)}
.tc .tc-vals .tc-say{grid-column:1/-1;font-size:14px;color:var(--destructive)}
.tc input.right{border-color:var(--a2);background:color-mix(in srgb,var(--a2) 16%,transparent)}
.tc-ok{color:color-mix(in srgb,var(--a2) 62%,var(--foreground));font-weight:650}
.tc-eq{margin:10px 0!important;padding:10px 12px;border-radius:10px;background:var(--accent);font-size:16px;font-variant-numeric:tabular-nums;overflow-x:auto}
.tc-eq span{display:block}
.tc-eq span:last-child{font-weight:650}
@media (max-width:480px){.tc .tc-steps li:not([aria-current]) span{display:none}.tc .tc-steps li[aria-current]{flex:3}.tc .tc-terms li{grid-template-columns:1fr auto}.tc .tc-terms li>.tc-name{grid-column:1/-1}}
@media (prefers-reduced-motion:reduce){.tc *{transition:none!important}}`;

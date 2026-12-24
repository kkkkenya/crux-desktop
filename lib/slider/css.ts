/**
 * The one slider look, used by the figure sliders (components/lesson-slider.tsx) and by AI-built demos (kit.ts).
 * Colours are the app's tokens; the thumb and the moved part use the wallpaper's colour (--a2), never yellow.
 */
export const SLIDER_CSS = `.cs{--h:28px;display:grid;gap:2px;padding:8px 0;min-width:0}
.cs-top{display:flex;align-items:baseline;justify-content:space-between;gap:12px}
.cs-name{margin-right:auto;font-weight:650;color:var(--foreground);font-size:15px}
.cs-val{font-size:17px;font-weight:700;color:var(--foreground);font-variant-numeric:tabular-nums;white-space:nowrap}
.cs-val small{font-size:13px;font-weight:500;color:var(--muted-foreground)}
.cs-row{display:flex;align-items:center;gap:10px}
.cs-step{flex:none;width:32px;height:32px;border-radius:50%;border:1px solid var(--border);background:var(--card);color:var(--foreground);font-size:19px;font-weight:600;line-height:1;padding:0 0 2px;cursor:pointer}
.cs-step:hover{background:var(--accent)}
.cs-step:active{transform:scale(.94)}
.cs-track{position:relative;flex:1;min-width:0;height:var(--h)}
.cs-rail,.cs-fill{position:absolute;top:50%;height:6px;margin-top:-3px;border-radius:3px;pointer-events:none}
.cs-rail{left:0;right:0;background:color-mix(in srgb,var(--foreground) 16%,transparent)}
.cs-fill{background:var(--a2)}
.cs-start{position:absolute;top:50%;width:10px;height:10px;margin:-5px 0 0 -5px;border-radius:50%;border:2px solid var(--muted-foreground);background:var(--card);pointer-events:none}
.cs-tick{position:absolute;top:4px;bottom:4px;width:2px;margin-left:-1px;border-radius:1px;background:var(--foreground);opacity:.55;pointer-events:none}
.cs-track input{position:absolute;inset:0 -11px;width:calc(100% + 22px);height:100%;margin:0;appearance:none;-webkit-appearance:none;background:none;cursor:pointer;outline:none;touch-action:pan-y}
.cs-track input::-webkit-slider-runnable-track{height:var(--h);background:none}
.cs-track input::-webkit-slider-thumb{appearance:none;-webkit-appearance:none;width:22px;height:22px;margin-top:3px;border-radius:50%;background:var(--card);border:3px solid var(--a2);box-shadow:0 1px 4px rgb(0 0 0/.25);transition:transform .12s ease-out}
.cs-track input::-moz-range-track{background:none}
.cs-track input::-moz-range-thumb{box-sizing:border-box;width:22px;height:22px;border-radius:50%;background:var(--card);border:3px solid var(--a2);box-shadow:0 1px 4px rgb(0 0 0/.25)}
.cs-track input:active::-webkit-slider-thumb{transform:scale(1.15)}
.cs-track input:focus-visible::-webkit-slider-thumb{outline:3px solid color-mix(in srgb,var(--a2) 55%,transparent);outline-offset:2px}
.cs-track input:focus-visible::-moz-range-thumb{outline:3px solid color-mix(in srgb,var(--a2) 55%,transparent);outline-offset:2px}
.cs-marks{position:relative;height:28px;margin:0 42px}
.cs-marks.two{height:56px}
.cs-mark{position:absolute;top:0;transform:translateX(-50%);border:0;background:none;padding:4px 6px;min-height:28px;font-size:13px;font-weight:500;line-height:1.2;color:var(--muted-foreground);white-space:nowrap;cursor:pointer;border-radius:6px;text-decoration:underline;text-decoration-color:color-mix(in srgb,currentColor 40%,transparent);text-underline-offset:3px}
.cs-mark.low{top:28px}
.cs-mark:hover{color:var(--foreground);background:var(--accent)}
.cs-mark.on{color:var(--foreground);font-weight:700;text-decoration:none}
.cs-switch{display:inline-flex;border:1px solid var(--border);border-radius:999px;padding:2px;background:var(--card);justify-self:start}
.cs-switch button{min-width:44px;min-height:32px;border:0;border-radius:999px;background:none;color:var(--foreground);font-size:15px;font-weight:600;cursor:pointer}
.cs-switch button[aria-pressed=true]{background:color-mix(in srgb,var(--a2) 28%,transparent)}
.cs button:focus-visible{outline:2px solid var(--a2);outline-offset:2px}
@media (prefers-reduced-motion:reduce){.cs *{transition:none!important}}`;

/**
 * The slider for AI-built demos. A demo runs in its own sandboxed page with no access to the app, so the look and
 * the behaviour travel with it as plain CSS and JS. The builder calls
 * cruxSlider(host, { name, unit, min, max, step, value, marks:[{at,label}], log, onChange(value) }).
 */
import { SLIDER_CSS } from "./css.ts";

/** Demos sit on a white card (the card's own switch inverts them in the dark). */
const COLOURS = ":root{--foreground:#16171b;--card:#fff;--muted-foreground:#5b606c;--border:#d5d9d4;--accent:#e9ece8;--a2:#0b6b4b}";

const JS = `window.cruxSlider=function(host,o){
var log=!!o.log,P=log?Math.log10:function(v){return v},Q=log?function(p){return Math.pow(10,p)}:function(p){return p};
var lo=P(o.min),hi=P(o.max),step=log?(hi-lo)/100:(o.step||(o.max-o.min)/100);
var d=0;while(!log&&d<5&&Math.abs(step*Math.pow(10,d)-Math.round(step*Math.pow(10,d)))>1e-6)d++;
var show=o.format||function(v){return String(log?+v.toPrecision(3):+v.toFixed(d+(Math.abs(v*Math.pow(10,d)-Math.round(v*Math.pow(10,d)))>1e-6?1:0)))};
var pct=function(v){return(P(v)-lo)/(hi-lo)*100};
var mk=function(t,c,p){var e=document.createElement(t);if(c)e.className=c;if(t==="button")e.type="button";p.appendChild(e);return e};
var el=mk("div","cs",host),top=mk("div","cs-top",el),name=mk("span","cs-name",top),val=mk("output","cs-val",top);
var row=mk("div","cs-row",el),less=mk("button","cs-step",row),tr=mk("div","cs-track",row),more=mk("button","cs-step",row);
mk("span","cs-rail",tr);var fill=mk("span","cs-fill",tr),st=mk("span","cs-start",tr);
name.textContent=o.name;less.textContent="\\u2212";more.textContent="+";
less.setAttribute("aria-label","Less "+o.name);more.setAttribute("aria-label","More "+o.name);
st.style.left=pct(o.value)+"%";
var marks=(o.marks||[]).filter(function(m){return m.at>=o.min&&m.at<=o.max});
marks.forEach(function(m){mk("span","cs-tick",tr).style.left=pct(m.at)+"%"});
var input=mk("input","",tr);input.type="range";input.min=lo;input.max=hi;input.step="any";input.setAttribute("aria-label",o.name);
var last=-99,named=marks.filter(function(m){return m.label}).sort(function(a,b){return a.at-b.at}),box=named.length?mk("div","cs-marks",el):null;
named.forEach(function(m){m.b=mk("button","cs-mark",box);m.b.textContent=m.label;var x=Math.max(6,Math.min(94,pct(m.at)));m.b.style.left=x+"%";
if(x-last<28){m.b.className+=" low";box.className="cs-marks two";last=-99}else last=x;m.b.onclick=function(){set(m.at,1)}});
var v=o.value;
function set(n,tell){v=n;input.value=P(v);input.setAttribute("aria-valuetext",show(v)+(o.unit?" "+o.unit:""));
var a=pct(o.value),b=pct(v);fill.style.left=Math.min(a,b)+"%";fill.style.width=Math.abs(a-b)+"%";
val.textContent=show(v)+" ";mk("small","",val).textContent=o.unit||"";
named.forEach(function(m){m.b.classList.toggle("on",Math.abs(pct(m.at)-b)<.05)});
if(tell&&o.onChange)o.onChange(v)}
function snap(p){var s=log?lo+Math.round((p-lo)/step)*step:Math.round(p/step)*step;return Math.max(lo,Math.min(hi,+s.toPrecision(10)))}
function by(n){set(Q(snap(P(v)+n*step)),1)}
input.oninput=function(){var p=+input.value,m=marks.filter(function(k){return Math.abs(pct(k.at)-(p-lo)/(hi-lo)*100)<1.6})[0];set(m?m.at:Q(snap(p)),1)};
input.onkeydown=function(e){var n={ArrowRight:1,ArrowUp:1,ArrowLeft:-1,ArrowDown:-1,PageUp:10,PageDown:-10}[e.key];
if(n){e.preventDefault();by(n)}if(e.key==="Home"||e.key==="End"){e.preventDefault();set(e.key==="Home"?o.min:o.max,1)}};
less.onclick=function(){by(-1)};more.onclick=function(){by(1)};set(v);
return{set:function(n){set(n,1)},get value(){return v}}};`;

export const SLIDER_KIT = `<style>${COLOURS}\n${SLIDER_CSS}</style><script>${JS}</script>`;

/** Put the slider in front of a demo that uses it. Older demos bring their own controls and stay as they were. */
export function withSliderKit(html: string): string {
	if (!html.includes("cruxSlider") || html.includes("window.cruxSlider=")) return html;
	const head = /<head[^>]*>/i.exec(html) ?? /<html[^>]*>/i.exec(html) ?? /<!doctype[^>]*>/i.exec(html);
	const i = head ? head.index + head[0].length : 0;
	return html.slice(0, i) + SLIDER_KIT + html.slice(i);
}

import type { Figure, Theme } from "./types.ts";
import { LIGHT_THEME } from "./types.ts";

export const rad = (d: number) => (d * Math.PI) / 180;
export const deg = (r: number) => (r * 180) / Math.PI;
const f1 = (n: number) => {
	const r = Math.round(n * 10) / 10;
	return Object.is(r, -0) ? 0 : r;
};
export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Three significant figures, no trailing zeros ("49.1", "0.51", "1200"). */
export function sig(n: number, digits = 3): string {
	if (!Number.isFinite(n)) return "?";
	if (Math.abs(n) < 1e-9) return "0";
	if (Math.abs(n) >= 1e6 || Math.abs(n) < 1e-3) return n.toExponential(digits - 1).replace("e+", "e");
	return String(Number(n.toPrecision(digits)));
}

/** Width of one character relative to the font size; deliberately generous. */
const CHAR_W = 0.64;
const TEXT_H = 1.3;

type Cls = "force" | "reaction" | "moment" | "dim" | "axis" | "ghost" | "body" | "thin" | "fill" | "curve";

export interface TextOpts {
	anchor?: "start" | "middle" | "end";
	small?: boolean;
	accent?: boolean;
}

/**
 * Collects shapes and the bounding box of everything drawn (shapes, arrowheads
 * and estimated text boxes), then wraps them in an SVG whose viewBox is that
 * box plus a margin. No fixed width or height anywhere.
 */
export class Scene {
	private parts: string[] = [];
	x0 = Infinity;
	y0 = Infinity;
	x1 = -Infinity;
	y1 = -Infinity;

	extend(x: number, y: number, pad = 0) {
		if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error("non-finite coordinate in figure");
		this.x0 = Math.min(this.x0, x - pad);
		this.y0 = Math.min(this.y0, y - pad);
		this.x1 = Math.max(this.x1, x + pad);
		this.y1 = Math.max(this.y1, y + pad);
	}

	line(x1: number, y1: number, x2: number, y2: number, cls: Cls = "body") {
		this.extend(x1, y1, 1.5);
		this.extend(x2, y2, 1.5);
		this.parts.push(`<line class="${cls}" x1="${f1(x1)}" y1="${f1(y1)}" x2="${f1(x2)}" y2="${f1(y2)}"/>`);
	}

	/** Single-headed arrow whose tail is (x1,y1) and tip is (x2,y2). */
	arrow(x1: number, y1: number, x2: number, y2: number, cls: "force" | "reaction" | "axis" = "force") {
		this.extend(x1, y1, 1.5);
		this.extend(x2, y2, 6);
		const m = cls === "reaction" ? "ar" : "af";
		this.parts.push(`<line class="${cls}" x1="${f1(x1)}" y1="${f1(y1)}" x2="${f1(x2)}" y2="${f1(y2)}" marker-end="url(#@${m})"/>`);
	}

	/** Torque vector: a double head at the tip. */
	doubleArrow(x1: number, y1: number, x2: number, y2: number) {
		this.extend(x1, y1, 1.5);
		this.extend(x2, y2, 8);
		this.parts.push(`<line class="moment" x1="${f1(x1)}" y1="${f1(y1)}" x2="${f1(x2)}" y2="${f1(y2)}" marker-end="url(#@ad)"/>`);
	}

	/** Dimension line: a head at each end, two plain markers (resvg ignores auto-start-reverse). */
	dim(x1: number, y1: number, x2: number, y2: number) {
		this.extend(x1, y1, 6);
		this.extend(x2, y2, 6);
		this.parts.push(`<line class="dim" x1="${f1(x1)}" y1="${f1(y1)}" x2="${f1(x2)}" y2="${f1(y2)}" marker-start="url(#@as)" marker-end="url(#@af)"/>`);
	}

	text(x: number, y: number, str: string, o: TextOpts = {}) {
		const size = o.small ? 13 : 15;
		const w = str.length * size * CHAR_W;
		const h = size * TEXT_H;
		const a = o.anchor ?? "middle";
		const left = a === "start" ? x : a === "end" ? x - w : x - w / 2;
		this.extend(left - 2, y - h / 2 - 2);
		this.extend(left + w + 2, y + h / 2 + 2);
		const cls = ((o.small ? "s" : "") + (o.accent ? " a" : "")).trim();
		this.parts.push(`<text${cls ? ` class="${cls}"` : ""} x="${f1(x)}" y="${f1(y)}" text-anchor="${a}" dominant-baseline="middle">${esc(str)}</text>`);
	}

	rect(x: number, y: number, w: number, h: number, cls: Cls = "body") {
		this.extend(x, y, 1.5);
		this.extend(x + w, y + h, 1.5);
		this.parts.push(`<rect class="${cls}" x="${f1(x)}" y="${f1(y)}" width="${f1(w)}" height="${f1(h)}"/>`);
	}

	dot(x: number, y: number, r = 3.5) {
		this.extend(x, y, r + 1);
		this.parts.push(`<circle class="dot" cx="${f1(x)}" cy="${f1(y)}" r="${r}"/>`);
	}

	circle(x: number, y: number, r: number, cls: Cls = "body") {
		this.extend(x, y, r + 1.5);
		this.parts.push(`<circle class="${cls}" cx="${f1(x)}" cy="${f1(y)}" r="${f1(r)}"/>`);
	}

	/** Polyline or polygon through screen points. */
	poly(pts: [number, number][], cls: Cls = "body", close = false) {
		if (pts.length < 2) return;
		for (const [x, y] of pts) this.extend(x, y, 1.5);
		const d = pts.map(([x, y], i) => `${i ? "L" : "M"}${f1(x)},${f1(y)}`).join(" ") + (close ? " Z" : "");
		this.parts.push(`<path class="${cls}" d="${d}"/>`);
	}

	/**
	 * Circular arc about (cx,cy), angles in degrees measured the maths way
	 * (counter-clockwise on the screen, 0 = to the right). `head` puts an arrowhead at a1.
	 */
	arc(cx: number, cy: number, r: number, a0: number, a1: number, cls: Cls = "curve", head = false) {
		const p = (a: number): [number, number] => [cx + r * Math.cos(rad(a)), cy - r * Math.sin(rad(a))];
		for (let i = 0; i <= 12; i++) this.extend(...p(a0 + ((a1 - a0) * i) / 12), 1.5);
		const [sx, sy] = p(a0);
		const [ex, ey] = p(a1);
		const large = Math.abs(a1 - a0) > 180 ? 1 : 0;
		const sweep = a1 > a0 ? 0 : 1;
		if (head) this.extend(ex, ey, 6);
		this.parts.push(`<path class="${cls}" d="M${f1(sx)},${f1(sy)} A${f1(r)},${f1(r)} 0 ${large} ${sweep} ${f1(ex)},${f1(ey)}"${head ? ` marker-end="url(#@am)"` : ""}/>`);
	}

	finish(theme: Theme = LIGHT_THEME, idPrefix = "f", margin = 14): Figure {
		if (!Number.isFinite(this.x0)) throw new Error("empty figure");
		const x = Math.floor(this.x0 - margin);
		const y = Math.floor(this.y0 - margin);
		const w = Math.ceil(this.x1 + margin) - x;
		const h = Math.ceil(this.y1 + margin) - y;
		const { fg, bg, accent, muted } = theme;
		const head = (id: string, color: string, path: string, w2 = 11, ref = 10) =>
			`<marker id="${id}" markerUnits="userSpaceOnUse" markerWidth="${w2}" markerHeight="11" refX="${ref}" refY="5" orient="auto"><path d="${path}" style="fill:${color};stroke:none"/></marker>`;
		const defs =
			"<defs>" +
			head(`${idPrefix}af`, fg, "M0,0 L10,5 L0,10 Z") +
			head(`${idPrefix}ar`, accent, "M0,0 L10,5 L0,10 Z") +
			head(`${idPrefix}am`, accent, "M0,0 L10,5 L0,10 Z") +
			head(`${idPrefix}as`, fg, "M10,0 L0,5 L10,10 Z", 11, 0) +
			head(`${idPrefix}ad`, accent, "M0,0 L8,5 L0,10 Z M7,0 L15,5 L7,10 Z", 16, 15) +
			"</defs>";
		const s = "svg.fbd-fig";
		const style =
			`<style>${s} line,${s} path,${s} rect,${s} circle{stroke:${fg};stroke-width:2;fill:none}` +
			`${s} .force{stroke-width:2.4}${s} .axis{stroke-width:1.3}` +
			`${s} .reaction,${s} .moment,${s} .curve{stroke:${accent}}${s} .reaction,${s} .moment{stroke-width:2.4}` +
			`${s} .curve{stroke-width:1.6}${s} .dim,${s} .thin{stroke-width:1}` +
			`${s} .ghost{stroke:${muted};stroke-width:1.4;stroke-dasharray:5 4}` +
			`${s} .fill{fill:${accent};fill-opacity:.12;stroke:${accent};stroke-width:1.6}` +
			`${s} circle.dot{fill:${fg};stroke:none}` +
			`${s} text{font:600 15px system-ui,Arial,sans-serif;fill:${fg};stroke:${bg};stroke-width:4px;paint-order:stroke;stroke-linejoin:round}` +
			`${s} text.s{font-weight:500;font-size:13px}${s} text.a{fill:${accent}}</style>`;
		const body = this.parts.join("").replace(/#@/g, `#${idPrefix}`);
		const svg = `<svg class="fbd-fig fig" xmlns="http://www.w3.org/2000/svg" viewBox="${x} ${y} ${w} ${h}" width="${w}" height="${h}" role="img">${style}${defs}${body}</svg>`;
		return { svg, bounds: { x0: this.x0, y0: this.y0, x1: this.x1, y1: this.y1 }, viewBox: { x, y, w, h } };
	}
}

/** Label for a vector tip: pushed away along its direction, anchored to the side it points to. */
export function tipLabel(s: Scene, tipX: number, tipY: number, dx: number, dy: number, str: string, o: TextOpts = {}) {
	const anchor = dx > 0.35 ? "start" : dx < -0.35 ? "end" : "middle";
	const off = 14;
	s.text(tipX + dx * off + (anchor === "start" ? 4 : anchor === "end" ? -4 : 0), tipY + dy * off, str, { anchor, ...o });
}

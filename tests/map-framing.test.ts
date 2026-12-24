/** The map frames every topic when it opens and keeps doing so while the topics settle, until the student takes over. */
import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { parseHTML } from "linkedom";
import { GraphCanvasRenderer } from "../components/graph-canvas.ts";
import { DEFAULT_PHYSICS_TUNING } from "../src/core/render-settings.ts";

const W = 800, H = 600;
let frames: (() => void)[] = [];
const saved = new Map<string, unknown>();
beforeEach(() => {
	frames = [];
	const { window, document } = parseHTML("<html><body></body></html>");
	const blank: unknown = new Proxy(function () {}, { get: (_t, key) => key === "width" ? 10 : key === Symbol.toPrimitive ? () => 0 : blank, apply: () => blank, set: () => true });
	const globals = { SVGElement: class {}, Path2D: class { addPath() {} moveTo() {} lineTo() {} arc() {} closePath() {} rect() {} }, window: Object.assign(window, { devicePixelRatio: 1 }), document, ResizeObserver: class { observe() {} disconnect() {} }, requestAnimationFrame: (cb: () => void) => frames.push(cb), cancelAnimationFrame() {} };
	for (const [key, value] of Object.entries(globals)) { saved.set(key, (globalThis as Record<string, unknown>)[key]); Object.defineProperty(globalThis, key, { configurable: true, writable: true, value }); }
	Object.assign(globalThis, { blankContext: blank });
});
afterEach(() => { for (const [key, value] of saved) (globalThis as Record<string, unknown>)[key] = value; });

function open(initial?: { k: number; x: number; y: number }) {
	const canvas = document.createElement("canvas") as HTMLCanvasElement;
	Object.defineProperties(canvas, { clientWidth: { value: W }, clientHeight: { value: H }, getContext: { value: () => (globalThis as Record<string, unknown>).blankContext }, getBoundingClientRect: { value: () => ({ left: 0, top: 0, width: W, height: H }) }, setPointerCapture: { value() {} }, releasePointerCapture: { value() {} } });
	const cam = { k: 1, x: 0, y: 0 }, kept: unknown[] = [];
	const nodes = Array.from({ length: 12 }, (_, i) => ({ id: `n${i}`, label: `n${i}`, x: 900 * Math.cos(i), y: 900 * Math.sin(i) }));
	const renderer = new GraphCanvasRenderer(canvas, { onSelect() {}, onStageClick() {}, onContext() {}, onCommit() {}, onHover() {}, onCameraMove: (t: typeof cam, byStudent: boolean) => { cam.k = t.k; cam.x = t.x; cam.y = t.y; if (byStudent) kept.push(t); } } as never, initial);
	renderer.setData({ nodes, edges: nodes.slice(1).map((n) => ({ from: "n0", to: n.id })), logicalEdges: [], impLinks: [], clusters: [], colors: { node: "#000000", edge: "#000000", label: "#000000", hoverText: "#000000" }, fontFamily: "x" } as never);
	renderer.setPhysicsTuning(DEFAULT_PHYSICS_TUNING);
	const settle = (n = 5000) => { for (let i = 0; i < n && frames.length; i++) frames.shift()!(); };
	const box = () => { const xs = nodes.map((n) => n.x * cam.k + cam.x), ys = nodes.map((n) => n.y * cam.k + cam.y); return { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) }; };
	return { canvas, cam, kept, settle, box, renderer };
}

it("shows every topic, filling the view, once the topics have settled", () => {
	const map = open(); map.settle();
	const { left, right, top, bottom } = map.box();
	assert.ok(left >= 39 && top >= 39 && right <= W - 39 && bottom <= H - 39, JSON.stringify(map.box()));
	assert.ok(right - left > W - 82 || bottom - top > H - 82, "not shrunk to a dot");
	assert.equal(map.kept.length, 0, "the automatic framing is not saved as the student's own view");
});

it("leaves the camera alone once the student touches the map", () => {
	const map = open(); map.settle(3);
	const press = Object.assign(new window.Event("pointerdown"), { clientX: 5, clientY: 5, offsetX: 5, offsetY: 5, button: 0, pointerId: 1 });
	map.canvas.dispatchEvent(press);
	const before = { ...map.cam }; map.settle();
	assert.deepEqual(map.cam, before);
});

it("opens where the student left it", () => {
	const map = open({ k: 2, x: 10, y: 20 }); map.settle();
	assert.deepEqual(map.cam, { k: 2, x: 10, y: 20 });
});

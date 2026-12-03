/** A question's `figure` is either a complete <svg> or an fbd spec (the JSON of an ```fbd block). The question cards
 * (desktop and web) call this to get the drawn SVG. Pure: no DOM, no raster. */
import { LIGHT_THEME, runFbd } from "./index.ts";

export function questionFigureSvg(figure: string | undefined | null): string | null {
	if (typeof figure !== "string") return null;
	const text = figure.trim();
	if (text.startsWith("<")) return /^<svg[\s>]/i.test(text) || text.includes("<svg") ? figure : null;
	if (!text.startsWith("{")) return null;
	const result = runFbd(text, LIGHT_THEME);
	return result.ok ? result.figure.svg : null;
}

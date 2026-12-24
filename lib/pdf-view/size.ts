// The PDF viewer's sizes, zoom, place and reading text: plain numbers in and out, no DOM. Crux Web runs this same folder
// (study/tools/sync-tutor.js copies lib/pdf-view), so its imports are relative and both apps' viewers behave alike.
export type Layout = 'side' | 'sheet' | 'flat';
export type Stop = 'small' | 'half' | 'full';
export type Zoom = 'page' | 'text' | number;
export interface Span { left: number; right: number }
export interface Pane { paneW: number; paneH: number; ratio: number; span: Span }
export interface PageBox { n: number; top: number; height: number }
export interface Place { page: number; part: number }
export interface Word { str: string; width: number; height: number; transform: number[] }
export interface Block { text?: string; picture?: [number, number] }

export const STOPS: Stop[] = ['small', 'half', 'full'];
const STRIP = 56; // the sheet's smallest: a strip with the file's name and page
const LEAST = 320; // a side panel narrower than this can't be read
const FLICK = 0.5; // px per ms: a quicker let-go counts as a flick
const COMFY = 900; // the widest a page is drawn at 100%
const WIDEST_TEXT = 1000;

// laptops: a panel at the side. Upright phones: a sheet from the bottom. Sideways phones: no room to share.
export function layoutOf(w: number, h: number): Layout {
  if (h < 500 && w > h) return 'flat';
  return w >= 900 ? 'side' : 'sheet';
}
export function sizeOf(layout: Layout, stop: Stop, room: number): number {
  if (layout === 'flat' || stop === 'full') return room;
  if (layout === 'sheet') return stop === 'small' ? STRIP : Math.round(room / 2);
  return Math.min(room, Math.max(LEAST, Math.round(room / (stop === 'small' ? 3 : 2))));
}
// where a let-go handle lands: the nearest stop, or one stop on for a flick. 'min' is off the small end: put away
export function snap({ layout, px, room, velocity = 0, from = 'half' }: { layout: Layout; px: number; room: number; velocity?: number; from?: Stop }): Stop | 'min' {
  const sizes = STOPS.map((s) => sizeOf(layout, s, room));
  const nearest = sizes.reduce((best, s, i) => (Math.abs(s - px) < Math.abs(sizes[best]! - px) ? i : best), 0);
  const was = Math.max(0, STOPS.indexOf(from));
  if (velocity > FLICK) return STOPS[Math.min(2, Math.max(was + 1, nearest))]!;
  if (velocity < -FLICK) return STOPS[Math.min(was - 1, nearest)] ?? 'min';
  return px < sizes[0]! / 2 ? 'min' : STOPS[nearest]!;
}
export const step = (stop: Stop, dir: number): Stop => STOPS[Math.min(2, Math.max(0, STOPS.indexOf(stop) + dir))]!;
export const toggle = (stop: Stop): Stop => (stop === 'half' ? 'full' : 'half');

// where the words start and end across a page (fractions of its width), so the margins needn't take phone space
export function textSpan(items: Word[], pageW: number): Span {
  const words = items.filter((i) => i.str.trim());
  const left = Math.min(...words.map((i) => i.transform[4]!));
  const right = Math.max(...words.map((i) => i.transform[4]! + i.width));
  if (!words.length || left < 0 || right > pageW || right - left < pageW * 0.4) return { left: 0, right: 1 };
  return { left: Math.max(0, left / pageW - 0.015), right: Math.min(1, right / pageW + 0.015) };
}

const comfy = (paneW: number) => Math.min(paneW - 16, COMFY);
// zoom: 'page' (all of it in view), 'text' (its words fill the width) or a number (1 = the comfortable width)
export function pageWidth(zoom: Zoom, { paneW, paneH, ratio, span }: Pane): number {
  const one = comfy(paneW);
  if (zoom === 'page') return Math.min(one, Math.floor((paneH - 16) / ratio));
  if (zoom === 'text') return Math.max(one, Math.min(WIDEST_TEXT, Math.floor(one / (span.right - span.left))));
  return Math.round(one * zoom);
}
export function nextZoom(zoom: Zoom, dir: number): Zoom {
  if (zoom === 'page') return dir > 0 ? 'text' : 'page';
  if (zoom === 'text') return dir > 0 ? 1.5 : 'page';
  if (dir > 0) return [1.5, 2].find((z) => z > zoom) ?? zoom;
  return [2, 1.5].find((z) => z < zoom) ?? (zoom > 1 ? 'text' : 'page');
}
// the zoom a pinch ends on: a stop when it is within 4% of one
export function settleZoom(px: number, o: Pane): Zoom {
  const near = (['page', 'text', 1.5, 2] as Zoom[]).find((z) => Math.abs(px / pageWidth(z, o) - 1) <= 0.04);
  if (near) return near;
  if (px < pageWidth('page', o)) return 'page';
  return Math.min(4, px / comfy(o.paneW));
}
// canvas px per CSS px: the screen's own sharpness, less for a page so big it would fill a phone's memory
export function drawScale({ width, ratio, dpr }: { width: number; ratio: number; dpr: number }): number {
  return Math.max(1, Math.min(dpr || 1, 3, Math.sqrt(8e6 / (width * width * ratio))));
}

// the page at the top of the window and how far down it (0 to 1): the same place at any size
export function placeOf(pages: PageBox[], top: number): Place {
  const p = pages.find((x) => x.top + x.height > top) || pages[pages.length - 1];
  return p ? { page: p.n, part: Math.min(1, Math.max(0, (top - p.top) / p.height)) } : { page: 1, part: 0 };
}
export function scrollFor(pages: PageBox[], place: Place): number {
  const p = pages.find((x) => x.n === place.page);
  return p ? p.top + place.part * p.height : 0;
}

// ---- Read as text: a page's words as paragraphs, with the holes between them kept as pictures
const HOLE = 60; // pt with no words: probably a figure
const MARGIN = 72;
const STARTS = /^(\(?[a-z]\)|\(?[ivx]+\)|\d+[.)]\s|question\b|[•●▪–-]\s)/i;
function linesOf(items: Word[]) {
  const lines: { y: number; h: number; parts: Word[] }[] = [];
  const words = items.filter((i) => i.str.trim()).sort((a, b) => b.transform[5]! - a.transform[5]! || a.transform[4]! - b.transform[4]!);
  for (const i of words) {
    const h = i.height || Math.abs(i.transform[3]!) || 10;
    const line = lines[lines.length - 1];
    if (line && Math.abs(line.y - i.transform[5]!) < Math.max(line.h, h) * 0.5) { line.parts.push(i); line.h = Math.max(line.h, h); } else lines.push({ y: i.transform[5]!, h, parts: [i] });
  }
  return lines.map(({ y, h, parts }) => {
    parts.sort((a, b) => a.transform[4]! - b.transform[4]!);
    let text = '';
    let end: number | null = null;
    for (const p of parts) {
      if (end !== null && p.transform[4]! - end > h * 0.12 && !text.endsWith(' ')) text += ' ';
      text += p.str;
      end = p.transform[4]! + p.width;
    }
    return { y, h, left: parts[0]!.transform[4]!, right: end ?? 0, text: text.replace(/\s+/g, ' ').trim() };
  });
}
export function readBlocks(items: Word[], pageH: number): Block[] {
  const lines = linesOf(items);
  if (!lines.length) return [];
  const down = (y: number) => Math.min(1, Math.max(0, 1 - y / pageH));
  const left = Math.min(...lines.map((l) => l.left));
  const right = Math.max(...lines.map((l) => l.right));
  const gaps = lines.slice(1).map((l, i) => lines[i]!.y - l.y).sort((a, b) => a - b);
  const normal = gaps[Math.floor((gaps.length - 1) / 2)] || lines[0]!.h * 1.5;
  const out: Block[] = [];
  if (pageH - lines[0]!.y - lines[0]!.h > HOLE + MARGIN) out.push({ picture: [0, down(lines[0]!.y + lines[0]!.h * 1.3)] });
  lines.forEach((l, i) => {
    const prev = lines[i - 1];
    const last = out[out.length - 1];
    const gap = prev ? prev.y - l.y : 0;
    if (prev && gap - l.h > HOLE) out.push({ picture: [down(prev.y - prev.h * 0.35), down(l.y + l.h * 1.1)] }, { text: l.text });
    else if (!prev || gap > normal * 1.5 || prev.right < left + (right - left) * 0.85 || STARTS.test(l.text)) out.push({ text: l.text });
    else if (last) last.text += (/[a-z]-$/i.test(last.text ?? '') ? '' : ' ') + l.text;
  });
  const end = lines[lines.length - 1]!;
  if (end.y > HOLE + MARGIN) out.push({ picture: [down(end.y - end.h * 0.35), 1] });
  return out;
}

// Where the floating window sits (D483): its box in pixels inside an area (the window's
// viewport), kept on screen and no smaller than a usable size. DOM-free.

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** An edge or corner a resize drags: any of n, s, e, w together ("se", "n"…). */
export type ResizeEdge = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

export const FLOATING_MIN = { w: 360, h: 240 } as const;
/** How much of the window must stay inside the area when it is dragged off an edge. */
const KEEP_ON_SCREEN = 80;
/** The strip's height: the top edge never leaves the area, or the window couldn't be dragged back. */
const HEADER = 36;

/** The room left around a new window where the area is small, so it still reads as a window. */
const MARGIN = 24;

/**
 * The box a new floating window opens with: centered in `area` (the IDE's whole window), a bit
 * over half its width and three quarters of its height (the owner's choice after trying VS
 * Code's wider one), and never so small on a small window that a settings page doesn't fit
 * (then most of the area, a margin around it).
 */
export function defaultFloatingBox(area: Box): Box {
  const size = (full: number, share: number, comfortable: number) =>
    Math.round(Math.min(full, Math.max(full * share, Math.min(comfortable, full - 2 * MARGIN))));
  const w = size(area.w, 0.58, 900);
  const h = size(area.h, 0.75, 660);
  return {
    x: Math.round(area.x + (area.w - w) / 2),
    y: Math.round(area.y + (area.h - h) / 2),
    w,
    h,
  };
}

/**
 * `box` made to fit `area`: no larger than it, no smaller than the minimum (or the area, when
 * that is smaller still), its header inside, and enough of it left on screen to grab.
 */
export function clampFloatingBox(box: Box, area: Box): Box {
  const minW = Math.min(FLOATING_MIN.w, area.w);
  const minH = Math.min(FLOATING_MIN.h, area.h);
  const w = Math.round(Math.min(Math.max(box.w, minW), area.w));
  const h = Math.round(Math.min(Math.max(box.h, minH), area.h));
  const keep = Math.min(KEEP_ON_SCREEN, w);
  const x = Math.min(Math.max(box.x, area.x + keep - w), area.x + area.w - keep);
  const y = Math.min(Math.max(box.y, area.y), area.y + area.h - Math.min(HEADER, h));
  return { x: Math.round(x), y: Math.round(y), w, h };
}

/** `box` after dragging `edge` by (dx, dy): the opposite edge stays where it is. */
export function resizeFloatingBox(
  box: Box,
  edge: ResizeEdge,
  dx: number,
  dy: number,
  area: Box,
): Box {
  const minW = Math.min(FLOATING_MIN.w, area.w);
  const minH = Math.min(FLOATING_MIN.h, area.h);
  let { x, y, w, h } = box;
  if (edge.includes("e")) w = Math.max(minW, Math.min(box.w + dx, area.x + area.w - box.x));
  if (edge.includes("s")) h = Math.max(minH, Math.min(box.h + dy, area.y + area.h - box.y));
  if (edge.includes("w")) {
    const right = box.x + box.w;
    x = Math.max(area.x, Math.min(box.x + dx, right - minW));
    w = right - x;
  }
  if (edge.includes("n")) {
    const bottom = box.y + box.h;
    y = Math.max(area.y, Math.min(box.y + dy, bottom - minH));
    h = bottom - y;
  }
  return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
}

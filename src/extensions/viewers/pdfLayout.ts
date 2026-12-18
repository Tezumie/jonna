// The PDF viewer's layout math (DOM-free, tested): zoom steps and fit modes, where each page sits
// in the scrolled column, which pages are in view, and what stays under the pointer on a zoom.

/** A size in PDF points (1/72 inch) or in CSS pixels, as said where it's used. */
export interface Size {
  width: number;
  height: number;
}

/** Zoom that follows the view's size: `auto` is fit width, at most 125%. */
export type ZoomMode = "auto" | "fit-width" | "fit-page";
/** A mode, or a fixed factor (1 = 100%: a point is 1/72 inch at 96 CSS pixels an inch). */
export type ZoomSetting = ZoomMode | number;

/** CSS pixels per PDF point at 100%. */
export const CSS_UNITS = 96 / 72;
export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 5;
const AUTO_MAX_ZOOM = 1.25;

/** What zoom in / out step through. */
export const ZOOM_STEPS: readonly number[] = [
  0.1, 0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5,
];

export const clampZoom = (zoom: number): number =>
  Number.isFinite(zoom) ? Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom)) : 1;

export const isZoomMode = (value: unknown): value is ZoomMode =>
  value === "auto" || value === "fit-width" || value === "fit-page";

/** The next step above (1) or below (-1) `zoom`; the same zoom at either end. */
export function stepZoom(zoom: number, direction: 1 | -1): number {
  const epsilon = 0.005;
  if (direction > 0) return ZOOM_STEPS.find((step) => step > zoom + epsilon) ?? MAX_ZOOM;
  for (let i = ZOOM_STEPS.length - 1; i >= 0; i--) {
    const step = ZOOM_STEPS[i];
    if (step !== undefined && step < zoom - epsilon) return step;
  }
  return MIN_ZOOM;
}

/** Zoom after a Ctrl+wheel (or a pinch, which arrives as one) of `deltaY`. */
export function wheelZoom(zoom: number, deltaY: number): number {
  // A mouse wheel's notch is ±100: about 16%. A pinch sends many small ones.
  const delta = Math.max(-200, Math.min(200, deltaY));
  return clampZoom(zoom * Math.exp(-delta * 0.0015));
}

/** "125%". */
export const zoomLabel = (zoom: number): string => `${Math.round(zoom * 100)}%`;

/** `size` turned by `rotation` degrees (a multiple of 90). */
export function rotatedSize(size: Size, rotation: number): Size {
  return Math.abs(rotation) % 180 === 90 ? { width: size.height, height: size.width } : size;
}

/** 0, 90, 180 or 270 for any number of degrees. */
export const normalizeRotation = (degrees: number): number =>
  (((Math.round(degrees / 90) * 90) % 360) + 360) % 360;

/**
 * The zoom factor for `setting`: a page of `page` points in a view of `view` pixels, with
 * `margin` pixels kept free on each side.
 */
export function resolveZoom(setting: ZoomSetting, page: Size, view: Size, margin: number): number {
  if (typeof setting === "number") return clampZoom(setting);
  const width = view.width - 2 * margin;
  const height = view.height - 2 * margin;
  // Nothing to fit into (a hidden tab) or a page without a size.
  if (width <= 0 || height <= 0 || page.width <= 0 || page.height <= 0) return 1;
  const fitWidth = width / (page.width * CSS_UNITS);
  const fitHeight = height / (page.height * CSS_UNITS);
  if (setting === "fit-width") return clampZoom(fitWidth);
  if (setting === "fit-page") return clampZoom(Math.min(fitWidth, fitHeight));
  return clampZoom(Math.min(fitWidth, AUTO_MAX_ZOOM));
}

/** Where the pages sit in the scrolled column, in whole CSS pixels. */
export interface PageBoxes {
  tops: number[];
  widths: number[];
  heights: number[];
  /** The column's height, padding included. */
  height: number;
  /** The widest page plus the padding on both sides. */
  width: number;
  gap: number;
}

/**
 * Pages of `sizes` points under each other at `zoom`, `gap` pixels apart and from the edges.
 * Sizes are whole pixels, so the positions computed here are the ones the browser lays out.
 */
export function pageBoxes(sizes: readonly Size[], zoom: number, gap: number): PageBoxes {
  const tops: number[] = [];
  const widths: number[] = [];
  const heights: number[] = [];
  let y = gap;
  let widest = 0;
  for (const size of sizes) {
    const width = Math.max(1, Math.floor(size.width * CSS_UNITS * zoom));
    const height = Math.max(1, Math.floor(size.height * CSS_UNITS * zoom));
    tops.push(y);
    widths.push(width);
    heights.push(height);
    widest = Math.max(widest, width);
    y += height + gap;
  }
  return { tops, widths, heights, height: sizes.length ? y : 0, width: widest + 2 * gap, gap };
}

/** The index of the last page that starts at or above `y` (0 above the first; -1 with no pages). */
export function pageAtOffset(boxes: PageBoxes, y: number): number {
  let low = 0;
  let high = boxes.tops.length - 1;
  let found = boxes.tops.length ? 0 : -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if ((boxes.tops[mid] ?? 0) <= y) {
      found = mid;
      low = mid + 1;
    } else high = mid - 1;
  }
  return found;
}

/** The pages touching `scrollTop … scrollTop + viewHeight`, widened by `overscan` pixels. */
export function visiblePages(
  boxes: PageBoxes,
  scrollTop: number,
  viewHeight: number,
  overscan = 0,
): { first: number; last: number } | null {
  const count = boxes.tops.length;
  if (!count) return null;
  const top = scrollTop - overscan;
  const bottom = scrollTop + viewHeight + overscan;
  let first = pageAtOffset(boxes, top);
  // The page that starts above `top` may end above it too (the gap is in view).
  if ((boxes.tops[first] ?? 0) + (boxes.heights[first] ?? 0) < top && first < count - 1) first++;
  const last = Math.max(first, pageAtOffset(boxes, bottom));
  return { first, last };
}

/**
 * The page the reader is on (1-based; 0 with no pages): the one at the top of the view, or the
 * last page once the view is scrolled to the end (a short last page never reaches the top).
 */
export function currentPage(boxes: PageBoxes, scrollTop: number, viewHeight: number): number {
  const count = boxes.tops.length;
  if (!count) return 0;
  if (scrollTop > 0 && scrollTop + viewHeight >= boxes.height - 1) return count;
  return pageAtOffset(boxes, scrollTop + boxes.gap + 1) + 1;
}

/** The scroll position that puts page `page` (1-based) at the top of the view. */
export function pageScrollTop(boxes: PageBoxes, page: number): number {
  const top = boxes.tops[Math.min(boxes.tops.length, Math.max(1, page)) - 1] ?? 0;
  return Math.max(0, top - boxes.gap);
}

/** A point of the document that survives a new layout: a page and how far down it. */
export interface ScrollAnchor {
  page: number;
  /** 0 at the page's top, 1 at its bottom (outside 0…1 in the gaps). */
  fraction: number;
}

/** What is at `y` of the column. */
export function anchorAt(boxes: PageBoxes, y: number): ScrollAnchor {
  const page = Math.max(0, pageAtOffset(boxes, y));
  const height = boxes.heights[page] ?? 1;
  return { page, fraction: (y - (boxes.tops[page] ?? 0)) / height };
}

/** Where `anchor` is in the column after a new layout. */
export function anchorOffset(boxes: PageBoxes, anchor: ScrollAnchor): number {
  const page = Math.min(Math.max(0, boxes.tops.length - 1), anchor.page);
  return (boxes.tops[page] ?? 0) + anchor.fraction * (boxes.heights[page] ?? 0);
}

/**
 * The horizontal scroll position that keeps what was under `pointerX` (pixels from the view's
 * left edge) there, when the content went from `oldWidth` to `newWidth`. Pages are centered,
 * so the content scales about its middle.
 */
export function zoomScrollLeft(
  scrollLeft: number,
  pointerX: number,
  oldWidth: number,
  newWidth: number,
): number {
  if (oldWidth <= 0) return 0;
  return Math.max(0, ((scrollLeft + pointerX) / oldWidth) * newWidth - pointerX);
}

/**
 * The page number typed into the page field: "12", "12 / 120" or "p. 12"; clamped to the
 * document, null when there's no number in it.
 */
export function parsePageNumber(text: string, pages: number): number | null {
  const match = /\d+/.exec(text);
  if (!match || pages < 1) return null;
  const page = Number(match[0]);
  if (!Number.isFinite(page)) return null;
  return Math.min(pages, Math.max(1, page));
}

/**
 * Canvas pixels per CSS pixel for a page of `width` × `height` CSS pixels: the screen's ratio,
 * less when the canvas would pass `maxPixels` (a page at 500% on a dense screen).
 */
export function outputScale(
  width: number,
  height: number,
  pixelRatio: number,
  maxPixels: number,
): number {
  const ratio = pixelRatio > 0 ? pixelRatio : 1;
  const area = width * height;
  if (area <= 0 || area * ratio * ratio <= maxPixels) return ratio;
  return Math.sqrt(maxPixels / area);
}

/** The `cap` pages (0-based, inclusive) around `current` in a document of `total`. */
export function pageWindow(
  current: number,
  total: number,
  cap: number,
): { first: number; last: number } {
  if (total <= cap) return { first: 0, last: Math.max(0, total - 1) };
  const first = Math.min(total - cap, Math.max(0, current - Math.floor(cap / 2)));
  return { first, last: first + cap - 1 };
}

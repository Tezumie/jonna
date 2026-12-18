import assert from "node:assert/strict";
import { test } from "node:test";
import {
  anchorAt,
  anchorOffset,
  CSS_UNITS,
  currentPage,
  MAX_ZOOM,
  MIN_ZOOM,
  normalizeRotation,
  outputScale,
  pageAtOffset,
  pageBoxes,
  pageScrollTop,
  pageWindow,
  parsePageNumber,
  resolveZoom,
  rotatedSize,
  stepZoom,
  visiblePages,
  wheelZoom,
  zoomLabel,
  zoomScrollLeft,
} from "./pdfLayout";

const LETTER = { width: 612, height: 792 };

test("zoom steps: the next one up or down, and the ends", () => {
  assert.equal(stepZoom(1, 1), 1.1);
  assert.equal(stepZoom(1, -1), 0.9);
  assert.equal(stepZoom(1.3, 1), 1.5);
  assert.equal(stepZoom(1.3, -1), 1.25);
  assert.equal(stepZoom(MAX_ZOOM, 1), MAX_ZOOM);
  assert.equal(stepZoom(MIN_ZOOM, -1), MIN_ZOOM);
  // A fit zoom a hair off a step still moves a whole step.
  assert.equal(stepZoom(1.001, 1), 1.1);
  assert.equal(zoomLabel(1.249), "125%");
});

test("wheel zoom: in for a negative delta, clamped", () => {
  assert.ok(wheelZoom(1, -100) > 1.1);
  assert.ok(wheelZoom(1, 100) < 0.9);
  assert.equal(wheelZoom(MAX_ZOOM, -1000), MAX_ZOOM);
  assert.equal(wheelZoom(MIN_ZOOM, 1000), MIN_ZOOM);
  assert.equal(wheelZoom(1, -100_000), wheelZoom(1, -200));
});

test("fit modes", () => {
  const view = { width: 816 + 32, height: 500 };
  assert.equal(resolveZoom("fit-width", LETTER, view, 16), 1);
  assert.equal(resolveZoom("auto", LETTER, { width: 4000, height: 500 }, 16), 1.25);
  assert.equal(resolveZoom("auto", LETTER, view, 16), 1);
  const page = resolveZoom("fit-page", LETTER, view, 16);
  assert.ok(Math.abs(page - (500 - 32) / (792 * CSS_UNITS)) < 1e-9);
  assert.equal(resolveZoom(9, LETTER, view, 16), MAX_ZOOM);
  // A hidden tab has no size: no division by zero, no zero zoom.
  assert.equal(resolveZoom("fit-width", LETTER, { width: 0, height: 0 }, 16), 1);
  assert.equal(resolveZoom("fit-width", LETTER, { width: 20, height: 400 }, 16), 1);
});

test("rotation", () => {
  assert.deepEqual(rotatedSize(LETTER, 90), { width: 792, height: 612 });
  assert.deepEqual(rotatedSize(LETTER, 180), LETTER);
  assert.equal(normalizeRotation(-90), 270);
  assert.equal(normalizeRotation(450), 90);
  assert.equal(normalizeRotation(360), 0);
});

test("page boxes: whole pixels, a gap around every page", () => {
  const boxes = pageBoxes([LETTER, { width: 300, height: 100.4 }, LETTER], 1, 10);
  assert.deepEqual(boxes.widths, [816, 400, 816]);
  assert.deepEqual(boxes.heights, [1056, 133, 1056]);
  assert.deepEqual(boxes.tops, [10, 1076, 1219]);
  assert.equal(boxes.height, 1219 + 1056 + 10);
  assert.equal(boxes.width, 816 + 20);
  assert.equal(pageBoxes([], 1, 10).height, 0);
});

test("the page at an offset, and the pages in view", () => {
  const boxes = pageBoxes([LETTER, LETTER, LETTER, LETTER], 1, 10);
  assert.equal(pageAtOffset(boxes, 0), 0);
  assert.equal(pageAtOffset(boxes, 1075), 0);
  assert.equal(pageAtOffset(boxes, 1076), 1);
  assert.equal(pageAtOffset(boxes, 1e9), 3);
  assert.equal(pageAtOffset(pageBoxes([], 1, 10), 5), -1);
  assert.deepEqual(visiblePages(boxes, 0, 600), { first: 0, last: 0 });
  assert.deepEqual(visiblePages(boxes, 800, 600), { first: 0, last: 1 });
  // Only the gap after page 1 is above the view: page 1 isn't in it.
  assert.deepEqual(visiblePages(boxes, 1070, 600), { first: 1, last: 1 });
  assert.deepEqual(visiblePages(boxes, 1070, 600, 600), { first: 0, last: 2 });
  assert.equal(visiblePages(pageBoxes([], 1, 10), 0, 600), null);
});

test("the current page: the one at the top, the last one at the end", () => {
  const boxes = pageBoxes([LETTER, LETTER, { width: 612, height: 100 }], 1, 10);
  assert.equal(currentPage(boxes, 0, 600), 1);
  assert.equal(currentPage(boxes, pageScrollTop(boxes, 2), 600), 2);
  // A scroll position a fraction of a pixel short of the page (a scaled screen) is still on it.
  assert.equal(currentPage(boxes, pageScrollTop(boxes, 2) - 0.5, 600), 2);
  assert.equal(currentPage(boxes, pageScrollTop(boxes, 2) - 2, 600), 1);
  assert.equal(currentPage(boxes, boxes.height - 600, 600), 3);
  assert.equal(pageScrollTop(boxes, 1), 0);
  assert.equal(pageScrollTop(boxes, 99), pageScrollTop(boxes, 3));
  assert.equal(currentPage(pageBoxes([], 1, 10), 0, 600), 0);
  // A document shorter than the view: page 1, not "the end".
  assert.equal(currentPage(pageBoxes([LETTER], 0.25, 10), 0, 600), 1);
});

test("an anchor keeps its place over a zoom", () => {
  const before = pageBoxes([LETTER, LETTER, LETTER], 1, 10);
  const anchor = anchorAt(before, (before.tops[1] ?? 0) + 528);
  assert.equal(anchor.page, 1);
  assert.equal(anchor.fraction, 0.5);
  const after = pageBoxes([LETTER, LETTER, LETTER], 2, 10);
  assert.equal(anchorOffset(after, anchor), (after.tops[1] ?? 0) + 1056);
  // Fewer pages than before (a reloaded file): the last page.
  assert.equal(anchorOffset(pageBoxes([LETTER], 1, 10), { page: 7, fraction: 0 }), 10);
  assert.equal(zoomScrollLeft(100, 50, 1000, 2000), 250);
  assert.equal(zoomScrollLeft(0, 400, 800, 800), 0);
  assert.equal(zoomScrollLeft(0, 0, 0, 800), 0);
});

test("the page field", () => {
  assert.equal(parsePageNumber("12", 120), 12);
  assert.equal(parsePageNumber(" 12 / 120 ", 120), 12);
  assert.equal(parsePageNumber("p. 7", 120), 7);
  assert.equal(parsePageNumber("500", 120), 120);
  assert.equal(parsePageNumber("0", 120), 1);
  assert.equal(parsePageNumber("", 120), null);
  assert.equal(parsePageNumber("abc", 120), null);
  assert.equal(parsePageNumber("3", 0), null);
});

test("canvas scale: the screen's, less for a huge page", () => {
  assert.equal(outputScale(816, 1056, 2, 2 ** 24), 2);
  const capped = outputScale(4080, 5280, 2, 2 ** 24);
  assert.ok(capped < 2);
  assert.ok(Math.abs(4080 * 5280 * capped * capped - 2 ** 24) < 1);
  assert.equal(outputScale(0, 0, 2, 2 ** 24), 2);
  assert.equal(outputScale(100, 100, 0, 2 ** 24), 1);
});

test("the pages find covers in a long document", () => {
  assert.deepEqual(pageWindow(3, 10, 500), { first: 0, last: 9 });
  assert.deepEqual(pageWindow(1000, 2000, 500), { first: 750, last: 1249 });
  assert.deepEqual(pageWindow(0, 2000, 500), { first: 0, last: 499 });
  assert.deepEqual(pageWindow(1999, 2000, 500), { first: 1500, last: 1999 });
  assert.deepEqual(pageWindow(0, 0, 500), { first: 0, last: 0 });
});

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  clampFloatingBox,
  defaultFloatingBox,
  FLOATING_MIN,
  resizeFloatingBox,
} from "./floatingBounds";
import { addFloatingTab, dockedTabs, floatingGroup, hasShownTab, removeTab } from "./index";
import { deserialize, isVisible, layoutRects, mainGroup, moveGroup, serialize } from "./moves";
import type { DockNode, TabRef } from "./types";

const AREA = { x: 0, y: 0, w: 1600, h: 1000 };

test("floating box: centered by default, capped, and whole in a small window (D483)", () => {
  const box = defaultFloatingBox(AREA);
  assert.deepEqual(box, { x: 208, y: 110, w: 1184, h: 780 });
  // A small window: most of it, a margin around.
  assert.deepEqual(defaultFloatingBox({ x: 0, y: 0, w: 1000, h: 600 }), {
    x: 24,
    y: 24,
    w: 952,
    h: 552,
  });
  const tiny = defaultFloatingBox({ x: 0, y: 0, w: 30, h: 20 });
  assert.ok(tiny.w <= 30 && tiny.h <= 20);
});

test("floating box: clamped to the area, its header kept inside", () => {
  assert.deepEqual(clampFloatingBox({ x: -5000, y: -50, w: 600, h: 400 }, AREA), {
    x: 80 - 600,
    y: 0,
    w: 600,
    h: 400,
  });
  const low = clampFloatingBox({ x: 5000, y: 5000, w: 600, h: 400 }, AREA);
  assert.equal(low.x, 1600 - 80);
  assert.equal(low.y, 1000 - 36);
  assert.equal(clampFloatingBox({ x: 0, y: 0, w: 10, h: 10 }, AREA).w, FLOATING_MIN.w);
  assert.equal(clampFloatingBox({ x: 0, y: 0, w: 9000, h: 9000 }, AREA).w, 1600);
});

test("floating box: a resize moves one edge and holds the other", () => {
  const box = { x: 200, y: 100, w: 800, h: 600 };
  assert.deepEqual(resizeFloatingBox(box, "se", 50, -20, AREA), { x: 200, y: 100, w: 850, h: 580 });
  assert.deepEqual(resizeFloatingBox(box, "nw", 50, 20, AREA), { x: 250, y: 120, w: 750, h: 580 });
  // Not past the minimum, and the far edge doesn't move.
  const tiny = resizeFloatingBox(box, "w", 5000, 0, AREA);
  assert.equal(tiny.w, FLOATING_MIN.w);
  assert.equal(tiny.x + tiny.w, 1000);
  // Not past the area.
  assert.equal(resizeFloatingBox(box, "e", 5000, 0, AREA).w, 1400);
});

const tab = (id: string, viewType = "editor"): TabRef => ({ id, viewType, viewState: null });
const tree = (): DockNode => ({
  kind: "split",
  direction: "row",
  sizes: [0.7, 0.3],
  children: [
    { kind: "group", id: "main", tabs: [tab("a")], activeTabId: "a" },
    { kind: "group", id: "right", tabs: [tab("c", "agent")], activeTabId: "c" },
  ],
});

test("floating group: in the tree, but takes no room and has no place", () => {
  const before = layoutRects(tree());
  const root = addFloatingTab(tree(), tab("s", "settings"), "gf");
  const group = floatingGroup(root);
  assert.equal(group?.id, "gf");
  assert.equal(group ? isVisible(group) : true, false);
  // Everything else is laid out exactly as before.
  assert.deepEqual([...layoutRects(root)], [...before]);
  assert.equal(mainGroup(root, (t) => t.viewType === "editor")?.id, "main");
  assert.deepEqual(
    dockedTabs(root).map((t) => t.id),
    ["a", "c"],
  );
  // A second tab joins the same window.
  const two = addFloatingTab(root, tab("k", "keybindings"), "gx");
  assert.deepEqual(
    floatingGroup(two)?.tabs.map((t) => t.id),
    ["s", "k"],
  );
  assert.equal(floatingGroup(two)?.activeTabId, "k");
});

test("floating group: alone it doesn't count as something on screen; closing it leaves the rest", () => {
  const only = addFloatingTab(
    { kind: "group", id: "main", tabs: [], activeTabId: null },
    tab("s"),
    "gf",
  );
  assert.equal(hasShownTab(only), false);
  const root = addFloatingTab(tree(), tab("s", "settings"), "gf");
  const closed = removeTab(root, "s");
  assert.equal(floatingGroup(closed), undefined);
  assert.deepEqual([...layoutRects(closed)], [...layoutRects(tree())]);
});

test("floating group: moved into a group it is a tab there; saved and read back as floating", () => {
  const root = addFloatingTab(tree(), tab("s", "settings"), "gf");
  const docked = moveGroup(root, "gf", { groupId: "main" });
  assert.equal(floatingGroup(docked), undefined);
  assert.deepEqual(
    dockedTabs(docked).map((t) => t.id),
    ["a", "s", "c"],
  );
  const back = deserialize(serialize(root));
  assert.equal(back ? floatingGroup(back)?.id : null, "gf");
});

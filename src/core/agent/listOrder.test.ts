import assert from "node:assert/strict";
import { test } from "node:test";
import { dropIndex, manualOrder, moved, movedOffsets } from "./listOrder";

test("manualOrder: named items in their order, new ones first", () => {
  const items = ["new", "a", "b", "c"];
  assert.deepEqual(
    manualOrder(items, (x) => x, ["c", "gone", "a", "b"]),
    ["new", "c", "a", "b"],
  );
  assert.deepEqual(
    manualOrder(items, (x) => x, []),
    items,
  );
});

test("moved: one item to another place", () => {
  assert.deepEqual(moved(["a", "b", "c", "d"], 0, 2), ["b", "c", "a", "d"]);
  assert.deepEqual(moved(["a", "b", "c", "d"], 3, 1), ["a", "d", "b", "c"]);
  assert.deepEqual(moved(["a"], 0, 0), ["a"]);
});

test("dropIndex: past a neighbour once its leading edge passes that one's middle", () => {
  const extents = [30, 30, 60, 30];
  assert.equal(dropIndex(extents, 0, 0), 0);
  assert.equal(dropIndex(extents, 0, 10), 0);
  // Its foot (30 + 20) is past the second block's middle (45).
  assert.equal(dropIndex(extents, 0, 20), 1);
  assert.equal(dropIndex(extents, 0, 59), 1);
  // Past the tall third block's middle (60 + 30 = 90 from the top).
  assert.equal(dropIndex(extents, 0, 61), 2);
  assert.equal(dropIndex(extents, 0, 500), 3);
  assert.equal(dropIndex(extents, 3, -500), 0);
  assert.equal(dropIndex(extents, 2, -10), 2);
  assert.equal(dropIndex(extents, 2, -20), 1);
  // Held against the end of three equal blocks, the first one is past the last.
  assert.equal(dropIndex([28, 28, 28], 0, 56), 2);
});

test("movedOffsets: the others make room, the dragged one gets its place", () => {
  // The first block dropped after the third.
  assert.deepEqual(movedOffsets([30, 30, 60, 30], 0, 2), [90, -30, -30, 0]);
  // The last block dropped first.
  assert.deepEqual(movedOffsets([30, 30, 60, 30], 3, 0), [30, 30, 30, -120]);
  assert.deepEqual(movedOffsets([30, 30], 1, 1), [0, 0]);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { type Movable, type MoveTarget, moveInto } from "./moveInto";

const page = { name: "page" };
const otherPage = { name: "other" };

interface FakeParent extends MoveTarget<Movable> {
  calls: string[];
}

function parentOf(
  options: { connected?: boolean; canMove?: boolean; refuses?: boolean; doc?: unknown } = {},
): FakeParent {
  const calls: string[] = [];
  const parent: FakeParent = {
    calls,
    isConnected: options.connected ?? true,
    ownerDocument: options.doc ?? page,
    appendChild: () => calls.push("append"),
  };
  if (options.canMove ?? true)
    parent.moveBefore = () => {
      calls.push("move");
      if (options.refuses) throw new Error("HierarchyRequestError");
    };
  return parent;
}

const node = (connected = true, doc: unknown = page): Movable => ({
  isConnected: connected,
  ownerDocument: doc,
});

test("moveInto: an element in the page is moved in one step (an iframe in it keeps its page)", () => {
  const parent = parentOf();
  assert.equal(moveInto(parent, node()), true);
  assert.deepEqual(parent.calls, ["move"]);
});

test("moveInto: without the one-step move it is appended", () => {
  const parent = parentOf({ canMove: false });
  assert.equal(moveInto(parent, node()), false);
  assert.deepEqual(parent.calls, ["append"]);
});

test("moveInto: an element not in the page yet, or a parent that isn't, is appended", () => {
  const fresh = parentOf();
  assert.equal(moveInto(fresh, node(false)), false);
  assert.deepEqual(fresh.calls, ["append"]);
  const detached = parentOf({ connected: false });
  assert.equal(moveInto(detached, node()), false);
  assert.deepEqual(detached.calls, ["append"]);
});

test("moveInto: into another window's page it is appended", () => {
  const parent = parentOf({ doc: otherPage });
  assert.equal(moveInto(parent, node()), false);
  assert.deepEqual(parent.calls, ["append"]);
});

test("moveInto: a move the engine refuses falls back to appending", () => {
  const parent = parentOf({ refuses: true });
  assert.equal(moveInto(parent, node()), false);
  assert.deepEqual(parent.calls, ["move", "append"]);
});

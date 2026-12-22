import assert from "node:assert/strict";
import { test } from "node:test";
import { wheelIntent } from "./wheelIntent";

const base = {
  deltaX: 0,
  deltaY: 0,
  deltaMode: 0,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
};

test("a mouse wheel's notch zooms, in and back out to where it was", () => {
  const zoomIn = wheelIntent({ ...base, deltaY: -100 });
  const zoomOut = wheelIntent({ ...base, deltaY: 100 });
  assert.equal(zoomIn.kind, "zoom");
  assert.equal(zoomOut.kind, "zoom");
  if (zoomIn.kind !== "zoom" || zoomOut.kind !== "zoom") return;
  assert.ok(zoomIn.factor > 1 && zoomOut.factor < 1);
  assert.ok(Math.abs(zoomIn.factor * zoomOut.factor - 1) < 1e-9);
  // Lines (some systems' wheels) count as a notch too.
  assert.equal(wheelIntent({ ...base, deltaY: -3, deltaMode: 1 }).kind, "zoom");
});

test("a touchpad's scroll moves, its pinch zooms", () => {
  assert.deepEqual(wheelIntent({ ...base, deltaX: 3, deltaY: 7 }), { kind: "pan", dx: 3, dy: 7 });
  assert.deepEqual(wheelIntent({ ...base, deltaY: 12 }), { kind: "pan", dx: 0, dy: 12 });
  const pinch = wheelIntent({ ...base, deltaY: -4, ctrlKey: true });
  assert.equal(pinch.kind, "zoom");
  assert.ok(pinch.kind === "zoom" && pinch.factor > 1 && pinch.factor < 1.1);
});

test("Shift turns the wheel sideways", () => {
  assert.deepEqual(wheelIntent({ ...base, deltaY: 100, shiftKey: true }), {
    kind: "pan",
    dx: 100,
    dy: 0,
  });
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { FIREWORK_STYLES, Fireworks, MAX_SPARKS } from "./fireworks";

/** The same numbers every run. */
function seeded(): () => number {
  let n = 0;
  return () => {
    n = (n * 9301 + 49297) % 233280;
    return n / 233280;
  };
}

test("a rocket rises to its height, bursts, and the sparks fall and go out", () => {
  const f = new Fireworks(5, seeded());
  f.launch(800, 600);
  assert.equal(f.rockets.length, 1);
  const rocket = f.rockets[0];
  assert.ok(rocket && rocket.y === 600 && rocket.targetY < 600 * 0.5 + 1);
  let steps = 0;
  const speeds: number[] = [];
  let top = 600;
  while (f.rockets.length && steps++ < 1000) {
    speeds.push(-(f.rockets[0]?.vy ?? 0));
    top = f.rockets[0]?.y ?? top;
    f.step(1 / 60);
  }
  // It slows all the way up, and bursts near the height it was sent to.
  assert.ok(speeds.every((v, i) => i === 0 || v < (speeds[i - 1] ?? 0)));
  assert.ok((speeds.at(-1) ?? 999) < 80 && Math.abs(top - (rocket?.targetY ?? 0)) < 25);
  assert.ok(f.sparks.length >= 6, "it burst");
  assert.ok(f.sparks.some((s) => s.color === rocket?.color));
  // Thrown every way at first; soon they are all falling.
  for (let i = 0; i < 60; i++) f.step(1 / 60);
  const falling = f.sparks.filter((s) => s.vy > 0).length;
  assert.ok(f.sparks.length > 0 && falling > f.sparks.length * 0.8, "gravity pulls");
  for (let i = 0; i < 600 && !f.idle; i++) f.step(1 / 60);
  assert.equal(f.idle, true);
});

test("a click bursts where it was, and the sparks stay under their cap", () => {
  const f = new Fireworks(3, seeded());
  f.burst(100, 120);
  assert.ok(f.sparks.every((s) => s.x === 100 && s.y === 120));
  for (let i = 0; i < 100; i++) f.burst(10, 10);
  assert.ok(f.sparks.length <= MAX_SPARKS);
});

test("a long gap counts as a short step, and odd sizes launch nothing", () => {
  const f = new Fireworks(1, seeded());
  f.launch(0, 600);
  f.launch(800, -1);
  assert.equal(f.idle, true);
  f.burst(50, 50);
  const s = f.sparks[0];
  assert.ok(s);
  f.step(30);
  assert.ok(s.age <= 0.05 + 1e-9);
  assert.equal(Fireworks.glow({ ...s, age: s.life }), 0);
  assert.equal(Fireworks.glow({ ...s, age: 0 }), 1);
});

test("each style bursts, a larger one flies farther, and a crossette bursts twice", () => {
  const reach = (scale: number) => {
    const f = new Fireworks(4, seeded());
    f.burst(0, 0, 0, "ring", scale);
    return Math.max(...f.sparks.map((s) => Math.hypot(s.vx, s.vy)));
  };
  assert.ok(reach(1.5) > reach(1) * 1.4);
  // Sizes stay between the smallest and half as large again.
  assert.equal(reach(9), reach(1.5));
  for (const style of FIREWORK_STYLES) {
    const f = new Fireworks(4, seeded());
    f.burst(200, 200, 1, style, 1);
    assert.ok(f.sparks.length >= 6, style);
    for (let i = 0; i < 900 && !f.idle; i++) f.step(1 / 60);
    assert.equal(f.idle, true, style);
  }
  const f = new Fireworks(4, seeded());
  f.burst(200, 200, 2, "peony", 1);
  assert.ok(f.sparks.filter((s) => s.color === 2).length >= 40);
  assert.ok(f.sparks.some((s) => s.color !== 2));
  const c = new Fireworks(4, seeded());
  c.burst(200, 200, 1, "crossette", 1);
  const arms = c.sparks.filter((s) => s.split !== undefined).length;
  assert.ok(arms >= 6);
  for (let i = 0; i < 30; i++) c.step(1 / 60);
  assert.equal(c.sparks.filter((s) => s.split !== undefined).length, 0);
  assert.ok(c.sparks.length >= arms * 10, "each arm burst again");
  const w = new Fireworks(1, seeded());
  w.burst(0, 0, 0, "willow", 1);
  assert.ok(w.sparks.every((s) => s.fall === 1.8));
});

test("rockets spread across the area and keep their bursts out of a box when there is room", () => {
  const f = new Fireworks(3, seeded());
  const avoid = { left: 250, top: 150, right: 750, bottom: 500 };
  const spots: { x: number; y: number }[] = [];
  for (let i = 0; i < 60; i++) {
    f.launch(1000, 700, avoid);
    const r = f.rockets.at(-1);
    assert.ok(r);
    // Where its lean and its climb take it.
    const climb = (-r.vy - 45) / 520;
    spots.push({ x: r.x + r.vx * climb, y: r.targetY });
  }
  const within = spots.filter(
    (p) => p.x > avoid.left && p.x < avoid.right && p.y > avoid.top && p.y < avoid.bottom,
  );
  assert.ok(within.length <= 3, `${within.length} bursts over the box`);
  assert.ok(spots.some((p) => p.x < 250) && spots.some((p) => p.x > 750), "both sides");
  assert.ok(
    spots.some((p) => p.y < 150),
    "above it",
  );
});

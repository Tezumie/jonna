import assert from "node:assert/strict";
import { test } from "node:test";
import { effectToPlay, seasonalEffect, thanksgivingDay } from "./calendar";
import { Dots } from "./dots";
import { Flurry, SNOW } from "./flurry";

const on = (y: number, m: number, d: number) => seasonalEffect(new Date(y, m - 1, d));

test("effects calendar: nothing most of the year, snow and fireworks in their weeks", () => {
  assert.equal(thanksgivingDay(2026), 26);
  assert.equal(thanksgivingDay(2027), 25);
  assert.equal(on(2026, 11, 27), "none");
  assert.equal(on(2026, 11, 28), "snow");
  assert.equal(on(2026, 12, 29), "snow");
  assert.equal(on(2026, 12, 30), "fireworks");
  assert.equal(on(2027, 1, 12), "fireworks");
  assert.equal(on(2027, 1, 13), "none");
  assert.equal(on(2027, 7, 4), "fireworks");
  assert.equal(on(2027, 7, 8), "none");
  assert.equal(on(2027, 4, 1), "none");
});

test("effects calendar: a pick holds until the calendar moves on", () => {
  const known = ["dots", "snow", "fireworks"];
  assert.equal(effectToPlay("auto", "", "snow", known), "snow");
  assert.equal(effectToPlay("fireworks", "snow", "snow", known), "fireworks");
  assert.equal(effectToPlay("fireworks", "snow", "none", known), "none");
  // Written into the settings by hand, with no season beside it: it stays.
  assert.equal(effectToPlay("snow", "", "none", known), "snow");
  // Outside the seasons a pick still plays, for as long as that lasts.
  assert.equal(effectToPlay("dots", "none", "none", known), "dots");
  assert.equal(effectToPlay("dots", "none", "snow", known), "snow");
  assert.equal(effectToPlay("confetti", "", "none", known), "none");
});

test("flurry: fills the area, snow falls, the pointer stirs, a puff throws motes outward", () => {
  const snow = new Flurry(SNOW, 5);
  snow.step(0.016, 800, 600);
  assert.ok(snow.motes.length > 60 && snow.motes.length <= SNOW.max);
  const before = snow.motes.reduce((sum, m) => sum + m.y, 0);
  for (let i = 0; i < 30; i++) snow.step(0.016, 800, 600);
  assert.ok(snow.motes.every((m) => m.x >= -6 && m.x <= 806 && m.y >= -6 && m.y <= 606));
  assert.ok(snow.motes.filter((m) => m.vy > 0).length > snow.motes.length * 0.9);
  assert.ok(Number.isFinite(before));
  snow.point({ x: 400, y: 300 }, 0.016);
  snow.point({ x: 420, y: 300 }, 0.016);
  snow.step(0.016, 800, 600);
  const target = snow.motes[0];
  assert.ok(target);
  target.x = 410;
  target.y = 310;
  target.vx = 0;
  target.vy = 0;
  snow.puff(400, 300);
  assert.ok(target.vx > 0 && target.vy > 0);
  // A smaller area drops the extra motes.
  snow.step(0.016, 100, 100);
  assert.ok(snow.motes.length <= 3);
});

test("dots: barely there at rest, brighter by the pointer and where a ring passes", () => {
  const dots = new Dots();
  const rest = dots.glow(500, 500);
  assert.ok(rest > 0 && rest < 0.13);
  dots.pointer = { x: 500, y: 500 };
  assert.ok(dots.glow(500, 500) > rest + 0.15);
  assert.equal(dots.glow(900, 500), new Dots().glow(900, 500));
  dots.pointer = null;
  dots.ripple(100, 100);
  assert.ok(dots.lively);
  for (let i = 0; i < 5; i++) dots.step(0.1);
  // Half a second on, the ring is 130 pixels out.
  const still = new Dots();
  for (let i = 0; i < 5; i++) still.step(0.1);
  assert.ok(dots.glow(230, 100) > still.glow(230, 100) + 0.1);
  assert.equal(dots.glow(600, 100), still.glow(600, 100));
  for (let i = 0; i < 30; i++) dots.step(0.1);
  assert.ok(!dots.lively);
});

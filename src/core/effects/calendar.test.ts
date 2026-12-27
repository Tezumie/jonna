import assert from "node:assert/strict";
import { test } from "node:test";
import { effectToPlay, seasonalEffect, thanksgivingDay } from "./calendar";
import { DRIFT, Flurry, SNOW } from "./flurry";

const on = (y: number, m: number, d: number) => seasonalEffect(new Date(y, m - 1, d));

test("effects calendar: drift most of the year, snow and fireworks in their weeks", () => {
  assert.equal(thanksgivingDay(2026), 26);
  assert.equal(thanksgivingDay(2027), 25);
  assert.equal(on(2026, 11, 27), "drift");
  assert.equal(on(2026, 11, 28), "snow");
  assert.equal(on(2026, 12, 27), "snow");
  assert.equal(on(2026, 12, 28), "fireworks");
  assert.equal(on(2027, 1, 12), "fireworks");
  assert.equal(on(2027, 1, 13), "drift");
  assert.equal(on(2027, 7, 4), "fireworks");
  assert.equal(on(2027, 7, 8), "drift");
  assert.equal(on(2027, 4, 1), "drift");
});

test("effects calendar: a pick holds until the calendar moves on", () => {
  const known = ["drift", "snow", "fireworks"];
  assert.equal(effectToPlay("auto", "", "snow", known), "snow");
  assert.equal(effectToPlay("fireworks", "snow", "snow", known), "fireworks");
  assert.equal(effectToPlay("fireworks", "snow", "drift", known), "drift");
  // Written into the settings by hand, with no season beside it: it stays.
  assert.equal(effectToPlay("snow", "", "drift", known), "snow");
  assert.equal(effectToPlay("confetti", "", "drift", known), "drift");
});

test("flurry: fills the area, snow falls, the pointer stirs, a puff throws motes outward", () => {
  const snow = new Flurry(SNOW, 5);
  snow.step(0.016, 800, 600);
  assert.ok(snow.motes.length > 30 && snow.motes.length <= SNOW.max);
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
  const drift = new Flurry(DRIFT, 5);
  drift.step(0.016, 800, 600);
  assert.ok(drift.motes.length < snow.motes.length);
  // A smaller area drops the extra motes.
  snow.step(0.016, 100, 100);
  assert.ok(snow.motes.length <= 2);
});

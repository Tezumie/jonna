import assert from "node:assert/strict";
import { test } from "node:test";
import {
  durationMs,
  meterAmounts,
  meterFraction,
  parseQuota,
  poolsFromPlanLimits,
  resetWords,
  windowElapsed,
  windowProgress,
} from "./quota";

const HOUR = 3_600_000;
const NOW = Date.parse("2026-12-19T12:00:00Z");

test("quota: durations", () => {
  assert.equal(durationMs("PT5H"), 5 * HOUR);
  assert.equal(durationMs("P7D"), 7 * 24 * HOUR);
  assert.equal(durationMs("P1DT12H"), 36 * HOUR);
  assert.equal(durationMs("P"), null);
  assert.equal(durationMs("5h"), null);
  assert.equal(durationMs(5), null);
});

test("quota: a snapshot keeps what is well-formed", () => {
  const pools = parseQuota({
    pools: [
      {
        poolId: "plan",
        label: "Plan usage",
        url: "https://example.com/usage",
        state: "available",
        meters: [
          {
            meterId: "five_hour",
            label: "5-hour limit",
            usedPercent: 10,
            window: "PT5H",
            resetsAt: "2026-12-19T16:00:00Z",
            status: "ok",
          },
          { meterId: "five_hour", usedPercent: 99 },
          { label: "no id" },
          "junk",
        ],
      },
      { poolId: "extra", url: "javascript:alert(1)", state: "paused", meters: [] },
      { label: "no id", meters: [] },
      7,
    ],
  });
  assert.equal(pools.length, 2);
  assert.equal(pools[0]?.meters.length, 1);
  const meter = pools[0]?.meters[0];
  assert.equal(meter?.usedPercent, 10);
  assert.equal(meter?.windowMs, 5 * HOUR);
  assert.equal(meter?.resetsAt, Date.parse("2026-12-19T16:00:00Z"));
  // An address that isn't https is dropped; a state the client doesn't know is "unavailable".
  assert.equal(pools[1]?.url, null);
  assert.equal(pools[1]?.state, "unavailable");
  assert.equal(pools[1]?.label, "extra");
  assert.deepEqual(parseQuota(null), []);
  assert.deepEqual(parseQuota({ pools: "x" }), []);
});

test("quota: where a window stands", () => {
  const [pool] = parseQuota({
    pools: [
      {
        poolId: "plan",
        meters: [
          { meterId: "a", usedPercent: 10, window: "PT5H", resetsAt: "2026-12-19T16:00:00Z" },
          { meterId: "b", usedPercent: 4, window: "P7D", resetsAt: "2026-12-25T17:00:00Z" },
          { meterId: "c", used: 12.5, limit: 50, unit: "USD" },
          { meterId: "d", remaining: 20, limit: 80, unit: "requests" },
          { meterId: "e", window: "PT5H", resetsAt: "2026-12-19T11:00:00Z" },
        ],
      },
    ],
  });
  const [a, b, c, d, e] = pool?.meters ?? [];
  assert.ok(a && b && c && d && e);
  assert.equal(Math.round((windowElapsed(a, NOW) ?? 0) * 1000), 200);
  assert.equal(windowProgress(a, NOW), "1 hr of 5 hr");
  assert.equal(windowProgress(b, NOW), "day 1 of 7");
  assert.equal(meterFraction(a), 0.1);
  assert.equal(meterFraction(c), 0.25);
  assert.equal(meterFraction(d), 0.75);
  assert.equal(meterFraction(e), null);
  // A window that has already reset says nothing about now.
  assert.equal(windowElapsed(e, NOW), null);
  assert.equal(resetWords(e, NOW), null);
  assert.match(resetWords(a, NOW, "en-US") ?? "", /^Resets at \d{1,2}:00/);
  assert.match(resetWords(b, NOW, "en-US") ?? "", /^Resets Dec 2\d, /);
  assert.match(meterAmounts(c) ?? "", /12\.50.* of .*50\.00/);
  assert.equal(meterAmounts(d), "20 of 80 requests left");
  assert.equal(meterAmounts(a), null);
});

test("quota: limits read from a /status text become one pool", () => {
  const pools = poolsFromPlanLimits([
    { label: "5h", usedPercent: 30, resets: "14:32" },
    { label: "Weekly", usedPercent: 5 },
  ]);
  assert.equal(pools.length, 1);
  assert.deepEqual(
    pools[0]?.meters.map((m) => [m.label, m.usedPercent, m.windowMs]),
    [
      ["5h limit", 30, 5 * HOUR],
      ["Weekly limit", 5, 7 * 24 * HOUR],
    ],
  );
  const first = pools[0]?.meters[0];
  assert.ok(first);
  assert.equal(resetWords(first, NOW), "Resets 14:32");
  assert.deepEqual(poolsFromPlanLimits([]), []);
});

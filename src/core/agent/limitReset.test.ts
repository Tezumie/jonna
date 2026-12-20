import assert from "node:assert/strict";
import { test } from "node:test";
import { limitResetAt } from "./limitReset";

// A Saturday, 10:00 local time.
const now = new Date(2026, 11, 19, 10, 0, 0).getTime();
const local = (h: number, m = 0, day = 19) => new Date(2026, 11, day, h, m, 0).getTime();

test("a clock time is the next one", () => {
  assert.equal(
    limitResetAt("Claude usage limit reached. Your limit will reset at 3pm (America/Denver).", now),
    local(15),
  );
  assert.equal(limitResetAt("You've hit your limit · resets 3:05 PM", now), local(15, 5));
  assert.equal(limitResetAt("5-hour limit reached ∙ resets 3am", now), local(3, 0, 20));
  assert.equal(limitResetAt("Usage limit hit, try again at 15:30.", now), local(15, 30));
});

test("a span of time counts from now", () => {
  assert.equal(
    limitResetAt("You've hit your usage limit. Try again in 2 hours 13 minutes.", now),
    now + (2 * 60 + 13) * 60_000,
  );
  assert.equal(limitResetAt("429 rate limit: retry after 120 seconds", now), now + 120_000);
  assert.equal(limitResetAt("quota exceeded, resets in 1 day 2h", now), now + 26 * 3_600_000);
  assert.equal(limitResetAt("Please try again in 45m.", now), now + 45 * 60_000);
});

test("an exact time is taken as it is", () => {
  const later = now + 3 * 3_600_000;
  assert.equal(limitResetAt(`{"error":"usage limit","resets_at":${later / 1000}}`, now), later);
  assert.equal(
    limitResetAt(`Rate limited until ${new Date(later).toISOString()} (reset)`, now),
    later,
  );
});

test("nothing is made up", () => {
  assert.equal(limitResetAt("429 Too Many Requests", now), null);
  assert.equal(limitResetAt("insufficient credits: add funds to go on", now), null);
  // A time already past, or too far off to be a limit's.
  assert.equal(limitResetAt(`resets_at: ${(now - 60_000) / 1000}`, now), null);
  assert.equal(limitResetAt("try again in 400 days", now), null);
  // Numbers that are no time: a token count, a status.
  assert.equal(limitResetAt("You requested 65536 tokens; limit reached for model x-4", now), null);
});

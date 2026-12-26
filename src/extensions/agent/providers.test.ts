import assert from "node:assert/strict";
import { test } from "node:test";
import { answeredInTime, NoAnswerError } from "./providers";

test("answeredInTime: a provider that never answers ends as an error, not a wait for good", async () => {
  const never = new Promise<string[]>(() => {});
  await assert.rejects(answeredInTime(never, "lmstudio", 10), (err) => {
    assert.ok(err instanceof NoAnswerError);
    assert.match(err.message, /lmstudio timed out/);
    return true;
  });
});

test("answeredInTime: an answer or an error in time passes through", async () => {
  assert.deepEqual(await answeredInTime(Promise.resolve(["a"]), "p", 1000), ["a"]);
  await assert.rejects(answeredInTime(Promise.reject(new Error("401")), "p", 1000), /401/);
});

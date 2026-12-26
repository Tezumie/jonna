import assert from "node:assert/strict";
import { test } from "node:test";
import { budgetState, defaultPrice, formatCost, resolvePrice } from "./prices";

test("prices: the user's, the provider's, then the built-in list", () => {
  assert.equal(defaultPrice("anthropic/claude-sonnet-4-5-20250929")?.input, 3);
  assert.equal(defaultPrice("openrouter/openai/gpt-4o-mini")?.input, 0.15);
  // The longest prefix wins: gpt-4o-mini isn't gpt-4o.
  assert.equal(defaultPrice("openai/gpt-4o")?.input, 2.5);
  assert.equal(defaultPrice("ollama/qwen3:8b"), undefined);
  assert.equal(defaultPrice("x/claude-sonnet-4-5")?.cacheRead, 0.3);
  // Variants that cost more aren't priced as the base model (review 11).
  assert.equal(defaultPrice("openai/o3-pro"), undefined);
  assert.equal(defaultPrice("openai/gpt-5-pro"), undefined);
  assert.equal(defaultPrice("gpt-4o-2024-08-06")?.input, 2.5);
  const listed = { input: 1, output: 2 };
  assert.deepEqual(resolvePrice("openrouter/a/b", undefined, listed), listed);
  assert.deepEqual(resolvePrice("openrouter/a/b", { "a/b": { input: 9, output: 9 } }, listed), {
    input: 9,
    output: 9,
  });
  assert.equal(resolvePrice(null, {}), undefined);
});

test("prices: the models a user would pick today are listed", () => {
  // Anthropic: cache writes 1.25× the input; cache reads as its table lists them per model.
  assert.deepEqual(defaultPrice("anthropic/claude-fable-5-2"), {
    input: 8,
    output: 40,
    cacheRead: 0.2,
    cacheWrite: 10,
  });
  assert.deepEqual(defaultPrice("anthropic/claude-opus-5-6"), {
    input: 4,
    output: 20,
    cacheRead: 0.2,
    cacheWrite: 5,
  });
  assert.deepEqual(defaultPrice("anthropic/claude-sonnet-5-6"), {
    input: 2,
    output: 10,
    cacheRead: 0.1,
    cacheWrite: 2.5,
  });
  assert.deepEqual(defaultPrice("anthropic/claude-haiku-5-5"), {
    input: 0.1,
    output: 0.5,
    cacheRead: 0.01,
    cacheWrite: 0.125,
  });
  // A version isn't its family's first model: Opus 5 costs more than Opus 5.6.
  assert.equal(defaultPrice("claude-opus-5")?.input, 5);
  assert.equal(defaultPrice("claude-opus-5-20260301")?.input, 5);
  assert.equal(defaultPrice("claude-sonnet-5")?.cacheRead, 0.2);
  assert.equal(defaultPrice("claude-opus-4-8")?.input, 5);
  // One that isn't listed has no price rather than its neighbour's.
  assert.equal(defaultPrice("claude-opus-5-9"), undefined);
  assert.equal(defaultPrice("openai/gpt-6.2-sol")?.output, 10);
  assert.equal(defaultPrice("openai/gpt-6-luna")?.cacheRead, 0.01);
  assert.equal(defaultPrice("openai/gpt-5.5")?.input, 5);
  assert.equal(defaultPrice("openai/gpt-5.5-pro"), undefined);
  assert.equal(defaultPrice("openai/gpt-5.4-mini")?.input, 0.75);
  assert.equal(defaultPrice("gemini/models/gemini-helium")?.input, 1.5);
  assert.equal(defaultPrice("gemini/gemini-2.5-flash-lite")?.output, 0.4);
  assert.equal(defaultPrice("gemini/gemini-2.5-flash"), undefined);
  assert.equal(defaultPrice("deepseek/deepseek-flash")?.cacheRead, 0.006);
  assert.equal(defaultPrice("deepseek/deepseek-v4-pro")?.output, 3.96);
  assert.equal(defaultPrice("xai/grok-4.7")?.output, 6);
});

test("cost labels and budgets", () => {
  assert.equal(formatCost(null), "");
  assert.equal(formatCost(0.00042), "$0.0004");
  assert.equal(formatCost(0.123), "$0.123");
  assert.equal(formatCost(2.5), "$2.50");
  assert.equal(budgetState(0.5, 0), "ok");
  assert.equal(budgetState(0.85, 1), "warn");
  assert.equal(budgetState(1, 1), "over");
  assert.equal(budgetState(null, 1), "ok");
});

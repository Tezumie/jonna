import assert from "node:assert/strict";
import { test } from "node:test";
import { FLOATING_DEFAULTS_AT_FIRST, newFloatingDefaults } from "./floatingDefaults";

const defaults = [...FLOATING_DEFAULTS_AT_FIRST, "storage", "agent.memory"];

test("a saved list gets the defaults added since it was written", () => {
  const saved = ["settings", "docs"];
  assert.deepEqual(newFloatingDefaults(defaults, FLOATING_DEFAULTS_AT_FIRST, saved), [
    "storage",
    "agent.memory",
  ]);
});

test("what the user took out, or has already, is left alone", () => {
  // "sync" was a default all along: taken out on purpose.
  assert.deepEqual(newFloatingDefaults(defaults, defaults, ["settings"]), []);
  assert.deepEqual(
    newFloatingDefaults(defaults, FLOATING_DEFAULTS_AT_FIRST, ["storage", "agent.memory"]),
    [],
  );
});

test("without a saved list nothing is written: the default applies", () => {
  assert.deepEqual(newFloatingDefaults(defaults, FLOATING_DEFAULTS_AT_FIRST, undefined), []);
});

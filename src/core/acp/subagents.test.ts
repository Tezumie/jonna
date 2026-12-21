import assert from "node:assert/strict";
import { test } from "node:test";
import { parentCallOf, subagentLaunch } from "./subagents";

test("parentCallOf reads the launching step from an update's meta", () => {
  assert.equal(parentCallOf({ _meta: { claudeCode: { parentToolUseId: "toolu_1" } } }), "toolu_1");
  assert.equal(parentCallOf({ _meta: { claudeCode: { parentToolUseId: "" } } }), null);
  assert.equal(parentCallOf({ _meta: { claudeCode: { parentToolUseId: 4 } } }), null);
  assert.equal(parentCallOf({ _meta: { claudeCode: null } }), null);
  assert.equal(parentCallOf({ _meta: "x" }), null);
  assert.equal(parentCallOf({}), null);
  assert.equal(parentCallOf(null), null);
});

test("subagentLaunch knows a named subagent and an unnamed task", () => {
  assert.deepEqual(
    subagentLaunch({ subagent_type: "Explore", description: " Find it ", prompt: "Look for x" }),
    { agent: "Explore", description: "Find it", task: "Look for x", background: false },
  );
  assert.deepEqual(
    subagentLaunch({ description: "Check", prompt: "Do y", run_in_background: true }),
    {
      agent: "subagent",
      description: "Check",
      task: "Do y",
      background: true,
    },
  );
  assert.equal(subagentLaunch({ subagent_type: "x" })?.task, "");
});

test("subagentLaunch leaves other steps alone", () => {
  assert.equal(subagentLaunch({ command: "ls", description: "List files" }), null);
  assert.equal(subagentLaunch({ prompt: "only a prompt" }), null);
  assert.equal(subagentLaunch("text"), null);
  assert.equal(subagentLaunch([{ subagent_type: "x" }]), null);
  assert.equal(subagentLaunch(null), null);
});

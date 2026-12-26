import assert from "node:assert/strict";
import { test } from "node:test";
import { ChildLinks, childMarkOf, parentCallOf, subagentLaunch } from "./subagents";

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

// D573: other agents' ways of marking a subagent's updates.
const copilot = (agentId: string) => ({ _meta: { "github.com/copilot": { agentId } } });
const opencode = (id: string, title: string) => ({
  _meta: { "opencode/child-session": { id, parentID: "ses_parent", depth: 1, title } },
});

test("parentCallOf reads Qwen Code's parent step", () => {
  assert.equal(parentCallOf({ _meta: { toolName: "read_file", parentToolCallId: "A" } }), "A");
  assert.equal(parentCallOf({ _meta: { toolName: "agent" } }), null);
});

test("childMarkOf names the subagent an update is from", () => {
  assert.deepEqual(childMarkOf(copilot("1ef0")), { key: "copilot:1ef0", title: "" });
  assert.deepEqual(childMarkOf(opencode("ses_c", "Write rain haiku")), {
    key: "opencode:ses_c",
    title: "Write rain haiku",
  });
  assert.equal(childMarkOf({ _meta: { "github.com/copilot": { readOnly: true } } }), null);
  assert.equal(childMarkOf({ _meta: { "opencode/child-session": null } }), null);
  assert.equal(childMarkOf({}), null);
});

test("subagentLaunch reads Copilot's and OpenCode's launches", () => {
  assert.deepEqual(
    subagentLaunch({
      description: "Write a rain haiku",
      prompt: "Write one haiku.",
      agent_type: "general-purpose",
      name: "rain-haiku",
    }),
    {
      agent: "general-purpose",
      description: "Write a rain haiku",
      task: "Write one haiku.",
      background: false,
    },
  );
  assert.deepEqual(
    subagentLaunch({ agent: "general", description: "Haiku", prompt: "Write.", background: true }),
    { agent: "general", description: "Haiku", task: "Write.", background: true },
  );
  // A field named `agent` on a step with no task is something else.
  assert.equal(subagentLaunch({ agent: "build" }), null);
});

test("ChildLinks pairs a subagent with the step that launched it", () => {
  const links = new ChildLinks();
  const launch = (description: string, background = false) => ({
    agent: "general",
    description,
    task: "do it",
    background,
  });
  // Nothing launched: a marked update is the agent's own, as before.
  assert.equal(links.parentOf(copilot("x")), null);
  links.step("call_1", launch("First"), false);
  links.step("call_2", launch("Second"), false);
  links.step("call_other", null, false);
  // The oldest launch without a subagent, and the same one from then on.
  assert.equal(links.parentOf(copilot("a")), "call_1");
  assert.equal(links.parentOf(copilot("a")), "call_1");
  assert.equal(links.parentOf(copilot("b")), "call_2");
  assert.equal(links.parentOf(copilot("c")), null);
  // An update with no mark is never a subagent's; one that names its step needs no pairing.
  assert.equal(links.parentOf({ _meta: {} }), null);
  assert.equal(links.parentOf({ _meta: { parentToolCallId: "A" } }), "A");
});

test("ChildLinks pairs by title, and keeps a launch that runs on", () => {
  const links = new ChildLinks();
  const launch = (description: string, background = false) => ({
    agent: "general",
    description,
    task: "do it",
    background,
  });
  links.step("call_1", launch("Check syllables"), false);
  links.step("call_2", launch("Write rain haiku"), false);
  assert.equal(links.parentOf(opencode("ses_c", "Write rain haiku")), "call_2");
  assert.equal(links.parentOf(opencode("ses_d", "Something else")), "call_1");
  // A step over before its subagent was heard of: gone, unless it was started to run on.
  links.step("call_3", launch("Quick"), false);
  links.step("call_3", launch("Quick"), true);
  assert.equal(links.parentOf(copilot("late")), null);
  links.step("call_4", launch("Runs on", true), false);
  links.step("call_4", launch("Runs on", true), true);
  assert.equal(links.parentOf(copilot("later")), "call_4");
  // A step heard of again after it was paired isn't offered a second time.
  links.step("call_4", launch("Runs on", true), true);
  assert.equal(links.parentOf(copilot("again")), null);
});

test("ChildLinks drops a launch its turn left running, so a later subagent doesn't take it", () => {
  const launch = (description: string, background = false) => ({
    agent: "general",
    description,
    task: "do it",
    background,
  });
  const links = new ChildLinks();
  // A stopped turn: the launching step never said it ended.
  links.step("call_old", launch("Old"), false);
  links.step("call_on", launch("Runs on", true), true);
  links.settle(false);
  // The next turn's subagent takes the one still running on, not the stale one.
  assert.equal(links.parentOf(copilot("next")), "call_on");
  assert.equal(links.parentOf(copilot("other")), null);
  // The agent itself stopped: nothing is left to pair with.
  links.step("call_bg", launch("Runs on too", true), true);
  links.settle(true);
  assert.equal(links.parentOf(copilot("late")), null);
});

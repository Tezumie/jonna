import assert from "node:assert/strict";
import { test } from "node:test";
import { backgroundCommand, backgroundId, backgroundReference } from "./backgroundCommands";
import { dialectUpdate, dialectUpdates } from "./dialects";
import { ChildLinks, childMarkOf } from "./subagents";

const child = (rest: Record<string, unknown>) =>
  dialectUpdates("opencode/session/child_update", {
    rootSessionId: "ses_root",
    childSessionId: "ses_c",
    parentSessionId: "ses_root",
    depth: 1,
    title: "Write rain haiku",
    ...rest,
  });
const event = (type: string, data: unknown, agentId?: string) =>
  dialectUpdates("github.com/copilot/sessionEvent", { sessionId: "s1", type, data, agentId });

test("a child session's update is the root chat's, marked as the child's", () => {
  const told = child({
    type: "update",
    update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hi" } },
  });
  assert.equal(told?.sessionId, "ses_root");
  assert.equal(told?.updates.length, 1);
  assert.deepEqual(childMarkOf(told?.updates[0]), {
    key: "opencode:ses_c",
    title: "Write rain haiku",
  });
  // A mark the update brought is kept.
  const own = child({
    type: "update",
    update: { sessionUpdate: "plan", _meta: { "opencode/child-session": { id: "x", title: "T" } } },
  });
  assert.deepEqual(childMarkOf(own?.updates[0]), { key: "opencode:x", title: "T" });
});

test("a child session's state: only its end is told", () => {
  assert.deepEqual(child({ type: "status", status: "created" })?.updates, []);
  assert.deepEqual(child({ type: "status", status: "running" })?.updates, []);
  assert.deepEqual(child({ type: "status", status: "completed" })?.updates, [
    { sessionUpdate: "child_ended", child: "opencode:ses_c", status: "done" },
  ]);
  assert.deepEqual(dialectUpdate(child({ type: "status", status: "interrupted" })?.updates[0]), {
    sessionUpdate: "child_ended",
    child: "opencode:ses_c",
    status: "stopped",
  });
  assert.equal(dialectUpdates("opencode/session/child_update", { type: "status" }), null);
});

test("the agent's events: a subagent's step, its end, a command's end, a summary", () => {
  assert.deepEqual(event("subagent.started", { toolCallId: "call_2" }, "b")?.updates, [
    { sessionUpdate: "child_link", child: "copilot:b", toolCallId: "call_2" },
  ]);
  assert.deepEqual(event("subagent.completed", { toolCallId: "call_2" }, "b")?.updates, [
    { sessionUpdate: "child_ended", child: "copilot:b", status: "done" },
  ]);
  assert.deepEqual(event("subagent.failed", {}, "b")?.updates, [
    { sessionUpdate: "child_ended", child: "copilot:b", status: "failed" },
  ]);
  assert.deepEqual(
    event("system.notification", { kind: { type: "shell_detached_completed", shellId: "0" } })
      ?.updates,
    [{ sessionUpdate: "background_ended", id: "0", status: "done" }],
  );
  assert.deepEqual(event("system.notification", { kind: { type: "other" } })?.updates, []);
  assert.deepEqual(event("session.compaction_start", { compactionAttemptId: "c1" })?.updates, [
    { sessionUpdate: "compaction_update", compactionId: "c1", status: "in_progress" },
  ]);
  assert.deepEqual(
    event("session.compaction_complete", {
      compactionAttemptId: "c1",
      success: true,
      summaryContent: "What happened.",
    })?.updates,
    [
      {
        sessionUpdate: "compaction_update",
        compactionId: "c1",
        status: "completed",
        summary: "What happened.",
      },
    ],
  );
  assert.deepEqual(event("assistant.idle", {})?.updates, []);
  assert.equal(dialectUpdates("something/else", { sessionId: "s1" }), null);
  assert.equal(dialectUpdate({ sessionUpdate: "plan" }), null);
  assert.equal(dialectUpdate({ sessionUpdate: "child_ended", child: "x", status: "odd" }), null);
});

test("a named launch beats the order the subagents spoke in", () => {
  const links = new ChildLinks();
  const launch = { agent: "general-purpose", description: "", task: "do it", background: false };
  links.step("call_1", launch, false);
  links.step("call_2", launch, false);
  links.link("copilot:b", "call_2");
  const mark = (agentId: string) => ({ _meta: { "github.com/copilot": { agentId } } });
  assert.equal(links.parentOf(mark("b")), "call_2");
  assert.equal(links.callOf("copilot:b"), "call_2");
  assert.equal(links.parentOf(mark("a")), "call_1");
  assert.equal(links.callOf("copilot:none"), null);
});

test("a detached command of Copilot's is a background command", () => {
  assert.deepEqual(
    backgroundCommand({ command: "npm run dev", description: "Dev", mode: "async", detach: true }),
    { command: "npm run dev", description: "Dev" },
  );
  assert.equal(backgroundCommand({ command: "npm test", mode: "sync" }), null);
  assert.equal(backgroundId("<command started in detached background with shellId: 0>"), "0");
  assert.equal(backgroundReference({ shellId: "0", delay: 10 }), "0");
});

test("a shell's id sent as a number names the same command", () => {
  const told = dialectUpdates("github.com/copilot/sessionEvent", {
    sessionId: "s1",
    type: "system.notification",
    data: { kind: { type: "shell_detached_completed", shellId: 0 } },
  });
  assert.deepEqual(told?.updates, [{ sessionUpdate: "background_ended", id: "0", status: "done" }]);
  assert.equal(backgroundReference({ shellId: 0 }), "0");
  assert.equal(backgroundReference({ shellId: Number.NaN }), null);
});

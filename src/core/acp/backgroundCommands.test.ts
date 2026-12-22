import assert from "node:assert/strict";
import { test } from "node:test";
import {
  asyncTaskUpdate,
  backgroundCommand,
  backgroundEnd,
  backgroundId,
  backgroundOutput,
  backgroundReference,
} from "./backgroundCommands";

test("a step that starts a command in the background", () => {
  assert.deepEqual(
    backgroundCommand({
      command: " npm run dev ",
      description: "Dev server",
      run_in_background: true,
    }),
    { command: "npm run dev", description: "Dev server" },
  );
  assert.equal(backgroundCommand({ command: "ls" }), null);
  assert.equal(backgroundCommand({ command: "ls", run_in_background: false }), null);
  // A subagent in the background is not a command.
  assert.equal(backgroundCommand({ prompt: "look", run_in_background: true }), null);
  assert.equal(backgroundCommand("npm run dev"), null);
  assert.equal(backgroundCommand(null), null);
});

test("the id the agent gave it, and steps that name it", () => {
  assert.equal(
    backgroundId("Command running in background with ID: b8c6nx646. Output is being written"),
    "b8c6nx646",
  );
  assert.equal(backgroundId("bash_1 started"), null);
  assert.equal(backgroundReference({ bash_id: "bash_1" }), "bash_1");
  assert.equal(backgroundReference({ shell_id: "b8c6" }), "b8c6");
  assert.equal(backgroundReference({ task_id: "b8c6", block: true }), "b8c6");
  assert.equal(backgroundReference({ command: "ls" }), null);
});

test("how a read or a stop says the command stands", () => {
  assert.equal(backgroundEnd("<status>running</status>\n<stdout>tick</stdout>"), null);
  assert.equal(backgroundEnd("<status>completed</status>\n<exit_code>0</exit_code>"), "done");
  assert.equal(backgroundEnd("<status>completed</status>\n<exit_code>2</exit_code>"), "failed");
  assert.equal(backgroundEnd("<status>completed</status>"), "done");
  assert.equal(backgroundEnd("<status>failed</status>"), "failed");
  assert.equal(backgroundEnd("<status>killed</status>"), "stopped");
  assert.equal(backgroundEnd("Successfully killed shell: b8c6"), "stopped");
  assert.equal(backgroundEnd("tick 3 of 60"), null);
});

test("what it printed", () => {
  assert.equal(
    backgroundOutput(
      "<status>running</status>\n<stdout>\ntick 1\ntick 2\n</stdout>\n<stderr>\nwarn\n</stderr>",
    ),
    "tick 1\ntick 2\nwarn",
  );
  assert.equal(backgroundOutput("no tags here"), "");
});

test("a task the agent reports itself", () => {
  assert.deepEqual(
    asyncTaskUpdate({
      sessionUpdate: "async_task_spawned",
      asyncTaskId: "b7",
      taskType: "shell",
      description: "sleep 20",
      canStop: true,
      toolCallId: "t1",
    }),
    {
      kind: "spawned",
      id: "b7",
      toolCallId: "t1",
      taskType: "shell",
      description: "sleep 20",
      canStop: true,
    },
  );
  assert.deepEqual(
    asyncTaskUpdate({
      sessionUpdate: "async_task_state_update",
      asyncTaskId: "b7",
      state: "completed",
      summary: "ok",
    }),
    { kind: "state", id: "b7", end: "done", summary: "ok" },
  );
  assert.equal(
    asyncTaskUpdate({
      sessionUpdate: "async_task_state_update",
      asyncTaskId: "b7",
      state: "running",
    })?.end,
    null,
  );
  assert.equal(
    asyncTaskUpdate({
      sessionUpdate: "async_task_state_update",
      asyncTaskId: "b7",
      state: "stopped",
    })?.end,
    "stopped",
  );
  assert.equal(asyncTaskUpdate({ sessionUpdate: "async_task_progress" }), null);
  assert.equal(asyncTaskUpdate({ sessionUpdate: "plan", asyncTaskId: "b7" }), null);
});

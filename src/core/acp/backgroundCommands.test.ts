import assert from "node:assert/strict";
import { test } from "node:test";
import {
  asyncTaskUpdate,
  backgroundCommand,
  backgroundEnd,
  backgroundId,
  backgroundOutput,
  backgroundOutputPath,
  backgroundReference,
  newOutputTail,
  outputTailFrom,
  tailOutput,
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

test("the file a task's output goes to, from its reports", () => {
  const path = "C:\\Users\\someone\\AppData\\Local\\Temp\\agent\\5dc1\\s1\\tasks\\b2ti.output";
  assert.equal(
    asyncTaskUpdate({
      sessionUpdate: "async_task_progress",
      asyncTaskId: "b2ti",
      outputFilePath: path,
    })?.outputFilePath,
    path,
  );
  assert.equal(
    asyncTaskUpdate({
      sessionUpdate: "async_task_spawned",
      asyncTaskId: "b2ti",
      taskType: "shell",
      outputFilePath: "/tmp/agent/tasks/b2ti.output",
    })?.outputFilePath,
    "/tmp/agent/tasks/b2ti.output",
  );
  assert.equal(
    "outputFilePath" in
      (asyncTaskUpdate({ sessionUpdate: "async_task_progress", asyncTaskId: "b2ti" }) ?? {}),
    false,
  );
});

test("the output file, out of the launch step's answer", () => {
  assert.equal(
    backgroundOutputPath(
      "Command running in background with ID: b2ti6dqgv. Output is being written to: C:\\Users\\someone\\AppData\\Local\\Temp\\agent\\5dc1\\s1\\tasks\\b2ti6dqgv.output. You will be notified.",
    ),
    "C:\\Users\\someone\\AppData\\Local\\Temp\\agent\\5dc1\\s1\\tasks\\b2ti6dqgv.output",
  );
  // A user folder with a space in its name.
  assert.equal(
    backgroundOutputPath(
      "Output is being written to: C:\\Users\\Some One\\AppData\\Local\\Temp\\a\\tasks\\b1.output\nMore.",
    ),
    "C:\\Users\\Some One\\AppData\\Local\\Temp\\a\\tasks\\b1.output",
  );
  assert.equal(
    backgroundOutputPath("output is being written to: /tmp/agent-501/s1/tasks/b1.output."),
    "/tmp/agent-501/s1/tasks/b1.output",
  );
  assert.equal(
    backgroundOutputPath("Output is being written to: /private/tmp/a/tasks/b1.output"),
    "/private/tmp/a/tasks/b1.output",
  );
  // Forward slashes on Windows; a folder whose name holds ".output".
  assert.equal(
    backgroundOutputPath("Output is being written to: C:/Temp/my.outputs/tasks/b1.output. Then"),
    "C:/Temp/my.outputs/tasks/b1.output",
  );
  // Not absolute, another ending, or no such sentence.
  assert.equal(backgroundOutputPath("Output is being written to: tasks/b1.output."), null);
  assert.equal(backgroundOutputPath("Output is being written to: /tmp/tasks/b1.log."), null);
  assert.equal(backgroundOutputPath("Command running in background with ID: b1."), null);
});

test("an output file read bit by bit", () => {
  let step = tailOutput(newOutputTail(), { text: "tick 1\n", nextOffset: 7, size: 7 });
  assert.deepEqual(step, {
    tail: { offset: 7, held: "" },
    append: "tick 1\n",
    mark: null,
    settled: false,
  });
  // A line without its end yet is shown too (a prompt, a progress line).
  step = tailOutput(step.tail, { text: "tick 2\nhalf", nextOffset: 18, size: 18 });
  assert.equal(step.append, "tick 2\nhalf");
  assert.equal(step.tail.offset, 18);
  // Nothing new.
  step = tailOutput(step.tail, { text: "", nextOffset: 18, size: 18 });
  assert.equal(step.append, "");
  assert.equal(step.settled, false);
});

test("the end mark is kept out of the output and gives the exit code", () => {
  let step = tailOutput(newOutputTail(), {
    text: "tick 1\n[exited with code 0]\n",
    nextOffset: 28,
    size: 28,
  });
  assert.equal(step.append, "tick 1\n");
  assert.deepEqual(step.mark, { how: "done", exitCode: 0 });
  // Over only once it stood through a read that brought nothing.
  assert.equal(step.settled, false);
  step = tailOutput(step.tail, { text: "", nextOffset: 28, size: 28 });
  assert.equal(step.append, "");
  assert.equal(step.settled, true);
  assert.deepEqual(step.mark, { how: "done", exitCode: 0 });

  assert.deepEqual(
    tailOutput(newOutputTail(), { text: "[exited with code 3]", nextOffset: 20, size: 20 }).mark,
    { how: "failed", exitCode: 3 },
  );
  assert.deepEqual(
    tailOutput(newOutputTail(), { text: "x\r\n[killed]\r\n", nextOffset: 13, size: 13 }).mark,
    { how: "stopped", exitCode: null },
  );
});

test("an end mark split across reads, and a line that only looks like one", () => {
  // Split: its start waits for the rest.
  let step = tailOutput(newOutputTail(), { text: "done\n[exited wi", nextOffset: 15, size: 15 });
  assert.equal(step.append, "done\n");
  assert.equal(step.mark, null);
  step = tailOutput(step.tail, { text: "th code 12]\n", nextOffset: 27, size: 27 });
  assert.equal(step.append, "");
  assert.deepEqual(step.mark, { how: "failed", exitCode: 12 });

  // The command printed such a line itself and went on: it is shown after all.
  step = tailOutput(newOutputTail(), { text: "[killed]\n", nextOffset: 9, size: 9 });
  assert.equal(step.append, "");
  step = tailOutput(step.tail, { text: "the worker, restarting\n", nextOffset: 32, size: 32 });
  assert.equal(step.append, "[killed]\nthe worker, restarting\n");
  assert.equal(step.mark, null);

  // A started line that is no mark: shown with the next read, or at the last one.
  step = tailOutput(newOutputTail(), { text: "[", nextOffset: 1, size: 1 });
  assert.equal(step.append, "");
  assert.equal(
    tailOutput(step.tail, { text: "1/3] build\n", nextOffset: 12, size: 12 }).append,
    "[1/3] build\n",
  );
  assert.equal(tailOutput(step.tail, { text: "", nextOffset: 1, size: 1 }, true).append, "[");
  // The mark itself stays out at the last read too.
  step = tailOutput(
    newOutputTail(),
    { text: "a\n[exited with code 0]\n", nextOffset: 23, size: 23 },
    true,
  );
  assert.equal(step.append, "a\n");
  assert.deepEqual(step.mark, { how: "done", exitCode: 0 });
});

test("a file far ahead of what was read is read from its end", () => {
  assert.equal(outputTailFrom(0, 500, 1000), 0);
  assert.equal(outputTailFrom(200, 1200, 1000), 200);
  assert.equal(outputTailFrom(0, 5000, 1000), 4000);
  // The file got shorter (written anew): from its end.
  assert.equal(outputTailFrom(900, 100, 1000), 100);
});

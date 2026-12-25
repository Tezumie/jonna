import assert from "node:assert/strict";
import { test } from "node:test";
import type { OutputFileRead } from "../../core/acp/backgroundCommands";
import { AgentBackgroundCommands } from "./acpBackground";
import { backgroundProcesses } from "./backgroundProcesses";

/** A file that grows, read as the native side reads it (offsets in characters here). */
function fakeFile() {
  const file = { text: "", reads: 0, fail: false };
  const read = async (_path: string, offset: number): Promise<OutputFileRead> => {
    file.reads++;
    if (file.fail) throw new Error("refused");
    const from = Math.min(offset, file.text.length);
    return { text: file.text.slice(from), nextOffset: file.text.length, size: file.text.length };
  };
  return { file, read };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const PATH = "/tmp/agent/s1/tasks/t1.output";
const launch = (toolCallId: string, detail: string) =>
  [
    {
      toolCallId,
      status: "completed" as const,
      rawInput: { command: "node ticks.js", run_in_background: true },
    },
    detail,
  ] as const;

test("a reported task's output file is its row's output, live and at its end", async () => {
  const { file, read } = fakeFile();
  const bg = new AgentBackgroundCommands("live-a", "Agent", async () => true, read);
  bg.step(...launch("c1", "Command running in background with ID: t1."));
  const p = backgroundProcesses.list("live-a")[0];
  assert.ok(p);
  // No file known yet: the note says where its output comes from.
  assert.match(p.emptyNote ?? "", /when the agent reads it/);
  bg.reported({ kind: "spawned", id: "t1", taskType: "shell", toolCallId: "c1", canStop: true });
  file.text = "tick 1\n";
  bg.reported({ kind: "progress", id: "t1", outputFilePath: PATH });
  await settle();
  assert.equal(p.emptyNote, undefined);
  assert.equal(p.output.tail(1000), "tick 1\n");
  assert.equal(p.status, "running");
  // What the agent reads of it later isn't added again.
  bg.step(
    { toolCallId: "r1", status: "completed", rawInput: { task_id: "t1" } },
    "<status>running</status>\n<stdout>\ntick 1\n</stdout>",
  );
  assert.equal(p.output.tail(1000), "tick 1\n");
  // It ends: one last read, the end mark and the summary left out.
  file.text += "tick 2\n[exited with code 0]\n";
  bg.reported({ kind: "state", id: "t1", end: "done", summary: "It completed." });
  await settle();
  assert.equal(p.status, "exited");
  assert.equal(p.exitCode, 0);
  assert.equal(p.output.tail(1000), "tick 1\ntick 2\n");
  // Nothing is read once it ended.
  const reads = file.reads;
  await new Promise((resolve) => setTimeout(resolve, 1200));
  assert.equal(file.reads, reads);
  bg.stopAll();
  backgroundProcesses.killSession("live-a");
});

test("the launch's answer names the file, and its last line ends the row", async () => {
  const { file, read } = fakeFile();
  const bg = new AgentBackgroundCommands("live-b", "Agent", async () => true, read);
  file.text = "tick 1\n[exited with code 3]\n";
  bg.step(
    ...launch(
      "c1",
      `Command running in background with ID: t1. Output is being written to: ${PATH}. More.`,
    ),
  );
  const p = backgroundProcesses.list("live-b")[0];
  assert.ok(p);
  await settle();
  assert.equal(p.output.tail(1000), "tick 1\n");
  // The mark has to stand through one more read.
  assert.equal(p.status, "running");
  await new Promise((resolve) => setTimeout(resolve, 1200));
  assert.equal(p.status, "exited");
  assert.equal(p.exitCode, 3);
  bg.stopAll();
  backgroundProcesses.killSession("live-b");
});

test("a file that can't be read, and a task that is no command", async () => {
  const { file, read } = fakeFile();
  const bg = new AgentBackgroundCommands("live-c", "Agent", async () => true, read);
  file.fail = true;
  bg.step(...launch("c1", "Command running in background with ID: t1."));
  bg.reported({ kind: "progress", id: "t1", outputFilePath: PATH });
  await settle();
  const p = backgroundProcesses.list("live-c")[0];
  assert.ok(p);
  // As before: the note is back, what the agent reads shows, the summary too.
  assert.match(p.emptyNote ?? "", /when the agent reads it/);
  bg.step(
    { toolCallId: "r1", status: "completed", rawInput: { task_id: "t1" } },
    "<status>running</status>\n<stdout>\ntick 1\n</stdout>",
  );
  bg.reported({ kind: "state", id: "t1", end: "done", summary: "It completed." });
  await settle();
  assert.equal(p.output.tail(1000), "tick 1\nIt completed.\n");
  assert.equal(p.status, "exited");
  assert.equal(file.reads, 1);

  file.fail = false;
  // A monitor's or a workflow's file isn't read.
  bg.reported({ kind: "spawned", id: "t3", taskType: "workflow", outputFilePath: PATH });
  await settle();
  assert.equal(file.reads, 1);
  bg.stopAll();
  backgroundProcesses.killSession("live-c");
});

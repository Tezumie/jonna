import assert from "node:assert/strict";
import { test } from "node:test";
import { effect } from "../reactive/index";
import { AgentTerminals, commandTitle, type TerminalFacts, terminalTaskId } from "./terminalTasks";

/** A shell with integration, idle at its prompt. */
const idle: TerminalFacts = { title: "pwsh · app", cwd: "C:\\app", integration: true, busy: false };
/** A shell that doesn't mark its commands (cmd.exe, WSL): always "busy". */
const plain: TerminalFacts = { title: "cmd · app", cwd: "C:\\app", integration: false, busy: true };

test("a command line as a title: first line, spaces collapsed, cut", () => {
  assert.equal(commandTitle("  npm   run dev \r\n second"), "npm run dev");
  assert.equal(commandTitle(""), null);
  assert.equal(commandTitle(" \n"), null);
  assert.equal(commandTitle(undefined), null);
  assert.equal(commandTitle("x".repeat(300))?.length, 200);
  assert.equal(terminalTaskId(7), "term7");
});

test("an agent's command in a terminal: listed once it starts, ended when the shell says so", () => {
  const a = new AgentTerminals();
  a.touch("chat1", 4, idle, 100, "npm run dev");
  // Typed, not started yet: nothing runs, nothing to list.
  assert.deepEqual(a.tasks("chat1"), []);
  a.commandStarted(4, 110);
  assert.deepEqual(a.tasks("chat1"), [
    {
      kind: "terminal",
      id: "term4",
      title: "npm run dev",
      detail: "Terminal: pwsh · app",
      status: "running",
      startedAt: 110,
      endedAt: null,
      canStop: true,
      transcript: false,
      terminal: 4,
    },
  ]);
  // Another chat never sees it.
  assert.deepEqual(a.tasks("chat2"), []);
  a.commandFinished(4, 0, 200);
  const [done] = a.tasks("chat1");
  assert.equal(done?.status, "done");
  assert.equal(done?.endedAt, 200);
  assert.equal(done?.canStop, false);
  assert.equal(done?.terminal, 4);
  // The next command there, a failing one.
  a.touch("chat1", 4, idle, 300, "npm test");
  a.commandStarted(4, 310);
  assert.equal(a.tasks("chat1")[0]?.title, "npm test");
  assert.equal(a.tasks("chat1")[0]?.status, "running");
  a.commandFinished(4, 1, 400);
  assert.equal(a.tasks("chat1")[0]?.status, "failed");
  assert.equal(a.tasks("chat1").length, 1);
});

test("a terminal nobody's agent touched is never listed, whatever runs there", () => {
  const a = new AgentTerminals();
  a.commandStarted(9, 10);
  a.commandLine(9, "npm run dev");
  a.commandFinished(9, 0, 20);
  a.describe(9, { title: "x" });
  a.closed(9, 30);
  assert.equal(a.tracked(9), false);
  assert.deepEqual(a.tasks("chat1"), []);
});

test("a tab an agent opened: listed when something runs in it, the user's commands too", () => {
  const a = new AgentTerminals();
  a.touch("chat1", 4, idle, 100);
  assert.deepEqual(a.tasks("chat1"), []);
  assert.equal(a.tracked(4), true);
  // The user types a command there: its line arrives after it started.
  a.commandStarted(4, 150);
  assert.equal(a.tasks("chat1")[0]?.title, "pwsh · app");
  assert.equal(a.tasks("chat1")[0]?.detail, "Terminal in C:\\app");
  a.commandLine(4, "git status");
  assert.equal(a.tasks("chat1")[0]?.title, "git status");
  // A line known already isn't replaced by a later report.
  a.commandLine(4, "other");
  assert.equal(a.tasks("chat1")[0]?.title, "git status");
  a.commandFinished(4, 0, 160);
  assert.equal(a.tasks("chat1")[0]?.status, "done");
  // A line only known at the end (bash says it then).
  a.commandStarted(4, 170);
  a.commandFinished(4, 0, 180, "ls -la");
  assert.equal(a.tasks("chat1")[0]?.title, "ls -la");
});

test("the first prompt's end mark, and ends with nothing running, change nothing", () => {
  const a = new AgentTerminals();
  a.touch("chat1", 4, idle, 100, "npm run dev");
  a.commandFinished(4, 0, 105);
  assert.deepEqual(a.tasks("chat1"), []);
  a.commandStarted(4, 110);
  assert.equal(a.tasks("chat1")[0]?.title, "npm run dev");
  assert.equal(a.tasks("chat1")[0]?.status, "running");
});

test("text typed into a running program is input, not a new command", () => {
  const a = new AgentTerminals();
  // The user's server runs there; the agent answers its prompt.
  a.touch("chat1", 4, { ...idle, busy: true }, 100, "y");
  const [t] = a.tasks("chat1");
  assert.equal(t?.status, "running");
  assert.equal(t?.title, "pwsh · app");
  a.commandFinished(4, 0, 120);
  assert.equal(a.tasks("chat1")[0]?.status, "done");
});

test("without shell integration: running while the tab exists, no Stop", () => {
  const a = new AgentTerminals();
  a.touch("chat1", 4, plain, 100, "npm run dev");
  const [t] = a.tasks("chat1");
  assert.equal(t?.status, "running");
  assert.equal(t?.title, "npm run dev");
  assert.equal(t?.detail, "Terminal: cmd · app");
  assert.equal(t?.canStop, false);
  // No mark ever ends it.
  a.commandFinished(4, 0, 150);
  assert.equal(a.tasks("chat1")[0]?.status, "running");
  a.closed(4, 200);
  const [closed] = a.tasks("chat1");
  assert.equal(closed?.status, "stopped");
  assert.equal(closed?.endedAt, 200);
  assert.equal(closed?.terminal, undefined);
  assert.equal(closed?.canStop, false);
});

test("a line typed before the first prompt is carried into the command the shell then marks", () => {
  const a = new AgentTerminals();
  a.touch("chat1", 4, idle, 90);
  // The prompt isn't up yet: integration can't be relied on for this line.
  a.touch("chat1", 4, { ...idle, integration: false, busy: true }, 100, "npm run dev");
  assert.equal(a.tasks("chat1")[0]?.status, "running");
  a.commandFinished(4, undefined, 101); // the first prompt
  assert.equal(a.tasks("chat1")[0]?.status, "running");
  a.commandStarted(4, 110);
  const [t] = a.tasks("chat1");
  assert.equal(t?.title, "npm run dev");
  assert.equal(t?.canStop, true);
  a.commandFinished(4, 0, 120);
  assert.equal(a.tasks("chat1")[0]?.status, "done");
});

test("Stop reads as stopped; a tab closed while running too; a closed idle tab keeps its end", () => {
  const a = new AgentTerminals();
  a.touch("chat1", 4, idle, 100, "npm run dev");
  a.commandStarted(4, 110);
  a.interrupted(4);
  a.commandFinished(4, 130, 120);
  assert.equal(a.tasks("chat1")[0]?.status, "stopped");
  // The next command starts clean.
  a.commandStarted(4, 130);
  a.commandFinished(4, 1, 140);
  assert.equal(a.tasks("chat1")[0]?.status, "failed");
  a.closed(4, 150);
  assert.equal(a.tasks("chat1")[0]?.status, "failed");
  assert.equal(a.tasks("chat1")[0]?.endedAt, 140);
  assert.equal(a.tasks("chat1")[0]?.terminal, undefined);
  // Closed while running.
  a.touch("chat1", 5, idle, 200, "node watch.js");
  a.commandStarted(5, 210);
  a.closed(5, 220);
  const t = a.tasks("chat1").find((x) => x.id === "term5");
  assert.equal(t?.status, "stopped");
  assert.equal(t?.endedAt, 220);
  // Closed is final.
  a.commandStarted(5, 230);
  a.touch("chat1", 5, idle, 240, "x");
  assert.equal(a.tasks("chat1").find((x) => x.id === "term5")?.status, "stopped");
});

test("a tab opened and closed with nothing run leaves nothing behind", () => {
  const a = new AgentTerminals();
  a.touch("chat1", 4, idle, 100);
  a.closed(4, 110);
  assert.equal(a.tracked(4), false);
  assert.deepEqual(a.tasks("chat1"), []);
});

test("title, folder and server follow the tab", () => {
  const a = new AgentTerminals();
  a.touch("chat1", 4, idle, 100, "npm run dev");
  a.commandStarted(4, 110);
  a.describe(4, { title: "npm run dev", cwd: "C:\\app\\web", serving: true });
  const [t] = a.tasks("chat1");
  // The tab is named after the command: the folder says where.
  assert.equal(t?.detail, "Terminal in C:\\app\\web");
  assert.equal(t?.serving, true);
  a.commandFinished(4, 0, 120);
  assert.equal(a.tasks("chat1")[0]?.serving, undefined);
});

test("two chats on one terminal; Dismiss forgets it for one chat only", () => {
  const a = new AgentTerminals();
  a.touch("chat1", 4, idle, 100, "npm run dev");
  a.commandStarted(4, 110);
  a.touch("chat2", 4, { ...idle, busy: true }, 120);
  assert.equal(a.tasks("chat1").length, 1);
  assert.equal(a.tasks("chat2").length, 1);
  assert.equal(a.terminalOf("chat1", "term4"), 4);
  assert.equal(a.terminalOf("chat3", "term4"), null);
  assert.equal(a.forget("chat1", 4), true);
  assert.equal(a.forget("chat1", 4), false);
  assert.deepEqual(a.tasks("chat1"), []);
  assert.equal(a.tasks("chat2")[0]?.status, "running");
  // Forgotten by its last chat: gone, until an agent uses the tab again.
  a.forget("chat2", 4);
  assert.equal(a.tracked(4), false);
  a.commandFinished(4, 0, 130);
  a.touch("chat1", 4, { ...idle, busy: true }, 140);
  assert.equal(a.tasks("chat1")[0]?.status, "running");
});

test("Clear finished drops closed terminals; an open one stays followed", () => {
  const a = new AgentTerminals();
  a.touch("chat1", 4, idle, 100, "a");
  a.commandStarted(4, 110);
  a.commandFinished(4, 0, 120);
  a.touch("chat1", 5, idle, 100, "b");
  a.commandStarted(5, 110);
  a.closed(5, 130);
  a.touch("chat1", 6, idle, 100, "c");
  a.commandStarted(6, 110);
  a.clearFinished("chat1");
  assert.deepEqual(
    a.tasks("chat1").map((t) => t.id),
    ["term4", "term6"],
  );
  assert.equal(a.tracked(5), false);
  // The open one's next command is listed as running again.
  a.commandStarted(4, 200);
  assert.equal(a.tasks("chat1").find((t) => t.id === "term4")?.status, "running");
});

test("closed terminals are capped; the list is reactive", () => {
  const a = new AgentTerminals();
  for (let i = 1; i <= 130; i++) {
    a.touch("chat1", i, idle, i, "x");
    a.commandStarted(i, i);
    a.closed(i, 1000 + i);
  }
  const ids = a.tasks("chat1").map((t) => t.id);
  assert.equal(ids.length, 100);
  assert.equal(ids[0], "term31");
  let seen = 0;
  const stop = effect(() => {
    seen = a.tasks("chat1").length;
    return undefined;
  });
  a.touch("chat1", 500, plain, 5000, "y");
  assert.equal(seen, 101);
  a.reset();
  assert.equal(seen, 0);
  stop.dispose();
});

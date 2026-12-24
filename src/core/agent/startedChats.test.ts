import assert from "node:assert/strict";
import { test } from "node:test";
import { readChatMessage } from "./chatMessages";
import type { Item } from "./conversation";
import {
  chatTail,
  parseStartChat,
  readCount,
  readReport,
  reportText,
  startedChatMessage,
  startedChatOf,
  startedChats,
  starterOf,
  taskHandover,
} from "./startedChats";

const tool = (name: string, detail?: string, status: "done" | "error" = "done"): Item =>
  ({
    type: "tool",
    id: `i-${name}-${detail}`,
    callId: "c",
    name,
    args: {},
    status,
    ...(detail && { detail }),
  }) as Item;

test("start_chat: the call's arguments are checked", () => {
  assert.deepEqual(parseStartChat({ title: " Fix the tests ", brief: "Do it" }), {
    start: { title: "Fix the tests", brief: "Do it", context: "fresh", worktree: false },
  });
  assert.deepEqual(
    parseStartChat({ title: "T", brief: "B", context: "fork", agent: " Codex ", worktree: true }),
    { start: { title: "T", brief: "B", context: "fork", agent: "Codex", worktree: true } },
  );
  assert.match(JSON.stringify(parseStartChat({ brief: "B" })), /title/);
  assert.match(JSON.stringify(parseStartChat({ title: "T" })), /brief/);
  assert.match(JSON.stringify(parseStartChat({ title: "x".repeat(61), brief: "B" })), /under 60/);
  assert.match(JSON.stringify(parseStartChat({ title: "T", brief: "B", context: "all" })), /fork/);
});

test("start_chat: the first message names its starter and shows as a message from that chat", () => {
  const text = startedChatMessage({ id: "s-1", title: 'The "main" chat' }, "Fix the tests\nin src");
  const items: Item[] = [{ type: "user", id: "u1", text, auto: "chat" }];
  assert.deepEqual(starterOf(items), { id: "s-1", title: 'The "main" chat' });
  // The chat's view reads it as any message between chats: the sender and the brief alone.
  assert.deepEqual(readChatMessage(text), {
    title: 'The "main" chat',
    id: "s-1",
    body: "Fix the tests\nin src",
  });
  const inTree = startedChatMessage({ id: "s-1", title: "T" }, "B", {
    branch: "agent/fix",
    folder: "/w/fix",
  });
  assert.match(inTree, /branch agent\/fix, folder \/w\/fix/);
  // A plain message between chats, or a chat the user started, has no starter.
  assert.equal(
    starterOf([{ type: "user", id: "u", text: 'Message from chat "A" (s-2)\n\nhi' }]),
    null,
  );
  assert.equal(starterOf([{ type: "user", id: "u", text: "hello" }]), null);
  assert.equal(starterOf([]), null);
});

test("start_chat: the chats a conversation started are read from its calls", () => {
  const items: Item[] = [
    tool("start_chat", "s-a"),
    tool("read_file", "s-x"),
    tool("hand_off_task", "s-b"),
    tool("propose_task", "s-c"),
    tool("propose_task"),
    tool("start_chat", "s-d", "error"),
    tool("start_chat", "not an id"),
    tool("start_chat", "s-a"),
  ];
  assert.deepEqual(startedChats(items), ["s-a", "s-b", "s-c"]);
  assert.equal(startedChatOf(tool("start_chat", "s-a")), "s-a");
  assert.equal(startedChatOf(tool("start_chat", "s-a", "error")), null);
  assert.equal(startedChatOf(tool("hand_off_task", "s-a")), null);
});

test("start_chat: a report carries the answer and reads back for its card", () => {
  const report = reportText({ id: "s-9", title: "Fix (the) tests" }, "Done.\nAll 12 pass.");
  assert.deepEqual(readReport(report), {
    title: "Fix (the) tests",
    id: "s-9",
    body: "Done.\nAll 12 pass.",
  });
  assert.match(report, /not checked by anyone/);
  assert.doesNotMatch(report, /Cut short/);
  const long = reportText({ id: "s-9", title: "T" }, "x".repeat(9000), true);
  assert.match(long, /Cut short: read_chat has the rest/);
  assert.match(long, /waiting for the user/);
  assert.ok(long.length < 4600);
  assert.equal(
    readReport(reportText({ id: "s", title: "T" }, ""))?.body,
    "It ended its turn without an answer in words.",
  );
  assert.equal(readReport('Chat "T" (s) is idle now\n\nx'), null);
});

test("read_chat: the newest messages, without tool output", () => {
  const items: Item[] = [
    { type: "user", id: "u1", text: "first" },
    tool("read_file"),
    tool("edit_file"),
    { type: "assistant", id: "a1", text: "did it" } as Item,
    { type: "user", id: "u2", text: "a note", auto: "chat" },
    { type: "assistant", id: "a2", text: "y".repeat(4000) } as Item,
  ];
  const tail = chatTail(items, 3);
  assert.match(tail, /^\(1 earlier message not shown\)/);
  assert.match(tail, /Agent \(after 2 steps\):\ndid it/);
  assert.match(tail, /Message \(automatic\):\na note/);
  assert.doesNotMatch(tail, /first/);
  assert.ok(tail.length < 3400);
  assert.match(chatTail(items, 10), /^User:\nfirst/);
  assert.equal(readCount(undefined), 6);
  assert.equal(readCount(100), 30);
  assert.equal(readCount(2.7), 2);
  assert.equal(readCount(-1), 6);
});

test("a subagent's task taken over by a chat keeps its brief and the end of its work", () => {
  const long = `${"a".repeat(7000)}THE END`;
  const running = taskHandover({ title: "T", brief: "Find the bug", agent: "explore" }, long, true);
  assert.match(running, /was stopped so that it goes on here/);
  assert.match(running, /Find the bug/);
  assert.match(running, /THE END/);
  assert.ok(running.length < 7000);
  const finished = taskHandover({ title: "Only a title", brief: "", agent: "general" }, "", false);
  assert.match(finished, /finished in the background/);
  assert.match(finished, /Only a title/);
  assert.match(finished, /had not done anything yet/);
});

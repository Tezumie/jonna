import assert from "node:assert/strict";
import { test } from "node:test";
import { idleWorktrees, isGettingFull, shares, sizeLabel, summarize, warnBytes } from "./report";

test("summarize groups the parts and leaves empty ones out of the details", () => {
  const s = summarize({
    parts: [
      { id: "chats.history", bytes: 100, files: 2 },
      { id: "chats.media", bytes: 300, files: 1 },
      { id: "chats.scratch", bytes: 0, files: 0 },
      { id: "extensions.installed", bytes: 1000, files: 9 },
      { id: "tools.agents", bytes: 50, files: 1 },
      { id: "files.trash", bytes: 5, files: 1 },
      { id: "app.webCache", bytes: 40, files: 4 },
      { id: "something.new", bytes: 7, files: 1 },
      { id: "app.logs", bytes: Number.NaN, files: 0 },
    ],
  });
  assert.equal(s.total, 1502);
  assert.deepEqual(
    s.groups.map((g) => [g.id, g.bytes]),
    [
      ["chats", 400],
      ["extensions", 1050],
      ["files", 5],
      ["app", 47],
    ],
  );
  assert.deepEqual(
    s.groups[0]?.details.map((d) => d.label),
    ["Attached files and media", "Conversation history"],
  );
  assert.deepEqual(
    s.groups[3]?.details.map((d) => d.label),
    ["Web cache", "something.new"],
  );
});

test("sizeLabel", () => {
  assert.equal(sizeLabel(2.2 * 1024 ** 3), "2.2 GB");
  assert.equal(sizeLabel(326.5 * 1024 ** 2), "326.5 MB");
  assert.equal(sizeLabel(29_400), "29 kB");
  assert.equal(sizeLabel(512), "512 B");
  assert.equal(sizeLabel(-1), "0 B");
  assert.equal(sizeLabel(Number.NaN), "0 B");
});

test("shares keep a sliver for a small part and nothing for an empty one", () => {
  assert.deepEqual(shares([0, 0]), [0, 0]);
  const [big, small, none] = shares([10_000, 1, 0]);
  assert.ok((big ?? 0) > 99);
  assert.equal(small, 0.5);
  assert.equal(none, 0);
});

test("idleWorktrees are the ones with packages that nothing touched for a week", () => {
  const day = 24 * 60 * 60 * 1000;
  const now = 100 * day;
  const tree = (folder: string, bytes: number, daysAgo: number, worktree = true) => ({
    folder,
    worktree,
    bytes,
    dirs: [],
    lastUsedMs: now - daysAgo * day,
  });
  const idle = idleWorktrees(
    [
      tree("old", 10, 8),
      tree("fresh", 10, 2),
      tree("empty", 0, 30),
      tree("gone", 10, 30, false),
      { ...tree("unknown", 10, 0), lastUsedMs: 0 },
    ],
    now,
  );
  assert.deepEqual(
    idle.map((w) => w.folder),
    ["old"],
  );
});

test("the warning starts at the setting's size and can be turned off", () => {
  assert.equal(warnBytes(undefined), 5 * 1024 ** 3);
  assert.equal(warnBytes(2.5), 2.5 * 1024 ** 3);
  assert.equal(warnBytes(0), 0);
  assert.equal(isGettingFull(6 * 1024 ** 3, 5), true);
  assert.equal(isGettingFull(4 * 1024 ** 3, 5), false);
  assert.equal(isGettingFull(900 * 1024 ** 3, 0), false);
});

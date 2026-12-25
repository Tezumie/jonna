import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MAX_SAVED_TEXT,
  MAX_SAVED_TOTAL,
  mergeUnsent,
  parseUnsent,
  UnsentText,
} from "./unsentText";

test("unsent text stays with its chat, and a left new chat's waits for the next one (D544)", () => {
  const u = new UnsentText();
  // A chat with messages: there when its box comes back, gone once sent.
  u.typed("a", "half a thought");
  u.left("a", "half a thought", true);
  assert.equal(u.restore("a", true), "half a thought");
  u.sent("a");
  assert.equal(u.restore("a", true), "");
  // Another chat with messages never takes a new chat's text.
  u.left("n1", "for a new chat", false);
  assert.equal(u.restore("b", true), "");
  // The next new chat does, once; it is that chat's from then on.
  assert.equal(u.restore("n2", false), "for a new chat");
  assert.equal(u.restore("n3", false), "");
  assert.equal(u.restore("n2", false), "for a new chat");
  // Two new chats left: the newest comes back first, then the other.
  u.left("n4", "first", false);
  u.left("n5", "second", false);
  assert.equal(u.restore("n6", false), "second");
  assert.equal(u.restore("n7", false), "first");
  // Blank text is nothing.
  u.left("n8", "   ", false);
  assert.equal(u.restore("n9", false), "");
});

test("unsent text is written for the next start and read back (D558)", () => {
  const u = new UnsentText();
  let changes = 0;
  u.onChange = () => changes++;
  u.typed("a", "for a");
  u.typed("n", "in a new chat", false);
  u.left("gone", "left behind", false);
  assert.equal(changes, 3);
  assert.equal(u.peek("a"), "for a");
  const saved = JSON.parse(JSON.stringify(u)) as unknown;
  assert.deepEqual(saved, {
    chats: [
      { id: "a", text: "for a" },
      { id: "n", text: "in a new chat", fresh: true },
    ],
    waiting: ["left behind"],
  });

  // The next start: each chat has its own again, a new chat under its old id too.
  const next = new UnsentText();
  next.load(parseUnsent(saved));
  assert.equal(next.restore("a", true), "for a");
  assert.equal(next.restore("other", true), "");
  assert.equal(next.restore("n", false), "in a new chat");
  // Another new chat takes the text that waited, and then nothing: "n" kept its own.
  assert.equal(next.restore("m", false), "left behind");
  assert.equal(next.restore("m2", false), "");
  assert.equal(next.peek("n"), "in a new chat");

  // A new chat that doesn't come back under its id: the next new chat has its text, once.
  const other = new UnsentText();
  other.load(parseUnsent(saved));
  assert.equal(other.restore("x", false), "left behind");
  assert.equal(other.restore("y", false), "in a new chat");
  assert.equal(other.restore("z", false), "");
  assert.deepEqual(
    other.toJSON().chats.map((c) => c.id),
    ["a", "x", "y"],
  );

  // Sent, emptied or deleted: gone from what is written.
  next.sent("a");
  next.typed("n", "  ", false);
  next.forget("m");
  assert.deepEqual(next.toJSON(), { chats: [], waiting: [] });
  // Nothing to forget is no change.
  changes = 0;
  u.forget("nobody");
  assert.equal(changes, 0);
});

test("a new chat open in this window keeps its text from other new chats (D558)", () => {
  const u = new UnsentText();
  u.typed("n1", "mine", false);
  assert.equal(u.restore("n2", false), "");
  assert.equal(u.restore("n1", false), "mine");
});

test("saved unsent texts are read whatever the file holds (D558)", () => {
  const empty = { chats: [], waiting: [] };
  for (const bad of [null, undefined, 3, "text", [], { chats: "x", waiting: 4 }, { chats: [null] }])
    assert.deepEqual(parseUnsent(bad), empty);
  assert.deepEqual(
    parseUnsent({
      chats: [
        { id: "a", text: "old" },
        { id: 4, text: "no id" },
        { id: "", text: "empty id" },
        { id: "x".repeat(300), text: "long id" },
        { id: "b", text: "   " },
        { id: "c", text: 7 },
        { id: "d", text: "kept", fresh: "yes" },
        { id: "a", text: "new", fresh: true },
      ],
      waiting: ["w", 5, "", null],
    }),
    {
      chats: [
        { id: "d", text: "kept" },
        { id: "a", text: "new", fresh: true },
      ],
      waiting: ["w"],
    },
  );
});

test("saved unsent texts stay within their limits, the oldest dropped (D558)", () => {
  const long = parseUnsent({ chats: [{ id: "a", text: "x".repeat(MAX_SAVED_TEXT + 500) }] });
  assert.equal(long.chats[0]?.text.length, MAX_SAVED_TEXT);
  // More than fits: the newest are kept.
  const many = Array.from({ length: 30 }, (_, i) => ({
    id: `c${i}`,
    text: "y".repeat(MAX_SAVED_TEXT),
  }));
  const kept = parseUnsent({ chats: many, waiting: ["z".repeat(MAX_SAVED_TEXT)] });
  assert.equal(kept.chats.length, MAX_SAVED_TOTAL / MAX_SAVED_TEXT - 1);
  assert.equal(kept.chats.at(-1)?.id, "c29");
  assert.equal(kept.waiting.length, 1);
  const count = Array.from({ length: 300 }, (_, i) => ({ id: `c${i}`, text: "t" }));
  assert.equal(parseUnsent({ chats: count }).chats.length, 200);
  assert.equal(parseUnsent({ waiting: Array(9).fill("w") }).waiting.length, 5);
  // In memory the text is whole; only what is written is cut.
  const u = new UnsentText();
  u.typed("a", "x".repeat(MAX_SAVED_TEXT + 1));
  assert.equal(u.peek("a").length, MAX_SAVED_TEXT + 1);
  assert.equal(u.toJSON().chats[0]?.text.length, MAX_SAVED_TEXT);
});

test("one window's unsent texts are written into what the others stored (D558)", () => {
  const before = {
    chats: [
      { id: "a", text: "one" },
      { id: "b", text: "two" },
    ],
    waiting: ["w"],
  };
  // The file meanwhile: another window changed "b" and added "c" and a waiting text.
  const stored = {
    chats: [
      { id: "a", text: "one" },
      { id: "b", text: "theirs" },
      { id: "c", text: "three" },
    ],
    waiting: ["w", "theirs"],
  };
  // Nothing changed here: the file stays as it is.
  assert.deepEqual(mergeUnsent(stored, before, before), stored);
  // Here "a" was sent and "d" typed: only that changes.
  const now = {
    chats: [
      { id: "b", text: "two" },
      { id: "d", text: "four" },
    ],
    waiting: ["w"],
  };
  assert.deepEqual(mergeUnsent(stored, before, now), {
    chats: [
      { id: "b", text: "theirs" },
      { id: "c", text: "three" },
      { id: "d", text: "four" },
    ],
    waiting: ["w", "theirs"],
  });
  // A text changed here goes to the newest place; this window's waiting texts when it changed them.
  const edited = {
    chats: [
      { id: "a", text: "one more" },
      { id: "b", text: "two" },
    ],
    waiting: [],
  };
  assert.deepEqual(mergeUnsent(stored, before, edited), {
    chats: [
      { id: "b", text: "theirs" },
      { id: "c", text: "three" },
      { id: "a", text: "one more" },
    ],
    waiting: [],
  });
  // A file that can't be read as texts: this window's are written.
  assert.deepEqual(mergeUnsent("garbage", { chats: [], waiting: [] }, now), now);
});

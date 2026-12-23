import assert from "node:assert/strict";
import { test } from "node:test";
import { UnsentText } from "./unsentText";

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

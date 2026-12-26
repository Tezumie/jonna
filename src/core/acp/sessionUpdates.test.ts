import assert from "node:assert/strict";
import { test } from "node:test";
import {
  blocksText,
  isTodoCall,
  MessageCursors,
  noticeLine,
  parseCompaction,
  parseCursor,
  parseNotice,
  parsePlanChange,
  parseSessionAbilities,
  parseSessionList,
  parseSuggestion,
  planEntries,
  planOwner,
  type SessionCursor,
  sessionCapabilities,
  todoCallEntries,
} from "./sessionUpdates";

/** What no parser may throw on: an agent's bug, or a draft that changed. */
const GARBAGE: unknown[] = [
  undefined,
  null,
  0,
  42,
  Number.NaN,
  "",
  "notice",
  true,
  [],
  [null, 1, "x"],
  {},
  { sessionUpdate: 5 },
  { sessionUpdate: null },
  { sessionUpdate: ["notice"] },
];

/** The same update with every field of the wrong type. */
function wrongTypes(sessionUpdate: string): unknown[] {
  const values: unknown[] = [null, 7, true, "x", [], [null], {}, { a: 1 }];
  const fields = [
    "severity",
    "title",
    "description",
    "compactionId",
    "status",
    "summary",
    "content",
    "error",
    "_meta",
    "plan",
    "planId",
    "suggestions",
    "cursorId",
    "capabilities",
    "anchor",
  ];
  const out: unknown[] = [];
  for (const v of values)
    out.push(Object.fromEntries([["sessionUpdate", sessionUpdate], ...fields.map((f) => [f, v])]));
  return out;
}

test("what the client declares for its session", () => {
  assert.deepEqual(sessionCapabilities({ suggestions: false }), {
    compaction: {},
    notices: {},
    cursors: {},
    rewind: {},
  });
  assert.deepEqual(sessionCapabilities({ suggestions: true }), {
    compaction: {},
    notices: {},
    cursors: {},
    rewind: {},
    promptSuggestions: {},
  });
  assert.equal("promptSuggestions" in sessionCapabilities({ suggestions: false }), false);
});

test("the text of content blocks", () => {
  assert.equal(blocksText("plain"), "plain");
  assert.equal(blocksText({ type: "text", text: "one" }), "one");
  assert.equal(
    blocksText([
      { type: "text", text: "a" },
      { type: "text", text: "b" },
    ]),
    "ab",
  );
  assert.equal(
    blocksText([
      { type: "image", data: "…" },
      { type: "text", text: "kept" },
      { type: "text", text: 5 },
      { type: "text" },
      null,
      7,
      "loose",
    ]),
    "kept",
  );
  assert.equal(blocksText({ type: "image", text: "no" }), "");
  assert.equal(blocksText({ type: "text", text: 5 }), "");
  assert.equal(blocksText({ type: "text" }), "");
  for (const v of [undefined, null, 0, 5, true, {}, []]) assert.equal(blocksText(v), "");
});

test("a notice", () => {
  assert.deepEqual(
    parseNotice({
      sessionUpdate: "notice",
      severity: "warning",
      title: "MCP server failed",
      description: "suno: connection closed",
    }),
    { severity: "warning", title: "MCP server failed", description: "suno: connection closed" },
  );
  assert.equal(
    parseNotice({ sessionUpdate: "notice", severity: "error", title: "x" })?.severity,
    "error",
  );
  // A severity it doesn't know, or none: info.
  for (const severity of [undefined, null, "fatal", 3, "WARNING"])
    assert.equal(parseNotice({ sessionUpdate: "notice", severity, title: "x" })?.severity, "info");
  // Only a description: it becomes the title, not said twice.
  assert.deepEqual(parseNotice({ sessionUpdate: "notice", description: "  only this  " }), {
    severity: "info",
    title: "only this",
    description: "",
  });
  assert.deepEqual(parseNotice({ sessionUpdate: "notice", title: " t ", description: 5 }), {
    severity: "info",
    title: "t",
    description: "",
  });
  assert.equal(parseNotice({ sessionUpdate: "notice" }), null);
  assert.equal(parseNotice({ sessionUpdate: "notice", title: "  ", description: "\n" }), null);
  assert.equal(parseNotice({ sessionUpdate: "notice", title: 5, description: {} }), null);
  assert.equal(parseNotice({ sessionUpdate: "other", title: "x" }), null);
  assert.equal(parseNotice({ title: "x" }), null);
  for (const g of GARBAGE) assert.equal(parseNotice(g), null);
  for (const g of wrongTypes("notice")) assert.doesNotThrow(() => parseNotice(g));
});

test("a notice's line: cut at 300, the whole text kept", () => {
  assert.deepEqual(noticeLine({ severity: "info", title: "T", description: "d" }), {
    text: "T: d",
  });
  assert.deepEqual(noticeLine({ severity: "info", title: "T", description: "" }), { text: "T" });
  assert.deepEqual(noticeLine({ severity: "error", title: "a\n b", description: "c\t\td\n" }), {
    text: "a b: c d",
  });
  // Exactly 300: not cut.
  const fits = noticeLine({ severity: "info", title: "x".repeat(300), description: "" });
  assert.equal(fits.text.length, 300);
  assert.equal(fits.detail, undefined);
  assert.equal("detail" in fits, false);
  // 301: cut to 299 and "…".
  const cut = noticeLine({ severity: "info", title: "x".repeat(301), description: "" });
  assert.equal(cut.text, `${"x".repeat(299)}…`);
  assert.equal(cut.text.length, 300);
  assert.equal(cut.detail, "x".repeat(301));
  // The detail is the text as it came (its lines kept), with the title.
  const long = noticeLine({
    severity: "warning",
    title: "Failed",
    description: `line\n${"y".repeat(400)}`,
  });
  assert.equal(long.text.length, 300);
  assert.ok(long.text.startsWith("Failed: line yyy"));
  assert.equal(long.detail, `Failed: line\n${"y".repeat(400)}`);
  // Long only through its white space: fits once flattened.
  assert.deepEqual(
    noticeLine({ severity: "info", title: "a", description: `b${" ".repeat(500)}c` }),
    {
      text: "a: b c",
    },
  );
});

test("compaction: its state, its summary, where it says what started it", () => {
  assert.deepEqual(
    parseCompaction({
      sessionUpdate: "compaction_update",
      compactionId: "fdbf",
      status: "in_progress",
      _meta: { jetbrains: { air: { version: 1, contextCompaction: { version: 1 } } } },
    }),
    { kind: "state", id: "fdbf", status: "in_progress", summary: null, error: "", trigger: null },
  );
  assert.deepEqual(
    parseCompaction({
      sessionUpdate: "compaction_update",
      compactionId: "fdbf",
      status: "completed",
      summary: [{ type: "text", text: "1. Primary Request and Intent: …" }],
    }),
    {
      kind: "state",
      id: "fdbf",
      status: "completed",
      summary: "1. Primary Request and Intent: …",
      error: "",
      trigger: null,
    },
  );
  assert.deepEqual(
    parseCompaction({
      sessionUpdate: "compaction_update",
      compactionId: "fdbf",
      status: "completed",
      _meta: {
        jetbrains: {
          air: {
            version: 1,
            contextCompaction: {
              version: 1,
              trigger: "manual",
              preTokens: 46467,
              postTokens: 10230,
              durationMs: 6288,
            },
          },
        },
      },
    }),
    { kind: "state", id: "fdbf", status: "completed", summary: null, error: "", trigger: "manual" },
  );
  assert.deepEqual(
    parseCompaction({
      sessionUpdate: "compaction_summary_chunk",
      compactionId: "fdbf",
      content: { type: "text", text: "part" },
    }),
    { kind: "chunk", id: "fdbf", text: "part" },
  );
});

test("compaction: the other states, errors, and what doesn't parse", () => {
  const state = (extra: Record<string, unknown>) =>
    parseCompaction({
      sessionUpdate: "compaction_update",
      compactionId: "c",
      status: "failed",
      ...extra,
    });
  const of = (extra: Record<string, unknown>) => {
    const s = state(extra);
    assert.equal(s?.kind, "state");
    return s?.kind === "state" ? s : assert.fail("not a state");
  };
  assert.equal(of({}).status, "failed");
  assert.equal(of({ status: "cancelled" }).status, "cancelled");
  assert.equal(of({ error: "too long" }).error, "too long");
  assert.equal(of({ error: { code: 1, message: "from an object" } }).error, "from an object");
  for (const error of [null, 5, {}, { message: 5 }, [], true])
    assert.equal(of({ error }).error, "");
  const auto = { jetbrains: { air: { contextCompaction: { trigger: "auto" } } } };
  assert.equal(of({ _meta: auto }).trigger, "auto");
  for (const _meta of [
    null,
    5,
    "x",
    [],
    {},
    { jetbrains: null },
    { jetbrains: "x" },
    { jetbrains: { air: null } },
    { jetbrains: { air: { contextCompaction: null } } },
    { jetbrains: { air: { contextCompaction: { trigger: "other" } } } },
    { jetbrains: { air: { contextCompaction: { trigger: 1 } } } },
  ])
    assert.equal(of({ _meta }).trigger, null);
  // A summary as plain text or one block; an empty one is none.
  assert.equal(of({ summary: "plain" }).summary, "plain");
  assert.equal(of({ summary: { type: "text", text: "one" } }).summary, "one");
  for (const summary of [null, undefined, "", "  \n", [], [{ type: "image" }], 5, {}])
    assert.equal(of({ summary }).summary, null);

  for (const status of [undefined, null, "done", "pending", 1, "", "COMPLETED"])
    assert.equal(state({ status }), null);
  for (const compactionId of [undefined, null, "", 5, {}])
    assert.equal(state({ compactionId }), null);

  const chunk = (extra: Record<string, unknown>) =>
    parseCompaction({ sessionUpdate: "compaction_summary_chunk", compactionId: "c", ...extra });
  assert.deepEqual(chunk({ content: "text" }), { kind: "chunk", id: "c", text: "text" });
  assert.deepEqual(
    chunk({
      content: [
        { type: "text", text: "a" },
        { type: "text", text: "b" },
      ],
    }),
    {
      kind: "chunk",
      id: "c",
      text: "ab",
    },
  );
  // White space is part of a streamed text.
  assert.deepEqual(chunk({ content: { type: "text", text: " " } }), {
    kind: "chunk",
    id: "c",
    text: " ",
  });
  for (const content of [
    undefined,
    null,
    "",
    5,
    {},
    [],
    { type: "image" },
    { type: "text", text: "" },
  ])
    assert.equal(chunk({ content }), null);
  assert.equal(chunk({ compactionId: "", content: "x" }), null);
  assert.equal(chunk({ compactionId: 5, content: "x" }), null);

  for (const g of GARBAGE) assert.equal(parseCompaction(g), null);
  for (const g of [...wrongTypes("compaction_update"), ...wrongTypes("compaction_summary_chunk")])
    assert.doesNotThrow(() => parseCompaction(g));
});

test("a plan's entries", () => {
  assert.deepEqual(
    planEntries([
      { content: "a", status: "completed", priority: "medium" },
      { content: " b ", status: "in_progress", priority: "medium" },
      { content: "c", status: "pending" },
      { content: "d" },
      { content: "e", status: "cancelled" },
      { content: "f", status: 5 },
    ]),
    [
      { text: "a", status: "done" },
      { text: "b", status: "in_progress" },
      { text: "c", status: "pending" },
      { text: "d", status: "pending" },
      { text: "e", status: "pending" },
      { text: "f", status: "pending" },
    ],
  );
  // What has no text is left out.
  assert.deepEqual(
    planEntries([
      null,
      5,
      "text",
      [],
      {},
      { content: "" },
      { content: "  " },
      { content: 5 },
      { content: "ok" },
    ]),
    [{ text: "ok", status: "pending" }],
  );
  for (const v of [undefined, null, 5, "abc", {}, { length: 3 }, true])
    assert.deepEqual(planEntries(v), []);
  const many = Array.from({ length: 100 }, (_, i) => ({ content: `step ${i}` }));
  const capped = planEntries(many);
  assert.equal(capped.length, 60);
  assert.equal(capped[59]?.text, "step 59");
});

test("plans by id: items, markdown, removed", () => {
  assert.deepEqual(
    parsePlanChange({
      sessionUpdate: "plan_update",
      plan: {
        type: "items",
        planId: "plan",
        entries: [
          { content: "a", status: "completed", priority: "medium" },
          { content: "b", status: "in_progress", priority: "medium" },
        ],
      },
    }),
    {
      kind: "items",
      planId: "plan",
      entries: [
        { text: "a", status: "done" },
        { text: "b", status: "in_progress" },
      ],
    },
  );
  assert.deepEqual(
    parsePlanChange({
      sessionUpdate: "plan_update",
      plan: { type: "items", planId: "plan:toolu_01", entries: [{ content: "sub" }] },
    }),
    { kind: "items", planId: "plan:toolu_01", entries: [{ text: "sub", status: "pending" }] },
  );
  assert.deepEqual(
    parsePlanChange({
      sessionUpdate: "plan_update",
      plan: { type: "markdown", planId: "plan-mode:toolu_02", content: "# Plan\n…" },
    }),
    { kind: "markdown", planId: "plan-mode:toolu_02", content: "# Plan\n…" },
  );
  assert.deepEqual(
    parsePlanChange({
      sessionUpdate: "plan_update",
      plan: { type: "items", planId: "codex-structured-plan", entries: [] },
    }),
    { kind: "items", planId: "codex-structured-plan", entries: [] },
  );
  assert.deepEqual(parsePlanChange({ sessionUpdate: "plan_removed", planId: "plan" }), {
    kind: "removed",
    planId: "plan",
  });

  const update = (plan: unknown) => parsePlanChange({ sessionUpdate: "plan_update", plan });
  // Entries without a type are items; items without entries are an empty plan.
  assert.deepEqual(update({ planId: "p", entries: [{ content: "x" }] }), {
    kind: "items",
    planId: "p",
    entries: [{ text: "x", status: "pending" }],
  });
  assert.deepEqual(update({ type: "items", planId: "p" }), {
    kind: "items",
    planId: "p",
    entries: [],
  });
  assert.deepEqual(update({ type: "items", planId: "p", entries: "no" }), {
    kind: "items",
    planId: "p",
    entries: [],
  });
  assert.deepEqual(update({ type: "markdown", planId: "p" }), {
    kind: "markdown",
    planId: "p",
    content: "",
  });
  assert.deepEqual(update({ type: "markdown", planId: "p", content: 5 }), {
    kind: "markdown",
    planId: "p",
    content: "",
  });
  // Markdown wins over stray entries.
  assert.equal(
    update({ type: "markdown", planId: "p", content: "c", entries: [] })?.kind,
    "markdown",
  );
  assert.equal(update({ type: "diagram", planId: "p" }), null);
  assert.equal(update({ planId: "p" }), null);
  assert.equal(update({ type: "items", entries: [] }), null);
  assert.equal(update({ type: "items", planId: "", entries: [] }), null);
  assert.equal(update({ type: "items", planId: 5, entries: [] }), null);
  for (const plan of [undefined, null, 5, "plan", [], true, {}]) assert.equal(update(plan), null);
  // The id of a plan_update is the plan's own, not one beside it.
  assert.equal(
    parsePlanChange({ sessionUpdate: "plan_update", planId: "p", plan: { type: "items" } }),
    null,
  );
  for (const planId of [undefined, null, "", 5, {}, []])
    assert.equal(parsePlanChange({ sessionUpdate: "plan_removed", planId }), null);
  // The older `plan` update isn't one of these.
  assert.equal(parsePlanChange({ sessionUpdate: "plan", entries: [{ content: "a" }] }), null);
  for (const g of GARBAGE) assert.equal(parsePlanChange(g), null);
  for (const g of [...wrongTypes("plan_update"), ...wrongTypes("plan_removed")])
    assert.doesNotThrow(() => parsePlanChange(g));
});

test("whose plan an id is", () => {
  const known = (id: string) => id === "toolu_01";
  const asked: string[] = [];
  const spy = (id: string) => {
    asked.push(id);
    return true;
  };
  assert.equal(planOwner("plan", known), null);
  assert.equal(planOwner("plan:toolu_01", known), "toolu_01");
  assert.equal(planOwner("plan:toolu_99", known), null);
  assert.equal(planOwner("plan-mode:toolu_01", known), null);
  assert.equal(planOwner("plan-mode:toolu_02", spy), null);
  assert.equal(planOwner("codex-structured-plan", spy), null);
  assert.equal(planOwner("toolu_01", spy), null);
  assert.equal(planOwner("", spy), null);
  assert.equal(planOwner("plan:", spy), null);
  assert.equal(planOwner(":toolu_01", spy), null);
  assert.equal(planOwner("Plan:toolu_01", spy), null);
  // Only a `plan:` id is looked up among the steps.
  assert.deepEqual(asked, []);
  // The step's id may hold a colon itself.
  assert.equal(
    planOwner("plan:a:b", (id) => id === "a:b"),
    "a:b",
  );
});

test("the suggested next prompt: both forms, cleared, or not said", () => {
  assert.equal(
    parseSuggestion({
      sessionUpdate: "prompt_suggestions_update",
      suggestions: [{ prompt: [{ type: "text", text: "check the background output" }] }],
    }),
    "check the background output",
  );
  assert.equal(
    parseSuggestion({
      sessionUpdate: "session_info_update",
      _meta: { promptSuggestions: { suggestions: [{ text: "check the background output" }] } },
    }),
    "check the background output",
  );
  assert.equal(
    parseSuggestion({
      sessionUpdate: "session_info_update",
      title: "To-do list steps",
      updatedAt: "2026-12-25T00:11:01.113Z",
    }),
    undefined,
  );
  assert.equal(
    parseSuggestion({ sessionUpdate: "prompt_suggestions_update", suggestions: [] }),
    null,
  );
  assert.equal(
    parseSuggestion({
      sessionUpdate: "session_info_update",
      _meta: { promptSuggestions: { suggestions: [] } },
    }),
    null,
  );
});

test("the suggested next prompt: the first with text, one line, nothing huge", () => {
  const update = (suggestions: unknown) =>
    parseSuggestion({ sessionUpdate: "prompt_suggestions_update", suggestions });
  assert.equal(
    update([null, 5, {}, { text: "  " }, { prompt: [] }, { text: "second" }, { text: "third" }]),
    "second",
  );
  assert.equal(update([{ text: "  run\n\tthe   tests \n" }]), "run the tests");
  assert.equal(update([{ prompt: "as a string" }]), "as a string");
  assert.equal(update([{ prompt: { type: "text", text: "one block" } }]), "one block");
  assert.equal(
    update([
      {
        prompt: [
          { type: "text", text: "two " },
          { type: "image" },
          { type: "text", text: "blocks" },
        ],
      },
    ]),
    "two blocks",
  );
  // `text` of another type: the blocks are read.
  assert.equal(
    update([{ text: 5, prompt: [{ type: "text", text: "from blocks" }] }]),
    "from blocks",
  );
  assert.equal(update([{ text: "x".repeat(400) }]), "x".repeat(400));
  assert.equal(update([{ text: "x".repeat(401) }]), null);
  // The first one counts, also when it is too long: no falling back to the next.
  assert.equal(update([{ text: "x".repeat(401) }, { text: "short" }]), null);
  // Measured after white space is collapsed.
  assert.equal(update([{ text: `a${" ".repeat(500)}b` }]), "a b");
  for (const v of [undefined, null, 5, "text", {}, true]) assert.equal(update(v), null);
  assert.equal(update([{ text: "" }, { prompt: [{ type: "image" }] }]), null);

  const info = (_meta: unknown) => parseSuggestion({ sessionUpdate: "session_info_update", _meta });
  for (const meta of [
    undefined,
    null,
    5,
    "x",
    [],
    {},
    { promptSuggestions: null },
    { promptSuggestions: 0 },
  ])
    assert.equal(info(meta), undefined);
  // Suggestions named, but none there: cleared.
  assert.equal(info({ promptSuggestions: {} }), null);
  assert.equal(info({ promptSuggestions: { suggestions: null } }), null);
  assert.equal(info({ promptSuggestions: { suggestions: "x" } }), null);
  assert.equal(info({ promptSuggestions: true }), null);
  assert.equal(
    info({ promptSuggestions: { suggestions: [{ prompt: [{ type: "text", text: "p" }] }] } }),
    "p",
  );
  // The other form's fields don't count for this update.
  assert.equal(
    parseSuggestion({ sessionUpdate: "session_info_update", suggestions: [{ text: "x" }] }),
    undefined,
  );
  assert.equal(
    parseSuggestion({
      sessionUpdate: "prompt_suggestions_update",
      _meta: { promptSuggestions: { suggestions: [{ text: "x" }] } },
    }),
    null,
  );
  assert.equal(
    parseSuggestion({ sessionUpdate: "agent_message_chunk", suggestions: [{ text: "x" }] }),
    undefined,
  );
  for (const g of GARBAGE) assert.equal(parseSuggestion(g), undefined);
  for (const g of [
    ...wrongTypes("prompt_suggestions_update"),
    ...wrongTypes("session_info_update"),
  ])
    assert.doesNotThrow(() => parseSuggestion(g));
});

test("a cursor: what it allows, or that it is gone", () => {
  assert.deepEqual(
    parseCursor({
      sessionUpdate: "cursor_update",
      cursorId: "before:30de5cd0",
      capabilities: { fork: {}, rewind: {} },
      anchor: { type: "agent_message", messageId: "msg_1", position: "after" },
    }),
    { id: "before:30de5cd0", rewind: true, fork: true, dead: false },
  );
  assert.deepEqual(
    parseCursor({
      sessionUpdate: "cursor_update",
      cursorId: "after:f35f49f8",
      capabilities: { fork: {} },
      anchor: { type: "agent_message", messageId: "msg_2", position: "after" },
    }),
    { id: "after:f35f49f8", rewind: false, fork: true, dead: false },
  );
  assert.deepEqual(
    parseCursor({
      sessionUpdate: "cursor_update",
      cursorId: "before:30de5cd0",
      capabilities: null,
    }),
    { id: "before:30de5cd0", rewind: false, fork: false, dead: true },
  );
  // No capabilities said: nothing allowed, but not gone.
  assert.deepEqual(parseCursor({ sessionUpdate: "cursor_update", cursorId: "c" }), {
    id: "c",
    rewind: false,
    fork: false,
    dead: false,
  });
  assert.deepEqual(
    parseCursor({ sessionUpdate: "cursor_update", cursorId: "c", capabilities: {} }),
    {
      id: "c",
      rewind: false,
      fork: false,
      dead: false,
    },
  );
  // A capability is an object; anything else isn't one.
  for (const v of [true, false, 1, "yes", null, undefined])
    assert.deepEqual(
      parseCursor({
        sessionUpdate: "cursor_update",
        cursorId: "c",
        capabilities: { rewind: v, fork: v },
      }),
      { id: "c", rewind: false, fork: false, dead: false },
    );
  for (const capabilities of [5, "x", true, []])
    assert.deepEqual(parseCursor({ sessionUpdate: "cursor_update", cursorId: "c", capabilities }), {
      id: "c",
      rewind: false,
      fork: false,
      dead: false,
    });
  for (const cursorId of [undefined, null, "", 5, {}, []])
    assert.equal(
      parseCursor({ sessionUpdate: "cursor_update", cursorId, capabilities: { rewind: {} } }),
      null,
    );
  assert.equal(parseCursor({ sessionUpdate: "cursor", cursorId: "c" }), null);
  for (const g of GARBAGE) assert.equal(parseCursor(g), null);
  for (const g of wrongTypes("cursor_update")) assert.doesNotThrow(() => parseCursor(g));
});

const cursor = (id: string, caps: Partial<SessionCursor> = {}): SessionCursor => ({
  id,
  rewind: true,
  fork: true,
  dead: false,
  ...caps,
});

test("message cursors: the one announced as a message is taken", () => {
  const c = new MessageCursors();
  assert.equal(c.get("m1"), null);
  // No prompt waiting: nothing to attach it to.
  assert.equal(c.take(cursor("before:0")), false);
  assert.deepEqual(c.toJSON(), {});

  c.sent("m1");
  // The place after the answer can't be rewound to: not the message's.
  assert.equal(c.take(cursor("after:0", { rewind: false })), false);
  assert.equal(c.get("m1"), null);
  assert.equal(c.take(cursor("before:1")), true);
  assert.equal(c.get("m1"), "before:1");
  // Taken once: the turn's later cursors aren't the message's.
  assert.equal(c.take(cursor("before:other")), false);
  assert.equal(c.take(cursor("after:1", { rewind: false })), false);
  assert.equal(c.get("m1"), "before:1");

  c.sent("m2");
  assert.equal(c.take(cursor("before:2")), true);
  assert.deepEqual(c.toJSON(), { m1: "before:1", m2: "before:2" });
  // A cursor that allows only rewinding is enough.
  c.sent("m3");
  assert.equal(c.take(cursor("before:3", { fork: false })), true);
  assert.equal(c.get("m3"), "before:3");
  // A prompt that isn't a message of the chat.
  c.sent(null);
  assert.equal(c.take(cursor("before:4")), false);
  assert.deepEqual(Object.keys(c.toJSON()), ["m1", "m2", "m3"]);
});

test("message cursors: a turn that ended, a cursor that died", () => {
  const c = new MessageCursors();
  c.sent("m1");
  c.turnEnded();
  // Late: not the next message's.
  assert.equal(c.take(cursor("before:1")), false);
  assert.equal(c.get("m1"), null);
  c.sent("m2");
  assert.equal(c.take(cursor("before:2")), true);
  assert.equal(c.get("m1"), null);
  assert.equal(c.get("m2"), "before:2");
  c.turnEnded();
  assert.equal(c.get("m2"), "before:2");

  // Gone: removed, and said once.
  const dead = cursor("before:2", { rewind: false, fork: false, dead: true });
  assert.equal(c.take(dead), true);
  assert.equal(c.get("m2"), null);
  assert.equal(c.take(dead), false);
  assert.equal(c.take(cursor("never-seen", { rewind: false, fork: false, dead: true })), false);
  // A dead cursor doesn't use up the waiting message.
  c.sent("m3");
  assert.equal(c.take(cursor("x", { dead: true })), false);
  assert.equal(c.get("m3"), null);
  assert.equal(c.take(cursor("before:3")), true);
  assert.equal(c.get("m3"), "before:3");
  // One cursor kept for several messages (saved so): all go.
  const twice = new MessageCursors({ a: "same", b: "same", c: "else" });
  assert.equal(twice.take(cursor("same", { dead: true })), true);
  assert.deepEqual(twice.toJSON(), { c: "else" });
});

test("message cursors: keep, clear, saved and restored", () => {
  const c = new MessageCursors({ m1: "c1", m2: "c2", m3: "c3" });
  c.keep(new Set(["m1", "m3", "unknown"]));
  assert.deepEqual(c.toJSON(), { m1: "c1", m3: "c3" });
  c.keep(new Set());
  assert.deepEqual(c.toJSON(), {});

  const cleared = new MessageCursors({ m1: "c1" });
  cleared.sent("m2");
  cleared.clear();
  assert.deepEqual(cleared.toJSON(), {});
  // The waiting message went with it.
  assert.equal(cleared.take(cursor("late")), false);
  assert.equal(cleared.get("m2"), null);

  // Saved JSON is read as it is found: only text counts.
  const saved = { a: "c", b: 5, c: null, d: "", e: {}, f: ["x"], g: true } as unknown as Record<
    string,
    string
  >;
  assert.deepEqual(new MessageCursors(saved).toJSON(), { a: "c" });
  assert.deepEqual(new MessageCursors().toJSON(), {});
  assert.deepEqual(new MessageCursors(undefined).toJSON(), {});
  assert.deepEqual(new MessageCursors(null as unknown as undefined).toJSON(), {});
  for (const odd of [5, "text", true])
    assert.doesNotThrow(() => new MessageCursors(odd as unknown as undefined));
  // What is written is what is read again.
  const round = new MessageCursors(
    JSON.parse(JSON.stringify(new MessageCursors({ a: "1", b: "2" }))),
  );
  assert.equal(round.get("a"), "1");
  assert.equal(round.get("b"), "2");
});

test("message cursors: the newest 200 are saved", () => {
  const c = new MessageCursors();
  for (let i = 0; i < 250; i++) {
    c.sent(`m${i}`);
    assert.equal(c.take(cursor(`c${i}`)), true);
  }
  const saved = c.toJSON();
  const keys = Object.keys(saved);
  assert.equal(keys.length, 200);
  assert.equal(keys[0], "m50");
  assert.equal(keys[199], "m249");
  assert.equal(saved.m249, "c249");
  assert.equal(saved.m49, undefined);
  // Only what is saved is capped.
  assert.equal(c.get("m0"), "c0");
  const exact = new MessageCursors(
    Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`m${i}`, `c${i}`])),
  );
  assert.equal(Object.keys(exact.toJSON()).length, 200);
});

test("the agent's saved sessions", () => {
  assert.deepEqual(
    parseSessionList({
      sessions: [
        { sessionId: "2d00", cwd: "C:/x", title: "FORKED", updatedAt: "2026-12-25T00:11:18.856Z" },
        {
          sessionId: "b102",
          cwd: "C:/x",
          title: "To-do list steps",
          updatedAt: "2026-12-25T00:11:15.541Z",
        },
      ],
      nextCursor: "offset:1000",
    }),
    {
      sessions: [
        {
          id: "2d00",
          cwd: "C:/x",
          title: "FORKED",
          updatedAt: Date.parse("2026-12-25T00:11:18.856Z"),
        },
        {
          id: "b102",
          cwd: "C:/x",
          title: "To-do list steps",
          updatedAt: Date.parse("2026-12-25T00:11:15.541Z"),
        },
      ],
      next: "offset:1000",
    },
  );
  const list = (sessions: unknown, nextCursor?: unknown) =>
    parseSessionList({ sessions, nextCursor });
  // Only an id is needed.
  assert.deepEqual(list([{ sessionId: "a" }]), {
    sessions: [{ id: "a", title: "", cwd: "", updatedAt: 0 }],
    next: null,
  });
  assert.deepEqual(list([{ sessionId: "a", title: 5, cwd: null, updatedAt: {} }]).sessions, [
    { id: "a", title: "", cwd: "", updatedAt: 0 },
  ]);
  assert.equal(
    list([{ sessionId: "a", title: "  two\n lines  " }]).sessions[0]?.title,
    "two lines",
  );
  // When it changed: text, a number, or not said.
  const at = (updatedAt: unknown) => list([{ sessionId: "a", updatedAt }]).sessions[0]?.updatedAt;
  assert.equal(at(1700000000000), 1700000000000);
  for (const v of [
    "not a date",
    "",
    null,
    undefined,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    {},
    [1, 2],
  ])
    assert.equal(at(v), 0);
  // The first of two with one id; what has no id is left out.
  assert.deepEqual(
    list([
      { sessionId: "a", title: "first" },
      null,
      5,
      "a",
      [],
      {},
      { sessionId: "" },
      { sessionId: 7 },
      { id: "wrong-field" },
      { sessionId: "a", title: "again" },
      { sessionId: "b" },
    ]).sessions.map((s) => [s.id, s.title]),
    [
      ["a", "first"],
      ["b", ""],
    ],
  );
  for (const next of [undefined, null, "", 5, {}, []]) assert.equal(list([], next).next, null);
  assert.equal(list([], "p2").next, "p2");
  for (const sessions of [undefined, null, 5, "x", {}, true])
    assert.deepEqual(list(sessions).sessions, []);
  for (const g of [...GARBAGE, { sessions: [null] }, { sessions: [[null]] }])
    assert.deepEqual(parseSessionList(g), { sessions: [], next: null });
});

test("what the agent can do with sessions", () => {
  assert.deepEqual(
    parseSessionAbilities({
      loadSession: true,
      sessionCapabilities: {
        additionalDirectories: {},
        close: {},
        delete: {},
        fork: {},
        list: {},
        options: {},
        resume: {},
        status: {},
        title: {},
        subagents: {},
      },
    }),
    { fork: true, list: true, resume: true, title: true, close: true },
  );
  const none = { fork: false, list: false, resume: false, title: false, close: false };
  assert.deepEqual(parseSessionAbilities({ sessionCapabilities: { list: {}, title: { x: 1 } } }), {
    ...none,
    list: true,
    title: true,
  });
  // An ability is an object: `null`, `false` and `true` aren't one.
  assert.deepEqual(
    parseSessionAbilities({
      sessionCapabilities: { fork: null, list: false, resume: true, title: "yes", close: 1 },
    }),
    none,
  );
  // Abilities named beside `sessionCapabilities` don't count.
  assert.deepEqual(parseSessionAbilities({ fork: {}, list: {}, loadSession: true }), none);
  for (const sessionCapabilities of [undefined, null, 5, "fork", true, [], {}])
    assert.deepEqual(parseSessionAbilities({ sessionCapabilities }), none);
  for (const g of GARBAGE) assert.deepEqual(parseSessionAbilities(g), none);
});

test("a to-do step's list is a plan's entries (D573)", () => {
  assert.equal(isTodoCall({ name: "todowrite", title: "todowrite" }), true);
  assert.equal(isTodoCall({ title: "todo_write" }), true);
  assert.equal(isTodoCall({ title: "Set 3 todo(s)" }), false);
  assert.equal(isTodoCall({ title: "Write todowrite notes" }), false);
  // The step's start has no list yet.
  assert.equal(todoCallEntries({ rawInput: {} }), null);
  assert.equal(todoCallEntries({}), null);
  assert.deepEqual(
    todoCallEntries({
      rawInput: {
        todos: [
          { content: "Draft the haiku", status: "completed" },
          { content: "Review", status: "in_progress" },
          { content: "Polish", status: "pending" },
          { content: "Skipped", status: "cancelled" },
          { content: "  ", status: "pending" },
        ],
      },
    }),
    [
      { text: "Draft the haiku", status: "done" },
      { text: "Review", status: "in_progress" },
      { text: "Polish", status: "pending" },
      { text: "Skipped", status: "done" },
    ],
  );
});

test("a to-do step whose list can't be read doesn't empty the plan", () => {
  // Another tool's shape under the same name: no entry has `content`.
  assert.equal(
    todoCallEntries({ rawInput: { todos: [{ id: 1, title: "Draft", done: false }] } }),
    null,
  );
  assert.equal(todoCallEntries({ rawInput: { todos: ["Draft", "Review"] } }), null);
  // An empty list is the agent clearing its plan.
  assert.deepEqual(todoCallEntries({ rawInput: { todos: [] } }), []);
});

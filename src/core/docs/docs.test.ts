import assert from "node:assert/strict";
import { test } from "node:test";
import {
  docMarkdown,
  inlineMarkdown,
  lineShortcut,
  parseInline,
  parseMarkdown,
  tabMarkdown,
} from "./markdown";
import {
  addComment,
  block,
  counts,
  createDoc,
  type Doc,
  insertBlocks,
  outline,
  patchBlock,
  removeBlock,
  replaceBlock,
  restoreDocs,
  settleSuggestions,
  suggestionCount,
} from "./model";

const me = { by: "me", now: 2 };
const first = (doc: Doc) => doc.tabs[0]?.blocks ?? [];

test("docs: a new doc has a pending block per section, and filling one replaces it", () => {
  const doc = createDoc("Plan", "me", 1, ["Summary", "Costs"]);
  assert.deepEqual(
    first(doc).map((b) => `${b.kind}:${b.text}`),
    ["pending:Summary", "pending:Costs"],
  );
  const target = first(doc)[0]?.id ?? "";
  const commented = addComment(doc, target, "shorter", "me", 2).doc;
  const filled = replaceBlock(commented, target, parseMarkdown("## Summary\n\nIt works."), me);
  assert.deepEqual(
    first(filled).map((b) => b.kind),
    ["heading", "paragraph", "pending"],
  );
  // The comment follows to what replaced the block.
  assert.equal(filled.comments[0]?.block, first(filled)[0]?.id);
});

test("docs: suggestions wait, then accept or reject", () => {
  let doc = createDoc("Plan", "me", 1);
  const id = first(doc)[0]?.id ?? "";
  doc = patchBlock(doc, id, { text: "old" }, me);
  const suggest = { by: "agent", now: 3, suggest: true };
  doc = patchBlock(doc, id, { text: "new" }, suggest);
  doc = insertBlocks(doc, doc.tabs[0]?.id ?? "", id, [block("paragraph", "added")], suggest);
  assert.equal(suggestionCount(doc), 2);
  assert.equal(
    tabMarkdown(doc.tabs[0] ?? { id: "", title: "", blocks: [] }, { accepted: true }),
    "old",
  );
  const rejected = settleSuggestions(doc, false, undefined, 4);
  assert.deepEqual(
    first(rejected).map((b) => b.text),
    ["old"],
  );
  const accepted = settleSuggestions(doc, true, undefined, 4);
  assert.deepEqual(
    first(accepted).map((b) => b.text),
    ["new", "added"],
  );
  // Removing while suggesting keeps the block until accepted.
  const going = removeBlock(accepted, id, suggest);
  assert.equal(first(going).length, 2);
  assert.equal(first(settleSuggestions(going, true, id, 5)).length, 1);
});

test("docs: a tab is never left empty", () => {
  const doc = createDoc("Plan", "me", 1);
  const gone = removeBlock(doc, first(doc)[0]?.id ?? "", me);
  assert.equal(first(gone).length, 1);
  assert.equal(first(gone)[0]?.kind, "paragraph");
});

test("docs: markdown round trip", () => {
  const source = [
    "# Title",
    "",
    "A paragraph with **bold**.",
    "",
    "- one",
    "  - nested",
    "- [x] done",
    "1. first",
    "2. second",
    "",
    "> quoted",
    "",
    "```ts",
    "const a = 1;",
    "```",
    "",
    "---",
    "",
    "| a | b |",
    "| --- | --- |",
    "| 1 | 2 |",
    "",
    "![cap](pic.png)",
    "",
    "[^1]: a note",
    "",
    "[[pending: Costs]]",
  ].join("\n");
  const blocks = parseMarkdown(source);
  assert.deepEqual(
    blocks.map((b) => b.kind),
    [
      "heading",
      "paragraph",
      "bullet",
      "bullet",
      "check",
      "numbered",
      "numbered",
      "quote",
      "code",
      "divider",
      "table",
      "image",
      "footnote",
      "pending",
    ],
  );
  assert.equal(blocks[3]?.indent, 1);
  assert.equal(blocks[4]?.checked, true);
  assert.deepEqual(blocks[10]?.rows, [
    ["a", "b"],
    ["1", "2"],
  ]);
  const tab = { id: "t", title: "Tab 1", blocks };
  assert.equal(tabMarkdown(tab), source);
  assert.deepEqual(
    outline(tab).map((o) => o.text),
    ["Title"],
  );
  assert.ok(counts(tab).words > 8);
  // With ids, each block is named and reading it back gives the same blocks.
  const named = tabMarkdown(tab, { ids: true });
  assert.ok(named.includes(`<!-- block ${blocks[0]?.id} -->`));
  assert.deepEqual(
    parseMarkdown(named).map((b) => b.text),
    blocks.map((b) => b.text),
  );
});

test("docs: inline marks, line shortcuts, saved docs", () => {
  const text = "a **b** *c* `d` [e](http://x) {{date:2026-12-27}} {{choice:A|B=A}} n[^2]";
  const tokens = parseInline(text);
  assert.deepEqual(
    tokens.filter((t) => t.type !== "text").map((t) => t.type),
    ["bold", "italic", "code", "link", "date", "choice", "note"],
  );
  assert.equal(inlineMarkdown(tokens), text);
  assert.deepEqual(lineShortcut("## "), { kind: "heading", level: 2 });
  assert.equal(lineShortcut("hello "), null);
  const doc = createDoc("Plan", "me", 1, ["Summary"]);
  assert.equal(docMarkdown(doc), "# Plan\n\n[[pending: Summary]]\n");
  const saved: unknown = JSON.parse(JSON.stringify([doc, { id: 3 }, "x"]));
  assert.deepEqual(restoreDocs(saved), [doc]);
});

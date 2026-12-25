import assert from "node:assert/strict";
import { test } from "node:test";
import type { Item } from "./conversation";
import {
  cleanSuggestion,
  SUGGESTION_CHARS,
  SUGGESTION_MAX,
  SUGGESTION_SYSTEM,
  suggestionRequest,
} from "./promptSuggestion";

const user = (id: string, text: string, extra: object = {}): Item =>
  ({ type: "user", id, text, ...extra }) as Item;
const agent = (id: string, text: string): Item =>
  ({ type: "assistant", id, text, thinking: "", streaming: false }) as Item;

test("suggestionRequest shows the newest messages and asks for the user's next one", () => {
  const request = suggestionRequest([
    user("u1", "Add a test for the parser"),
    {
      type: "tool",
      id: "t1",
      name: "write_file",
      args: { path: "parser.test.ts" },
      status: "done",
      result: "written",
    } as Item,
    agent("a1", "Added parser.test.ts with three cases."),
  ]);
  assert.ok(request);
  assert.equal(request.system, SUGGESTION_SYSTEM);
  assert.match(request.system, /NONE/);
  assert.match(request.prompt, /USER: Add a test for the parser/);
  assert.match(request.prompt, /ASSISTANT: Added parser\.test\.ts/);
  // Tool calls aren't part of what was said.
  assert.doesNotMatch(request.prompt, /write_file/);
  assert.match(request.prompt, /The user's next message \(or NONE\):$/);
});

test("suggestionRequest keeps only the last few messages, within its size", () => {
  const items: Item[] = [];
  for (let i = 1; i <= 10; i++) {
    items.push(user(`u${i}`, `question ${i}`));
    items.push(agent(`a${i}`, `answer ${i}`));
  }
  const request = suggestionRequest(items);
  assert.ok(request);
  assert.doesNotMatch(request.prompt, /question 7\b/);
  assert.match(request.prompt, /question 8\b/);
  assert.match(request.prompt, /answer 10\b/);

  const long = suggestionRequest([
    user("u1", "start"),
    agent("a1", "x".repeat(20_000)),
    user("u2", "y".repeat(20_000)),
    agent("a2", `${"z".repeat(20_000)} the end`),
  ]);
  assert.ok(long);
  assert.ok(long.prompt.length < SUGGESTION_CHARS + 200);
  // The end of the newest answer is what stays.
  assert.match(long.prompt, /the end/);
});

test("suggestionRequest has nothing to ask without an answer to a message of the user's", () => {
  assert.equal(suggestionRequest([]), null);
  assert.equal(suggestionRequest([user("u1", "hello")]), null);
  assert.equal(suggestionRequest([agent("a1", "hello")]), null);
  // An answer with no text (only tool calls) isn't one.
  assert.equal(suggestionRequest([user("u1", "hello"), agent("a1", "  ")]), null);
  // The newest thing said is the user's: the turn isn't answered.
  assert.equal(
    suggestionRequest([user("u1", "hello"), agent("a1", "hi"), user("u2", "and?")]),
    null,
  );
  // The IDE's own messages (a report) aren't the user's.
  assert.equal(
    suggestionRequest([user("u1", "Report: done", { auto: "subagent" }), agent("a1", "Noted.")]),
    null,
  );
  const request = suggestionRequest([
    user("u1", "Start the helper"),
    agent("a1", "Started."),
    user("u2", "Report from the helper: secret-report", { auto: "subagent" }),
    agent("a2", "The helper finished."),
  ]);
  assert.ok(request);
  assert.doesNotMatch(request.prompt, /secret-report/);
});

test("cleanSuggestion keeps one trimmed line", () => {
  assert.equal(cleanSuggestion("  Run the tests  \n"), "Run the tests");
  assert.equal(cleanSuggestion('"Run the tests"'), "Run the tests");
  assert.equal(cleanSuggestion("“Now commit it”"), "Now commit it");
  assert.equal(cleanSuggestion("`'Run   the tests'`"), "Run the tests");
  assert.equal(cleanSuggestion("- Run the tests"), "Run the tests");
  assert.equal(cleanSuggestion("User: Run the tests"), "Run the tests");
  assert.equal(cleanSuggestion("<think>They will test.</think>\nRun the tests"), "Run the tests");
  // A quote inside stays.
  assert.equal(cleanSuggestion('Rename it to "parser"'), 'Rename it to "parser"');
  assert.equal(cleanSuggestion("Why isn't it idle?"), "Why isn't it idle?");
});

test("cleanSuggestion gives null for no suggestion", () => {
  for (const none of ["", "  \n ", "NONE", "none.", '"None"', "N/A", "Nothing", "<think>hm"])
    assert.equal(cleanSuggestion(none), null, JSON.stringify(none));
  // More than one line or paragraph: an explanation, not a prompt.
  assert.equal(cleanSuggestion("Run the tests\n\nBecause they changed."), null);
  assert.equal(cleanSuggestion("Run the tests\nCommit it"), null);
  assert.equal(cleanSuggestion("x".repeat(SUGGESTION_MAX + 1)), null);
  assert.equal(cleanSuggestion("x".repeat(SUGGESTION_MAX)), "x".repeat(SUGGESTION_MAX));
  // A word that only starts like NONE is a prompt.
  assert.equal(cleanSuggestion("Nothing else, commit it"), "Nothing else, commit it");
});

// The Blood grammar kept in this folder loads in the real Shiki and gives a Blood file the
// scopes themes color (D546). A newer copy of the grammar that no longer loads fails here.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createHighlighterCore } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import blood from "./blood";

const SAMPLE = `@derive(Copy, Eq)
struct Vault { balance: u64, locked: bool }

/// Adds one.
pub fn bump(mut v: Vault) -> u64 needs { std.sys.Clock } {
    let note = "at \${v.balance}"
    if v.locked { return 0 }
    v.balance + 1 // done
}

test "bump adds one" {
    assert true
}
`;

test("the Blood grammar tokenizes a file", async () => {
  const h = await createHighlighterCore({
    engine: createJavaScriptRegexEngine(),
    langs: blood,
    themes: [],
  });
  assert.deepEqual(h.getLoadedLanguages(), ["blood"]);
  const grammar = h.getLanguage("blood");
  const scopes = new Map<string, string>();
  let stack: ReturnType<typeof grammar.tokenizeLine>["ruleStack"] | null = null;
  for (const line of SAMPLE.split("\n")) {
    const result = grammar.tokenizeLine(line, stack);
    stack = result.ruleStack;
    for (const t of result.tokens) {
      const word = line.slice(t.startIndex, t.endIndex).trim();
      if (word && !scopes.has(word)) scopes.set(word, t.scopes.join(" "));
    }
  }
  const has = (word: string, scope: string) =>
    assert.ok(scopes.get(word)?.includes(scope), `${word}: ${scopes.get(word)}`);
  has("struct", "storage.type.blood");
  has("pub", "storage.modifier.blood");
  has("if", "keyword.control.blood");
  has("needs", "keyword.other.blood");
  has("u64", "support.type.primitive.blood");
  has("true", "constant.language.blood");
  has("// done", "comment");
  has("derive", "entity.name.attribute.blood");
  assert.ok([...scopes].some(([, s]) => s.includes("string")));
});

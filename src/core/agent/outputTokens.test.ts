import assert from "node:assert/strict";
import { test } from "node:test";
import { jsonTokens } from "./outputTokens";

const kinds = (text: string) => jsonTokens(text)?.map((t) => `${t.kind}:${t.text}`);

test("output tokens: JSON gets keys, strings, numbers and literals", () => {
  assert.deepEqual(kinds('{"a": "b", "n": -1.5e3, "ok": true, "x": null}'), [
    "punct:{",
    'key:"a"',
    "punct::",
    "plain: ",
    'string:"b"',
    "punct:,",
    "plain: ",
    'key:"n"',
    "punct::",
    "plain: ",
    "number:-1.5e3",
    "punct:,",
    "plain: ",
    'key:"ok"',
    "punct::",
    "plain: ",
    "literal:true",
    "punct:,",
    "plain: ",
    'key:"x"',
    "punct::",
    "plain: ",
    "literal:null",
    "punct:}",
  ]);
});

test("output tokens: the tokens give the text back, also when it is cut off", () => {
  const cut = '{\n  "chosen": "",\n  "voices": [\n    {\n      "name": "Microsoft Dav';
  const tokens = jsonTokens(cut);
  assert.ok(tokens);
  assert.equal(tokens.map((t) => t.text).join(""), cut);
  assert.equal(tokens.at(-1)?.kind, "string");
  // An escaped quote stays inside its string.
  assert.deepEqual(kinds('["a\\"b"]'), ["punct:[", 'string:"a\\"b"', "punct:]"]);
});

test("output tokens: what isn't JSON is left alone", () => {
  assert.equal(jsonTokens("total 4\ndrwxr-xr-x 2 me me 4096 notes"), null);
  assert.equal(jsonTokens("[info] server started on port 3000 and is ready"), null);
  assert.equal(jsonTokens(""), null);
  assert.equal(jsonTokens(`[${"1,".repeat(40_000)}1]`), null);
});

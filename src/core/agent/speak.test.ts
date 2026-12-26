import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyReplacements,
  commandWithFile,
  speakRoute,
  speechChunks,
  speechPieces,
  speechText,
} from "./speak";

const providers = [
  { id: "openai", kind: "openai", baseUrl: "https://api.openai.com/v1" },
  { id: "kokoro", kind: "openai", baseUrl: "http://127.0.0.1:8880/v1" },
  { id: "claude", kind: "anthropic", baseUrl: "https://api.anthropic.com" },
];
const base = { providers, model: "", voice: "", command: "" };

test("read aloud: this computer's voices unless something else is chosen", () => {
  assert.deepEqual(speakRoute({ ...base, chosen: "" }), { kind: "system", voice: "" });
  assert.deepEqual(speakRoute({ ...base, chosen: "system", voice: " Zira " }), {
    kind: "system",
    voice: "Zira",
  });
});

test("read aloud: every service needs a model and a voice (D578: no built-in defaults)", () => {
  assert.equal(speakRoute({ ...base, chosen: "openai" }).kind, "setup");
  const openai = speakRoute({ ...base, chosen: "openai", model: "some-tts", voice: "alloy" });
  assert.equal(openai.kind, "provider");
  if (openai.kind === "provider") {
    assert.equal(openai.model, "some-tts");
    assert.equal(openai.voice, "alloy");
  }
  assert.equal(speakRoute({ ...base, chosen: "kokoro" }).kind, "setup");
  assert.equal(speakRoute({ ...base, chosen: "kokoro", model: "kokoro" }).kind, "setup");
  assert.deepEqual(speakRoute({ ...base, chosen: "kokoro", model: "kokoro", voice: "af_heart" }), {
    kind: "provider",
    provider: providers[1],
    model: "kokoro",
    voice: "af_heart",
  });
  assert.equal(speakRoute({ ...base, chosen: "claude" }).kind, "setup");
  assert.equal(speakRoute({ ...base, chosen: "nobody" }).kind, "setup");
});

test("read aloud: a program of one's own needs its command", () => {
  assert.equal(speakRoute({ ...base, chosen: "command" }).kind, "setup");
  assert.deepEqual(speakRoute({ ...base, chosen: "command", command: " say " }), {
    kind: "command",
    command: "say",
  });
});

test("read aloud: an answer is said without its Markdown, and code is only named", () => {
  const said = speechText(
    [
      "## What changed",
      "",
      "I fixed **two** things in `main.ts` (see [the docs](https://example.com/a)):",
      "",
      "- the _first_ one",
      "- [x] the second, at https://example.com/b",
      "",
      "```ts",
      "const a = { b: 1 };",
      "```",
      "",
      "| File | Lines |",
      "| --- | ---: |",
      "| a.ts | 12 |",
      "",
      "> Done. snake_case_name stays.",
    ].join("\n"),
  );
  assert.equal(
    said,
    [
      "What changed.",
      "",
      "I fixed two things in main.ts (see the docs):",
      "",
      "the first one.",
      "the second, at link.",
      "",
      "(code block)",
      "",
      "File, Lines",
      "",
      "a.ts, 12",
      "",
      "Done. snake_case_name stays.",
    ].join("\n"),
  );
  assert.equal(speechText("```\nonly code\n```"), "(code block)");
  assert.equal(speechText("  \n"), "");
});

test("read aloud: pieces end at sentences and never pass the limit", () => {
  const text = `${"One short sentence here. ".repeat(6).trim()}\n\nA second paragraph, with a clause, and more words than fit in one piece at all really.`;
  const chunks = speechChunks(text, 60);
  assert.ok(chunks.length > 3);
  for (const c of chunks) assert.ok(c.length <= 60, c);
  assert.equal(chunks.join(" ").replace(/\s+/g, " "), text.replace(/\s+/g, " "));
  assert.ok(chunks[0]?.endsWith("."));
  // One unbroken run is cut by length.
  assert.deepEqual(
    speechChunks("x".repeat(100), 40).map((c) => c.length),
    [40, 40, 20],
  );
  assert.deepEqual(speechChunks("", 100), []);
});

test("dictation: a program gets the recording's path, quoted for its shell", () => {
  assert.equal(
    commandWithFile("whisper-cli -f {file} -nt", "C:\\Users\\it's\\r.wav", true),
    "whisper-cli -f 'C:\\Users\\it''s\\r.wav' -nt",
  );
  assert.equal(
    commandWithFile("transcribe ", "/tmp/it's.wav", false),
    "transcribe '/tmp/it'\\''s.wav'",
  );
});

test("dictation: replacements are whole words, case ignored, longest first", () => {
  const map = { jason: "JSON", "jason schema": "JSON Schema", tauri: "Tauri", n: 5 };
  assert.equal(
    applyReplacements("Jason schema, then jason. Not jasonette; tauri's fine.", map),
    "JSON Schema, then JSON. Not jasonette; Tauri's fine.",
  );
  assert.equal(applyReplacements("as is", null), "as is");
  assert.equal(applyReplacements("costs a.b", { "a.b": "$1" }), "costs $1");
});

test("read aloud: the first piece is short, so speaking starts soon; the rest is larger", () => {
  const text = `Here is the short answer. ${"Then the long explanation goes on for a while. ".repeat(12).trim()}`;
  const pieces = speechPieces(text, 120, 400);
  // As many whole sentences as fit in the first 120 characters.
  assert.equal(
    pieces[0],
    "Here is the short answer. Then the long explanation goes on for a while. Then the long explanation goes on for a while.",
  );
  assert.ok(pieces.length >= 3);
  for (const p of pieces.slice(1, -1))
    assert.ok(p.length <= 400 && p.length > 120, String(p.length));
  assert.equal(pieces.join(" "), text);
  assert.deepEqual(speechPieces("Just this.", 120, 400), ["Just this."]);
  assert.deepEqual(speechPieces("", 120, 400), []);
});

test("read aloud: a server on this computer is named by its address, no provider entry", () => {
  const local = (baseUrl: string) => ({ id: "local-voice", kind: "openai", baseUrl });
  const at = (chosen: string, voice = "af_heart") =>
    speakRoute({ chosen, providers, model: "", voice, command: "", local });
  assert.deepEqual(at("http://127.0.0.1:8880/v1/"), {
    kind: "provider",
    provider: { id: "local-voice", kind: "openai", baseUrl: "http://127.0.0.1:8880/v1" },
    model: "tts-1",
    voice: "af_heart",
  });
  assert.equal(at("http://localhost:8880/v1").kind, "provider");
  assert.equal(at("http://127.0.0.1:8880/v1", "").kind, "setup");
  // Somewhere else: answers would leave the computer, so that is a provider the person adds.
  assert.equal(at("https://voices.example.com/v1").kind, "setup");
  assert.equal(at("http://127.0.0.1.example.com/v1").kind, "setup");
});

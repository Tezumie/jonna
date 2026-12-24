import assert from "node:assert/strict";
import { test } from "node:test";
import { instructionsFile, noteAbout, noteTitle, savedAgo } from "./notesPages";

test("a note's title comes from its file name", () => {
  assert.equal(noteTitle("build-commands.md"), "Build commands");
  assert.equal(noteTitle("notes.md"), "Notes");
  assert.equal(noteTitle("user_style.MD"), "User style");
});

test("a note's about line skips front matter, headings' marks and list dashes", () => {
  assert.equal(noteAbout("---\nname: x\n---\n\n# Build\n- run npm test"), "Build");
  assert.equal(noteAbout("\n- uses pnpm\n"), "uses pnpm");
  assert.equal(noteAbout(""), "");
});

test("a project's instructions are edited in AGENTS.md, or an existing CLAUDE.md", () => {
  assert.equal(instructionsFile(["README.md", "agents.md"]), "agents.md");
  assert.equal(instructionsFile(["CLAUDE.md", "src"]), "CLAUDE.md");
  assert.equal(instructionsFile(["CLAUDE.md", "AGENTS.md"]), "AGENTS.md");
  assert.equal(instructionsFile([]), "AGENTS.md");
});

test("when a note was saved, in words", () => {
  const now = 1_800_000_000_000;
  assert.equal(savedAgo(null, now), "");
  assert.equal(savedAgo(now - 5_000, now), "just now");
  assert.equal(savedAgo(now - 5 * 60_000, now), "5 min ago");
  assert.equal(savedAgo(now - 3 * 3_600_000, now), "3 h ago");
  assert.equal(savedAgo(now - 2 * 86_400_000, now), "2 d ago");
  assert.equal(savedAgo(now - 90 * 86_400_000, now), "2026-10-17");
});

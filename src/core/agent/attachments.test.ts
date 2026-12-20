import assert from "node:assert/strict";
import { test } from "node:test";
import {
  badgeOf,
  decodeText,
  isBigPaste,
  MAX_TEXT_CHARS,
  previewOf,
  sentAttachment,
  textUpload,
  uploadBytes,
  uploadContext,
  uploadFileName,
} from "./attachments";

test("attachments: big pastes, binary detection, previews", () => {
  assert.ok(!isBigPaste("short"));
  assert.ok(isBigPaste("x".repeat(1500)));
  assert.ok(isBigPaste("a\n".repeat(15)));
  const enc = new TextEncoder();
  assert.equal(decodeText(enc.encode("﻿hello")), "hello");
  assert.equal(decodeText(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 1, 2])), null);
  assert.equal(decodeText(new Uint8Array(200).fill(0xff)), null);
  assert.equal(
    previewOf("# Title\n\n==================\n------------\n\nBody text\n"),
    "# Title\n======\nBody text",
  );
});

test("attachments: context, sent record, badges", () => {
  const big = textUpload("notes.md", "a ``` b\nline 2");
  assert.equal(big.lines, 2);
  assert.equal(uploadContext(big), "Attached file notes.md:\n````\na ``` b\nline 2\n````");
  const pasted = textUpload("Pasted text", "x".repeat(MAX_TEXT_CHARS + 5), true);
  assert.ok(pasted.truncated);
  assert.match(uploadContext(pasted) ?? "", /^Pasted text \(truncated\):/);
  assert.deepEqual(sentAttachment(big), {
    kind: "text",
    name: "notes.md",
    preview: "a ``` b\nline 2",
    text: "a ``` b\nline 2",
    lines: 2,
  });
  assert.equal(badgeOf({ kind: "text", name: "x", pasted: true }), "PASTED");
  assert.equal(badgeOf({ kind: "image", name: "art.PNG" }), "PNG");
  assert.equal(badgeOf({ kind: "text", name: "Makefile" }), "FILE");
  assert.equal(badgeOf({ kind: "text", name: "a.typescript" }), "TYPESC");
});

test("uploads saved into the project: names and bytes", () => {
  assert.equal(
    uploadFileName({ kind: "image", name: "Screenshot", data: "data:image/jpeg;base64,AA==" }),
    "Screenshot.jpg",
  );
  assert.equal(uploadFileName({ kind: "image", name: "a/b/shot.png", data: "x" }), "shot.png");
  assert.equal(
    uploadFileName({ kind: "text", name: "Pasted text", data: "x", pasted: true }),
    "pasted.txt",
  );
  assert.equal(uploadFileName({ kind: "text", name: 'no:te?"s', data: "x" }), "notes.txt");
  assert.deepEqual(
    [...uploadBytes({ kind: "image", data: "data:image/png;base64,AAEC" })],
    [0, 1, 2],
  );
  assert.deepEqual([...uploadBytes({ kind: "text", data: "é" })], [195, 169]);
});

test("attachments: any file goes by where it is (D485)", async () => {
  const { fileUpload, imageUpload, mediaKind, fileSizeLabel, uploadWhere } = await import(
    "./attachments"
  );
  assert.equal(mediaKind("Night Builders.MP3"), "audio");
  assert.equal(mediaKind("clip.mov"), "video");
  assert.equal(mediaKind("report.pdf"), null);
  assert.equal(fileSizeLabel(3_565_158), "3.4 MB");
  const song = fileUpload("song.mp3", 3_565_158, "D:\\music\\song.mp3");
  assert.equal(song.kind, "file");
  // Not kept: the agent is told where it is.
  assert.match(
    uploadContext(song) ?? "",
    /^Attached file song\.mp3 \(audio, 3\.4 MB\)\. It isn't text.*It is at D:\\music\\song\.mp3 on this computer\. To use it in the project, copy it from there\.$/,
  );
  // Kept: both places, and the IDE's own agent is pointed at its tool.
  song.kept = "k1/song.mp3";
  song.keptPath = "C:\\data\\agent\\files\\s1\\k1\\song.mp3";
  const told = uploadContext(song, true) ?? "";
  assert.match(told, /attached from D:\\music\\song\.mp3/);
  assert.match(told, /keeps its own copy at C:\\data\\agent\\files\\s1\\k1\\song\.mp3/);
  assert.match(told, /save_attachment/);
  assert.doesNotMatch(uploadContext(song) ?? "", /save_attachment/);
  assert.deepEqual(sentAttachment(song), {
    kind: "file",
    name: "song.mp3",
    outside: true,
    path: "D:\\music\\song.mp3",
    size: 3_565_158,
    kept: "k1/song.mp3",
  });
  // A file with no known place asks for one.
  assert.match(uploadContext(fileUpload("x.bin", 4)) ?? "", /location isn't known/);
  assert.equal(uploadWhere({}), "");
  // A picture says where its file is (the picture itself goes as a picture); one with no file
  // says nothing, as before.
  const shot = imageUpload("shot.png", "iVBOR");
  assert.equal(uploadContext(shot), null);
  shot.path = "C:\\shots\\shot.png";
  assert.equal(
    uploadContext(shot),
    "Attached image shot.png. It is at C:\\shots\\shot.png on this computer.",
  );
  // A text file from disk names its folder; a paste doesn't.
  const notes = textUpload("notes.md", "hi");
  notes.path = "C:\\docs\\notes.md";
  assert.match(
    uploadContext(notes) ?? "",
    /^Attached file notes\.md \(from C:\\docs\\notes\.md\):/,
  );
  // Its own name, whatever the extension.
  assert.equal(
    uploadFileName({ kind: "file", name: "archive.tar.gz", data: "" }),
    "archive.tar.gz",
  );
  assert.equal(uploadFileName({ kind: "file", name: "Makefile", data: "" }), "Makefile");
  assert.equal(badgeOf({ kind: "file", name: "song.mp3" }), "MP3");
});

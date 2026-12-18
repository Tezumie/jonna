import assert from "node:assert/strict";
import { test } from "node:test";
import { deflateRawSync } from "node:zlib";
import { openZip } from "./zipRead";

/** A ZIP of `files`, each deflated or stored. */
function zip(files: { name: string; text: string; stored?: boolean }[]): Uint8Array {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const name = encoder.encode(f.name);
    const raw = encoder.encode(f.text);
    const data = f.stored ? raw : new Uint8Array(deflateRawSync(raw));
    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(8, f.stored ? 0 : 8, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, raw.length, true);
    lv.setUint16(26, name.length, true);
    local.set(name, 30);
    const entry = new Uint8Array(46 + name.length);
    const cv = new DataView(entry.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(10, f.stored ? 0 : 8, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, raw.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    entry.set(name, 46);
    parts.push(local, data);
    central.push(entry);
    offset += local.length + data.length;
  }
  const size = central.reduce((n, c) => n + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, size, true);
  ev.setUint32(16, offset, true);
  const all = [...parts, ...central, end];
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of all) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

test("reads deflated and stored entries", async () => {
  const file = openZip(
    zip([
      { name: "word/document.xml", text: "<w:document>héllo</w:document>".repeat(50) },
      { name: "mimetype", text: "application/x", stored: true },
      { name: "folder/", text: "", stored: true },
    ]),
  );
  assert.ok(file);
  assert.deepEqual(file.names, ["word/document.xml", "mimetype"]);
  assert.equal(await file.text("mimetype"), "application/x");
  assert.equal((await file.text("word/document.xml"))?.length, 30 * 50);
  assert.equal(await file.read("missing.xml"), null);
});

test("what isn't a ZIP is told apart", () => {
  assert.equal(openZip(new TextEncoder().encode("plain text, not an archive at all")), null);
  assert.equal(openZip(new Uint8Array(4)), null);
});

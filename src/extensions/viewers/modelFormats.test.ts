import assert from "node:assert/strict";
import { test } from "node:test";
import {
  countLabel,
  gltfExternalUris,
  gltfIsSelfContained,
  gltfUriToRelativePath,
  gridFor,
  imageMime,
  isGlb,
  looksLikeText,
  missingDecoders,
  modelFormatOf,
  packGlb,
  parseMtlColors,
  readGltf,
  sizeLabel,
  sniffObj,
  summaryParts,
} from "./modelFormats";

const utf8 = (s: string) => new TextEncoder().encode(s);

test("format by extension", () => {
  assert.equal(modelFormatOf("C:\\models\\Ship.GLB"), "glb");
  assert.equal(modelFormatOf("/a/b/part.stl"), "stl");
  assert.equal(modelFormatOf("/a/b/readme"), null);
  assert.equal(modelFormatOf("/a/b/x.fbx"), null);
});

test(".obj: Wavefront text or a compiled object file", () => {
  assert.equal(sniffObj(utf8("# a cube\nv 0 0 0\nv 1 0 0\nv 1 1 0\nf 1 2 3\n")), "wavefront");
  assert.equal(sniffObj(utf8("\uFEFFmtllib cube.mtl\r\no cube\r\n")), "wavefront");
  // A COFF header for x64: machine 0x8664, then counts with NULs.
  const coff = new Uint8Array([0x64, 0x86, 0x03, 0x00, 0x5c, 0x1b, 0x2a, 0x66, 0, 0, 0, 0]);
  assert.equal(sniffObj(coff), "compiled");
  assert.equal(sniffObj(new Uint8Array(0)), "unknown");
  assert.equal(sniffObj(utf8("# only a comment\n")), "unknown");
  assert.equal(sniffObj(utf8("vertex soup, not a statement\n")), "unknown");
  assert.equal(looksLikeText(utf8("solid part\nfacet normal 0 0 1\n")), true);
  assert.equal(looksLikeText(new Uint8Array([80, 0, 0, 0, 12, 0])), false);
});

test(".mtl colors", () => {
  const colors = parseMtlColors(
    "# made by hand\nnewmtl red\nKd 1 0 0\nd 0.5\n\nnewmtl gray\nKd 0.25\nTr 0.2\nnewmtl odd\nKd spectral file.rfl\n",
  );
  assert.deepEqual(colors.get("red"), { r: 1, g: 0, b: 0, opacity: 0.5 });
  assert.deepEqual(colors.get("gray"), { r: 0.25, g: 0.25, b: 0.25, opacity: 0.8 });
  assert.deepEqual(colors.get("odd"), { r: 0.8, g: 0.8, b: 0.8, opacity: 1 });
  assert.equal(colors.size, 3);
});

test("glTF addresses: files beside the model only", () => {
  assert.equal(gltfUriToRelativePath("scene.bin"), "scene.bin");
  assert.equal(gltfUriToRelativePath("textures/base%20color.png?v=2"), "textures/base color.png");
  assert.equal(gltfUriToRelativePath("../shared/wood.jpg"), "../shared/wood.jpg");
  assert.equal(gltfUriToRelativePath("https://example.com/a.bin"), null);
  assert.equal(gltfUriToRelativePath("//server/share/a.bin"), null);
  assert.equal(gltfUriToRelativePath("\\\\server\\share\\a.bin"), null);
  assert.equal(gltfUriToRelativePath("C:/models/a.bin"), null);
  assert.equal(gltfUriToRelativePath("/etc/passwd"), null);
  const json = {
    buffers: [{ uri: "a.bin" }, { uri: "data:application/octet-stream;base64,AAAA" }],
    images: [{ uri: "a.png" }, { uri: "a.png" }, { uri: "http://x/y.png" }, { bufferView: 0 }],
  };
  assert.deepEqual(gltfExternalUris(json), {
    files: ["a.bin", "a.png"],
    unusable: ["http://x/y.png"],
  });
});

test("glTF: what can't be decoded", () => {
  assert.deepEqual(missingDecoders({}), []);
  assert.deepEqual(missingDecoders({ extensionsUsed: ["KHR_draco_mesh_compression"] }), [
    "Draco mesh compression",
  ]);
  // Meshopt and KTX2 only count when required: otherwise the file carries a fallback.
  assert.deepEqual(
    missingDecoders({ extensionsUsed: ["EXT_meshopt_compression", "KHR_texture_basisu"] }),
    [],
  );
  assert.deepEqual(
    missingDecoders({
      extensionsUsed: ["EXT_meshopt_compression", "KHR_texture_basisu"],
      extensionsRequired: ["EXT_meshopt_compression", "KHR_texture_basisu"],
    }),
    ["Meshopt compression", "KTX2 (Basis Universal) textures"],
  );
});

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

test("glTF with files packs into one binary glTF", () => {
  const json = {
    asset: { version: "2.0" },
    buffers: [
      { uri: "a.bin", byteLength: 6 },
      { uri: "data:application/octet-stream;base64,CQgH", byteLength: 3 },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 2, byteLength: 4 },
      { buffer: 1, byteLength: 3 },
    ],
    images: [{ uri: "tex.png" }, { uri: "data:image/png;base64,AAAA" }],
  };
  const text = utf8(JSON.stringify(json));
  assert.equal(isGlb(text), false);
  const parts = readGltf(text);
  assert.equal(gltfIsSelfContained(parts), false);
  const glb = packGlb(
    parts,
    new Map([
      ["a.bin", new Uint8Array([1, 2, 3, 4, 5, 6])],
      ["tex.png", PNG],
    ]),
  );
  assert.equal(isGlb(glb), true);
  assert.equal(glb.length % 4, 0);
  assert.equal(new DataView(glb.buffer).getUint32(8, true), glb.length);

  const back = readGltf(glb);
  assert.ok(back.bin);
  assert.equal(gltfIsSelfContained(back), true);
  const out = back.json as {
    buffers: { byteLength: number; uri?: string }[];
    bufferViews: { buffer: number; byteOffset: number; byteLength: number }[];
    images: { uri?: string; bufferView?: number; mimeType?: string }[];
  };
  assert.equal(out.buffers.length, 1);
  assert.equal(out.buffers[0]?.uri, undefined);
  assert.equal(out.buffers[0]?.byteLength, back.bin.length);
  const slice = (i: number) => {
    const view = out.bufferViews[i];
    assert.ok(view);
    assert.equal(view.buffer, 0);
    return Array.from(back.bin?.subarray(view.byteOffset, view.byteOffset + view.byteLength) ?? []);
  };
  assert.deepEqual(slice(0), [3, 4, 5, 6]);
  assert.deepEqual(slice(1), [9, 8, 7]);
  // The picture file is a buffer view now; the data: one stays as it was.
  assert.equal(out.images[0]?.uri, undefined);
  assert.equal(out.images[0]?.mimeType, "image/png");
  assert.deepEqual(slice(out.images[0]?.bufferView ?? -1), Array.from(PNG));
  assert.equal(out.images[1]?.uri, "data:image/png;base64,AAAA");
});

test("glTF: a binary file keeps its own buffer, a missing file is named", () => {
  const first = packGlb(
    readGltf(
      utf8(
        '{"buffers":[{"uri":"a.bin","byteLength":4}],"bufferViews":[{"buffer":0,"byteLength":4}]}',
      ),
    ),
    new Map([["a.bin", new Uint8Array([4, 3, 2, 1])]]),
  );
  // Now a binary glTF whose picture is a file beside it.
  const parts = readGltf(first);
  (parts.json as { images?: unknown }).images = [{ uri: "x.jpg" }];
  assert.equal(gltfIsSelfContained(parts), false);
  // Packing what is already whole changes nothing that matters.
  assert.deepEqual(
    Array.from(readGltf(packGlb(readGltf(first), new Map())).bin ?? []).slice(0, 4),
    [4, 3, 2, 1],
  );
  assert.throws(() => packGlb(parts, new Map()), /x\.jpg/);
  const again = readGltf(first);
  (again.json as { images?: unknown }).images = [{ uri: "x.jpg" }];
  const packed = readGltf(packGlb(again, new Map([["x.jpg", new Uint8Array([0xff, 0xd8, 0xff])]])));
  const out = packed.json as {
    bufferViews: { byteOffset: number; byteLength: number }[];
    images: { mimeType: string; bufferView: number }[];
  };
  assert.deepEqual(Array.from(packed.bin?.subarray(0, 4) ?? []), [4, 3, 2, 1]);
  assert.equal(out.images[0]?.mimeType, "image/jpeg");
  assert.equal(out.bufferViews[out.images[0]?.bufferView ?? -1]?.byteLength, 3);
});

test("glTF: damaged files say so", () => {
  assert.throws(() => readGltf(utf8("{ not json")), /valid JSON/);
  assert.throws(() => readGltf(utf8("[1,2]")), /valid JSON/);
  const cut = new Uint8Array(20);
  cut.set([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0, 20, 0, 0, 0, 200, 0, 0, 0, 0x4a, 0x53, 0x4f, 0x4e]);
  assert.throws(() => readGltf(cut), /cut short/);
  const old = new Uint8Array(12);
  old.set([0x67, 0x6c, 0x54, 0x46, 1, 0, 0, 0, 12, 0, 0, 0]);
  assert.throws(() => readGltf(old), /version 2/);
});

test("image types from bytes, then names", () => {
  assert.equal(imageMime(PNG, "wrong.jpg"), "image/png");
  assert.equal(imageMime(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), "a"), "image/jpeg");
  assert.equal(imageMime(utf8("RIFF0000WEBPVP8 "), "a"), "image/webp");
  assert.equal(imageMime(new Uint8Array(4), "a.JPEG"), "image/jpeg");
  assert.equal(imageMime(new Uint8Array(4), "a.webp"), "image/webp");
});

test("labels", () => {
  assert.equal(countLabel(1, "triangle"), "1 triangle");
  assert.equal(countLabel(1234567, "triangle"), "1,234,567 triangles");
  assert.equal(countLabel(0, "vertex", "vertices"), "0 vertices");
  assert.equal(sizeLabel(512), "512 B");
  assert.equal(sizeLabel(3 * 1024 * 1024), "3.0 MB");
  assert.deepEqual(
    summaryParts({
      format: "glTF binary",
      triangles: 12,
      vertices: 1000,
      materials: 1,
      animations: 2,
      bytes: 2048,
    }),
    ["glTF binary", "12 triangles", "1,000 vertices", "1 material", "2 animations", "2.0 KB"],
  );
  // A point cloud: no triangles, and its vertices are points.
  assert.deepEqual(
    summaryParts({
      format: "PLY",
      triangles: 0,
      vertices: 5,
      materials: 0,
      animations: 0,
      bytes: 9,
    }),
    ["PLY", "5 points", "9 B"],
  );
});

test("the grid reaches past the model in round cells", () => {
  for (const extent of [0.003, 0.7, 1, 2.4, 13, 250, 98765]) {
    const { size, divisions } = gridFor(extent);
    assert.ok(size >= extent * 2, `${extent}: ${size}`);
    assert.ok(size <= extent * 8, `${extent}: ${size}`);
    assert.equal(divisions % 2, 0);
    assert.ok(divisions >= 10 && divisions <= 40, `${extent}: ${divisions}`);
    const digit = Number((size / divisions).toExponential(0).charAt(0));
    assert.ok([1, 2, 5].includes(digit), `${extent}: cell ${size / divisions}`);
  }
  assert.deepEqual(gridFor(0), { size: 10, divisions: 10 });
  assert.deepEqual(gridFor(Number.NaN), { size: 10, divisions: 10 });
});

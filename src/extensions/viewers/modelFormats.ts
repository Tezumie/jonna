// The 3D model viewer's DOM-free parts: telling a Wavefront .obj from a compiled object file,
// packing a glTF and the files it points to into one binary glTF held in memory (so nothing is
// fetched), a .mtl's colors, and the labels of the info row.

export type ModelFormat = "glb" | "gltf" | "obj" | "stl" | "ply";

const FORMAT_BY_EXTENSION: Record<string, ModelFormat> = {
  ".glb": "glb",
  ".gltf": "gltf",
  ".obj": "obj",
  ".stl": "stl",
  ".ply": "ply",
};

const FORMAT_NAMES: Record<ModelFormat, string> = {
  glb: "glTF binary",
  gltf: "glTF",
  obj: "Wavefront OBJ",
  stl: "STL",
  ply: "PLY",
};

/** The format a path's extension names (null: not a model file). */
export function modelFormatOf(path: string): ModelFormat | null {
  const dot = path.lastIndexOf(".");
  return dot < 0 ? null : (FORMAT_BY_EXTENSION[path.slice(dot).toLowerCase()] ?? null);
}

export const modelFormatName = (format: ModelFormat): string => FORMAT_NAMES[format];

// ---- .obj: a Wavefront model or a compiled object file ----

const OBJ_STATEMENT =
  /^\s*(?:v|vn|vt|vp|f|l|p|o|g|s|mtllib|usemtl|usemap|cstype|deg|curv|surf)(?:\s|$)/m;

/**
 * What an `.obj` file is, from its first bytes: compilers (MSVC's COFF) use the extension too.
 * "wavefront": text with a model statement; "compiled": binary; "unknown": text without one
 * (empty, or only comments).
 */
export function sniffObj(bytes: Uint8Array): "wavefront" | "compiled" | "unknown" {
  const head = bytes.subarray(0, 64 * 1024);
  // Text has no NULs and next to no control characters; a COFF header has both at once.
  let control = 0;
  const probe = Math.min(head.length, 4096);
  for (let i = 0; i < probe; i++) {
    const b = head[i] ?? 0;
    if (b === 0) return "compiled";
    if (b < 9 || (b > 13 && b < 32)) control++;
  }
  if (probe > 0 && control / probe > 0.05) return "compiled";
  const text = new TextDecoder().decode(head);
  return OBJ_STATEMENT.test(text) ? "wavefront" : "unknown";
}

/** True when the bytes start like text (an ASCII STL or PLY): those cost far more memory to read. */
export function looksLikeText(bytes: Uint8Array): boolean {
  const probe = Math.min(bytes.length, 1024);
  for (let i = 0; i < probe; i++) {
    const b = bytes[i] ?? 0;
    if (b === 0 || b < 9 || (b > 13 && b < 32)) return false;
  }
  return probe > 0;
}

// ---- .mtl: diffuse colors ----

export interface MtlColor {
  /** Linear-light is not assumed: the values as written (0–1, sRGB by convention). */
  r: number;
  g: number;
  b: number;
  opacity: number;
}

/** The diffuse color (`Kd`) and opacity (`d`, or `Tr` inverted) of each material in a .mtl file. */
export function parseMtlColors(text: string): Map<string, MtlColor> {
  const out = new Map<string, MtlColor>();
  let current: MtlColor | null = null;
  const unit = (s: string | undefined): number | null => {
    const n = Number(s);
    return s !== undefined && Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : null;
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const space = line.search(/\s/);
    const key = (space < 0 ? line : line.slice(0, space)).toLowerCase();
    const rest = space < 0 ? "" : line.slice(space + 1).trim();
    if (key === "newmtl") {
      current = { r: 0.8, g: 0.8, b: 0.8, opacity: 1 };
      out.set(rest, current);
      continue;
    }
    if (!current) continue;
    const parts = rest.split(/\s+/);
    if (key === "kd") {
      // "Kd r" alone means a gray; "Kd spectral …" / "Kd xyz …" aren't numbers and are skipped.
      const r = unit(parts[0]);
      if (r === null) continue;
      current.r = r;
      current.g = unit(parts[1]) ?? r;
      current.b = unit(parts[2]) ?? r;
    } else if (key === "d") {
      const d = unit(parts[0] === "-halo" ? parts[1] : parts[0]);
      if (d !== null) current.opacity = d;
    } else if (key === "tr") {
      const t = unit(parts[0]);
      if (t !== null) current.opacity = 1 - t;
    }
  }
  return out;
}

// ---- glTF: one binary file in memory ----

type JsonObject = Record<string, unknown>;

const isObject = (v: unknown): v is JsonObject =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const objects = (v: unknown): JsonObject[] => (Array.isArray(v) ? v.filter(isObject) : []);
const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : [];

const GLB_MAGIC = 0x46546c67; // "glTF"
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

export interface GltfParts {
  json: JsonObject;
  /** A binary glTF's own buffer (its BIN chunk). */
  bin: Uint8Array | null;
}

function parseGltfJson(text: string): JsonObject {
  let json: unknown;
  try {
    json = JSON.parse(text.replace(/^﻿/, ""));
  } catch {
    throw new Error("This glTF file isn't valid JSON.");
  }
  if (!isObject(json)) throw new Error("This glTF file isn't valid JSON.");
  return json;
}

/** True when the bytes start with the binary glTF magic (a .gltf file is sometimes one). */
export function isGlb(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 12 &&
    bytes[0] === 0x67 &&
    bytes[1] === 0x6c &&
    bytes[2] === 0x54 &&
    bytes[3] === 0x46
  );
}

/** Splits a glTF file (binary or JSON text) into its JSON and its own binary buffer. */
export function readGltf(bytes: Uint8Array): GltfParts {
  if (!isGlb(bytes)) return { json: parseGltfJson(new TextDecoder().decode(bytes)), bin: null };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint32(4, true);
  if (version !== 2)
    throw new Error(`This is a glTF ${version} binary file; only version 2 can be shown.`);
  const end = Math.min(view.getUint32(8, true), bytes.length);
  let json: JsonObject | null = null;
  let bin: Uint8Array | null = null;
  let at = 12;
  while (at + 8 <= end) {
    const length = view.getUint32(at, true);
    const type = view.getUint32(at + 4, true);
    const start = at + 8;
    if (start + length > end) throw new Error("This glTF binary file is cut short.");
    if (type === CHUNK_JSON && !json)
      json = parseGltfJson(new TextDecoder().decode(bytes.subarray(start, start + length)));
    else if (type === CHUNK_BIN && !bin) bin = bytes.subarray(start, start + length);
    at = start + length + ((4 - (length % 4)) % 4);
  }
  if (!json) throw new Error("This glTF binary file has no JSON part.");
  return { json, bin };
}

const DECODERS: Record<string, string> = {
  KHR_draco_mesh_compression: "Draco mesh compression",
  EXT_meshopt_compression: "Meshopt compression",
  KHR_meshopt_compression: "Meshopt compression",
  KHR_texture_basisu: "KTX2 (Basis Universal) textures",
};

/**
 * The compression schemes this file can't be shown without (their decoders are WebAssembly
 * files, which aren't shipped). Draco counts wherever it's used: there's no fallback data.
 */
export function missingDecoders(json: JsonObject): string[] {
  const required = strings(json.extensionsRequired);
  const used = strings(json.extensionsUsed);
  const names = new Set<string>();
  for (const ext of required) {
    const name = DECODERS[ext];
    if (name) names.add(name);
  }
  if (used.includes("KHR_draco_mesh_compression"))
    names.add(DECODERS.KHR_draco_mesh_compression ?? "");
  names.delete("");
  return [...names];
}

const isDataUri = (uri: string): boolean => /^data:/i.test(uri);

/**
 * A glTF `uri` as a path relative to the model's folder; null when it isn't a file beside the
 * model (a web address, an absolute or network path).
 */
export function gltfUriToRelativePath(uri: string): string | null {
  if (/^[a-z][a-z0-9+.-]*:/i.test(uri)) return null;
  let path = uri.split(/[?#]/)[0] ?? uri;
  try {
    path = decodeURIComponent(path);
  } catch {
    // as written
  }
  if (!path || /^[\\/]/.test(path) || /^[a-z]:/i.test(path) || path.includes("\0")) return null;
  return path;
}

/** The files a glTF points to (each `uri` once), and the `uri`s that aren't files beside it. */
export function gltfExternalUris(json: JsonObject): { files: string[]; unusable: string[] } {
  const files = new Set<string>();
  const unusable = new Set<string>();
  for (const def of [...objects(json.buffers), ...objects(json.images)]) {
    const uri = def.uri;
    if (typeof uri !== "string" || isDataUri(uri)) continue;
    if (gltfUriToRelativePath(uri) === null) unusable.add(uri);
    else files.add(uri);
  }
  return { files: [...files], unusable: [...unusable] };
}

function decodeDataUri(uri: string): Uint8Array {
  const comma = uri.indexOf(",");
  if (comma < 0) throw new Error("A buffer in this glTF file has a damaged data: address.");
  const meta = uri.slice(5, comma);
  const body = uri.slice(comma + 1);
  if (!/;base64$/i.test(meta)) return new TextEncoder().encode(decodeURIComponent(body));
  let binary: string;
  try {
    binary = atob(body);
  } catch {
    throw new Error("A buffer in this glTF file has a damaged data: address.");
  }
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

/** An image's type from its first bytes, else from its name. */
export function imageMime(bytes: Uint8Array, name: string): string {
  const at = (i: number) => bytes[i] ?? 0;
  if (at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47) return "image/png";
  if (at(0) === 0xff && at(1) === 0xd8) return "image/jpeg";
  if (at(0) === 0x52 && at(1) === 0x49 && at(8) === 0x57 && at(9) === 0x45) return "image/webp";
  if (at(0) === 0xab && at(1) === 0x4b && at(2) === 0x54 && at(3) === 0x58) return "image/ktx2";
  if (at(4) === 0x66 && at(5) === 0x74 && at(6) === 0x79 && at(7) === 0x70) return "image/avif";
  const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "webp" || ext === "avif" || ext === "ktx2" || ext === "gif" || ext === "bmp")
    return `image/${ext}`;
  return "image/png";
}

const align8 = (n: number): number => (n + 7) & ~7;

/** True when a glTF needs nothing but its own bytes (a binary file is then passed on as it is). */
export function gltfIsSelfContained(parts: GltfParts): boolean {
  const buffers = objects(parts.json.buffers);
  if (buffers.length > 1 || buffers.some((b) => typeof b.uri === "string")) return false;
  if (buffers.length === 1 && !parts.bin) return false;
  return !objects(parts.json.images).some(
    (image) => typeof image.uri === "string" && !isDataUri(image.uri),
  );
}

/**
 * Packs a glTF and its files into one binary glTF: every buffer joined into the single binary
 * chunk (buffer views re-pointed), every image file stored in it as a buffer view. The loader
 * then needs no address at all. `files` holds the bytes of each `uri` of `gltfExternalUris`.
 * Changes `parts.json`.
 */
export function packGlb(parts: GltfParts, files: ReadonlyMap<string, Uint8Array>): Uint8Array {
  const { json } = parts;
  const chunks: { bytes: Uint8Array; offset: number }[] = [];
  let total = 0;
  const place = (bytes: Uint8Array): number => {
    const offset = align8(total);
    chunks.push({ bytes, offset });
    total = offset + bytes.length;
    return offset;
  };

  // Buffers first, each at an offset its views are moved by.
  const bufferOffsets: number[] = [];
  objects(json.buffers).forEach((buffer, index) => {
    const uri = buffer.uri;
    let bytes: Uint8Array;
    if (typeof uri === "string") {
      const found = isDataUri(uri) ? decodeDataUri(uri) : files.get(uri);
      if (!found) throw new Error(`"${uri}" (a buffer of this model) wasn't read.`);
      bytes = found;
    } else if (index === 0 && parts.bin) bytes = parts.bin;
    // A placeholder buffer (meshopt's fallback): no data, its views are never read.
    else bytes = new Uint8Array(0);
    bufferOffsets.push(place(bytes));
  });

  const moved = (def: JsonObject): void => {
    const from = typeof def.buffer === "number" ? def.buffer : 0;
    const base = bufferOffsets[from];
    if (base === undefined) throw new Error("This glTF file points to a buffer it doesn't have.");
    def.byteOffset = (typeof def.byteOffset === "number" ? def.byteOffset : 0) + base;
    def.buffer = 0;
  };
  const views = objects(json.bufferViews);
  for (const view of views) {
    moved(view);
    // Compressed views name their source buffer in the extension.
    if (isObject(view.extensions))
      for (const ext of Object.values(view.extensions))
        if (isObject(ext) && typeof ext.buffer === "number") moved(ext);
  }

  // Image files become buffer views (the loader shows those through blob: addresses itself).
  const allViews: unknown[] = Array.isArray(json.bufferViews) ? json.bufferViews : [];
  for (const image of objects(json.images)) {
    const uri = image.uri;
    if (typeof uri !== "string" || isDataUri(uri)) continue;
    const bytes = files.get(uri);
    if (!bytes) throw new Error(`"${uri}" (a picture of this model) wasn't read.`);
    const byteOffset = place(bytes);
    allViews.push({ buffer: 0, byteOffset, byteLength: bytes.length });
    image.bufferView = allViews.length - 1;
    if (typeof image.mimeType !== "string") image.mimeType = imageMime(bytes, uri);
    delete image.uri;
  }
  if (allViews.length > 0) json.bufferViews = allViews;

  const binLength = align8(total);
  if (binLength > 0) json.buffers = [{ byteLength: binLength }];
  else delete json.buffers;

  const text = new TextEncoder().encode(JSON.stringify(json));
  const jsonLength = (text.length + 3) & ~3;
  const size = 12 + 8 + jsonLength + (binLength > 0 ? 8 + binLength : 0);
  const out = new Uint8Array(size);
  const header = new DataView(out.buffer);
  header.setUint32(0, GLB_MAGIC, true);
  header.setUint32(4, 2, true);
  header.setUint32(8, size, true);
  header.setUint32(12, jsonLength, true);
  header.setUint32(16, CHUNK_JSON, true);
  out.set(text, 20);
  out.fill(0x20, 20 + text.length, 20 + jsonLength); // JSON is padded with spaces
  if (binLength > 0) {
    const binStart = 20 + jsonLength;
    header.setUint32(binStart, binLength, true);
    header.setUint32(binStart + 4, CHUNK_BIN, true);
    for (const chunk of chunks) out.set(chunk.bytes, binStart + 8 + chunk.offset);
  }
  return out;
}

// ---- Labels ----

export function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

/** "1,234 triangles", "1 triangle". */
export function countLabel(count: number, noun: string, plural = `${noun}s`): string {
  const digits = String(Math.max(0, Math.round(count))).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${digits} ${count === 1 ? noun : plural}`;
}

export interface ModelSummary {
  format: string;
  triangles: number;
  vertices: number;
  materials: number;
  animations: number;
  bytes: number;
}

/** The info row's parts, most telling first (a narrow window cuts the end). */
export function summaryParts(summary: ModelSummary): string[] {
  const parts = [summary.format];
  if (summary.triangles > 0) parts.push(countLabel(summary.triangles, "triangle"));
  parts.push(
    summary.triangles > 0
      ? countLabel(summary.vertices, "vertex", "vertices")
      : countLabel(summary.vertices, "point"),
  );
  if (summary.materials > 0) parts.push(countLabel(summary.materials, "material"));
  if (summary.animations > 0) parts.push(countLabel(summary.animations, "animation"));
  parts.push(sizeLabel(summary.bytes));
  return parts;
}

// ---- Scene helpers ----

/** One color channel of `over` drawn on `under` at `amount` (0–1). */
export const blendChannel = (under: number, over: number, amount: number): number =>
  under + (over - under) * amount;

/**
 * A ground grid for a model `extent` wide: a round cell size (1, 2 or 5 times a power of ten)
 * and enough cells to reach well past the model.
 */
export function gridFor(extent: number): { size: number; divisions: number } {
  if (!(extent > 0) || !Number.isFinite(extent)) return { size: 10, divisions: 10 };
  const rough = extent / 5;
  const power = 10 ** Math.floor(Math.log10(rough));
  const unit = rough / power;
  const cell = (unit < 1.5 ? 1 : unit < 3.5 ? 2 : unit < 7.5 ? 5 : 10) * power;
  // An even count keeps a line through the middle.
  const divisions = Math.max(10, 2 * Math.ceil((extent * 2.5) / cell / 2));
  return { size: cell * divisions, divisions };
}

// Binary data in a webview's messages (VS Code delivers an ArrayBuffer or a typed array posted
// either way as one). Between the page and the IDE a message is cloned and keeps them; between
// the IDE and an extension's code in Node it is a line of JSON, where a Uint8Array became
// `{"0":1,"1":2}` and an ArrayBuffer `{}`. So each side wraps them before the JSON and unwraps
// them after: `{ "$binary": "Uint8Array", "base64": "…" }`. DOM-free; works in Node, the page and
// a worker (`btoa` / `atob` are in all three).

/** The kinds carried: an ArrayBuffer, a DataView and the typed arrays. */
const VIEWS = {
  Int8Array,
  Uint8Array,
  Uint8ClampedArray,
  Int16Array,
  Uint16Array,
  Int32Array,
  Uint32Array,
  Float32Array,
  Float64Array,
  BigInt64Array,
  BigUint64Array,
} as const;
type ViewName = keyof typeof VIEWS;

const TAG = "$binary";
/** Deeper than any message's data: a cycle stops here instead of never. */
const MAX_DEPTH = 40;

interface Wrapped {
  [TAG]: ViewName | "ArrayBuffer" | "DataView";
  base64: string;
}

function toBase64(bytes: Uint8Array): string {
  let text = "";
  // In pieces: `String.fromCharCode(...bytes)` overflows the stack past ~100 000 bytes.
  for (let i = 0; i < bytes.length; i += 0x8000)
    text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

function fromBase64(base64: string): Uint8Array {
  const text = atob(base64);
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  return bytes;
}

/** The typed array's kind by what it is (a Node Buffer is a Uint8Array). */
function viewName(value: ArrayBufferView): ViewName | "DataView" | undefined {
  if (value instanceof DataView) return "DataView";
  for (const name of Object.keys(VIEWS) as ViewName[])
    if (value instanceof VIEWS[name]) return name;
  return undefined;
}

function wrap(value: ArrayBuffer | ArrayBufferView): Wrapped | undefined {
  if (value instanceof ArrayBuffer)
    return { [TAG]: "ArrayBuffer", base64: toBase64(new Uint8Array(value)) };
  const name = viewName(value);
  if (!name) return undefined;
  return {
    [TAG]: name,
    base64: toBase64(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)),
  };
}

function unwrap(value: Wrapped): unknown {
  let bytes: Uint8Array;
  try {
    bytes = fromBase64(value.base64);
  } catch {
    return value;
  }
  const kind = value[TAG];
  if (kind === "Uint8Array") return bytes;
  if (kind === "ArrayBuffer") return bytes.buffer;
  if (kind === "DataView") return new DataView(bytes.buffer);
  const View = VIEWS[kind];
  if (!View || bytes.byteLength % View.BYTES_PER_ELEMENT !== 0) return value;
  return new (View as unknown as new (buffer: ArrayBufferLike) => ArrayBufferView)(bytes.buffer);
}

const isWrapped = (value: object): value is Wrapped => {
  const v = value as Partial<Wrapped>;
  const kind = v[TAG];
  return (
    typeof kind === "string" &&
    typeof v.base64 === "string" &&
    (kind === "ArrayBuffer" || kind === "DataView" || Object.hasOwn(VIEWS, kind)) &&
    Object.keys(value).length === 2
  );
};

/** Walks arrays and plain objects; the same object comes back when nothing in it changed. */
function walk(value: unknown, leaf: (v: object) => unknown, depth: number): unknown {
  if (!value || typeof value !== "object" || depth > MAX_DEPTH) return value;
  const replaced = leaf(value);
  if (replaced !== undefined) return replaced;
  if (Array.isArray(value)) {
    let out: unknown[] | undefined;
    for (let i = 0; i < value.length; i++) {
      const item = walk(value[i], leaf, depth + 1);
      if (item !== value[i]) {
        out ??= value.slice();
        out[i] = item;
      }
    }
    return out ?? value;
  }
  const proto = Object.getPrototypeOf(value) as unknown;
  if (proto !== Object.prototype && proto !== null) return value;
  let out: Record<string, unknown> | undefined;
  for (const [key, item] of Object.entries(value)) {
    const next = walk(item, leaf, depth + 1);
    if (next !== item) {
      out ??= { ...(value as Record<string, unknown>) };
      out[key] = next;
    }
  }
  return out ?? value;
}

const canConvert = () => typeof btoa === "function" && typeof atob === "function";

/** `message` with its ArrayBuffers and typed arrays wrapped, ready to be written as JSON. */
export function encodeBinary(message: unknown): unknown {
  if (!canConvert()) return message;
  return walk(
    message,
    (v) => (v instanceof ArrayBuffer || ArrayBuffer.isView(v) ? wrap(v) : undefined),
    0,
  );
}

/** `message` as it was before `encodeBinary`: the wrapped ones are ArrayBuffers and typed arrays again. */
export function decodeBinary(message: unknown): unknown {
  if (!canConvert()) return message;
  return walk(message, (v) => (isWrapped(v) ? unwrap(v) : undefined), 0);
}

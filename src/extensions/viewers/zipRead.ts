// Reading files out of a ZIP held in memory (D472): Office documents are ZIPs of XML, and their
// viewers need a few of those files. The central directory gives each entry's place; an entry
// is stored as it is or deflated (the platform's DecompressionStream unpacks it). DOM-free.

export interface ZipFile {
  /** Entry names, as the archive spells them (forward slashes). */
  names: string[];
  /** The entry's bytes; null when the archive has no such entry. */
  read(name: string): Promise<Uint8Array | null>;
  /** The entry as UTF-8 text (a byte-order mark dropped). */
  text(name: string): Promise<string | null>;
}

interface Place {
  method: number;
  compressed: number;
  size: number;
  local: number;
}

/** The most one entry may unpack to (a ZIP of a few bytes can claim gigabytes). */
const MAX_ENTRY = 256 * 1024 * 1024;

async function inflateRaw(data: Uint8Array, limit: number): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart])
    .stream()
    .pipeThrough(new DecompressionStream("deflate-raw"));
  const reader = stream.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limit) {
      await reader.cancel();
      throw new Error("An entry of the archive unpacks to more than the viewer reads.");
    }
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** The ZIP's entries, or null when `bytes` isn't a ZIP. */
export function openZip(bytes: Uint8Array): ZipFile | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (o: number) => view.getUint16(o, true);
  const u32 = (o: number) => view.getUint32(o, true);
  // End of central directory: the last one within a comment's length of the end.
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557); i--) {
    if (u32(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  let count = u16(eocd + 10);
  let offset = u32(eocd + 16);
  // Zip64: the real numbers are in the record its locator (just before) points to.
  if (eocd >= 20 && u32(eocd - 20) === 0x07064b50) {
    const record = Number(view.getBigUint64(eocd - 12, true));
    if (record + 56 <= bytes.length && u32(record) === 0x06064b50) {
      count = Number(view.getBigUint64(record + 32, true));
      offset = Number(view.getBigUint64(record + 48, true));
    }
  }
  const places = new Map<string, Place>();
  const names: string[] = [];
  const decoder = new TextDecoder();
  let at = offset;
  for (let i = 0; i < count && at + 46 <= bytes.length; i++) {
    if (u32(at) !== 0x02014b50) break;
    const nameLength = u16(at + 28);
    const extraLength = u16(at + 30);
    const commentLength = u16(at + 32);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength)).replace(/\\/g, "/");
    let compressed = u32(at + 20);
    let size = u32(at + 24);
    let local = u32(at + 42);
    // Zip64 extra field (0x0001): the sizes and offset that didn't fit, in this order.
    let extra = at + 46 + nameLength;
    const extraEnd = extra + extraLength;
    while (extra + 4 <= extraEnd) {
      const id = u16(extra);
      const length = u16(extra + 2);
      if (id === 1) {
        let field = extra + 4;
        const next = () => {
          const value = Number(view.getBigUint64(field, true));
          field += 8;
          return value;
        };
        if (size === 0xffffffff && field + 8 <= extraEnd) size = next();
        if (compressed === 0xffffffff && field + 8 <= extraEnd) compressed = next();
        if (local === 0xffffffff && field + 8 <= extraEnd) local = next();
      }
      extra += 4 + length;
    }
    if (!name.endsWith("/")) {
      places.set(name, { method: u16(at + 10), compressed, size, local });
      names.push(name);
    }
    at += 46 + nameLength + extraLength + commentLength;
  }
  const read = async (name: string): Promise<Uint8Array | null> => {
    const place = places.get(name);
    if (!place) return null;
    if (place.size > MAX_ENTRY)
      throw new Error("An entry of the archive unpacks to more than the viewer reads.");
    const { local } = place;
    if (local + 30 > bytes.length || u32(local) !== 0x04034b50)
      throw new Error("The archive is damaged (an entry isn't where its list says).");
    const start = local + 30 + u16(local + 26) + u16(local + 28);
    const data = bytes.subarray(start, start + place.compressed);
    if (place.method === 0) return data;
    if (place.method === 8) return inflateRaw(data, MAX_ENTRY);
    throw new Error("An entry of the archive is packed in a way the viewer can't unpack.");
  };
  return {
    names,
    read,
    text: async (name) => {
      const data = await read(name);
      return data ? new TextDecoder().decode(data).replace(/^﻿/, "") : null;
    },
  };
}

// A small XML reader for the viewers (draw.io files), DOM-free: no DOMParser, so what reads
// with it runs under node:test too.

export interface XmlNode {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  /** The element's own text (not its children's). */
  text: string;
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  rarr: "→",
  larr: "←",
  copy: "©",
  reg: "®",
  deg: "°",
  times: "×",
  middot: "·",
  bull: "•",
  laquo: "«",
  raquo: "»",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
};

/** `&amp;`, `&#10;`, `&#x41;` and the common named entities as their characters. */
export function decodeEntities(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (whole, name: string) => {
    if (name.startsWith("#")) {
      const code =
        name[1] === "x" || name[1] === "X"
          ? Number.parseInt(name.slice(2), 16)
          : Number.parseInt(name.slice(1), 10);
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
        ? String.fromCodePoint(code)
        : "";
    }
    return ENTITIES[name] ?? ENTITIES[name.toLowerCase()] ?? whole;
  });
}

const isSpace = (ch: string | undefined): boolean =>
  ch === " " || ch === "\n" || ch === "\t" || ch === "\r";

/**
 * The document's root element. Tolerant (no validation, no DTD): elements, attributes, text,
 * CDATA; comments, processing instructions and a doctype are skipped. Throws when there is no
 * element at all.
 */
export function parseXml(source: string): XmlNode {
  const top: XmlNode = { name: "#document", attrs: {}, children: [], text: "" };
  const stack: XmlNode[] = [top];
  const current = (): XmlNode => stack[stack.length - 1] as XmlNode;
  const length = source.length;
  let i = 0;
  const skipPast = (marker: string, from: number): number => {
    const end = source.indexOf(marker, from);
    return end < 0 ? length : end + marker.length;
  };
  while (i < length) {
    const open = source.indexOf("<", i);
    if (open < 0) {
      current().text += decodeEntities(source.slice(i));
      break;
    }
    if (open > i) current().text += decodeEntities(source.slice(i, open));
    if (source.startsWith("<!--", open)) {
      i = skipPast("-->", open + 4);
    } else if (source.startsWith("<![CDATA[", open)) {
      const end = source.indexOf("]]>", open + 9);
      current().text += source.slice(open + 9, end < 0 ? length : end);
      i = end < 0 ? length : end + 3;
    } else if (source.startsWith("<?", open)) {
      i = skipPast("?>", open + 2);
    } else if (source.startsWith("<!", open)) {
      i = skipPast(">", open + 2);
    } else if (source.startsWith("</", open)) {
      if (stack.length > 1) stack.pop();
      i = skipPast(">", open + 2);
    } else {
      let j = open + 1;
      while (j < length && !isSpace(source[j]) && source[j] !== ">" && source[j] !== "/") j++;
      const node: XmlNode = { name: source.slice(open + 1, j), attrs: {}, children: [], text: "" };
      let selfClosing = false;
      while (j < length) {
        while (isSpace(source[j])) j++;
        const ch = source[j];
        if (ch === undefined) break;
        if (ch === ">") {
          j++;
          break;
        }
        if (ch === "/") {
          selfClosing = true;
          j++;
          continue;
        }
        const nameStart = j;
        while (
          j < length &&
          !isSpace(source[j]) &&
          source[j] !== "=" &&
          source[j] !== ">" &&
          source[j] !== "/"
        )
          j++;
        const name = source.slice(nameStart, j);
        while (isSpace(source[j])) j++;
        let value = "";
        if (source[j] === "=") {
          j++;
          while (isSpace(source[j])) j++;
          const quote = source[j];
          if (quote === '"' || quote === "'") {
            const end = source.indexOf(quote, j + 1);
            value = source.slice(j + 1, end < 0 ? length : end);
            j = end < 0 ? length : end + 1;
          } else {
            const valueStart = j;
            while (j < length && !isSpace(source[j]) && source[j] !== ">") j++;
            value = source.slice(valueStart, j);
          }
        }
        if (name) node.attrs[name] = decodeEntities(value);
      }
      if (!node.name) {
        // A stray "<": text.
        current().text += "<";
        i = open + 1;
        continue;
      }
      current().children.push(node);
      if (!selfClosing) stack.push(node);
      i = j;
    }
  }
  const root = top.children[0];
  if (!root) throw new Error("No XML element found.");
  return root;
}

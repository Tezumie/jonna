// What the diagram renderers (drawio.ts, excalidraw.ts) build their SVG from, DOM-free: escaped
// text, checked numbers and colors, paths, text, arrowheads. Nothing from a file reaches the
// markup except through these.
//
// Colors: one written in a file is data and is used as is. A default follows the page through
// CSS variables (--diagram-ink / -line / -fill / -surface, set by the viewer's stylesheet from
// the theme), so a diagram with default styling reads in dark and light themes.

/** Text for an SVG text node or attribute: escaped, without characters XML can't hold. */
export function escapeXml(text: string): string {
  let out = "";
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (ch === "&") out += "&amp;";
    else if (ch === "<") out += "&lt;";
    else if (ch === ">") out += "&gt;";
    else if (ch === '"') out += "&quot;";
    else if (code === 9 || code === 10 || code === 13) out += " ";
    // Control characters, lone surrogates and the two non-characters aren't XML.
    else if (code < 32 || (code >= 0xd800 && code <= 0xdfff) || code === 0xfffe || code === 0xffff)
      continue;
    else out += ch;
  }
  return out;
}

/** A number for an attribute: finite, two decimals at most. */
export function fmt(n: number): string {
  if (!Number.isFinite(n)) return "0";
  const r = Math.round(n * 100) / 100;
  return Object.is(r, -0) ? "0" : String(r);
}

/** A finite number from a file's value, else `fallback`. */
export function num(value: unknown, fallback = 0): number {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

const HEX_COLOR = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const FUNCTION_COLOR = /^(?:rgb|hsl)a?\([\d\s.,%/]+\)$/i;
const NAMED_COLOR = /^[a-z]{3,24}$/i;

/**
 * A color from the file when it's one we can put in a style attribute as is (hex, rgb / hsl with
 * numbers only, a color name); null for anything else. `light-dark(a, b)` gives its first color.
 */
export function safeColor(value: unknown): string | null {
  if (typeof value !== "string") return null;
  let v = value.trim();
  if (/^light-dark\(/i.test(v)) {
    const inner = v.slice(v.indexOf("(") + 1).trim();
    // A function color's own commas aren't the separator.
    const end = /^[a-z]+\(/i.test(inner) ? inner.indexOf(")") + 1 : inner.indexOf(",");
    v = end > 0 ? inner.slice(0, end).trim() : "";
  }
  if (HEX_COLOR.test(v) || FUNCTION_COLOR.test(v)) return v.toLowerCase();
  if (NAMED_COLOR.test(v) && !/^(none|default|inherit|initial|unset|revert)$/i.test(v))
    return v.toLowerCase();
  return null;
}

/** Red, green, blue (0–255) of a hex or functional RGB color; null for others (names, HSL). */
export function rgbOf(color: string): [number, number, number] | null {
  const c = color.trim().toLowerCase();
  if (c === "white") return [255, 255, 255];
  if (c === "black") return [0, 0, 0];
  if (HEX_COLOR.test(c)) {
    const hex = c.slice(1);
    const wide = hex.length <= 4 ? Array.from(hex, (d) => d + d).join("") : hex;
    return [0, 2, 4].map((i) => Number.parseInt(wide.slice(i, i + 2), 16)) as [
      number,
      number,
      number,
    ];
  }
  const parts = /^rgba?\(([^)]*)\)$/
    .exec(c)?.[1]
    ?.split(/[\s,/]+/)
    .filter(Boolean);
  if (!parts || parts.length < 3) return null;
  const channel = (p: string | undefined): number =>
    p?.endsWith("%") ? (num(p.slice(0, -1)) * 255) / 100 : num(p);
  return [channel(parts[0]), channel(parts[1]), channel(parts[2])];
}

/** Whether a color is dark enough that light text reads on it (unknown colors count as light). */
export function isDark(color: string): boolean {
  const rgb = rgbOf(color);
  if (!rgb) return false;
  return 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2] < 140;
}

/**
 * The text color for a fill the file chose, when the file names none: the fill is the file's, not
 * the theme's, so the theme's text color could vanish on it. Plain black or white by contrast.
 */
export function inkOn(fill: string): string {
  return isDark(fill) ? "white" : "black";
}

/** Defaults that follow the page (see the top of the file). */
export const INK = "var(--diagram-ink, currentColor)";
export const LINE = "var(--diagram-line, currentColor)";
export const FILL = "var(--diagram-fill, transparent)";
export const SURFACE = "var(--diagram-surface, transparent)";

/** Variables for a drawing on a background the file chose: the defaults contrast with it. */
export function backgroundVariables(background: string): string {
  const ink = inkOn(background);
  return `--diagram-ink:${ink};--diagram-line:${ink};--diagram-fill:${background};--diagram-surface:${background}`;
}

export interface Point {
  x: number;
  y: number;
}

/** Grows to hold everything drawn. */
export class Bounds {
  minX = Infinity;
  minY = Infinity;
  maxX = -Infinity;
  maxY = -Infinity;
  add(x: number, y: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x < this.minX) this.minX = x;
    if (y < this.minY) this.minY = y;
    if (x > this.maxX) this.maxX = x;
    if (y > this.maxY) this.maxY = y;
  }
  rect(x: number, y: number, w: number, h: number): void {
    this.add(x, y);
    this.add(x + w, y + h);
  }
  get empty(): boolean {
    return this.minX > this.maxX;
  }
}

/** The points as a path, corners rounded by `radius` (0: sharp). */
export function polylinePath(points: readonly Point[], radius = 0): string {
  const first = points[0];
  if (!first) return "";
  let d = `M${fmt(first.x)} ${fmt(first.y)}`;
  for (let i = 1; i < points.length; i++) {
    const p = points[i] as Point;
    const prev = points[i - 1] as Point;
    const next = points[i + 1];
    if (!next || radius <= 0) {
      d += ` L${fmt(p.x)} ${fmt(p.y)}`;
      continue;
    }
    const inLength = Math.hypot(p.x - prev.x, p.y - prev.y);
    const outLength = Math.hypot(next.x - p.x, next.y - p.y);
    const r = Math.min(radius, inLength / 2, outLength / 2);
    if (r < 0.5) {
      d += ` L${fmt(p.x)} ${fmt(p.y)}`;
      continue;
    }
    const a = {
      x: p.x - ((p.x - prev.x) / inLength) * r,
      y: p.y - ((p.y - prev.y) / inLength) * r,
    };
    const b = {
      x: p.x + ((next.x - p.x) / outLength) * r,
      y: p.y + ((next.y - p.y) / outLength) * r,
    };
    d += ` L${fmt(a.x)} ${fmt(a.y)} Q${fmt(p.x)} ${fmt(p.y)} ${fmt(b.x)} ${fmt(b.y)}`;
  }
  return d;
}

/** A smooth curve through the points (Catmull-Rom as cubic Béziers). */
export function curvePath(points: readonly Point[]): string {
  const first = points[0];
  if (!first) return "";
  if (points.length < 3) return polylinePath(points);
  let d = `M${fmt(first.x)} ${fmt(first.y)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)] as Point;
    const p1 = points[i] as Point;
    const p2 = points[i + 1] as Point;
    const p3 = points[Math.min(points.length - 1, i + 2)] as Point;
    const c1 = { x: p1.x + (p2.x - p0.x) / 6, y: p1.y + (p2.y - p0.y) / 6 };
    const c2 = { x: p2.x - (p3.x - p1.x) / 6, y: p2.y - (p3.y - p1.y) / 6 };
    d += ` C${fmt(c1.x)} ${fmt(c1.y)} ${fmt(c2.x)} ${fmt(c2.y)} ${fmt(p2.x)} ${fmt(p2.y)}`;
  }
  return d;
}

export interface TextBlock {
  lines: readonly string[];
  /** The anchor's x: the left edge, the middle or the right edge, by `anchor`. */
  x: number;
  /** The box the lines sit in, top and height (0: around `y`). */
  y: number;
  height: number;
  anchor: "start" | "middle" | "end";
  valign: "top" | "middle" | "bottom";
  size: number;
  /** Line height as a multiple of the size. */
  leading?: number;
  fill: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  mono?: boolean;
  /** A surface-colored outline behind the letters (labels lying on lines). */
  halo?: boolean;
  transform?: string;
}

/**
 * Lines of text: a group with the shared font and color, one <text> per line with a line break
 * between them in the markup, so the viewer's find sees separate lines and labels (never one
 * label's end joined to the next one's start).
 */
export function textElement(o: TextBlock): string {
  if (o.lines.length === 0) return "";
  const lineHeight = o.size * (o.leading ?? 1.2);
  const total = o.lines.length * lineHeight;
  const top =
    o.valign === "top"
      ? o.y
      : o.valign === "bottom"
        ? o.y + o.height - total
        : o.y + (o.height - total) / 2;
  // The baseline within a line: half the leading above the letters, then their ascent.
  const ascent = (lineHeight - o.size) / 2 + o.size * 0.82;
  const rows = o.lines
    .map((line, i) =>
      line.trim()
        ? `<text x="${fmt(o.x)}" y="${fmt(top + i * lineHeight + ascent)}">${escapeXml(line)}</text>\n`
        : "",
    )
    .join("");
  if (!rows) return "";
  const style = [
    `fill:${o.fill}`,
    ...(o.halo
      ? [`stroke:${SURFACE}`, "stroke-width:4px", "paint-order:stroke", "stroke-linejoin:round"]
      : ["stroke:none"]),
  ].join(";");
  return (
    `<g text-anchor="${o.anchor}" font-size="${fmt(o.size)}"` +
    (o.bold ? ' font-weight="bold"' : "") +
    (o.italic ? ' font-style="italic"' : "") +
    (o.underline ? ' text-decoration="underline"' : "") +
    (o.mono ? ' font-family="monospace"' : "") +
    (o.transform ? ` transform="${o.transform}"` : "") +
    ` style="${style}">${rows}</g>`
  );
}

/** A rough width of a line (no measuring without a page): average letter widths. */
export function estimateWidth(line: string, size: number, bold = false): number {
  return line.length * size * (bold ? 0.6 : 0.55);
}

/** The whole drawing: a viewBox around what was drawn, sized 1:1. */
export function svgDocument(
  parts: readonly string[],
  bounds: Bounds,
  o: { padding: number; background?: string | null; fontSize: number },
): { svg: string; width: number; height: number } {
  const x = bounds.empty ? 0 : Math.floor(bounds.minX - o.padding);
  const y = bounds.empty ? 0 : Math.floor(bounds.minY - o.padding);
  const width = bounds.empty ? 1 : Math.ceil(bounds.maxX + o.padding) - x;
  const height = bounds.empty ? 1 : Math.ceil(bounds.maxY + o.padding) - y;
  const background = o.background
    ? `<rect x="${x}" y="${y}" width="${width}" height="${height}" style="fill:${o.background};stroke:none"/>`
    : "";
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${x} ${y} ${width} ${height}" ` +
    `width="${width}" height="${height}" font-size="${o.fontSize}" stroke-linecap="round" stroke-linejoin="round"` +
    (o.background ? ` style="${backgroundVariables(o.background)}"` : "") +
    `>${background}${parts.join("")}</svg>`;
  return { svg, width, height };
}

/** The point a fraction (0…1) of the way along a line of points. */
export function pointAlong(points: readonly Point[], fraction: number): Point {
  const first = points[0] ?? { x: 0, y: 0 };
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1] as Point;
    const b = points[i] as Point;
    total += Math.hypot(b.x - a.x, b.y - a.y);
  }
  let left = total * Math.min(1, Math.max(0, fraction));
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1] as Point;
    const b = points[i] as Point;
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (left <= length && length > 0)
      return { x: a.x + ((b.x - a.x) * left) / length, y: a.y + ((b.y - a.y) * left) / length };
    left -= length;
  }
  return points[points.length - 1] ?? first;
}

export type ArrowKind = "none" | "classic" | "block" | "open" | "oval" | "diamond";

/**
 * An arrowhead with its tip at `tip`, pointing along (ux, uy). `inset`: how far back the line
 * should stop so it meets the head's back.
 */
export function arrowHead(
  kind: Exclude<ArrowKind, "none">,
  tip: Point,
  ux: number,
  uy: number,
  size: number,
  stroke: string,
  filled: boolean,
  strokeWidth: number,
): { markup: string; inset: number } {
  const half = size * 0.38;
  const at = (back: number, across: number): string =>
    `${fmt(tip.x - ux * back - uy * across)} ${fmt(tip.y - uy * back + ux * across)}`;
  const css = `fill:${filled ? stroke : SURFACE};stroke:${stroke};stroke-width:${fmt(strokeWidth)}px`;
  switch (kind) {
    case "classic":
      return {
        markup: `<path d="M${at(0, 0)} L${at(size, half)} L${at(size * 0.75, 0)} L${at(size, -half)} Z" style="${css}"/>`,
        inset: size * 0.75,
      };
    case "block":
      return {
        markup: `<path d="M${at(0, 0)} L${at(size, half)} L${at(size, -half)} Z" style="${css}"/>`,
        inset: size,
      };
    case "diamond":
      return {
        markup: `<path d="M${at(0, 0)} L${at(size / 2, half * 0.8)} L${at(size, 0)} L${at(size / 2, -half * 0.8)} Z" style="${css}"/>`,
        inset: size,
      };
    case "oval": {
      const r = size / 3;
      return {
        markup: `<ellipse cx="${fmt(tip.x - ux * r)}" cy="${fmt(tip.y - uy * r)}" rx="${fmt(r)}" ry="${fmt(r)}" style="${css}"/>`,
        inset: r * 2,
      };
    }
    default:
      return {
        markup: `<path d="M${at(size, half)} L${at(0, 0)} L${at(size, -half)}" style="fill:none;stroke:${stroke};stroke-width:${fmt(strokeWidth)}px"/>`,
        inset: 0,
      };
  }
}

const IMAGE_TYPES = "png|jpe?g|gif|webp|bmp|avif|svg\\+xml";
const EMBEDDED_IMAGE = new RegExp(`^data:image/(${IMAGE_TYPES})(;base64)?,([a-z0-9+/]+=*)$`, "i");

/**
 * A picture embedded in the file as a `data:image/…` URL in base64, normalized; null for links
 * (nothing is loaded from the network) and anything else. draw.io leaves ";base64" out, since
 * ";" separates its style's parts.
 */
export function imageHref(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const m = EMBEDDED_IMAGE.exec(value.trim());
  return m ? `data:image/${(m[1] as string).toLowerCase()};base64,${m[3]}` : null;
}

// The browser tab's annotate tool (D582), the part without a page or a window: what the bridge
// reports about a picked element is page data, so it is read field by field here, turned into
// the lines the chat shows and the text the model reads, and the part of a screenshot to cut out
// for its picture is worked out.

/** The tools of the bar under the page. */
export const ANNOTATE_TOOLS = [
  "select",
  "pen",
  "line",
  "arrow",
  "rect",
  "ellipse",
  "step",
  "text",
] as const;
export type AnnotateToolName = (typeof ANNOTATE_TOOLS)[number];

/** The shapes behind the bar's one shape button. */
export const ANNOTATE_SHAPES = ["line", "arrow", "rect", "ellipse", "step"] as const;
export type AnnotateShape = (typeof ANNOTATE_SHAPES)[number];
export const isAnnotateShape = (tool: string): tool is AnnotateShape =>
  (ANNOTATE_SHAPES as readonly string[]).includes(tool);

export const SHAPE_LABELS: Record<AnnotateShape, string> = {
  line: "Line",
  arrow: "Arrow",
  rect: "Rectangle",
  ellipse: "Ellipse",
  step: "Step",
};

/** Pen colors: [name, the token that holds it]. */
export const ANNOTATE_COLORS = [
  ["Orange", "--annotate-orange"],
  ["Red", "--annotate-red"],
  ["Blue", "--annotate-blue"],
  ["Green", "--annotate-green"],
  ["Black", "--annotate-black"],
  ["White", "--annotate-white"],
] as const;

/** Pen thicknesses: [name, pixels]. */
export const ANNOTATE_WIDTHS = [
  ["Thin", 2],
  ["Medium", 4],
  ["Thick", 7],
  ["Extra thick", 12],
] as const;

export interface PickedElement {
  tag: string;
  label: string;
  attrs: [string, string][];
  text: string;
  path: string;
  selector: string;
  styles: Record<string, string>;
  spacing: string;
  html: string;
  siblings: string;
  rect: { x: number; y: number; width: number; height: number };
  viewport: { width: number; height: number };
  url: string;
}

const text = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(0, max) : "");
const size = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const record = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/** A picked element as the bridge reported it; null when it isn't one. */
export function readPicked(value: unknown): PickedElement | null {
  const e = record(value);
  const tag = text(e.tag, 40).toLowerCase();
  if (!/^[a-z][a-z0-9-]*$/.test(tag)) return null;
  const rect = record(e.rect);
  const viewport = record(e.viewport);
  const styles: Record<string, string> = {};
  for (const [name, v] of Object.entries(record(e.styles)).slice(0, 40))
    if (typeof v === "string") styles[name.slice(0, 60)] = v.slice(0, 200);
  return {
    tag,
    label: text(e.label, 80) || tag,
    attrs: (Array.isArray(e.attrs) ? e.attrs : [])
      .slice(0, 20)
      .flatMap((a): [string, string][] =>
        Array.isArray(a) && typeof a[0] === "string" && typeof a[1] === "string"
          ? [[a[0].slice(0, 80), a[1].slice(0, 300)]]
          : [],
      ),
    text: text(e.text, 600),
    path: text(e.path, 400),
    selector: text(e.selector, 600),
    styles,
    spacing: text(e.spacing, 200),
    html: text(e.html, 2100),
    siblings: text(e.siblings, 1600),
    rect: { x: size(rect.x), y: size(rect.y), width: size(rect.width), height: size(rect.height) },
    viewport: { width: size(viewport.width), height: size(viewport.height) },
    url: text(e.url, 2000),
  };
}

const escapeAttr = (v: string): string => v.replace(/&/g, "&amp;").replace(/"/g, "&quot;");

/** The element's opening tag with its attributes, closed: `<h1 class="title" />`. */
export function elementTag(e: PickedElement): string {
  const attrs = e.attrs.map(([name, v]) => ` ${name}="${escapeAttr(v)}"`).join("");
  return `<${e.tag}${attrs} />`;
}

/** The lines the chat shows for a picked element. */
export function elementRows(e: PickedElement): [string, string][] {
  const rows: [string, string][] = [["Element", elementTag(e)]];
  if (e.spacing) rows.push(["Spacing", e.spacing]);
  if (e.text) rows.push(["Text", e.text]);
  if (e.selector) rows.push(["Selector", e.selector]);
  const box = `${Math.round(e.rect.width)} × ${Math.round(e.rect.height)}`;
  rows.push(["Size", box]);
  if (e.url) rows.push(["Page", e.url]);
  return rows;
}

/** The element as text for the model. */
export function elementText(e: PickedElement): string {
  const attrs = e.attrs.map(([name, v]) => ` ${name}="${escapeAttr(v)}"`).join("");
  const part = (name: string, value: string) => (value ? `  <${name}>${value}</${name}>` : "");
  return [
    `<element tag="${e.tag}"${attrs}>`,
    part("text", JSON.stringify(e.text)),
    part("path", e.path),
    part("selector", e.selector),
    part("styles", JSON.stringify(e.styles)),
    part("spacing", e.spacing),
    part("html", e.html),
    part("siblings", e.siblings),
    "</element>",
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * The part of a screenshot (`shot` pixels, showing a viewport of `viewport` CSS pixels) that
 * holds an element's `rect`, with `pad` CSS pixels around it. Null when the element isn't in
 * the picture (scrolled away, no size): the whole picture is used then.
 */
export function elementRegion(
  rect: PickedElement["rect"],
  viewport: PickedElement["viewport"],
  shot: { width: number; height: number },
  pad = 12,
): { x: number; y: number; w: number; h: number } | null {
  if (viewport.width <= 0 || viewport.height <= 0) return null;
  const sx = shot.width / viewport.width;
  const sy = shot.height / viewport.height;
  const left = Math.max(0, rect.x - pad);
  const top = Math.max(0, rect.y - pad);
  const right = Math.min(viewport.width, rect.x + rect.width + pad);
  const bottom = Math.min(viewport.height, rect.y + rect.height + pad);
  if (right - left < 2 || bottom - top < 2) return null;
  return { x: left * sx, y: top * sy, w: (right - left) * sx, h: (bottom - top) * sy };
}

/** What the tool in the page says of itself. */
export interface AnnotateState {
  marks: number;
  shapes: number;
  undo: boolean;
  redo: boolean;
  /** The selected shape's color and thickness. */
  selected: { color: string; width: number } | null;
}

export function readAnnotateState(value: unknown): AnnotateState {
  const m = record(value);
  const s = m.selected === null || m.selected === undefined ? null : record(m.selected);
  return {
    marks: Math.max(0, Math.floor(size(m.marks))),
    shapes: Math.max(0, Math.floor(size(m.shapes))),
    undo: m.undo === true,
    redo: m.redo === true,
    selected: s ? { color: text(s.color, 20), width: size(s.width) } : null,
  };
}

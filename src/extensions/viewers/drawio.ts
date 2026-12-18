// draw.io files (.drawio / .dio) as SVG, DOM-free and tested: an mxfile's pages (plain
// <mxGraphModel> or compressed: base64 → raw deflate → URL-decoded), each drawn as one SVG string.
// A simplified drawing of our own, not draw.io's renderer: the common shapes, styles, labels (HTML
// labels reduced to text, never markup) and connectors (straight, waypoints, an elbow route for
// orthogonal ones). The SVG is built with diagramSvg.ts: escaped text, checked numbers and
// colors only (what a file doesn't color follows the theme, see there).
import {
  type ArrowKind,
  arrowHead,
  Bounds,
  curvePath,
  estimateWidth,
  FILL,
  fmt,
  INK,
  imageHref,
  inkOn,
  LINE,
  num,
  type Point,
  pointAlong,
  polylinePath,
  safeColor,
  svgDocument,
  textElement,
} from "./diagramSvg";
import { decodeEntities, parseXml, type XmlNode } from "./xml";

const child = (node: XmlNode, name: string): XmlNode | undefined =>
  node.children.find((c) => c.name === name);

// ---- The file: pages, compressed or not ----

export interface DiagramPage {
  name: string;
  svg: string;
  width: number;
  height: number;
  shapes: number;
  connectors: number;
}

/** A compressed page's XML: base64 → raw deflate → URL-decoded. */
export async function inflateDiagram(data: string): Promise<string> {
  let binary: string;
  try {
    binary = atob(data.replace(/\s+/g, ""));
  } catch {
    throw new Error("The page's data isn't base64.");
  }
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  let inflated: string;
  try {
    const stream = new Blob([bytes as BlobPart])
      .stream()
      .pipeThrough(new DecompressionStream("deflate-raw"));
    inflated = await new Response(stream).text();
  } catch {
    throw new Error("The page's compressed data can't be read.");
  }
  try {
    return decodeURIComponent(inflated);
  } catch {
    return inflated;
  }
}

/** Every page of an mxfile (or a bare <mxGraphModel>) drawn. Throws when it isn't one. */
export async function drawioPages(text: string): Promise<DiagramPage[]> {
  const root = parseXml(text);
  if (root.name === "mxGraphModel") return [{ name: "Page 1", ...renderDrawioModel(root) }];
  if (root.name !== "mxfile") throw new Error("Not a draw.io file (no <mxfile>).");
  const pages: DiagramPage[] = [];
  for (const diagram of root.children) {
    if (diagram.name !== "diagram") continue;
    const name = diagram.attrs.name?.trim() || `Page ${pages.length + 1}`;
    let model = child(diagram, "mxGraphModel");
    if (!model) {
      const data = diagram.text.trim();
      if (!data) continue;
      const inner = parseXml(await inflateDiagram(data));
      if (inner.name !== "mxGraphModel") throw new Error(`Page "${name}" holds no diagram.`);
      model = inner;
    }
    pages.push({ name, ...renderDrawioModel(model) });
  }
  if (pages.length === 0) throw new Error("The file has no pages.");
  return pages;
}

// ---- The model: cells, styles, geometry ----

interface Style {
  /** Tokens without a value ("ellipse", "text", "swimlane"…). */
  names: Set<string>;
  values: Map<string, string>;
}

function parseStyle(style: string | undefined): Style {
  const out: Style = { names: new Set(), values: new Map() };
  for (const part of (style ?? "").split(";")) {
    const token = part.trim();
    if (!token) continue;
    const eq = token.indexOf("=");
    if (eq < 0) out.names.add(token);
    else out.values.set(token.slice(0, eq), token.slice(eq + 1));
  }
  return out;
}

interface Geometry {
  x: number;
  y: number;
  width: number;
  height: number;
  relative: boolean;
  sourcePoint: Point | null;
  targetPoint: Point | null;
  offset: Point | null;
  points: Point[];
}

interface Cell {
  id: string;
  value: string;
  style: Style;
  vertex: boolean;
  edge: boolean;
  parent: string;
  source: string;
  target: string;
  visible: boolean;
  collapsed: boolean;
  geometry: Geometry | null;
  children: Cell[];
}

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const pointOf = (node: XmlNode): Point => ({ x: num(node.attrs.x), y: num(node.attrs.y) });

function geometryOf(cell: XmlNode): Geometry | null {
  const node = child(cell, "mxGeometry");
  if (!node) return null;
  const geometry: Geometry = {
    x: num(node.attrs.x),
    y: num(node.attrs.y),
    width: Math.max(0, num(node.attrs.width)),
    height: Math.max(0, num(node.attrs.height)),
    relative: node.attrs.relative === "1",
    sourcePoint: null,
    targetPoint: null,
    offset: null,
    points: [],
  };
  for (const part of node.children) {
    if (part.name === "mxPoint") {
      if (part.attrs.as === "sourcePoint") geometry.sourcePoint = pointOf(part);
      else if (part.attrs.as === "targetPoint") geometry.targetPoint = pointOf(part);
      else if (part.attrs.as === "offset") geometry.offset = pointOf(part);
    } else if (part.name === "Array" && part.attrs.as === "points") {
      for (const p of part.children) if (p.name === "mxPoint") geometry.points.push(pointOf(p));
    }
  }
  return geometry;
}

/** The model's cells by id, in document order (which is drawing order). */
function readCells(model: XmlNode): Map<string, Cell> {
  const cells = new Map<string, Cell>();
  const root = child(model, "root");
  for (const node of root?.children ?? []) {
    // <UserObject> / <object> wrap a cell: the id and label are theirs.
    const wrapper = node.name === "mxCell" ? null : node;
    const cellNode = wrapper ? child(wrapper, "mxCell") : node;
    if (!cellNode) continue;
    const id = (wrapper ?? cellNode).attrs.id ?? "";
    if (!id || cells.has(id)) continue;
    cells.set(id, {
      id,
      value: wrapper ? (wrapper.attrs.label ?? "") : (cellNode.attrs.value ?? ""),
      style: parseStyle(cellNode.attrs.style),
      vertex: cellNode.attrs.vertex === "1",
      edge: cellNode.attrs.edge === "1",
      parent: cellNode.attrs.parent ?? "",
      source: cellNode.attrs.source ?? "",
      target: cellNode.attrs.target ?? "",
      visible: cellNode.attrs.visible !== "0",
      collapsed: cellNode.attrs.collapsed === "1",
      geometry: geometryOf(cellNode),
      children: [],
    });
  }
  for (const cell of cells.values()) cells.get(cell.parent)?.children.push(cell);
  return cells;
}

type Shape =
  | "rect"
  | "ellipse"
  | "rhombus"
  | "triangle"
  | "hexagon"
  | "cylinder"
  | "parallelogram"
  | "trapezoid"
  | "cloud"
  | "document"
  | "process"
  | "note"
  | "actor"
  | "line"
  | "text"
  | "image"
  | "swimlane"
  | "group";

const SHAPE_NAMES: Record<string, Shape> = {
  ellipse: "ellipse",
  doubleEllipse: "ellipse",
  rhombus: "rhombus",
  triangle: "triangle",
  hexagon: "hexagon",
  cylinder: "cylinder",
  cylinder2: "cylinder",
  cylinder3: "cylinder",
  datastore: "cylinder",
  parallelogram: "parallelogram",
  trapezoid: "trapezoid",
  cloud: "cloud",
  document: "document",
  process: "process",
  note: "note",
  note2: "note",
  actor: "actor",
  umlActor: "actor",
  line: "line",
  text: "text",
  edgeLabel: "text",
  image: "image",
  icon: "image",
  swimlane: "swimlane",
  group: "group",
  "mxgraph.flowchart.decision": "rhombus",
  "mxgraph.flowchart.database": "cylinder",
  "mxgraph.flowchart.document": "document",
  "mxgraph.flowchart.data": "parallelogram",
  "mxgraph.flowchart.start_1": "ellipse",
  "mxgraph.flowchart.start_2": "ellipse",
  "mxgraph.flowchart.on-page_reference": "ellipse",
  "mxgraph.flowchart.predefined_process": "process",
  "mxgraph.flowchart.preparation": "hexagon",
  "mxgraph.flowchart.manual_operation": "trapezoid",
  "mxgraph.basic.cloud_callout": "cloud",
};

/** The shape a style asks for; what we don't draw is a rectangle. */
function shapeOf(style: Style): Shape {
  const named = style.values.get("shape");
  if (named) {
    const known = SHAPE_NAMES[named];
    if (known) return known;
  }
  for (const name of style.names) {
    const known = SHAPE_NAMES[name];
    if (known) return known;
  }
  return "rect";
}

const flag = (style: Style, key: string, fallback = false): boolean => {
  const v = style.values.get(key);
  return v === undefined ? fallback : v === "1";
};

/** A style's color: the file's, `none`, or the default (also for draw.io's "default"). */
function colorOf(style: Style, key: string, fallback: string): string {
  const raw = style.values.get(key);
  if (raw === undefined) return fallback;
  if (raw.trim().toLowerCase() === "none") return "none";
  return safeColor(raw) ?? fallback;
}

/** An HTML label as plain lines: breaks and blocks become line breaks, tags go, entities decode. */
export function htmlToText(html: string): string {
  const text = html
    .replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/?(div|p|li|h[1-6]|tr|ul|ol|table|blockquote|pre)\b[^>]*>/gi, "\n")
    .replace(/<\/t[dh]\s*>/gi, " ")
    .replace(/<[^>]*>/g, "");
  return decodeEntities(text)
    .split("\n")
    .map((line) => line.replace(/[\s ]+/g, " ").trim())
    .filter(Boolean)
    .join("\n")
    .trim();
}

function labelOf(cell: Cell): string {
  if (!cell.value) return "";
  return flag(cell.style, "html")
    ? htmlToText(cell.value)
    : cell.value.replace(/\r\n?/g, "\n").trim();
}

/** Greedy word wrap by estimated width. */
function wrapLines(text: string, width: number, size: number, bold: boolean): string[] {
  const out: string[] = [];
  for (const line of text.split("\n")) {
    if (estimateWidth(line, size, bold) <= width) {
      out.push(line);
      continue;
    }
    let current = "";
    for (const word of line.split(" ")) {
      const next = current ? `${current} ${word}` : word;
      if (current && estimateWidth(next, size, bold) > width) {
        out.push(current);
        current = word;
      } else current = next;
    }
    if (current) out.push(current);
  }
  return out;
}

// ---- Drawing ----

const ORTHOGONAL_STYLES = new Set([
  "orthogonalEdgeStyle",
  "elbowEdgeStyle",
  "entityRelationEdgeStyle",
  "segmentEdgeStyle",
  "isometricEdgeStyle",
]);

type Side = "n" | "e" | "s" | "w";

class PageRenderer {
  private readonly parts: string[] = [];
  private readonly bounds = new Bounds();
  private readonly rects = new Map<string, Rect | null>();
  private readonly routes = new Map<string, Point[] | null>();
  private shapes = 0;
  private connectors = 0;

  constructor(private readonly cells: Map<string, Cell>) {}

  render(background: string | null): Omit<DiagramPage, "name"> {
    const seen = new Set<string>();
    const visit = (cell: Cell, depth: number): void => {
      if (seen.has(cell.id) || depth > 64 || !cell.visible) return;
      seen.add(cell.id);
      if (cell.edge) this.drawEdge(cell);
      else if (cell.vertex) this.drawVertex(cell);
      if (cell.collapsed) return;
      for (const c of cell.children) visit(c, depth + 1);
    };
    for (const cell of this.cells.values()) if (!this.cells.has(cell.parent)) visit(cell, 0);
    const doc = svgDocument(this.parts, this.bounds, { padding: 16, background, fontSize: 12 });
    return { ...doc, shapes: this.shapes, connectors: this.connectors };
  }

  /** Where a cell's children are measured from: its own corner, or its container's. */
  private origin(id: string, depth = 0): Point {
    const cell = this.cells.get(id);
    if (!cell || depth > 64) return { x: 0, y: 0 };
    const rect = cell.vertex ? this.rect(cell, depth + 1) : null;
    return rect ? { x: rect.x, y: rect.y } : this.origin(cell.parent, depth + 1);
  }

  /** A vertex's rectangle on the page (children are placed relative to their container). */
  private rect(cell: Cell, depth = 0): Rect | null {
    const known = this.rects.get(cell.id);
    if (known !== undefined) return known;
    const g = cell.geometry;
    const parent = this.cells.get(cell.parent);
    let rect: Rect | null = null;
    if (g && cell.vertex && !parent?.edge && depth <= 64) {
      // Set first: a cycle of parents ends here.
      this.rects.set(cell.id, null);
      const container = parent?.vertex ? this.rect(parent, depth + 1) : null;
      if (g.relative && container) {
        rect = {
          x: container.x + g.x * container.width + (g.offset?.x ?? 0),
          y: container.y + g.y * container.height + (g.offset?.y ?? 0),
          width: g.width,
          height: g.height,
        };
      } else {
        const o = this.origin(cell.parent, depth + 1);
        rect = { x: o.x + g.x, y: o.y + g.y, width: g.width, height: g.height };
      }
    }
    this.rects.set(cell.id, rect);
    return rect;
  }

  private hidden(cell: Cell): boolean {
    let at: Cell | undefined = cell;
    for (let depth = 0; at && depth < 64; depth++) {
      if (!at.visible) return true;
      const parent = this.cells.get(at.parent);
      if (parent?.collapsed) return true;
      at = parent;
    }
    return false;
  }

  // ---- Vertices ----

  private drawVertex(cell: Cell): void {
    const parent = this.cells.get(cell.parent);
    if (parent?.edge) {
      this.drawEdgeLabelCell(cell, parent);
      return;
    }
    const r = this.rect(cell);
    if (!r) return;
    const style = cell.style;
    const shape = shapeOf(style);
    const boxless = shape === "text" || shape === "group" || shape === "image";
    const fill = colorOf(style, "fillColor", boxless || shape === "line" ? "none" : FILL);
    const stroke = colorOf(style, "strokeColor", boxless ? "none" : shape === "actor" ? INK : LINE);
    const strokeWidth = Math.min(40, Math.max(0, num(style.values.get("strokeWidth"), 1)));
    const paint = this.paint(fill, stroke, strokeWidth, style);
    const body = this.shapeMarkup(shape, r, style, paint, fill);
    const label = this.vertexLabel(cell, shape, r, fill);
    if (!body && !label) return;
    if (shape !== "group") this.shapes++;
    const rotation = num(style.values.get("rotation"));
    const opacity = Math.min(100, Math.max(0, num(style.values.get("opacity"), 100)));
    const attrs =
      (rotation
        ? ` transform="rotate(${fmt(rotation)} ${fmt(r.x + r.width / 2)} ${fmt(r.y + r.height / 2)})"`
        : "") + (opacity < 100 ? ` opacity="${fmt(opacity / 100)}"` : "");
    this.parts.push(`<g${attrs}>${body}${label}</g>`);
    if (rotation) {
      // A rotated box reaches at most its diagonal from its center.
      const reach = Math.hypot(r.width, r.height) / 2;
      this.bounds.rect(r.x + r.width / 2 - reach, r.y + r.height / 2 - reach, reach * 2, reach * 2);
    } else this.bounds.rect(r.x, r.y, r.width, r.height);
  }

  /** The fill / stroke style shared by a shape's elements. */
  private paint(fill: string, stroke: string, strokeWidth: number, style: Style): string {
    let css = `fill:${fill};stroke:${stroke};stroke-width:${fmt(strokeWidth)}px`;
    if (flag(style, "dashed")) css += `;stroke-dasharray:${this.dashes(style, strokeWidth)}`;
    return css;
  }

  private dashes(style: Style, strokeWidth: number): string {
    const pattern = style.values.get("dashPattern") ?? "";
    const lengths = /^[\d.\s]+$/.test(pattern)
      ? pattern
          .trim()
          .split(/\s+/)
          .map((n) => num(n, 3))
          .slice(0, 8)
      : [3, 3];
    const scale = Math.max(1, strokeWidth);
    return lengths.map((n) => fmt(Math.max(0.5, n) * scale)).join(" ");
  }

  private shapeMarkup(shape: Shape, r: Rect, style: Style, paint: string, fill: string): string {
    const { x, y, width: w, height: h } = r;
    const s = ` style="${paint}"`;
    const open = ` style="${paint};fill:none"`;
    const poly = (points: Array<[number, number]>): string =>
      `<polygon points="${points.map(([px, py]) => `${fmt(px)},${fmt(py)}`).join(" ")}"${s}/>`;
    switch (shape) {
      case "group":
        return "";
      case "text": {
        // Only a box when the file gives it a fill or a border.
        if (!style.values.has("fillColor") && !style.values.has("strokeColor")) return "";
        return `<rect x="${fmt(x)}" y="${fmt(y)}" width="${fmt(w)}" height="${fmt(h)}"${s}/>`;
      }
      case "ellipse":
        return `<ellipse cx="${fmt(x + w / 2)}" cy="${fmt(y + h / 2)}" rx="${fmt(w / 2)}" ry="${fmt(h / 2)}"${s}/>`;
      case "rhombus":
        return poly([
          [x + w / 2, y],
          [x + w, y + h / 2],
          [x + w / 2, y + h],
          [x, y + h / 2],
        ]);
      case "triangle": {
        const direction = style.values.get("direction") ?? "east";
        if (direction === "north")
          return poly([
            [x, y + h],
            [x + w / 2, y],
            [x + w, y + h],
          ]);
        if (direction === "south")
          return poly([
            [x, y],
            [x + w, y],
            [x + w / 2, y + h],
          ]);
        if (direction === "west")
          return poly([
            [x + w, y],
            [x, y + h / 2],
            [x + w, y + h],
          ]);
        return poly([
          [x, y],
          [x + w, y + h / 2],
          [x, y + h],
        ]);
      }
      case "hexagon": {
        const inset = Math.min(w / 2, w * 0.25);
        return poly([
          [x + inset, y],
          [x + w - inset, y],
          [x + w, y + h / 2],
          [x + w - inset, y + h],
          [x + inset, y + h],
          [x, y + h / 2],
        ]);
      }
      case "parallelogram": {
        const inset = Math.min(w / 2, w * 0.2);
        return poly([
          [x + inset, y],
          [x + w, y],
          [x + w - inset, y + h],
          [x, y + h],
        ]);
      }
      case "trapezoid": {
        const inset = Math.min(w / 2, w * 0.2);
        return poly([
          [x + inset, y],
          [x + w - inset, y],
          [x + w, y + h],
          [x, y + h],
        ]);
      }
      case "cylinder": {
        const ry = Math.min(h / 4, Math.max(4, w * 0.12));
        const rx = w / 2;
        return (
          `<path d="M${fmt(x)} ${fmt(y + ry)} A${fmt(rx)} ${fmt(ry)} 0 0 1 ${fmt(x + w)} ${fmt(y + ry)} ` +
          `V${fmt(y + h - ry)} A${fmt(rx)} ${fmt(ry)} 0 0 1 ${fmt(x)} ${fmt(y + h - ry)} Z"${s}/>` +
          `<path d="M${fmt(x)} ${fmt(y + ry)} A${fmt(rx)} ${fmt(ry)} 0 0 0 ${fmt(x + w)} ${fmt(y + ry)}"${open}/>`
        );
      }
      case "cloud": {
        const at = (ux: number, uy: number): string => `${fmt(x + ux * w)} ${fmt(y + uy * h)}`;
        return (
          `<path d="M${at(0.22, 0.88)} C${at(0.02, 0.88)} ${at(0, 0.52)} ${at(0.16, 0.48)} ` +
          `C${at(0.1, 0.2)} ${at(0.38, 0.06)} ${at(0.5, 0.24)} ` +
          `C${at(0.6, 0.03)} ${at(0.9, 0.12)} ${at(0.84, 0.42)} ` +
          `C${at(1.02, 0.46)} ${at(1, 0.88)} ${at(0.8, 0.88)} Z"${s}/>`
        );
      }
      case "document": {
        const wave = y + h * 0.86;
        return (
          `<path d="M${fmt(x)} ${fmt(y)} H${fmt(x + w)} V${fmt(wave)} ` +
          `Q${fmt(x + w * 0.75)} ${fmt(y + h * 0.7)} ${fmt(x + w / 2)} ${fmt(wave)} ` +
          `T${fmt(x)} ${fmt(wave)} Z"${s}/>`
        );
      }
      case "process": {
        const inset = Math.min(w / 2, w * 0.1);
        return (
          `<rect x="${fmt(x)}" y="${fmt(y)}" width="${fmt(w)}" height="${fmt(h)}"${s}/>` +
          `<path d="M${fmt(x + inset)} ${fmt(y)} V${fmt(y + h)} M${fmt(x + w - inset)} ${fmt(y)} V${fmt(y + h)}"${open}/>`
        );
      }
      case "note": {
        const fold = Math.min(w, h, 15);
        const outline = poly([
          [x, y],
          [x + w - fold, y],
          [x + w, y + fold],
          [x + w, y + h],
          [x, y + h],
        ]);
        return `${outline}<path d="M${fmt(x + w - fold)} ${fmt(y)} V${fmt(y + fold)} H${fmt(x + w)}"${open}/>`;
      }
      case "actor": {
        const cx = x + w / 2;
        const head = Math.min(w / 2, h / 6);
        const neck = y + head * 2;
        const hip = y + h * 0.66;
        return (
          `<ellipse cx="${fmt(cx)}" cy="${fmt(y + head)}" rx="${fmt(head)}" ry="${fmt(head)}"${s}/>` +
          `<path d="M${fmt(cx)} ${fmt(neck)} V${fmt(hip)} M${fmt(x)} ${fmt(y + h * 0.4)} H${fmt(x + w)} ` +
          `M${fmt(x)} ${fmt(y + h)} L${fmt(cx)} ${fmt(hip)} L${fmt(x + w)} ${fmt(y + h)}"${open}/>`
        );
      }
      case "line":
        return `<path d="M${fmt(x)} ${fmt(y + h / 2)} H${fmt(x + w)}"${open}/>`;
      case "image": {
        const href = imageHref(style.values.get("image"));
        if (href)
          return `<image x="${fmt(x)}" y="${fmt(y)}" width="${fmt(w)}" height="${fmt(h)}" href="${href}"/>`;
        // A picture we don't load (a link, a library icon): its place, quietly.
        const mark = `fill:none;stroke:${LINE};stroke-width:1px;stroke-dasharray:3 3;opacity:0.6`;
        return (
          `<rect x="${fmt(x)}" y="${fmt(y)}" width="${fmt(w)}" height="${fmt(h)}" style="${mark}"/>` +
          `<path d="M${fmt(x)} ${fmt(y)} L${fmt(x + w)} ${fmt(y + h)} M${fmt(x + w)} ${fmt(y)} L${fmt(x)} ${fmt(y + h)}" style="${mark}"/>`
        );
      }
      case "swimlane": {
        const start = Math.max(0, num(style.values.get("startSize"), 23));
        const horizontal = flag(style, "horizontal", true);
        const bodyFill = colorOf(style, "swimlaneFillColor", "none");
        const header = horizontal
          ? `<rect x="${fmt(x)}" y="${fmt(y)}" width="${fmt(w)}" height="${fmt(Math.min(start, h))}"${s}/>`
          : `<rect x="${fmt(x)}" y="${fmt(y)}" width="${fmt(Math.min(start, w))}" height="${fmt(h)}"${s}/>`;
        return (
          `<rect x="${fmt(x)}" y="${fmt(y)}" width="${fmt(w)}" height="${fmt(h)}" style="${paint};fill:${bodyFill}"/>` +
          (fill === "none" && !start ? "" : header)
        );
      }
      default: {
        const arc = num(style.values.get("arcSize"), 15);
        const radius = flag(style, "rounded")
          ? flag(style, "absoluteArcSize")
            ? Math.min(arc / 2, w / 2, h / 2)
            : (Math.min(w, h) * Math.min(50, Math.max(0, arc))) / 100
          : 0;
        return (
          `<rect x="${fmt(x)}" y="${fmt(y)}" width="${fmt(w)}" height="${fmt(h)}"` +
          (radius > 0 ? ` rx="${fmt(radius)}"` : "") +
          `${s}/>`
        );
      }
    }
  }

  private font(style: Style): { size: number; bold: boolean; italic: boolean; underline: boolean } {
    const bits = num(style.values.get("fontStyle")) | 0;
    return {
      size: Math.min(200, Math.max(4, num(style.values.get("fontSize"), 12))),
      bold: (bits & 1) !== 0,
      italic: (bits & 2) !== 0,
      underline: (bits & 4) !== 0,
    };
  }

  private vertexLabel(cell: Cell, shape: Shape, r: Rect, fill: string): string {
    const text = labelOf(cell);
    if (!text) return "";
    const style = cell.style;
    const font = this.font(style);
    const spacing = num(style.values.get("spacing"), 2) + 2;
    let box: Rect = { ...r };
    let align = style.values.get("align") ?? "center";
    let valign = style.values.get("verticalAlign") ?? "middle";
    let inside = true;
    let transform: string | undefined;
    if (shape === "swimlane") {
      const start = Math.max(0, num(style.values.get("startSize"), 23));
      if (flag(style, "horizontal", true)) box = { ...r, height: Math.min(start, r.height) };
      else {
        // A lane with its title down the left: the text reads upward.
        const cx = r.x + Math.min(start, r.width) / 2;
        const cy = r.y + r.height / 2;
        box = { x: cx - r.height / 2, y: cy - start / 2, width: r.height, height: start };
        transform = `rotate(-90 ${fmt(cx)} ${fmt(cy)})`;
      }
      valign = "middle";
    }
    const labelPosition = style.values.get("labelPosition");
    const verticalPosition = style.values.get("verticalLabelPosition");
    if (verticalPosition === "bottom") {
      box = { ...box, y: r.y + r.height, height: 0 };
      valign = "top";
      inside = false;
    } else if (verticalPosition === "top") {
      box = { ...box, y: r.y, height: 0 };
      valign = "bottom";
      inside = false;
    }
    if (labelPosition === "left") {
      box = { ...box, x: r.x - r.width, width: r.width };
      align = style.values.get("align") ?? "right";
      inside = false;
    } else if (labelPosition === "right") {
      box = { ...box, x: r.x + r.width, width: r.width };
      align = style.values.get("align") ?? "left";
      inside = false;
    }
    const wrap = style.values.get("whiteSpace") === "wrap" && box.width > 0;
    const lines = wrap
      ? wrapLines(text, Math.max(20, box.width - spacing * 2), font.size, font.bold)
      : text.split("\n");
    const anchor = align === "left" ? "start" : align === "right" ? "end" : "middle";
    const x =
      anchor === "start"
        ? box.x + spacing + num(style.values.get("spacingLeft"))
        : anchor === "end"
          ? box.x + box.width - spacing - num(style.values.get("spacingRight"))
          : box.x + box.width / 2;
    const top = box.y + (valign === "top" ? spacing + num(style.values.get("spacingTop")) : 0);
    const height = Math.max(
      0,
      box.height - (valign === "bottom" ? spacing + num(style.values.get("spacingBottom")) : 0),
    );
    // On a fill the file chose, with no text color of its own: black or white, by contrast.
    const onFill = inside && shape !== "text" && shape !== "group" && shape !== "image";
    const fileFill = onFill && fill !== "none" && fill !== FILL ? fill : null;
    const ink = colorOf(style, "fontColor", fileFill ? inkOn(fileFill) : INK);
    // What the text may reach past its shape (unwrapped lines, labels beside or under it).
    const widest = Math.max(...lines.map((l) => estimateWidth(l, font.size, font.bold)));
    const total = lines.length * font.size * 1.2;
    if (!transform) {
      const left = anchor === "start" ? x : anchor === "end" ? x - widest : x - widest / 2;
      const labelTop =
        valign === "top"
          ? top
          : valign === "bottom"
            ? top + height - total
            : top + (height - total) / 2;
      this.bounds.rect(left, labelTop, widest, total);
    }
    return textElement({
      lines,
      x,
      y: top,
      height: valign === "top" ? 0 : height,
      anchor,
      valign: valign === "top" ? "top" : valign === "bottom" ? "bottom" : "middle",
      size: font.size,
      fill: ink === "none" ? INK : ink,
      bold: font.bold,
      italic: font.italic,
      underline: font.underline,
      // A label beside or under its shape may lie on a connector.
      halo: !inside,
      ...(transform && { transform }),
    });
  }

  // ---- Edges ----

  private terminal(id: string): { cell: Cell; rect: Rect } | null {
    const cell = id ? this.cells.get(id) : undefined;
    if (!cell?.vertex || this.hidden(cell)) return null;
    const rect = this.rect(cell);
    return rect ? { cell, rect } : null;
  }

  /** A fixed connection point (exitX / exitY, entryX / entryY), when the style has one. */
  private fixedPoint(
    style: Style,
    prefix: "exit" | "entry",
    rect: Rect,
  ): { point: Point; side: Side | null } | null {
    const fx = style.values.get(`${prefix}X`);
    const fy = style.values.get(`${prefix}Y`);
    if (fx === undefined || fy === undefined) return null;
    const ux = num(fx, 0.5);
    const uy = num(fy, 0.5);
    const point = {
      x: rect.x + ux * rect.width + num(style.values.get(`${prefix}Dx`)),
      y: rect.y + uy * rect.height + num(style.values.get(`${prefix}Dy`)),
    };
    const side: Side | null = ux <= 0 ? "w" : ux >= 1 ? "e" : uy <= 0 ? "n" : uy >= 1 ? "s" : null;
    return { point, side };
  }

  /** Where the line from a shape's center toward `to` leaves the shape. */
  private perimeter(end: { cell: Cell; rect: Rect }, to: Point): Point {
    const { rect } = end;
    const cx = rect.x + rect.width / 2;
    const cy = rect.y + rect.height / 2;
    const dx = to.x - cx;
    const dy = to.y - cy;
    const hw = rect.width / 2;
    const hh = rect.height / 2;
    if ((dx === 0 && dy === 0) || hw === 0 || hh === 0) return { x: cx, y: cy };
    const shape = shapeOf(end.cell.style);
    let t: number;
    if (shape === "ellipse") t = 1 / Math.hypot(dx / hw, dy / hh);
    else if (shape === "rhombus") t = 1 / (Math.abs(dx) / hw + Math.abs(dy) / hh);
    else
      t = Math.min(
        dx === 0 ? Infinity : hw / Math.abs(dx),
        dy === 0 ? Infinity : hh / Math.abs(dy),
      );
    return { x: cx + dx * t, y: cy + dy * t };
  }

  /** Where an orthogonal line toward `to` leaves a rectangle: straight out of a side. */
  private orthogonalAttach(rect: Rect, to: Point): Point {
    const cx = rect.x + rect.width / 2;
    const cy = rect.y + rect.height / 2;
    if (to.x >= rect.x && to.x <= rect.x + rect.width)
      return { x: to.x, y: to.y < cy ? rect.y : rect.y + rect.height };
    if (to.y >= rect.y && to.y <= rect.y + rect.height)
      return { x: to.x < cx ? rect.x : rect.x + rect.width, y: to.y };
    return Math.abs(to.x - cx) > Math.abs(to.y - cy)
      ? { x: to.x < cx ? rect.x : rect.x + rect.width, y: cy }
      : { x: cx, y: to.y < cy ? rect.y : rect.y + rect.height };
  }

  /** The points an edge runs through, ends included (null: nothing to connect). */
  private route(edge: Cell): Point[] | null {
    const known = this.routes.get(edge.id);
    if (known !== undefined) return known;
    const route = this.computeRoute(edge);
    this.routes.set(edge.id, route);
    return route;
  }

  private computeRoute(edge: Cell): Point[] | null {
    const g = edge.geometry;
    const style = edge.style;
    const o = this.origin(edge.parent);
    const shift = (p: Point): Point => ({ x: p.x + o.x, y: p.y + o.y });
    const source = this.terminal(edge.source);
    const target = this.terminal(edge.target);
    const sourcePoint = g?.sourcePoint ? shift(g.sourcePoint) : null;
    const targetPoint = g?.targetPoint ? shift(g.targetPoint) : null;
    if ((!source && !sourcePoint) || (!target && !targetPoint)) return null;
    const waypoints = (g?.points ?? []).map(shift);
    const orthogonal = ORTHOGONAL_STYLES.has(style.values.get("edgeStyle") ?? "");
    const exit = source ? this.fixedPoint(style, "exit", source.rect) : null;
    const entry = target ? this.fixedPoint(style, "entry", target.rect) : null;
    const center = (r: Rect): Point => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
    let points: Point[];
    if (source && target && source.cell === target.cell && waypoints.length === 0) {
      // A loop back to the same shape: a small bracket on its right side.
      const r = source.rect;
      const cy = r.y + r.height / 2;
      const reach = r.x + r.width + 30;
      const half = Math.min(15, r.height / 4);
      points = [
        { x: r.x + r.width, y: cy - half },
        { x: reach, y: cy - half },
        { x: reach, y: cy + half },
        { x: r.x + r.width, y: cy + half },
      ];
    } else if (waypoints.length > 0) {
      const first = waypoints[0] as Point;
      const last = waypoints[waypoints.length - 1] as Point;
      const start =
        exit?.point ??
        (source
          ? orthogonal
            ? this.orthogonalAttach(source.rect, first)
            : this.perimeter(source, first)
          : (sourcePoint as Point));
      const end =
        entry?.point ??
        (target
          ? orthogonal
            ? this.orthogonalAttach(target.rect, last)
            : this.perimeter(target, last)
          : (targetPoint as Point));
      points = [start, ...waypoints, end];
      if (orthogonal) points = squareUp(points, source?.rect ?? null, target?.rect ?? null);
    } else if (orthogonal) {
      points = elbowRoute(
        source?.rect ?? pointRect(sourcePoint as Point),
        target?.rect ?? pointRect(targetPoint as Point),
        exit,
        entry,
        style.values.get("elbow") === "vertical",
      );
    } else {
      const toward = entry?.point ?? (target ? center(target.rect) : (targetPoint as Point));
      const start =
        exit?.point ?? (source ? this.perimeter(source, toward) : (sourcePoint as Point));
      const end = entry?.point ?? (target ? this.perimeter(target, start) : (targetPoint as Point));
      // The source's point again, now aimed at where the line really ends.
      const aimed = exit?.point ?? (source ? this.perimeter(source, end) : start);
      points = [aimed, end];
    }
    const distinct = points.filter((p, i) => {
      const prev = points[i - 1];
      return !prev || Math.abs(prev.x - p.x) > 0.01 || Math.abs(prev.y - p.y) > 0.01;
    });
    return distinct.length >= 2 ? distinct : null;
  }

  private drawEdge(edge: Cell): void {
    const route = this.route(edge);
    if (!route) return;
    const style = edge.style;
    const stroke = colorOf(style, "strokeColor", LINE);
    if (stroke === "none") return;
    const strokeWidth = Math.min(40, Math.max(0.25, num(style.values.get("strokeWidth"), 1)));
    const points = route.map((p) => ({ ...p }));
    const heads: string[] = [];
    for (const [key, sizeKey, fillKey, atEnd] of [
      ["endArrow", "endSize", "endFill", true],
      ["startArrow", "startSize", "startFill", false],
    ] as const) {
      const type = arrowKind(style.values.get(key) ?? (atEnd ? "classic" : "none"));
      if (type === "none") continue;
      const tipIndex = atEnd ? points.length - 1 : 0;
      const tip = points[tipIndex] as Point;
      const before = points[atEnd ? points.length - 2 : 1] as Point;
      const length = Math.hypot(tip.x - before.x, tip.y - before.y);
      if (length === 0) continue;
      const ux = (tip.x - before.x) / length;
      const uy = (tip.y - before.y) / length;
      const size = Math.min(60, Math.max(2, num(style.values.get(sizeKey), 6))) * 1.5 + strokeWidth;
      const filled = flag(style, fillKey, true);
      const head = arrowHead(type, tip, ux, uy, size, stroke, filled, strokeWidth);
      heads.push(head.markup);
      // The line stops at the head's back, so it doesn't show through a hollow or pointed head.
      const inset = Math.min(head.inset, length / 2);
      points[tipIndex] = { x: tip.x - ux * inset, y: tip.y - uy * inset };
    }
    let css = `fill:none;stroke:${stroke};stroke-width:${fmt(strokeWidth)}px`;
    if (flag(style, "dashed")) css += `;stroke-dasharray:${this.dashes(style, strokeWidth)}`;
    const d = flag(style, "curved")
      ? curvePath(points)
      : polylinePath(points, flag(style, "rounded") ? 8 : 0);
    const opacity = Math.min(100, Math.max(0, num(style.values.get("opacity"), 100)));
    const label = this.edgeLabel(edge, route, edge.geometry, labelOf(edge));
    this.parts.push(
      `<g${opacity < 100 ? ` opacity="${fmt(opacity / 100)}"` : ""}><path d="${d}" style="${css}"/>${heads.join("")}${label}</g>`,
    );
    for (const p of route) this.bounds.add(p.x, p.y);
    this.connectors++;
  }

  /** A label on an edge: `geometry.x` (-1…1) is where along it, the offset moves it from there. */
  private edgeLabel(
    styled: Cell,
    route: readonly Point[],
    geometry: Geometry | null,
    text: string,
  ): string {
    if (!text) return "";
    const along = geometry?.relative === false ? 0 : Math.min(1, Math.max(-1, geometry?.x ?? 0));
    const at = pointAlong(route, (along + 1) / 2);
    const x = at.x + (geometry?.offset?.x ?? 0);
    const y = at.y + (geometry?.offset?.y ?? 0);
    const font = this.font(styled.style);
    const lines = text.split("\n");
    const widest = Math.max(...lines.map((l) => estimateWidth(l, font.size, font.bold)));
    const total = lines.length * font.size * 1.2;
    this.bounds.rect(x - widest / 2, y - total / 2, widest, total);
    const ink = colorOf(styled.style, "fontColor", INK);
    return textElement({
      lines,
      x,
      y,
      height: 0,
      anchor: "middle",
      valign: "middle",
      size: font.size,
      fill: ink === "none" ? INK : ink,
      bold: font.bold,
      italic: font.italic,
      underline: font.underline,
      halo: true,
    });
  }

  /** A label cell that belongs to an edge (draw.io's extra edge labels). */
  private drawEdgeLabelCell(cell: Cell, edge: Cell): void {
    const route = this.hidden(edge) ? null : this.route(edge);
    if (!route) return;
    const label = this.edgeLabel(cell, route, cell.geometry, labelOf(cell));
    if (label) this.parts.push(label);
  }
}

const pointRect = (p: Point): Rect => ({ x: p.x, y: p.y, width: 0, height: 0 });

/** Makes every segment horizontal or vertical by adding a corner where one is neither. */
function squareUp(points: readonly Point[], source: Rect | null, target: Rect | null): Point[] {
  const out: Point[] = [];
  const onSide = (p: Point, r: Rect): boolean =>
    Math.abs(p.x - r.x) < 0.01 || Math.abs(p.x - (r.x + r.width)) < 0.01;
  for (let i = 0; i < points.length; i++) {
    const b = points[i] as Point;
    const a = out[out.length - 1];
    if (a && Math.abs(a.x - b.x) > 0.01 && Math.abs(a.y - b.y) > 0.01) {
      const before = out[out.length - 2];
      let horizontalFirst: boolean;
      // Into the target: the last stretch runs straight into its side.
      if (i === points.length - 1 && target) horizontalFirst = !onSide(b, target);
      // Out of the source: the first stretch runs straight out of its side.
      else if (!before && source) horizontalFirst = onSide(a, source);
      // Between waypoints: turn (after a horizontal stretch go vertical, and the reverse).
      else horizontalFirst = before ? Math.abs(before.x - a.x) < 0.01 : true;
      out.push(horizontalFirst ? { x: b.x, y: a.y } : { x: a.x, y: b.y });
    }
    out.push(b);
  }
  return out;
}

/** An orthogonal connector without waypoints: straight when the shapes face, else one or two bends. */
function elbowRoute(
  s: Rect,
  t: Rect,
  exit: { point: Point; side: Side | null } | null,
  entry: { point: Point; side: Side | null } | null,
  preferVertical: boolean,
): Point[] {
  const overlap = (a0: number, a1: number, b0: number, b1: number): [number, number] | null => {
    const lo = Math.max(a0, b0);
    const hi = Math.min(a1, b1);
    return lo <= hi ? [lo, hi] : null;
  };
  const shareX = overlap(s.x, s.x + s.width, t.x, t.x + t.width);
  const shareY = overlap(s.y, s.y + s.height, t.y, t.y + t.height);
  const gapX = Math.max(t.x - (s.x + s.width), s.x - (t.x + t.width));
  const gapY = Math.max(t.y - (s.y + s.height), s.y - (t.y + t.height));
  // Which way the connector leaves by default: toward the other shape.
  let axis: "h" | "v";
  if (shareX && !shareY) axis = "v";
  else if (shareY && !shareX) axis = "h";
  else if (!shareX && !shareY) axis = preferVertical ? "v" : gapX >= gapY ? "h" : "v";
  else axis = "h";
  const axisOf = (side: Side | null | undefined): "h" | "v" | null =>
    side === "e" || side === "w" ? "h" : side === "n" || side === "s" ? "v" : null;
  const sourceAxis = axisOf(exit?.side) ?? axisOf(entry?.side) ?? axis;
  const targetAxis = axisOf(entry?.side) ?? axisOf(exit?.side) ?? axis;
  const sc = { x: s.x + s.width / 2, y: s.y + s.height / 2 };
  const tc = { x: t.x + t.width / 2, y: t.y + t.height / 2 };
  // Facing shapes with nothing fixed: one straight line through the middle of what they share.
  const free = !exit && !entry;
  const midX = free && shareX ? (shareX[0] + shareX[1]) / 2 : null;
  const midY = free && shareY ? (shareY[0] + shareY[1]) / 2 : null;
  const p: Point =
    exit?.point ??
    (sourceAxis === "h"
      ? { x: tc.x >= sc.x ? s.x + s.width : s.x, y: midY ?? sc.y }
      : { x: midX ?? sc.x, y: tc.y >= sc.y ? s.y + s.height : s.y });
  const q: Point =
    entry?.point ??
    (targetAxis === "h"
      ? { x: sc.x >= tc.x ? t.x + t.width : t.x, y: midY ?? tc.y }
      : { x: midX ?? tc.x, y: sc.y >= tc.y ? t.y + t.height : t.y });
  if (sourceAxis === "h" && targetAxis === "h") {
    if (Math.abs(p.y - q.y) < 0.01) return [p, q];
    const mx = (p.x + q.x) / 2;
    return [p, { x: mx, y: p.y }, { x: mx, y: q.y }, q];
  }
  if (sourceAxis === "v" && targetAxis === "v") {
    if (Math.abs(p.x - q.x) < 0.01) return [p, q];
    const my = (p.y + q.y) / 2;
    return [p, { x: p.x, y: my }, { x: q.x, y: my }, q];
  }
  return sourceAxis === "h" ? [p, { x: q.x, y: p.y }, q] : [p, { x: p.x, y: q.y }, q];
}

function arrowKind(name: string): ArrowKind {
  switch (name) {
    case "none":
      return "none";
    case "classic":
    case "classicThin":
      return "classic";
    case "block":
    case "blockThin":
      return "block";
    case "oval":
    case "circle":
    case "circlePlus":
    case "ERzeroToOne":
    case "ERzeroToMany":
      return "oval";
    case "diamond":
    case "diamondThin":
      return "diamond";
    case "open":
    case "openThin":
    case "openAsync":
    case "async":
    case "ERmany":
    case "ERoneToMany":
      return "open";
    default:
      // The rarer heads (ER one, dash, cross…) as a plain open arrow.
      return "open";
  }
}

/** One page's cells drawn. */
export function renderDrawioModel(model: XmlNode): Omit<DiagramPage, "name"> {
  const background = safeColor(model.attrs.background);
  return new PageRenderer(readCells(model)).render(background);
}

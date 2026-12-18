// Excalidraw files (.excalidraw: JSON with `elements`, `appState`, `files`) as one SVG string,
// DOM-free and tested. A drawing of our own with clean strokes: Excalidraw's hand-drawn wobble
// comes from a roughness library we don't ship, so shapes are exact and a hachure fill is a light
// solid. The SVG is built from escaped text and checked numbers / colors only; pictures are the
// file's own embedded `data:image/` URLs, never links.
//
// Colors are the file's. Excalidraw's own defaults (the white canvas, the near-black stroke) are
// not a choice the author made, so on the default canvas they follow the page instead (the same
// CSS variables as drawio.ts): the drawing reads in dark and light themes.
import {
  arrowHead,
  Bounds,
  curvePath,
  estimateWidth,
  fmt,
  INK,
  imageHref,
  inkOn,
  LINE,
  num,
  type Point,
  polylinePath,
  rgbOf,
  safeColor,
  svgDocument,
  textElement,
} from "./diagramSvg";

export interface ExcalidrawDrawing {
  svg: string;
  width: number;
  height: number;
  /** Everything drawn that isn't an arrow (text bound to a shape counts with its shape). */
  shapes: number;
  /** Arrows. */
  connectors: number;
}

type Raw = Record<string, unknown>;

const isRecord = (value: unknown): value is Raw =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** Excalidraw's defaults: pure white (the canvas), and its black / near-black strokes. */
function isDefaultCanvas(color: string | null): boolean {
  if (!color) return true;
  const rgb = rgbOf(color);
  return !!rgb && rgb.every((c) => c === 255);
}
function isDefaultInk(color: string): boolean {
  const rgb = rgbOf(color);
  return !!rgb && rgb[0] === rgb[1] && rgb[1] === rgb[2] && (rgb[0] === 0 || rgb[0] === 0x1e);
}

interface Element {
  raw: Raw;
  type: string;
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Degrees. */
  angle: number;
  stroke: string;
  fill: string;
  /** The file's own fill color when it's solid (text on it picks its contrast). */
  solidFill: string | null;
  fillOpacity: number;
  strokeWidth: number;
  dash: string | null;
  opacity: number;
  points: Point[];
}

/** Relative points of a line, arrow or freehand stroke, on the page. */
function pointsOf(raw: Raw, x: number, y: number): Point[] {
  const out: Point[] = [];
  if (!Array.isArray(raw.points)) return out;
  for (const p of raw.points.slice(0, 20000)) {
    if (!Array.isArray(p) || p.length < 2) continue;
    const px = num(p[0], NaN);
    const py = num(p[1], NaN);
    if (Number.isFinite(px) && Number.isFinite(py)) out.push({ x: x + px, y: y + py });
  }
  return out;
}

/** The corner radius Excalidraw gives a side of length `side` (its three roundness kinds). */
function cornerRadius(side: number, roundness: unknown): number {
  if (!isRecord(roundness)) return 0;
  // 3 (adaptive): a quarter of the side up to a fixed radius; the older kinds: a quarter.
  if (num(roundness.type) === 3) {
    const fixed = Math.max(0, num(roundness.value, 32));
    return side <= fixed / 0.25 ? side * 0.25 : fixed;
  }
  return side * 0.25;
}

class Renderer {
  private readonly parts: string[] = [];
  private readonly bounds = new Bounds();
  private readonly byId = new Map<string, Element>();
  private shapes = 0;
  private connectors = 0;

  constructor(
    private readonly themed: boolean,
    private readonly files: Raw,
  ) {}

  private read(raw: Raw): Element {
    const stroke = safeColor(raw.strokeColor);
    const background = text(raw.backgroundColor).trim().toLowerCase();
    const backgroundColor = background === "transparent" ? null : safeColor(background);
    const fillStyle = text(raw.fillStyle) || "solid";
    const strokeWidth = Math.min(100, Math.max(0.25, num(raw.strokeWidth, 2)));
    const strokeStyle = text(raw.strokeStyle);
    const x = num(raw.x);
    const y = num(raw.y);
    return {
      raw,
      type: text(raw.type),
      id: text(raw.id),
      x,
      y,
      width: Math.abs(num(raw.width)),
      height: Math.abs(num(raw.height)),
      angle: (num(raw.angle) * 180) / Math.PI,
      // The default stroke on the default canvas follows the page.
      stroke: !stroke || (this.themed && isDefaultInk(stroke)) ? INK : stroke,
      fill: backgroundColor ?? "none",
      solidFill: backgroundColor && fillStyle === "solid" ? backgroundColor : null,
      // Hachure, cross-hatch and zigzag: a light wash of the color in place of the hatching.
      fillOpacity: fillStyle === "solid" ? 1 : fillStyle === "cross-hatch" ? 0.5 : 0.35,
      strokeWidth,
      dash:
        strokeStyle === "dashed"
          ? `8 ${fmt(8 + strokeWidth)}`
          : strokeStyle === "dotted"
            ? `1.5 ${fmt(6 + strokeWidth)}`
            : null,
      opacity: Math.min(100, Math.max(0, num(raw.opacity, 100))) / 100,
      points: pointsOf(raw, x, y),
    };
  }

  render(elements: readonly unknown[], background: string | null): ExcalidrawDrawing {
    const live: Element[] = [];
    for (const raw of elements) {
      if (!isRecord(raw) || raw.isDeleted === true) continue;
      const el = this.read(raw);
      live.push(el);
      if (el.id) this.byId.set(el.id, el);
    }
    for (const el of live) this.draw(el);
    const doc = svgDocument(this.parts, this.bounds, { padding: 20, background, fontSize: 20 });
    return { ...doc, shapes: this.shapes, connectors: this.connectors };
  }

  private paint(el: Element, fill = true): string {
    let css = `stroke:${el.stroke};stroke-width:${fmt(el.strokeWidth)}px`;
    css +=
      fill && el.fill !== "none"
        ? `;fill:${el.fill}${el.fillOpacity < 1 ? `;fill-opacity:${el.fillOpacity}` : ""}`
        : ";fill:none";
    if (el.dash) css += `;stroke-dasharray:${el.dash}`;
    return css;
  }

  /** The element's markup in a group carrying its rotation and opacity; grows the bounds. */
  private push(el: Element, markup: string, box: { x: number; y: number; w: number; h: number }) {
    const cx = box.x + box.w / 2;
    const cy = box.y + box.h / 2;
    const attrs =
      (el.angle ? ` transform="rotate(${fmt(el.angle)} ${fmt(cx)} ${fmt(cy)})"` : "") +
      (el.opacity < 1 ? ` opacity="${fmt(el.opacity)}"` : "");
    this.parts.push(attrs ? `<g${attrs}>${markup}</g>` : markup);
    const margin = el.strokeWidth / 2;
    if (el.angle) {
      const reach = Math.hypot(box.w, box.h) / 2 + margin;
      this.bounds.rect(cx - reach, cy - reach, reach * 2, reach * 2);
    } else this.bounds.rect(box.x - margin, box.y - margin, box.w + margin * 2, box.h + margin * 2);
  }

  private draw(el: Element): void {
    const { x, y, width: w, height: h } = el;
    const box = { x, y, w, h };
    const style = ` style="${this.paint(el)}"`;
    switch (el.type) {
      case "rectangle": {
        const r = cornerRadius(Math.min(w, h), el.raw.roundness);
        this.push(
          el,
          `<rect x="${fmt(x)}" y="${fmt(y)}" width="${fmt(w)}" height="${fmt(h)}"${r > 0 ? ` rx="${fmt(r)}"` : ""}${style}/>`,
          box,
        );
        this.shapes++;
        return;
      }
      case "ellipse":
        this.push(
          el,
          `<ellipse cx="${fmt(x + w / 2)}" cy="${fmt(y + h / 2)}" rx="${fmt(w / 2)}" ry="${fmt(h / 2)}"${style}/>`,
          box,
        );
        this.shapes++;
        return;
      case "diamond": {
        const corners = [
          { x: x + w / 2, y },
          { x: x + w, y: y + h / 2 },
          { x: x + w / 2, y: y + h },
          { x, y: y + h / 2 },
        ];
        const r = el.raw.roundness ? cornerRadius(Math.min(w, h) / 2, el.raw.roundness) : 0;
        // Rounded: the outline as a closed path, each corner cut by the radius.
        const first = corners[0] as Point;
        const second = corners[1] as Point;
        const start = { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
        const d =
          r > 0
            ? `${polylinePath([start, second, corners[2] as Point, corners[3] as Point, first, start], r)} Z`
            : `${polylinePath(corners)} Z`;
        this.push(el, `<path d="${d}"${style}/>`, box);
        this.shapes++;
        return;
      }
      case "line":
      case "arrow":
        this.drawLinear(el);
        return;
      case "freedraw":
        this.drawFreehand(el);
        return;
      case "text":
        this.drawText(el);
        return;
      case "image":
        this.drawImage(el);
        return;
      case "frame":
      case "magicframe": {
        const name = text(el.raw.name) || "Frame";
        const css = `fill:none;stroke:${LINE};stroke-width:1px;opacity:0.7`;
        this.push(
          el,
          `<rect x="${fmt(x)}" y="${fmt(y)}" width="${fmt(w)}" height="${fmt(h)}" rx="8" style="${css}"/>` +
            textElement({
              lines: [name],
              x,
              y: y - 22,
              height: 18,
              anchor: "start",
              valign: "middle",
              size: 14,
              fill: LINE,
            }),
          { x, y: y - 22, w, h: h + 22 },
        );
        this.shapes++;
        return;
      }
      case "embeddable":
      case "iframe": {
        // A web page embedded in the drawing: not loaded, its place shown.
        const css = `fill:none;stroke:${LINE};stroke-width:1px;stroke-dasharray:4 4;opacity:0.7`;
        this.push(
          el,
          `<rect x="${fmt(x)}" y="${fmt(y)}" width="${fmt(w)}" height="${fmt(h)}" rx="4" style="${css}"/>`,
          box,
        );
        this.shapes++;
        return;
      }
      default:
        // Selections and kinds we don't know: nothing.
        return;
    }
  }

  private drawLinear(el: Element): void {
    const points = el.points;
    if (points.length < 2) return;
    const first = points[0] as Point;
    const last = points[points.length - 1] as Point;
    const box = boxOf(points);
    const closed =
      el.type === "line" && points.length > 2 && Math.hypot(first.x - last.x, first.y - last.y) < 1;
    const line = points.map((p) => ({ ...p }));
    const heads: string[] = [];
    if (el.type === "arrow") {
      for (const atEnd of [true, false]) {
        const name = text(atEnd ? el.raw.endArrowhead : el.raw.startArrowhead);
        if (!name) continue;
        const index = atEnd ? line.length - 1 : 0;
        const tip = line[index] as Point;
        const before = line[atEnd ? line.length - 2 : 1] as Point;
        const length = Math.hypot(tip.x - before.x, tip.y - before.y);
        if (length === 0) continue;
        const ux = (tip.x - before.x) / length;
        const uy = (tip.y - before.y) / length;
        const head = this.head(name, tip, ux, uy, length, el);
        heads.push(head.markup);
        const inset = Math.min(head.inset, length / 2);
        line[index] = { x: tip.x - ux * inset, y: tip.y - uy * inset };
      }
    }
    // Round (not elbowed) lines through more than two points are curves.
    const curved = !!el.raw.roundness && el.raw.elbowed !== true && line.length > 2;
    const d = (curved ? curvePath(line) : polylinePath(line)) + (closed ? " Z" : "");
    this.push(el, `<path d="${d}" style="${this.paint(el, closed)}"/>${heads.join("")}`, {
      x: box.x,
      y: box.y,
      w: box.w,
      h: box.h,
    });
    if (el.type === "arrow") this.connectors++;
    else this.shapes++;
  }

  private head(
    name: string,
    tip: Point,
    ux: number,
    uy: number,
    segment: number,
    el: Element,
  ): { markup: string; inset: number } {
    const outline = name.endsWith("_outline");
    const kind = name.replace(/_outline$/, "");
    // Excalidraw's sizes: a 30px open arrow, 15px for the others, never over half the segment.
    const size = (base: number): number => Math.min(base + el.strokeWidth * 2, segment / 2);
    if (kind === "bar") {
      const half = size(15) / 2;
      const css = `fill:none;stroke:${el.stroke};stroke-width:${fmt(el.strokeWidth)}px`;
      return {
        markup: `<path d="M${fmt(tip.x - uy * half)} ${fmt(tip.y + ux * half)} L${fmt(tip.x + uy * half)} ${fmt(tip.y - ux * half)}" style="${css}"/>`,
        inset: 0,
      };
    }
    const shape =
      kind === "triangle"
        ? "block"
        : kind === "dot" || kind === "circle"
          ? "oval"
          : kind === "diamond"
            ? "diamond"
            : "open";
    return arrowHead(
      shape,
      tip,
      ux,
      uy,
      size(shape === "open" ? 22 : 15),
      el.stroke,
      !outline,
      el.strokeWidth,
    );
  }

  private drawFreehand(el: Element): void {
    const points = el.points;
    if (points.length === 0) return;
    const box = boxOf(points);
    // Excalidraw draws a pressure-shaped outline; a round stroke of about its width stands in.
    const width = el.strokeWidth * 2.2;
    const first = points[0] as Point;
    let markup: string;
    if (points.length === 1)
      markup = `<ellipse cx="${fmt(first.x)}" cy="${fmt(first.y)}" rx="${fmt(width / 2)}" ry="${fmt(width / 2)}" style="fill:${el.stroke};stroke:none"/>`;
    else {
      // Through the midpoints, each point a control: smooth without overshooting.
      let d = `M${fmt(first.x)} ${fmt(first.y)}`;
      for (let i = 1; i < points.length - 1; i++) {
        const p = points[i] as Point;
        const next = points[i + 1] as Point;
        d += ` Q${fmt(p.x)} ${fmt(p.y)} ${fmt((p.x + next.x) / 2)} ${fmt((p.y + next.y) / 2)}`;
      }
      const last = points[points.length - 1] as Point;
      d += ` L${fmt(last.x)} ${fmt(last.y)}`;
      markup = `<path d="${d}" style="fill:none;stroke:${el.stroke};stroke-width:${fmt(width)}px"/>`;
    }
    this.push(el, markup, { x: box.x, y: box.y, w: box.w, h: box.h });
    this.shapes++;
  }

  private drawText(el: Element): void {
    const content = text(el.raw.text).replace(/\r\n?/g, "\n");
    if (!content.trim()) return;
    const lines = content.split("\n");
    const size = Math.min(400, Math.max(4, num(el.raw.fontSize, 20)));
    const leading = Math.min(3, Math.max(0.8, num(el.raw.lineHeight, 1.25)));
    const align = text(el.raw.textAlign);
    const family = num(el.raw.fontFamily);
    let { x, y, width: w, height: h } = el;
    let valign: "top" | "middle" | "bottom" = "top";
    let ink = el.stroke;
    const container = this.byId.get(text(el.raw.containerId));
    const bound = !!container && container.type !== "arrow" && container.type !== "line";
    if (container && bound) {
      // Text bound to a shape sits in the shape, whatever position the file last saved for it.
      const inset = container.type === "ellipse" || container.type === "diamond" ? 0.15 : 0;
      x = container.x + container.width * inset + 5;
      w = Math.max(0, container.width * (1 - inset * 2) - 10);
      y = container.y;
      h = container.height;
      const vertical = text(el.raw.verticalAlign);
      valign = vertical === "top" ? "top" : vertical === "bottom" ? "bottom" : "middle";
      // On a fill the file chose, the page's text color could vanish: black or white instead.
      if (ink === INK && container.solidFill) ink = inkOn(container.solidFill);
    }
    const anchor = align === "center" ? "middle" : align === "right" ? "end" : "start";
    const anchorX = anchor === "middle" ? x + w / 2 : anchor === "end" ? x + w : x;
    const pad = bound && valign !== "middle" ? 5 : 0;
    const widest = Math.max(...lines.map((l) => estimateWidth(l, size)));
    const total = lines.length * size * leading;
    const markup = textElement({
      lines,
      x: anchorX,
      y: y + (valign === "top" ? pad : 0),
      height: valign === "top" ? 0 : h - (valign === "bottom" ? pad : 0),
      anchor,
      valign,
      size,
      leading,
      fill: ink,
      // 3 and 8 are Excalidraw's code fonts; its hand-drawn ones show in the page's font.
      mono: family === 3 || family === 8,
      // A label lying on its arrow.
      halo: !!container && !bound,
    });
    const top =
      valign === "top" ? y + pad : valign === "bottom" ? y + h - total : y + (h - total) / 2;
    const left =
      anchor === "middle" ? anchorX - widest / 2 : anchor === "end" ? anchorX - widest : x;
    // Turned about its own box; a bound text about its shape's, with the shape's angle.
    if (container && bound)
      this.push({ ...el, angle: container.angle }, markup, {
        x: container.x,
        y: container.y,
        w: container.width,
        h: container.height,
      });
    else this.push(el, markup, { x: el.x, y: el.y, w: el.width, h: el.height });
    // The letters may reach past the saved box (their width is an estimate).
    this.bounds.rect(left, top, widest, total);
    if (!container) this.shapes++;
  }

  private drawImage(el: Element): void {
    const { x, y, width: w, height: h } = el;
    const file = this.files[text(el.raw.fileId)];
    const href = isRecord(file) ? imageHref(file.dataURL) : null;
    if (href) {
      this.push(
        el,
        `<image x="${fmt(x)}" y="${fmt(y)}" width="${fmt(w)}" height="${fmt(h)}" preserveAspectRatio="none" href="${href}"/>`,
        { x, y, w, h },
      );
    } else {
      // The picture isn't in the file (or isn't an embedded image): its place, quietly.
      const css = `fill:none;stroke:${LINE};stroke-width:1px;stroke-dasharray:4 4;opacity:0.6`;
      this.push(
        el,
        `<rect x="${fmt(x)}" y="${fmt(y)}" width="${fmt(w)}" height="${fmt(h)}" style="${css}"/>` +
          `<path d="M${fmt(x)} ${fmt(y)} L${fmt(x + w)} ${fmt(y + h)} M${fmt(x + w)} ${fmt(y)} L${fmt(x)} ${fmt(y + h)}" style="${css}"/>`,
        { x, y, w, h },
      );
    }
    this.shapes++;
  }
}

function boxOf(points: readonly Point[]): { x: number; y: number; w: number; h: number } {
  const b = new Bounds();
  for (const p of points) b.add(p.x, p.y);
  return b.empty
    ? { x: 0, y: 0, w: 0, h: 0 }
    : { x: b.minX, y: b.minY, w: b.maxX - b.minX, h: b.maxY - b.minY };
}

/** The drawing as SVG. Throws when the text isn't an Excalidraw file. */
export function excalidrawToSvg(source: string): ExcalidrawDrawing {
  let data: unknown;
  try {
    data = JSON.parse(source);
  } catch (err) {
    throw new Error(`Not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!isRecord(data) || !Array.isArray(data.elements))
    throw new Error("Not an Excalidraw file (no elements).");
  const appState = isRecord(data.appState) ? data.appState : {};
  const canvas = safeColor(appState.viewBackgroundColor);
  // The default (white) canvas is the page's own surface; a chosen one is drawn, and then the
  // file's colors stay exactly as written.
  const themed = isDefaultCanvas(canvas);
  const files = isRecord(data.files) ? data.files : {};
  return new Renderer(themed, files).render(data.elements, themed ? null : canvas);
}

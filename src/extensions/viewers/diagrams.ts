// Diagram files as drawings (view type "diagramPreview", view state `{ path }`): Mermaid
// (.mmd / .mermaid, drawn by the same renderer as a ```mermaid block in Markdown), draw.io
// (.drawio / .dio, drawio.ts) and Excalidraw (.excalidraw, excalidraw.ts). The preview reads the
// open document's live text, so it follows typing like the Markdown preview; a file that stops
// parsing shows the error quietly and keeps the last good drawing.
//
// The drawing fills the tab on the surface Markdown's diagrams use, with their gestures: drag to
// move, Ctrl/Cmd+wheel to zoom around the pointer, double-click to fit; the wheel alone moves it.
import type { Json } from "../../core/dock/index";
import { h, on } from "../../core/dom/index";
import { basename } from "../../core/paths/index";
import { icon } from "../../ui/Icon";
import { cleanDiagramSvg, drawMermaid } from "../../ui/markdown/visuals";
import { setTooltip } from "../../ui/Tooltip";
import type { DockViewDescriptor, TabAction } from "../../workbench/dock/views";
import type { WorkbenchServices } from "../../workbench/services";
import { drawioPages } from "./drawio";
import { excalidrawToSvg } from "./excalidraw";
import { findInSegments, type TextSegment } from "./previewFind";
import { FileView, fileDescriptor } from "./views";

export const MERMAID_EXTENSIONS = [".mmd", ".mermaid"];
export const DRAWIO_EXTENSIONS = [".drawio", ".dio"];
export const EXCALIDRAW_EXTENSIONS = [".excalidraw"];

export type DiagramKind = "mermaid" | "drawio" | "excalidraw";

/** What the commands and state report about a diagram preview. */
export interface DiagramInfo {
  kind: DiagramKind;
  /** How many pages the file has (draw.io; 1 for the others, 0 before the first drawing). */
  pages: number;
  /** The page shown, 0-based. */
  page: number;
  /** The shown page's name (draw.io). */
  pageName: string;
  /** Shapes and connectors on the shown page (0 for Mermaid: its renderer doesn't count). */
  shapes: number;
  connectors: number;
  /** Why the file's current text can't be drawn (the last good drawing stays up). */
  error: string | null;
  /** The zoom, 1 = actual size; `fitted`: it follows the tab's size. */
  zoom: number;
  fitted: boolean;
}

/** The kind of diagram a file name is, by its extension. */
export function diagramKindOf(path: string): DiagramKind {
  const lower = path.toLowerCase();
  if (DRAWIO_EXTENSIONS.some((e) => lower.endsWith(e))) return "drawio";
  if (EXCALIDRAW_EXTENSIONS.some((e) => lower.endsWith(e))) return "excalidraw";
  return "mermaid";
}

const KIND_LABEL: Record<DiagramKind, string> = {
  mermaid: "Mermaid",
  drawio: "draw.io",
  excalidraw: "Excalidraw",
};

interface DrawnPage {
  name: string;
  svg: string;
  shapes: number;
  connectors: number;
}

const count = (n: number, one: string): string => `${n} ${one}${n === 1 ? "" : "s"}`;

/** A Mermaid file's diagram type ("flowchart", "sequenceDiagram"), from its first real line. */
function mermaidType(source: string): string {
  let inFrontmatter = false;
  for (const [i, raw] of source.split("\n").entries()) {
    const line = raw.trim();
    if (i === 0 && line === "---") {
      inFrontmatter = true;
      continue;
    }
    if (inFrontmatter) {
      if (line === "---") inFrontmatter = false;
      continue;
    }
    if (!line || line.startsWith("%%")) continue;
    return /^[A-Za-z][\w-]*/.exec(line)?.[0] ?? "";
  }
  return "";
}

/** Mermaid lays out for the room it has, in steps (a resize redraws now and then, not per pixel). */
const WIDTH_STEP = 80;
/** Room kept around a fitted drawing. */
const FIT_MARGIN = 24;
const MAX_SCALE = 8;

export class DiagramPreview extends FileView {
  readonly kind: DiagramKind;
  private readonly summary = h("span", { class: "diagram-summary" });
  private readonly pageSelect = h("select", {
    class: "input diagram-pages",
    "aria-label": "Page",
    hidden: true,
  });
  private readonly zoomLabel = h("span", { class: "diagram-zoom" });
  private readonly problem = h("div", { class: "diagram-problem", hidden: true });
  private readonly stage = h("div", { class: "diagram-stage" });
  /** What moves and scales: holds the drawing's <svg>. */
  private readonly canvas = h("div", { class: "diagram-canvas" });
  private readonly empty = h("div", { class: "empty-state diagram-empty", hidden: true });

  private pages: DrawnPage[] = [];
  private pageIndex = 0;
  private error: string | null = null;
  /** The drawing's own size in px, before any zoom. */
  private size = { width: 0, height: 0 };
  private view = { scale: 1, x: 0, y: 0 };
  /** Fitting the tab (the start, the Fit button, double-click) until the reader zooms or moves. */
  private fitted = true;
  private renderToken = 0;
  /** The width the Mermaid drawing was last laid out for. */
  private drawnForWidth = -1;
  private drag: { id: number; x: number; y: number } | null = null;

  constructor(path: string, services: WorkbenchServices) {
    super(path, services, "diagram-view");
    this.kind = diagramKindOf(path);
    const button = (name: "zoom-in" | "zoom-out" | "scan", tip: string, run: () => void) => {
      const b = h(
        "button",
        { class: "icon-button", type: "button", "aria-label": tip },
        icon(name),
      );
      setTooltip(b, tip);
      this.store.add(on(b, "click", run));
      return b;
    };
    const info = h(
      "div",
      { class: "viewer-info diagram-info" },
      this.summary,
      this.pageSelect,
      // Our own drawing of these two formats, not their apps': said once, quietly.
      this.kind === "mermaid" ? null : h("span", { class: "diagram-note" }, "Simplified rendering"),
      h("span", { class: "diagram-spacer" }),
      this.zoomLabel,
      // The buttons run the view's actions as the command (`viewer.action`), as an agent would.
      button("zoom-out", "Zoom out", () => this.act("zoom", "out")),
      button("zoom-in", "Zoom in (Ctrl+wheel)", () => this.act("zoom", "in")),
      button("scan", "Fit (double-click)", () => this.act("zoom", "fit")),
    );
    this.stage.append(this.canvas, this.empty);
    // Find (Ctrl/Cmd+F) searches the drawing's text. Nothing scrolls here (the drawing moves
    // instead), so the view stands in as the scroller and `revealMatch` brings a match into view.
    const { bar, anchor } = this.enableFind(this.canvas, this.element);
    this.element.append(info, this.problem, anchor, this.stage);

    this.store.add(
      on(this.pageSelect, "change", () => this.act("page", this.pageSelect.selectedIndex)),
    );
    this.store.add(on(this.stage, "wheel", (e) => this.onWheel(e), { passive: false }));
    this.store.add(on(this.stage, "dblclick", () => this.act("zoom", "fit")));
    this.store.add(on(this.stage, "pointerdown", (e) => this.onPointerDown(e)));
    this.store.add(on(this.stage, "pointermove", (e) => this.onPointerMove(e)));
    for (const type of ["pointerup", "pointercancel"] as const)
      this.store.add(on(this.stage, type, (e) => this.endDrag(e)));
    // Links a Mermaid diagram has (`click A "https://…"`) open through the host, like other links.
    this.store.add(
      on(this.stage, "click", (e) => {
        const a = (e.target as Element).closest("a");
        const href = a?.getAttribute("href") ?? a?.getAttribute("xlink:href");
        if (!href) return;
        e.preventDefault();
        if (/^(https?|mailto):/i.test(href))
          void services.dispatcher.execute("ui.openLink", { url: href }).catch(() => {});
      }),
    );
    const resized = new ResizeObserver(() => this.onResize());
    resized.observe(this.stage);
    this.store.add({ dispose: () => resized.disconnect() });
    // The find bar's count changes with every search and step: follow its current match.
    const stepped = new MutationObserver(() => this.revealMatch());
    stepped.observe(bar.element, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["hidden"],
    });
    this.store.add({ dispose: () => stepped.disconnect() });

    this.followDocument(() => void this.render());
    void this.render();
  }

  title(): string {
    return `Preview ${basename(this.path)}`;
  }

  actions(): TabAction[] {
    return [
      {
        icon: "code",
        title: "Open source",
        command: "viewer.togglePreview",
        input: { path: this.path, tabId: "$tab" },
      },
    ];
  }

  // ---- What the commands use ----

  /** Zooms about the middle of the tab, or fits the drawing to it. */
  zoom(direction: "in" | "out" | "fit"): void {
    if (direction === "fit") {
      this.fit();
      return;
    }
    this.zoomAt(
      direction === "in" ? 1.25 : 0.8,
      this.stage.clientWidth / 2,
      this.stage.clientHeight / 2,
    );
  }

  /** Shows a page of a draw.io file (0-based; out of range: the nearest). */
  setPage(index: number): void {
    const next = Math.min(Math.max(0, Math.trunc(index) || 0), Math.max(0, this.pages.length - 1));
    if (next === this.pageIndex && this.canvas.firstChild) return;
    this.pageIndex = next;
    this.fitted = true;
    this.show();
  }

  override viewerInfo(): Json {
    return { ...this.info() };
  }

  /** "zoom" ("in", "out" or "fit"), "page" (a draw.io page's number from 0). */
  override viewerAction(action: string, value?: unknown): unknown {
    if (action === "zoom") {
      if (value !== "in" && value !== "out" && value !== "fit")
        throw new Error('`value` is "in", "out" or "fit".');
      this.zoom(value);
    } else if (action === "page") this.setPage(Number(value));
    else return super.viewerAction(action, value);
    return this.viewerInfo();
  }

  info(): DiagramInfo {
    const page = this.pages[this.pageIndex];
    return {
      kind: this.kind,
      pages: this.pages.length,
      page: this.pageIndex,
      pageName: page?.name ?? "",
      shapes: page?.shapes ?? 0,
      connectors: page?.connectors ?? 0,
      error: this.error,
      zoom: Math.round(this.view.scale * 1000) / 1000,
      fitted: this.fitted,
    };
  }

  // ---- Drawing ----

  private async render(): Promise<void> {
    const token = ++this.renderToken;
    let pages: DrawnPage[];
    try {
      const text = await this.text();
      if (this.store.isDisposed || token !== this.renderToken) return;
      pages = await this.draw(text);
    } catch (err) {
      if (this.store.isDisposed || token !== this.renderToken) return;
      // The last good drawing stays; the reason shows above it.
      this.setError(err instanceof Error ? err.message : String(err));
      return;
    }
    if (this.store.isDisposed || token !== this.renderToken) return;
    this.pages = pages;
    this.pageIndex = Math.min(this.pageIndex, Math.max(0, pages.length - 1));
    this.setError(null);
    this.show();
  }

  private async draw(text: string): Promise<DrawnPage[]> {
    if (this.kind === "drawio") return drawioPages(text);
    if (this.kind === "excalidraw") return [{ name: "", ...excalidrawToSvg(text) }];
    if (!text.trim()) return [{ name: "", svg: "", shapes: 0, connectors: 0 }];
    const width = this.mermaidWidth();
    const result = await drawMermaid(text, width);
    if ("error" in result) throw new Error(result.error);
    this.drawnForWidth = width;
    return [{ name: mermaidType(text), svg: result.svg, shapes: 0, connectors: 0 }];
  }

  /** The room a Mermaid drawing is laid out for (0 while the tab has no size yet). */
  private mermaidWidth(): number {
    const room = this.stage.clientWidth - FIT_MARGIN * 2;
    return room > 0 ? Math.max(WIDTH_STEP, Math.floor(room / WIDTH_STEP) * WIDTH_STEP) : 0;
  }

  /** Puts the current page's drawing on the canvas. */
  private show(): void {
    const page = this.pages[this.pageIndex];
    this.updateInfo();
    const blank = !page?.svg || (this.kind !== "mermaid" && page.shapes + page.connectors === 0);
    this.empty.hidden = !blank;
    if (blank) {
      this.empty.textContent = "Nothing to draw yet";
      this.canvas.replaceChildren();
      this.size = { width: 0, height: 0 };
      this.findBar()?.refresh();
      return;
    }
    const node = cleanDiagramSvg(page.svg, { embeddedImages: this.kind !== "mermaid" });
    if (!(node instanceof SVGSVGElement)) {
      this.setError("The drawing couldn't be shown.");
      return;
    }
    const box = node.viewBox.baseVal;
    const width = box && box.width > 0 ? box.width : Number(node.getAttribute("width")) || 300;
    const height = box && box.height > 0 ? box.height : Number(node.getAttribute("height")) || 150;
    // Its own size in px: the canvas scales it (the renderer's max-width would shrink it first).
    node.setAttribute("width", String(width));
    node.setAttribute("height", String(height));
    node.style.maxWidth = "none";
    node.style.width = `${width}px`;
    node.style.height = `${height}px`;
    this.size = { width, height };
    this.canvas.replaceChildren(node);
    if (this.fitted) this.fit();
    else this.apply();
    this.findBar()?.refresh();
  }

  private updateInfo(): void {
    const page = this.pages[this.pageIndex];
    const parts = [KIND_LABEL[this.kind]];
    if (this.kind === "mermaid") {
      if (page?.name) parts.push(page.name);
    } else if (page) {
      if (this.pages.length > 1) parts.push(count(this.pages.length, "page"));
      parts.push(count(page.shapes, "shape"), count(page.connectors, "connector"));
    }
    this.summary.textContent = parts.join(" · ");
    const several = this.pages.length > 1;
    this.pageSelect.hidden = !several;
    if (several) {
      const names = this.pages.map((p) => p.name);
      const shown = Array.from(this.pageSelect.options, (o) => o.textContent ?? "");
      if (names.length !== shown.length || names.some((n, i) => n !== shown[i]))
        this.pageSelect.replaceChildren(...names.map((n) => h("option", null, n)));
      this.pageSelect.selectedIndex = this.pageIndex;
    }
  }

  private setError(message: string | null): void {
    this.error = message;
    this.problem.hidden = !message;
    if (message)
      this.problem.replaceChildren(
        icon("circle-alert"),
        h("span", null, `Can't draw this diagram. ${message}`),
      );
    if (message && !this.canvas.firstChild) {
      this.empty.hidden = true;
      this.updateInfo();
    }
  }

  // ---- Moving and zooming ----

  private apply(): void {
    const { scale, x, y } = this.view;
    this.canvas.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
    this.zoomLabel.textContent = this.size.width > 0 ? `${Math.round(scale * 100)}%` : "";
  }

  /** The scale at which the whole drawing shows (never past its actual size). */
  private fitScale(): number {
    const roomX = this.stage.clientWidth - FIT_MARGIN * 2;
    const roomY = this.stage.clientHeight - FIT_MARGIN * 2;
    if (roomX <= 0 || roomY <= 0 || this.size.width <= 0 || this.size.height <= 0) return 1;
    return Math.min(1, roomX / this.size.width, roomY / this.size.height);
  }

  private fit(): void {
    this.fitted = true;
    const scale = this.fitScale();
    this.view = {
      scale,
      x: (this.stage.clientWidth - this.size.width * scale) / 2,
      y: (this.stage.clientHeight - this.size.height * scale) / 2,
    };
    this.apply();
  }

  /** Zooms by `factor`, keeping the point (cx, cy) of the stage where it is. */
  private zoomAt(factor: number, cx: number, cy: number): void {
    if (this.size.width <= 0) return;
    // Out as far as the whole drawing (a large one fits below the usual floor).
    const floor = Math.min(0.25, this.fitScale());
    const next = Math.min(MAX_SCALE, Math.max(floor, this.view.scale * factor));
    const f = next / this.view.scale;
    this.view = {
      scale: next,
      x: cx - (cx - this.view.x) * f,
      y: cy - (cy - this.view.y) * f,
    };
    this.fitted = false;
    this.apply();
  }

  private onWheel(e: WheelEvent): void {
    if (this.size.width <= 0) return;
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      const r = this.stage.getBoundingClientRect();
      this.zoomAt(e.deltaY < 0 ? 1.1 : 1 / 1.1, e.clientX - r.left, e.clientY - r.top);
      return;
    }
    // Lines (a mouse wheel on some systems) as pixels; Shift turns the wheel sideways.
    const unit = e.deltaMode === 1 ? 32 : 1;
    const dx = (e.shiftKey && e.deltaX === 0 ? e.deltaY : e.deltaX) * unit;
    const dy = (e.shiftKey && e.deltaX === 0 ? 0 : e.deltaY) * unit;
    this.view = { ...this.view, x: this.view.x - dx, y: this.view.y - dy };
    this.fitted = false;
    this.apply();
  }

  private onPointerDown(e: PointerEvent): void {
    if (e.button !== 0 || this.size.width <= 0) return;
    if ((e.target as Element).closest("a")) return;
    // Dragging moves the drawing; it mustn't select its text.
    e.preventDefault();
    this.element.focus({ preventScroll: true });
    this.drag = { id: e.pointerId, x: e.clientX - this.view.x, y: e.clientY - this.view.y };
    this.stage.setPointerCapture(e.pointerId);
  }

  private onPointerMove(e: PointerEvent): void {
    const drag = this.drag;
    if (!drag || drag.id !== e.pointerId) return;
    const x = e.clientX - drag.x;
    const y = e.clientY - drag.y;
    if (x === this.view.x && y === this.view.y) return;
    this.view = { ...this.view, x, y };
    this.fitted = false;
    this.stage.classList.add("is-dragging");
    this.apply();
  }

  private endDrag(e: PointerEvent): void {
    if (this.drag?.id !== e.pointerId) return;
    this.drag = null;
    this.stage.classList.remove("is-dragging");
    if (this.stage.hasPointerCapture(e.pointerId)) this.stage.releasePointerCapture(e.pointerId);
  }

  // ---- Find ----

  /**
   * Brings the find bar's current match into view and marks its line. The bar scrolls a
   * scroller, and here nothing scrolls, so the match is found again the way the bar finds it
   * (the same text nodes, in order, as one block) and the drawing is moved to it.
   */
  private revealMatch(): void {
    for (const el of Array.from(this.canvas.querySelectorAll(".diagram-find-current")))
      el.classList.remove("diagram-find-current");
    const bar = this.findBar();
    if (!bar?.isOpen || bar.current < 0) return;
    const nodes: Text[] = [];
    const segments: TextSegment[] = [];
    const walker = document.createTreeWalker(this.canvas, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      nodes.push(n as Text);
      segments.push({ text: (n as Text).data, block: 0 });
    }
    const found = findInSegments(segments, bar.options);
    const match = typeof found === "string" ? undefined : found[bar.current];
    const line = match ? nodes[match.startSegment]?.parentElement : null;
    if (!line) return;
    line.classList.add("diagram-find-current");
    const rect = line.getBoundingClientRect();
    const box = this.stage.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return;
    const margin = 32;
    const inView =
      rect.left >= box.left + margin &&
      rect.right <= box.right - margin &&
      rect.top >= box.top + margin &&
      rect.bottom <= box.bottom - margin;
    if (inView) return;
    this.view = {
      ...this.view,
      x: this.view.x + (box.left + box.width / 2) - (rect.left + rect.width / 2),
      y: this.view.y + (box.top + box.height / 2) - (rect.top + rect.height / 2),
    };
    this.fitted = false;
    this.apply();
  }

  // ---- The tab ----

  override onShow(): void {
    super.onShow();
    this.onResize();
  }

  onResize(): void {
    if (this.store.isDisposed || this.stage.clientWidth <= 0) return;
    // A Mermaid drawing is laid out for its room: again when that changed by a step.
    if (
      this.kind === "mermaid" &&
      this.canvas.firstChild &&
      this.mermaidWidth() !== this.drawnForWidth
    ) {
      void this.render();
      return;
    }
    if (this.fitted) this.fit();
  }
}

export function diagramViewerDescriptors(services: WorkbenchServices): DockViewDescriptor[] {
  return [
    fileDescriptor(
      "diagramPreview",
      (name) => `Preview ${name}`,
      (path) => new DiagramPreview(path, services),
    ),
  ];
}

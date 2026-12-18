// The PDF viewer (dock view "pdfView", state `{ path }`): the pages under each other, drawn by
// pdf.js (Apache-2.0) with a viewer of our own around its display API. Only the pages near the
// view have a canvas and a text layer; text can be selected and searched (Ctrl/Cmd+F), links and
// the outline jump to their targets.
//
// Where pdf.js, its worker, its data and the file's bytes come from is pdfSource.ts; pages are
// drawn on the main thread (no renderer worker), one document per parser worker.

import type {
  PDFDocumentLoadingTask,
  PDFDocumentProxy,
  PDFPageProxy,
  RenderTask,
} from "pdfjs-dist/legacy/build/pdf.mjs";
import type { Json } from "../../core/dock/index";
import { h, on } from "../../core/dom/index";
import { fsIpc } from "../../core/ipc/fs";
import { type Disposable, DisposableStore } from "../../core/lifecycle/index";
import { basename } from "../../core/paths/index";
import { type IconName, icon } from "../../ui/Icon";
import { type MenuItem, showMenu } from "../../ui/Menu";
import { setTooltip } from "../../ui/Tooltip";
import type { DockViewDescriptor } from "../../workbench/dock/views";
import type { WorkbenchServices } from "../../workbench/services";
import {
  anchorAt,
  anchorOffset,
  CSS_UNITS,
  clampZoom,
  currentPage,
  isZoomMode,
  normalizeRotation,
  outputScale,
  type PageBoxes,
  pageBoxes,
  pageScrollTop,
  pageWindow,
  parsePageNumber,
  resolveZoom,
  rotatedSize,
  type ScrollAnchor,
  type Size,
  stepZoom,
  visiblePages,
  wheelZoom,
  type ZoomMode,
  type ZoomSetting,
  zoomLabel,
  zoomScrollLeft,
} from "./pdfLayout";
import {
  errorMessage,
  isPageRef,
  isRecord,
  type LinkTarget,
  linkElements,
  type OutlineNode,
  outlineItems,
  passwordPrompt,
} from "./pdfParts";
import {
  BundledBinaryData,
  fileRangeTransport,
  loadPdfJs,
  PDF_WORKER_URL,
  type PdfJs,
  RANGE_CHUNK_BYTES,
  WHOLE_FILE_BYTES,
} from "./pdfSource";
import { FileView, fileDescriptor } from "./views";

export const PDF_EXTENSIONS = [".pdf"];

type PdfTextLayer = InstanceType<PdfJs["TextLayer"]>;
type PdfWorker = InstanceType<PdfJs["PDFWorker"]>;

/** Pixels between pages and around them. */
const PAGE_GAP = 12;
/** A canvas is at most this many pixels (64 MB of memory); past it the page is drawn coarser. */
const MAX_CANVAS_PIXELS = 2 ** 24;
/** After a zoom, pages are drawn again once it has rested this long. */
const REDRAW_DELAY_MS = 140;
/**
 * Find covers the text of at most this many pages (those around the one in view) and this many
 * runs of text: each run is an element, and a search walks them all.
 */
const FIND_MAX_PAGES = 500;
const FIND_MAX_RUNS = 300_000;
/** Pages whose text is read at the same time for find. */
const FIND_BATCH = 6;
const OUTLINE_MAX_ROWS = 5000;
const SCROLL_LINE_PX = 40;

/** An open (or opening) document and what ends with it. */
interface Session {
  closed: boolean;
  readonly store: DisposableStore;
  pdfjs: PdfJs | null;
  worker: Worker | null;
  pdfWorker: PdfWorker | null;
  task: PDFDocumentLoadingTask | null;
  doc: PDFDocumentProxy | null;
}

/** An open document: what a page needs to be read and drawn. */
interface OpenSession extends Session {
  pdfjs: PdfJs;
  doc: PDFDocumentProxy;
}

interface PageSlot {
  readonly index: number;
  readonly el: HTMLElement;
  /** In points, before the reader's rotation: the first page's until this page has been read. */
  size: Size;
  /** The element's size as last written. */
  width: number;
  height: number;
  proxy: PDFPageProxy | null;
  loading: Promise<PDFPageProxy | null> | null;
  canvas: HTMLCanvasElement | null;
  /** The `drawKey` the canvas shows, and the one that failed. */
  drawn: string;
  failed: string;
  text: { el: HTMLElement; layer: PdfTextLayer; ready: Promise<void> } | null;
  links: HTMLElement | null;
  linksAsked: boolean;
}

interface RenderJob {
  readonly slot: PageSlot;
  readonly key: string;
  task: RenderTask | null;
  cancelled: boolean;
}

/** What stays where it is over a new layout: a point of the document under a point of the view. */
interface Keep {
  anchor: ScrollAnchor;
  x: number;
  y: number;
  left: number;
  width: number;
}

type PdfAction =
  | { type: "previous" }
  | { type: "next" }
  | { type: "page"; page: number }
  | { type: "zoom"; zoom: ZoomSetting | "in" | "out" }
  | { type: "rotate" }
  | { type: "outline" };

/** What the commands and the state tree report. */
export interface PdfViewInfo {
  /** 1-based; 0 until a document is open. */
  page: number;
  pages: number;
  /** 1 is 100%. */
  zoom: number;
  /** How the zoom is chosen: a fit mode, or "custom" for a fixed factor. */
  zoomMode: ZoomMode | "custom";
  /** Degrees the reader turned the pages by: 0, 90, 180 or 270. */
  rotation: number;
}

/** A page's size in points at the rotation the document gives it. */
function pageSize(page: PDFPageProxy): Size {
  const viewport = page.getViewport({ scale: 1 });
  return { width: viewport.width, height: viewport.height };
}

export class PdfView extends FileView {
  private readonly scroller = h("div", { class: "pdf-scroller", tabindex: "0" });
  private readonly pages = h("div", { class: "pdf-pages" });
  private readonly notice = h("div", { class: "pdf-notice", hidden: true });
  private readonly outline = h("div", { class: "pdf-outline", hidden: true, role: "tree" });
  private readonly pageInput = h("input", {
    class: "input pdf-page-input",
    type: "text",
    inputmode: "numeric",
    spellcheck: "false",
    autocomplete: "off",
    "aria-label": "Page",
  });
  private readonly pageCount = h("span", { class: "pdf-page-count" });
  private readonly zoomText = h("span", { class: "pdf-zoom-text" }, "100%");
  private readonly zoomButton = h(
    "button",
    { class: "pdf-zoom-button pdf-secondary", type: "button", "aria-haspopup": "menu" },
    this.zoomText,
    icon("chevron-down"),
  );
  private readonly previousButton: HTMLButtonElement;
  private readonly nextButton: HTMLButtonElement;
  private readonly outlineButton: HTMLButtonElement;

  private session: Session | null = null;
  private slots: PageSlot[] = [];
  /** Slots holding a canvas or a text layer. */
  private readonly live = new Set<PageSlot>();
  /** The pages to draw, nearest the middle of the view first. */
  private wanted: PageSlot[] = [];
  private boxes: PageBoxes | null = null;
  private rendering: RenderJob | null = null;
  private readonly linkTargets = new WeakMap<Element, LinkTarget>();

  private zoomSetting: ZoomSetting = "auto";
  private zoomValue = 1;
  private rotation = 0;
  /** The page to show once there's a layout (a document still opening, a hidden tab). */
  private pendingPage: number | null = null;
  /** The layout no longer fits (a page's real size, a new view size) and is redone next frame. */
  private layoutDue = false;
  /**
   * A fit zoom is worked out again at the next layout (a new setting, view size, rotation or
   * document); not when only a page's real size arrived, or the zoom would shift while reading.
   */
  private zoomDue = true;
  private laidOut: Size = { width: 0, height: 0 };
  private savedScroll: { top: number; left: number } | null = null;
  private mtime = -1;
  private status: "loading" | "open" | "failed" = "loading";
  private reported = "";

  private frame = 0;
  private redrawTimer: ReturnType<typeof setTimeout> | undefined;
  private findTimer: ReturnType<typeof setTimeout> | undefined;
  private menu: Disposable | null = null;

  /** Find is open: text layers stay for the pages it covers. */
  private findWanted = false;
  private findWindow: { first: number; last: number } | null = null;

  constructor(path: string, services: WorkbenchServices) {
    super(path, services, "pdf-view");
    this.outlineButton = this.button("list-tree", "Outline", { type: "outline" });
    this.outlineButton.hidden = true;
    this.outlineButton.setAttribute("aria-pressed", "false");
    this.previousButton = this.button("arrow-up", "Previous page", { type: "previous" });
    this.nextButton = this.button("arrow-down", "Next page", { type: "next" });
    const rotate = this.button("rotate-cw", "Rotate clockwise", { type: "rotate" });
    rotate.classList.add("pdf-secondary");
    setTooltip(this.zoomButton, "Zoom");
    const toolbar = h(
      "div",
      { class: "viewer-info pdf-toolbar", role: "toolbar", "aria-label": "PDF" },
      h(
        "div",
        { class: "pdf-toolbar-group" },
        this.outlineButton,
        this.previousButton,
        this.nextButton,
        this.pageInput,
        this.pageCount,
      ),
      h(
        "div",
        { class: "pdf-toolbar-group" },
        this.button("zoom-out", "Zoom out", { type: "zoom", zoom: "out" }),
        this.zoomButton,
        this.button("zoom-in", "Zoom in", { type: "zoom", zoom: "in" }),
        rotate,
      ),
    );
    // Gaps come from here so the layout math (pdfLayout.ts) and the browser agree on them.
    this.pages.style.gap = `${PAGE_GAP}px`;
    this.pages.style.padding = `${PAGE_GAP}px`;
    this.scroller.setAttribute("aria-label", `Pages of ${basename(path)}`);
    this.scroller.append(this.pages);
    // The find bar's anchor sits outside what scrolls: zoomed in, the pages are wider than the
    // view, and the bar would be at their right edge.
    const { anchor } = this.enableFind(this.pages, this.scroller);
    this.element.append(
      toolbar,
      h(
        "div",
        { class: "pdf-main" },
        this.outline,
        h("div", { class: "pdf-stage" }, anchor, this.scroller, this.notice),
      ),
    );
    this.listen();
    this.syncToolbar();
    void this.load();
  }

  // ---- What commands call ----

  /** The page in view, the page count, the zoom and the rotation. */
  info(): PdfViewInfo {
    return {
      page: this.currentPageNumber(),
      pages: this.slots.length,
      zoom: this.zoomValue,
      zoomMode: typeof this.zoomSetting === "number" ? "custom" : this.zoomSetting,
      rotation: this.rotation,
    };
  }

  /** Scrolls page `page` (1-based, clamped to the document) to the top of the view. */
  goToPage(page: number): void {
    if (!Number.isFinite(page)) return;
    this.scrollToPage(Math.round(page), 0);
  }

  nextPage(): void {
    this.goToPage(this.currentPageNumber() + 1);
  }

  previousPage(): void {
    this.goToPage(this.currentPageNumber() - 1);
  }

  /**
   * Sets the zoom: a factor (1 is 100%), a fit mode, or a step "in" / "out". `pointer` (pixels
   * from the scrolled area's top left) is the point that stays put; by default the top middle.
   */
  setZoom(zoom: ZoomSetting | "in" | "out", pointer?: { x: number; y: number }): void {
    let next: ZoomSetting;
    if (zoom === "in") next = stepZoom(this.zoomValue, 1);
    else if (zoom === "out") next = stepZoom(this.zoomValue, -1);
    else if (isZoomMode(zoom)) next = zoom;
    else if (typeof zoom === "number" && Number.isFinite(zoom)) next = clampZoom(zoom);
    else return;
    this.zoomSetting = next;
    this.zoomDue = true;
    this.layout(this.capture(pointer));
    // The pages stretch at once (their old picture scaled) and are drawn sharp when it rests.
    clearTimeout(this.redrawTimer);
    this.redrawTimer = setTimeout(() => {
      this.redrawTimer = undefined;
      this.pump();
    }, REDRAW_DELAY_MS);
    this.showPages();
  }

  /** Turns every page by `degrees` (a multiple of 90; clockwise by default). */
  rotate(degrees = 90): void {
    const rotation = normalizeRotation(this.rotation + degrees);
    if (rotation === this.rotation) return;
    const page = this.currentPageNumber();
    this.rotation = rotation;
    this.zoomDue = true;
    // Text and links are placed for a rotation: they're made again.
    for (const slot of this.slots) this.reset(slot);
    this.live.clear();
    this.layout(null);
    this.scrollToPage(page, 0);
    this.showPages();
  }

  /** Shows or hides the outline beside the pages (nothing without one). */
  toggleOutline(show: boolean = this.outline.hidden !== false): void {
    if (this.outlineButton.hidden) return;
    this.outline.hidden = !show;
    this.outlineButton.classList.toggle("is-on", show);
    this.outlineButton.setAttribute("aria-pressed", String(show));
  }

  /** Follows a destination of the document: a name, or its explicit form. */
  async goToDest(dest: string | readonly unknown[]): Promise<void> {
    const session = this.openSession();
    if (!session) return;
    try {
      const explicit = typeof dest === "string" ? await session.doc.getDestination(dest) : dest;
      if (!Array.isArray(explicit) || session.closed) return;
      const [ref, kind, ...args] = explicit as unknown[];
      let index: number;
      if (typeof ref === "number") index = ref;
      else if (isPageRef(ref)) index = await session.doc.getPageIndex(ref);
      else return;
      const slot = this.slots[index];
      if (!slot || session.closed) return;
      const proxy = await this.pageOf(slot, session);
      if (session.closed) return;
      if (this.layoutDue) this.layout();
      // XYZ, FitH and FitBH name a height on the page (in points, from its bottom).
      const name = isRecord(kind) && typeof kind.name === "string" ? kind.name : "";
      const top =
        name === "XYZ" ? args[1] : name === "FitH" || name === "FitBH" ? args[0] : args[3];
      let offset = 0;
      if (proxy && typeof top === "number" && ["XYZ", "FitH", "FitBH", "FitR"].includes(name)) {
        const left = name === "XYZ" && typeof args[0] === "number" ? args[0] : 0;
        const point: unknown = this.viewportOf(proxy, this.zoomValue).convertToViewportPoint(
          left,
          top,
        );
        const y: unknown = Array.isArray(point) ? point[1] : null;
        if (typeof y === "number" && Number.isFinite(y))
          offset = Math.min(Math.max(0, y), this.boxes?.heights[index] ?? 0);
      }
      this.scrollToPage(index + 1, offset);
    } catch {
      // A destination the document doesn't have: stay where we are.
    }
  }

  // ---- Find ----

  /**
   * Find searches the text layers, and only the pages near the view have one: this makes them
   * for the pages around the one in view (FIND_MAX_PAGES, or fewer in a document dense enough to
   * pass FIND_MAX_RUNS), text only. They stay until find closes.
   */
  override prepareFind(): void | Promise<void> {
    this.findWanted = true;
    const session = this.openSession();
    if (!session || !this.slots.length) return;
    const page = Math.max(0, this.currentPageNumber() - 1);
    const covered = this.findWindow;
    // Covered, or being read: text that arrives later reaches find by refreshFindSoon.
    if (covered && page >= covered.first && page <= covered.last) return;
    const pagesCovered = pageWindow(page, this.slots.length, FIND_MAX_PAGES);
    this.findWindow = pagesCovered;
    return this.readFindText(session, pagesCovered);
  }

  private async readFindText(
    session: OpenSession,
    covered: { first: number; last: number },
  ): Promise<void> {
    let runs = 0;
    for (let first = covered.first; first <= covered.last; first += FIND_BATCH) {
      // Closed, find closed, another search started further on, or the tab hidden: stop.
      if (session.closed || !this.findWanted || this.findWindow !== covered) return;
      if (!this.visible) {
        this.findWindow = null;
        return;
      }
      const batch = this.slots.slice(first, Math.min(covered.last, first + FIND_BATCH - 1) + 1);
      await Promise.all(
        batch.map(async (slot) => {
          const proxy = await this.pageOf(slot, session);
          if (proxy && !session.closed && this.findWindow === covered)
            await this.addText(slot, proxy, session);
        }),
      );
      for (const slot of batch) runs += slot.text?.layer.textDivs.length ?? 0;
      if (runs > FIND_MAX_RUNS) {
        covered.last = Math.min(covered.last, first + FIND_BATCH - 1);
        break;
      }
    }
    this.searchAgain();
  }

  /** Find looks at the text again; a search that had found nothing goes to its first match. */
  private searchAgain(): void {
    const bar = this.findBar();
    if (!bar?.isOpen || !this.visible) return;
    if (bar.info().matches === 0) bar.search(true);
    else bar.refresh();
  }

  override closeFind(): void {
    super.closeFind();
    this.findWanted = false;
    this.findWindow = null;
    // The text layers kept for find go with the next update.
    this.schedule();
  }

  private keepsText(index: number): boolean {
    const covered = this.findWindow;
    return this.findWanted && !!covered && index >= covered.first && index <= covered.last;
  }

  /** New text is on the page: find looks again, once for a burst of pages. */
  private refreshFindSoon(): void {
    if (this.findTimer !== undefined || !this.findBar()?.isOpen) return;
    this.findTimer = setTimeout(() => {
      this.findTimer = undefined;
      this.searchAgain();
    }, 300);
  }

  // ---- The toolbar ----

  private button(glyph: IconName, label: string, action: PdfAction): HTMLButtonElement {
    const el = h("button", { class: "icon-button", type: "button" }, icon(glyph));
    setTooltip(el, label);
    this.store.add(on(el, "click", () => this.perform(action)));
    return el;
  }

  /** Every control of the view acts through here: as the command (`viewer.action`). */
  private perform(action: PdfAction): void {
    if (action.type === "previous") this.act("previousPage");
    else if (action.type === "next") this.act("nextPage");
    else if (action.type === "page") this.act("goToPage", action.page);
    else if (action.type === "zoom") this.act("zoom", action.zoom);
    else this.act(action.type);
  }

  override viewerInfo(): Json {
    return { kind: "pdf", ...this.info() };
  }

  /**
   * "goToPage" (a page number), "nextPage", "previousPage", "zoomIn", "zoomOut", "zoom"
   * ("auto", "fit-width", "fit-page", "in", "out" or a number where 1 is 100%), "rotate",
   * "outline" (shown or not; without a value it flips).
   */
  override viewerAction(action: string, value?: unknown): unknown {
    if (action === "goToPage") this.goToPage(Number(value));
    else if (action === "nextPage") this.nextPage();
    else if (action === "previousPage") this.previousPage();
    else if (action === "zoomIn") this.setZoom("in");
    else if (action === "zoomOut") this.setZoom("out");
    else if (action === "zoom") {
      const named = ["auto", "fit-width", "fit-page", "in", "out"].includes(String(value));
      if (!named && !(Number(value) > 0))
        throw new Error(
          '`value` is "auto", "fit-width", "fit-page", "in", "out" or a number (1 is 100%).',
        );
      this.setZoom(named ? (value as ZoomSetting | "in" | "out") : Number(value));
    } else if (action === "rotate") this.rotate();
    else if (action === "outline")
      this.toggleOutline(typeof value === "boolean" ? value : undefined);
    else return super.viewerAction(action, value);
    return this.viewerInfo();
  }

  private openZoomMenu(): void {
    const item = (label: string, zoom: ZoomSetting, separatorBefore = false): MenuItem => ({
      label,
      checked: this.zoomSetting === zoom,
      separatorBefore,
      run: () => this.perform({ type: "zoom", zoom }),
    });
    this.menu?.dispose();
    this.menu = showMenu(
      this.zoomButton,
      [
        item("Automatic", "auto"),
        item("Fit width", "fit-width"),
        item("Fit page", "fit-page"),
        ...[0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4].map((zoom, i) =>
          item(zoomLabel(zoom), zoom, i === 0),
        ),
      ],
      { label: "Zoom", returnFocus: this.zoomButton },
    );
  }

  private syncToolbar(): void {
    const { page, pages, zoom, rotation } = this.info();
    if (document.activeElement !== this.pageInput) this.pageInput.value = pages ? String(page) : "";
    this.pageInput.disabled = pages === 0;
    this.pageCount.textContent = pages ? `/ ${pages}` : "";
    this.previousButton.disabled = page <= 1;
    this.nextButton.disabled = page >= pages;
    this.zoomText.textContent = zoomLabel(zoom);
    // Listeners (the tab's actions, the state tree) hear of a change, not of every frame.
    const reported = `${page}|${pages}|${zoom}|${this.zoomSetting}|${rotation}`;
    if (reported !== this.reported) {
      this.reported = reported;
      this.changed.fire();
    }
  }

  private listen(): void {
    const { store, scroller } = this;
    store.add(
      on(
        scroller,
        "scroll",
        () => {
          if (this.visible) this.schedule();
        },
        { passive: true },
      ),
    );
    // Ctrl+wheel (and a pinch, which arrives as one) zooms about the pointer.
    store.add(
      on(
        scroller,
        "wheel",
        (e) => {
          if (!e.ctrlKey && !e.metaKey) return;
          e.preventDefault();
          const box = scroller.getBoundingClientRect();
          this.setZoom(wheelZoom(this.zoomValue, e.deltaY), {
            x: e.clientX - box.left,
            y: e.clientY - box.top,
          });
        },
        { passive: false },
      ),
    );
    store.add(on(this.element, "keydown", (e) => this.onKey(e)));
    const resized = new ResizeObserver(() => this.viewResized());
    resized.observe(scroller);
    store.add({ dispose: () => resized.disconnect() });

    store.add(on(this.zoomButton, "click", () => this.openZoomMenu()));
    store.add(on(this.pageInput, "focus", () => this.pageInput.select()));
    store.add(
      on(this.pageInput, "change", () => {
        const page = parsePageNumber(this.pageInput.value, this.slots.length);
        if (page !== null) this.perform({ type: "page", page });
        this.pageInput.value = this.slots.length ? String(this.currentPageNumber()) : "";
      }),
    );
    store.add(
      on(this.pageInput, "keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          // Leaving the field applies it (its change event).
          scroller.focus({ preventScroll: true });
        } else if (e.key === "Escape") {
          e.preventDefault();
          this.pageInput.value = String(this.currentPageNumber());
          scroller.focus({ preventScroll: true });
        }
      }),
    );

    const follow = (e: Event): void => {
      const link = e.target instanceof Element ? e.target.closest(".pdf-link") : null;
      const target = link && this.linkTargets.get(link);
      if (!target) return;
      e.preventDefault();
      this.follow(target);
    };
    store.add(on(this.pages, "click", follow));
    store.add(
      on(this.pages, "keydown", (e) => {
        if (e.key === "Enter") follow(e);
      }),
    );
    store.add(
      on(this.outline, "click", (e) => {
        const el = e.target instanceof Element ? e.target : null;
        const twist = el?.closest(".pdf-outline-twist");
        if (twist) {
          const item = twist.closest(".pdf-outline-item");
          const children = item?.querySelector<HTMLElement>(":scope > .pdf-outline-children");
          if (!item || !children) return;
          children.hidden = !children.hidden;
          twist.classList.toggle("is-open", !children.hidden);
          item.setAttribute("aria-expanded", String(!children.hidden));
          return;
        }
        const title = el?.closest(".pdf-outline-title");
        const target = title && this.linkTargets.get(title);
        if (target) this.follow(target);
      }),
    );

    store.add({
      dispose: () => {
        cancelAnimationFrame(this.frame);
        clearTimeout(this.redrawTimer);
        clearTimeout(this.findTimer);
        this.menu?.dispose();
      },
    });
  }

  /** Scrolling and zooming by key, wherever in the view focus is (but not in a field). */
  private onKey(e: KeyboardEvent): void {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    const target = e.target instanceof Element ? e.target : null;
    if (target?.closest("input, textarea, .md-find, .pdf-outline, .pdf-notice")) return;
    const onControl = !!target?.closest("button, a");
    const { scroller } = this;
    const page = Math.max(SCROLL_LINE_PX, scroller.clientHeight - SCROLL_LINE_PX);
    switch (e.key) {
      case "ArrowDown":
        scroller.scrollTop += SCROLL_LINE_PX;
        break;
      case "ArrowUp":
        scroller.scrollTop -= SCROLL_LINE_PX;
        break;
      case "PageDown":
        scroller.scrollTop += page;
        break;
      case "PageUp":
        scroller.scrollTop -= page;
        break;
      case " ":
        // Space presses the button or link it is on.
        if (onControl) return;
        scroller.scrollTop += e.shiftKey ? -page : page;
        break;
      case "Home":
        scroller.scrollTop = 0;
        break;
      case "End":
        scroller.scrollTop = scroller.scrollHeight;
        break;
      case "+":
      case "=":
        this.perform({ type: "zoom", zoom: "in" });
        break;
      case "-":
        this.perform({ type: "zoom", zoom: "out" });
        break;
      default:
        return;
    }
    e.preventDefault();
  }

  private run(command: string, input: unknown): void {
    void this.services.dispatcher.execute(command, input).catch(() => {});
  }

  private follow(target: LinkTarget): void {
    if (target.url) {
      // Only what the browser opens: a document can name any scheme.
      if (/^(https?|mailto):/i.test(target.url)) this.run("ui.openLink", { url: target.url });
    } else if (target.dest) void this.goToDest(target.dest);
    else if (target.action === "NextPage") this.nextPage();
    else if (target.action === "PrevPage") this.previousPage();
    else if (target.action === "FirstPage") this.goToPage(1);
    else if (target.action === "LastPage") this.goToPage(this.slots.length);
  }

  // ---- Opening the document ----

  private openSession(): OpenSession | null {
    const session = this.session;
    return session && !session.closed && session.doc && session.pdfjs
      ? (session as OpenSession)
      : null;
  }

  private async load(): Promise<void> {
    this.closeSession();
    const session: Session = {
      closed: false,
      store: new DisposableStore(),
      pdfjs: null,
      worker: null,
      pdfWorker: null,
      task: null,
      doc: null,
    };
    this.session = session;
    this.status = "loading";
    try {
      const [pdfjs, stat] = await Promise.all([loadPdfJs(), fsIpc.stat(this.path)]);
      if (session.closed) return;
      session.pdfjs = pdfjs;
      this.mtime = stat.mtimeMs;
      const worker = new Worker(PDF_WORKER_URL, { name: "pdf" });
      session.worker = worker;
      // A worker script that didn't load says so only here: pdf.js would wait for it forever.
      session.store.add(
        on(worker, "error", () => {
          if (!session.doc) this.fail(session, new Error("its reader couldn't start."));
        }),
      );
      // Errors only, in the worker too: a damaged file would fill the console with its repairs.
      const verbosity = pdfjs.VerbosityLevel.ERRORS;
      session.pdfWorker = pdfjs.PDFWorker.create({ port: worker, verbosity });
      const source =
        stat.size <= WHOLE_FILE_BYTES
          ? { data: await fsIpc.read(this.path) }
          : {
              range: fileRangeTransport(pdfjs, this.path, stat.size, (err) =>
                this.fail(session, err),
              ),
              rangeChunkSize: RANGE_CHUNK_BYTES,
              // Read what's shown, not the whole file behind it.
              disableAutoFetch: true,
              disableStream: true,
            };
      if (session.closed) return;
      const task = pdfjs.getDocument({
        ...source,
        worker: session.pdfWorker,
        BinaryDataFactory: BundledBinaryData,
        useWorkerFetch: false,
        disableWorkerRendering: true,
        enableXfa: false,
        verbosity,
      });
      session.task = task;
      task.onPassword = (update: (password: string) => void, reason: number) => {
        if (session.closed) return;
        this.askPassword(update, reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD);
      };
      const doc = await task.promise;
      if (session.closed) return;
      const first = await doc.getPage(1);
      if (session.closed) return;
      session.doc = doc;
      this.open(session as OpenSession, first);
    } catch (err) {
      this.fail(session, err);
    }
  }

  private open(session: OpenSession, first: PDFPageProxy): void {
    const size = pageSize(first);
    this.slots = Array.from({ length: session.doc.numPages }, (_, index) => ({
      index,
      el: h("div", { class: "pdf-page", "data-page": String(index + 1) }),
      size,
      width: 0,
      height: 0,
      proxy: index === 0 ? first : null,
      loading: null,
      canvas: null,
      drawn: "",
      failed: "",
      text: null,
      links: null,
      linksAsked: false,
    }));
    this.pages.replaceChildren(...this.slots.map((slot) => slot.el));
    this.status = "open";
    this.zoomDue = true;
    this.showNotice(null);
    this.layout(null);
    this.showPages();
    this.syncToolbar();
    void this.readOutline(session);
    // Find was open over the document this one replaces (the file changed): search it again.
    const bar = this.findBar();
    if (bar?.isOpen) {
      const ready = this.prepareFind();
      if (ready) void ready.then(() => !session.closed && bar.isOpen && bar.refresh());
    }
  }

  private fail(session: Session, err: unknown): void {
    if (session.closed || session !== this.session) return;
    this.closeSession();
    this.status = "failed";
    this.showNotice(h("div", { class: "empty-state" }, errorMessage(err)));
    this.syncToolbar();
  }

  /** Ends the open document: its drawing, its pages, pdf.js's document and the worker. */
  private closeSession(): void {
    const session = this.session;
    this.session = null;
    if (this.rendering) {
      this.rendering.cancelled = true;
      this.rendering.task?.cancel();
      this.rendering = null;
    }
    for (const slot of this.slots) this.reset(slot);
    this.slots = [];
    this.live.clear();
    this.wanted = [];
    this.boxes = null;
    this.findWindow = null;
    this.pages.replaceChildren();
    this.outline.replaceChildren();
    this.outlineButton.hidden = true;
    this.toggleOutlineOff();
    if (!session || session.closed) return;
    session.closed = true;
    session.store.dispose();
    const { task, pdfWorker, worker } = session;
    const end = (): void => {
      pdfWorker?.destroy();
      worker?.terminate();
    };
    // pdf.js closes the document in the worker first; then the worker goes.
    if (task) void task.destroy().then(end, end);
    else end();
  }

  private toggleOutlineOff(): void {
    this.outline.hidden = true;
    this.outlineButton.classList.remove("is-on");
    this.outlineButton.setAttribute("aria-pressed", "false");
  }

  /** What's shown in place of the pages: an error, the password prompt. */
  private showNotice(content: HTMLElement | null): void {
    this.notice.replaceChildren(...(content ? [content] : []));
    this.notice.hidden = !content;
    this.scroller.hidden = !!content;
  }

  private askPassword(update: (password: string) => void, wrong: boolean): void {
    const session = this.session;
    if (!session) return;
    const { element, input } = passwordPrompt(session.store, wrong, update);
    this.showNotice(element);
    if (this.visible && this.element.contains(document.activeElement)) input.focus();
  }

  private async readOutline(session: OpenSession): Promise<void> {
    let nodes: readonly OutlineNode[] | null = null;
    try {
      nodes = (await session.doc.getOutline()) as readonly OutlineNode[] | null;
    } catch {
      // A broken outline: the document without one.
    }
    if (session.closed || !nodes?.length) return;
    const budget = { rows: OUTLINE_MAX_ROWS };
    this.outline.replaceChildren(...outlineItems(nodes, this.linkTargets, budget));
    this.outlineButton.hidden = false;
  }

  // ---- Layout ----

  private currentPageNumber(): number {
    if (!this.slots.length) return 0;
    if (this.pendingPage !== null) return this.pendingPage;
    if (!this.boxes) return 1;
    return currentPage(this.boxes, this.scroller.scrollTop, this.scroller.clientHeight);
  }

  private contentWidth(boxes: PageBoxes): number {
    return Math.max(this.scroller.clientWidth, boxes.width);
  }

  /** What is under `pointer` (by default the top middle of the view), to keep it there. */
  private capture(pointer?: { x: number; y: number }): Keep | null {
    const boxes = this.boxes;
    if (!boxes || this.pendingPage !== null) return null;
    const x = pointer?.x ?? this.scroller.clientWidth / 2;
    const y = pointer?.y ?? 0;
    return {
      anchor: anchorAt(boxes, this.scroller.scrollTop + y),
      x,
      y,
      left: this.scroller.scrollLeft,
      width: this.contentWidth(boxes),
    };
  }

  /**
   * Sizes and places the pages for the zoom, the rotation and the view's size. `keep` is the
   * point that stays put (by default the top of the view); null starts at the pending page.
   */
  private layout(keep: Keep | null = this.capture()): void {
    if (!this.slots.length) return;
    const { scroller } = this;
    const view = { width: scroller.clientWidth, height: scroller.clientHeight };
    // A hidden tab has no size: laid out when it shows.
    if (view.width <= 0 || view.height <= 0) {
      this.layoutDue = true;
      return;
    }
    this.layoutDue = false;
    this.laidOut = view;
    if (this.zoomDue) {
      // A fit is to the page being read.
      const current = this.slots[Math.max(1, this.currentPageNumber()) - 1] ?? this.slots[0];
      this.zoomValue = resolveZoom(
        this.zoomSetting,
        rotatedSize(current?.size ?? { width: 1, height: 1 }, this.rotation),
        view,
        PAGE_GAP,
      );
      this.zoomDue = false;
    }
    const boxes = pageBoxes(
      this.slots.map((slot) => rotatedSize(slot.size, this.rotation)),
      this.zoomValue,
      PAGE_GAP,
    );
    this.boxes = boxes;
    // The text layers size themselves and their text from this (pdf.js's contract).
    this.pages.style.setProperty("--total-scale-factor", String(this.zoomValue * CSS_UNITS));
    for (const slot of this.slots) {
      const width = boxes.widths[slot.index] ?? 1;
      const height = boxes.heights[slot.index] ?? 1;
      if (slot.width === width && slot.height === height) continue;
      slot.width = width;
      slot.height = height;
      slot.el.style.width = `${width}px`;
      slot.el.style.height = `${height}px`;
    }
    if (keep) {
      scroller.scrollTop = Math.max(0, anchorOffset(boxes, keep.anchor) - keep.y);
      scroller.scrollLeft = zoomScrollLeft(keep.left, keep.x, keep.width, this.contentWidth(boxes));
    } else if (this.pendingPage !== null) {
      scroller.scrollTop = pageScrollTop(boxes, this.pendingPage);
    }
    this.pendingPage = null;
  }

  private scrollToPage(page: number, offset: number): void {
    if (!this.slots.length) return;
    const target = Math.min(this.slots.length, Math.max(1, page));
    if (!this.boxes || this.layoutDue) {
      this.pendingPage = target;
      this.syncToolbar();
      return;
    }
    this.scroller.scrollTop = pageScrollTop(this.boxes, target) + offset;
    this.showPages();
  }

  private viewResized(): void {
    const { clientWidth: width, clientHeight: height } = this.scroller;
    if (width <= 0 || height <= 0) return;
    if (width === this.laidOut.width && height === this.laidOut.height) return;
    // A fixed zoom keeps its pages; a fit follows the view.
    if (typeof this.zoomSetting !== "number" || !this.boxes) {
      this.layoutDue = true;
      this.zoomDue = true;
    }
    this.laidOut = { width, height };
    this.schedule();
  }

  private schedule(): void {
    if (this.frame || this.store.isDisposed) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.showPages();
    });
  }

  // ---- Pages near the view ----

  /** Makes what the pages near the view need, and lets go of the ones scrolled away. */
  private showPages(): void {
    const session = this.openSession();
    if (!session || !this.visible) return;
    if (this.layoutDue) this.layout();
    const boxes = this.boxes;
    if (!boxes) return;
    const top = this.scroller.scrollTop;
    const height = this.scroller.clientHeight;
    const near = visiblePages(boxes, top, height, height / 2);
    const kept = visiblePages(boxes, top, height, height * 2);
    if (!near || !kept) return;
    for (const slot of [...this.live])
      if (slot.index < kept.first || slot.index > kept.last) this.release(slot);
    const middle = top + height / 2;
    const distance = (slot: PageSlot): number =>
      Math.abs((boxes.tops[slot.index] ?? 0) + (boxes.heights[slot.index] ?? 0) / 2 - middle);
    this.wanted = this.slots
      .slice(near.first, near.last + 1)
      .sort((a, b) => distance(a) - distance(b));
    for (const slot of this.wanted) void this.prepare(slot, session);
    this.pump();
    this.syncToolbar();
  }

  /** The page itself, read from the document once; its real size replaces the assumed one. */
  private pageOf(slot: PageSlot, session: OpenSession): Promise<PDFPageProxy | null> {
    if (slot.proxy) return Promise.resolve(slot.proxy);
    slot.loading ??= session.doc.getPage(slot.index + 1).then(
      (proxy) => {
        if (session.closed) return null;
        slot.proxy = proxy;
        const size = pageSize(proxy);
        if (size.width !== slot.size.width || size.height !== slot.size.height) {
          slot.size = size;
          this.layoutDue = true;
          this.schedule();
        }
        return proxy;
      },
      // A page that can't be read stays an empty sheet; it isn't asked for again.
      () => null,
    );
    return slot.loading;
  }

  private async prepare(slot: PageSlot, session: OpenSession): Promise<void> {
    const proxy = await this.pageOf(slot, session);
    if (!proxy || session.closed || !this.wanted.includes(slot)) return;
    void this.addText(slot, proxy, session);
    void this.addLinks(slot, proxy, session);
  }

  private rotationOf(proxy: PDFPageProxy): number {
    return normalizeRotation(proxy.rotate + this.rotation);
  }

  private viewportOf(proxy: PDFPageProxy, zoom: number): ReturnType<PDFPageProxy["getViewport"]> {
    return proxy.getViewport({ scale: zoom * CSS_UNITS, rotation: this.rotationOf(proxy) });
  }

  private pixelRatio(): number {
    return this.element.ownerDocument.defaultView?.devicePixelRatio ?? 1;
  }

  /** What a page's picture depends on: drawn again when this changes. */
  private drawKey(slot: PageSlot): string {
    return `${this.zoomValue}|${this.rotation}|${this.pixelRatio()}|${slot.width}x${slot.height}`;
  }

  /** Draws the wanted pages one at a time; a page no longer wanted stops being drawn. */
  private pump(): void {
    const session = this.openSession();
    if (!session || !this.visible || !this.boxes) return;
    const job = this.rendering;
    if (job) {
      if (job.key === this.drawKey(job.slot) && this.wanted.includes(job.slot)) return;
      // Its end starts the next one.
      job.cancelled = true;
      job.task?.cancel();
      return;
    }
    // A zoom still moving: wait for it to rest.
    if (this.redrawTimer !== undefined) return;
    const slot = this.wanted.find((s) => {
      const key = this.drawKey(s);
      return s.drawn !== key && s.failed !== key;
    });
    if (slot) void this.draw(slot, session);
  }

  private async draw(slot: PageSlot, session: OpenSession): Promise<void> {
    const job: RenderJob = { slot, key: this.drawKey(slot), task: null, cancelled: false };
    this.rendering = job;
    let canvas: HTMLCanvasElement | null = null;
    try {
      const proxy = await this.pageOf(slot, session);
      if (job.cancelled || session.closed) return;
      if (!proxy) throw new Error("The page couldn't be read.");
      const viewport = this.viewportOf(proxy, this.zoomValue);
      const scale = outputScale(slot.width, slot.height, this.pixelRatio(), MAX_CANVAS_PIXELS);
      // A new canvas, swapped in when it's done: the old picture stays until then.
      canvas = h("canvas", { class: "pdf-canvas" });
      canvas.width = Math.max(1, Math.round(slot.width * scale));
      canvas.height = Math.max(1, Math.round(slot.height * scale));
      job.task = proxy.render({
        canvas,
        viewport,
        transform: [canvas.width / viewport.width, 0, 0, canvas.height / viewport.height, 0, 0],
      });
      await job.task.promise;
      if (job.cancelled || session.closed) return;
      this.dropCanvas(slot);
      slot.canvas = canvas;
      canvas = null;
      slot.el.prepend(slot.canvas);
      slot.drawn = job.key;
      slot.failed = "";
      slot.el.classList.remove("is-failed");
      this.live.add(slot);
    } catch {
      // A cancelled drawing ends here too; anything else marks the page, once per zoom.
      if (!job.cancelled && !session.closed) {
        slot.failed = job.key;
        slot.el.classList.add("is-failed");
      }
    } finally {
      // Release the pixels of a canvas that never made it to the page.
      if (canvas) canvas.width = canvas.height = 0;
      if (this.rendering === job) this.rendering = null;
      if (!session.closed) this.pump();
    }
  }

  private addText(slot: PageSlot, proxy: PDFPageProxy, session: OpenSession): Promise<void> {
    if (slot.text) return slot.text.ready;
    const el = h("div", { class: "pdf-text" });
    const layer = new session.pdfjs.TextLayer({
      textContentSource: proxy.streamTextContent(),
      container: el,
      viewport: this.viewportOf(proxy, this.zoomValue),
    });
    // Under the links, over the canvas.
    slot.el.insertBefore(el, slot.links);
    const ready = (layer.render() as Promise<unknown>).then(
      () => {
        if (slot.text?.layer === layer) this.refreshFindSoon();
      },
      // Cancelled (the page was let go) or text that can't be read: a page without text.
      () => {},
    );
    slot.text = { el, layer, ready };
    this.live.add(slot);
    return ready;
  }

  /** The page's links as elements over it, placed in percent: a zoom doesn't move them. */
  private async addLinks(slot: PageSlot, proxy: PDFPageProxy, session: OpenSession): Promise<void> {
    if (slot.linksAsked) return;
    slot.linksAsked = true;
    const rotation = this.rotation;
    let annotations: unknown[] = [];
    try {
      annotations = await proxy.getAnnotations({ intent: "display" });
    } catch {
      // No links on this page.
    }
    if (session.closed || rotation !== this.rotation) return;
    const links = linkElements(annotations, this.viewportOf(proxy, 1), this.linkTargets);
    if (!links.length) return;
    slot.links = h("div", { class: "pdf-links" }, ...links);
    slot.el.append(slot.links);
  }

  private dropCanvas(slot: PageSlot): void {
    if (!slot.canvas) return;
    // A canvas keeps its pixels until it's collected: give them back now.
    slot.canvas.width = slot.canvas.height = 0;
    slot.canvas.remove();
    slot.canvas = null;
    slot.drawn = "";
  }

  private dropText(slot: PageSlot): void {
    if (!slot.text) return;
    slot.text.layer.cancel();
    slot.text.el.remove();
    slot.text = null;
  }

  /** A page scrolled away: its canvas goes, and its text unless find covers the page. */
  private release(slot: PageSlot): void {
    if (this.rendering?.slot === slot) {
      this.rendering.cancelled = true;
      this.rendering.task?.cancel();
    }
    this.dropCanvas(slot);
    if (!this.keepsText(slot.index)) this.dropText(slot);
    if (!slot.text) {
      this.live.delete(slot);
      slot.proxy?.cleanup();
    }
  }

  /** Everything made for a page goes (a rotation, a closed document). */
  private reset(slot: PageSlot): void {
    this.dropCanvas(slot);
    this.dropText(slot);
    slot.links?.remove();
    slot.links = null;
    slot.linksAsked = false;
    slot.failed = "";
    slot.el.classList.remove("is-failed");
  }

  // ---- The tab ----

  override onShow(): void {
    super.onShow();
    const saved = this.savedScroll;
    this.savedScroll = null;
    this.viewResized();
    if (this.layoutDue) this.layout();
    // A hidden tab can lose its scroll position (the engine's choice): put it back.
    if (saved && this.boxes && this.scroller.scrollTop !== saved.top) {
      this.scroller.scrollTop = saved.top;
      this.scroller.scrollLeft = saved.left;
    }
    this.showPages();
    void this.reloadIfChanged();
  }

  override onHide(): void {
    if (this.visible && this.boxes)
      this.savedScroll = { top: this.scroller.scrollTop, left: this.scroller.scrollLeft };
    super.onHide();
    // Stop drawing; what's drawn stays for coming back.
    if (this.rendering) {
      this.rendering.cancelled = true;
      this.rendering.task?.cancel();
    }
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    clearTimeout(this.redrawTimer);
    this.redrawTimer = undefined;
    this.menu?.dispose();
    this.menu = null;
  }

  /** Coming back to the tab picks up a file written again (a document being built). */
  private async reloadIfChanged(): Promise<void> {
    if (this.status === "loading") return;
    const session = this.session;
    try {
      const stat = await fsIpc.stat(this.path);
      if (this.store.isDisposed || session !== this.session || stat.mtimeMs === this.mtime) return;
      // The new document opens on the page this one is at.
      const page = this.currentPageNumber();
      const opening = this.load();
      this.pendingPage = page > 1 ? page : null;
      await opening;
    } catch {
      // The file is gone: what's shown stays.
    }
  }

  override focus(): void {
    (this.scroller.hidden ? this.element : this.scroller).focus({ preventScroll: true });
  }

  override dispose(): void {
    this.closeSession();
    super.dispose();
  }
}

export function pdfViewerDescriptors(services: WorkbenchServices): DockViewDescriptor[] {
  return [
    fileDescriptor(
      "pdfView",
      (name) => name,
      (path) => new PdfView(path, services),
    ),
  ];
}

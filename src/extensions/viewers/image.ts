// The image canvas shared by the image viewer and the SVG preview: checkerboard behind
// transparent pixels, "fit" until the user zooms, and a size / zoom label. Since D520 it moves
// as photo viewers and maps do: the wheel zooms around the pointer (a touchpad scrolls and
// pinches, wheelIntent.ts), dragging with the left or middle button moves a zoomed picture, a
// double-click goes between fit and actual size. Nothing scrolls: the picture has a place in
// the view. Images come from blob: URLs (workspace files are read through IPC, never by URL).
import { h, on } from "../../core/dom/index";
import { DisposableStore } from "../../core/lifecycle/index";
import { wheelIntent } from "./wheelIntent";

/** The buttons' and viewer.zoom's steps. */
const STEPS = [0.1, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.5, 2, 3, 4, 6, 8, 12, 16, 20];
const MAX_SCALE = 32;
/** Room kept around a fitted picture. */
const MARGIN = 16;

export class ImageCanvas {
  readonly element: HTMLElement;
  private readonly store = new DisposableStore();
  private readonly img: HTMLImageElement;
  private readonly label: HTMLElement;
  private readonly error: HTMLElement;
  /** null = fit to the view (never larger than 100%). */
  private scale: number | null = null;
  /** Where the picture's top left is in the view, while zoomed. */
  private x = 0;
  private y = 0;
  private drag: { id: number; x: number; y: number } | null = null;
  private url: string | null = null;
  private bytes = 0;
  private source: { width: number; height: number; note: string | null } | null = null;
  /** Called when zoom changes (the tab's actions show fit vs. 100%). */
  onZoom: () => void = () => {};

  constructor() {
    this.img = h("img", { class: "image-canvas-img", alt: "", draggable: "false" });
    this.label = h("div", { class: "image-canvas-label" });
    this.error = h("div", { class: "empty-state image-canvas-error", hidden: true });
    this.element = h(
      "div",
      { class: "image-canvas is-fit", tabindex: "0" },
      h("div", { class: "image-canvas-stage" }, this.img),
      this.label,
      this.error,
    );
    const s = this.store;
    s.add(on(this.img, "load", () => this.apply()));
    s.add(
      on(this.img, "error", () =>
        this.showError("This image can't be shown (unsupported or corrupt)."),
      ),
    );
    s.add(
      on(
        this.element,
        "wheel",
        (e) => {
          if (!this.img.naturalWidth) return;
          e.preventDefault();
          const intent = wheelIntent(e);
          if (intent.kind === "zoom") this.zoomTo(this.shownScale() * intent.factor, e);
          else if (this.scale !== null) {
            this.x -= intent.dx;
            this.y -= intent.dy;
            this.apply();
          }
        },
        { passive: false },
      ),
    );
    s.add(
      on(this.element, "dblclick", (e) => {
        if (e.target === this.label) return;
        if (this.scale === null) this.zoomTo(1, e);
        else this.zoom("fit");
      }),
    );
    // Left or middle button: the picture follows the pointer (the middle button would start
    // the web view's own auto-scroll otherwise).
    s.add(
      on(this.element, "pointerdown", (e) => {
        if ((e.button !== 0 && e.button !== 1) || !this.img.naturalWidth) return;
        if (e.target === this.label || this.scale === null) return;
        e.preventDefault();
        this.element.focus({ preventScroll: true });
        this.drag = { id: e.pointerId, x: e.clientX - this.x, y: e.clientY - this.y };
        this.element.setPointerCapture(e.pointerId);
        this.element.classList.add("is-dragging");
      }),
    );
    s.add(
      on(this.element, "mousedown", (e) => {
        if (e.button === 1) e.preventDefault();
      }),
    );
    s.add(
      on(this.element, "pointermove", (e) => {
        if (this.drag?.id !== e.pointerId) return;
        this.x = e.clientX - this.drag.x;
        this.y = e.clientY - this.drag.y;
        this.apply();
      }),
    );
    const end = (e: PointerEvent) => {
      if (this.drag?.id !== e.pointerId) return;
      this.drag = null;
      this.element.classList.remove("is-dragging");
      if (this.element.hasPointerCapture(e.pointerId))
        this.element.releasePointerCapture(e.pointerId);
    };
    s.add(on(this.element, "pointerup", end));
    s.add(on(this.element, "pointercancel", end));
    s.add({ dispose: () => this.setUrl(null, 0) });
  }

  /**
   * Shows the image at `url` (a blob: URL this canvas now owns and revokes). `source`: the
   * file's own picture when what is drawn was decoded from it (its size, and what is shown when
   * that isn't the whole file).
   */
  setUrl(
    url: string | null,
    bytes: number,
    source: { width: number; height: number; note: string | null } | null = null,
  ): void {
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = url;
    this.bytes = bytes;
    this.source = source;
    this.error.hidden = true;
    if (url) this.img.src = url;
    else this.img.removeAttribute("src");
  }

  showError(message: string): void {
    this.error.textContent = message;
    this.error.hidden = false;
    this.label.textContent = "";
  }

  get zoomLevel(): number | null {
    return this.scale;
  }

  /** The buttons and viewer.zoom: a step in or out, fit, or actual size. */
  zoom(
    direction: "in" | "out" | "fit" | "actual",
    at?: { clientX: number; clientY: number },
  ): void {
    if (direction === "fit") {
      this.scale = null;
      this.apply();
      this.onZoom();
      return;
    }
    const now = this.shownScale();
    const next =
      direction === "actual"
        ? 1
        : direction === "in"
          ? (STEPS.find((s) => s > now + 1e-3) ?? now)
          : ([...STEPS].reverse().find((s) => s < now - 1e-3) ?? now);
    this.zoomTo(next, at, direction === "actual");
  }

  /** The scale the picture is drawn at now. */
  private shownScale(): number {
    return this.scale ?? this.fitScale();
  }

  /**
   * Zooms to `next`, keeping the point under the pointer (or the view's middle) where it is.
   * Zooming out to where the whole picture shows goes back to fit, unless `keep`.
   */
  private zoomTo(next: number, at?: { clientX: number; clientY: number }, keep = false): void {
    const fit = this.fitScale();
    const now = this.shownScale();
    const box = this.element.getBoundingClientRect();
    const px = at ? at.clientX - box.left : box.width / 2;
    const py = at ? at.clientY - box.top : box.height / 2;
    const place = this.placed(now);
    const scale = Math.min(MAX_SCALE, Math.max(Math.min(fit, STEPS[0] ?? 0.1), next));
    if (!keep && scale <= fit + 1e-6) this.scale = null;
    else {
      const f = scale / now;
      this.scale = scale;
      this.x = px - (px - place.x) * f;
      this.y = py - (py - place.y) * f;
    }
    this.apply();
    this.onZoom();
  }

  private fitScale(): number {
    const w = this.img.naturalWidth || 1;
    const hgt = this.img.naturalHeight || 1;
    const box = this.element.getBoundingClientRect();
    return Math.max(
      0.001,
      Math.min(1, (box.width - MARGIN * 2) / w, (box.height - MARGIN * 2) / hgt),
    );
  }

  /**
   * Where the picture goes at `scale`: centered along a side it fits in, else kept from
   * leaving the view (an edge never comes further in than the view's own edge).
   */
  private placed(scale: number): { x: number; y: number } {
    const box = this.element.getBoundingClientRect();
    const along = (view: number, size: number, at: number) =>
      size <= view ? (view - size) / 2 : Math.min(0, Math.max(view - size, at));
    const fit = this.scale === null;
    return {
      x: along(box.width, this.img.naturalWidth * scale, fit ? 0 : this.x),
      y: along(box.height, this.img.naturalHeight * scale, fit ? 0 : this.y),
    };
  }

  /** Re-applies the zoom (after load or a resize). */
  apply(): void {
    const w = this.img.naturalWidth;
    const hgt = this.img.naturalHeight;
    const fit = this.scale === null;
    this.element.classList.toggle("is-fit", fit);
    const scale = this.shownScale();
    if (w && hgt) {
      const place = this.placed(scale);
      this.x = place.x;
      this.y = place.y;
      this.img.style.width = `${Math.max(1, Math.round(w * scale))}px`;
      this.img.style.height = `${Math.max(1, Math.round(hgt * scale))}px`;
      this.img.style.transform = `translate(${Math.round(place.x)}px, ${Math.round(place.y)}px)`;
      // Pixel art stays crisp when enlarged.
      this.img.classList.toggle("is-pixelated", scale > 2);
      const size = this.bytes ? ` · ${formatBytes(this.bytes)}` : "";
      // A decoded picture: the file's own size, and the zoom against it.
      const own = this.source ?? { width: w, height: hgt, note: null };
      const zoom = Math.round(((w * scale) / Math.max(1, own.width)) * 100);
      this.label.textContent = `${own.width} × ${own.height}${size} · ${zoom}%${fit ? " (fit)" : ""}${own.note ? ` · ${own.note}` : ""}`;
    }
  }

  dispose(): void {
    this.store.dispose();
  }
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

const MIME: Record<string, string> = {
  ".png": "image/png",
  ".apng": "image/apng",
  ".jpe": "image/jpeg",
  ".jfif": "image/jpeg",
  ".pjpeg": "image/jpeg",
  ".cur": "image/x-icon",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
};

/** Raster formats the webview can draw (opened in the image viewer by default). */
/** What the web view draws by itself. */
const NATIVE_IMAGE_EXTENSIONS = [
  ".png",
  ".apng",
  ".jpg",
  ".jpeg",
  ".jpe",
  ".jfif",
  ".pjpeg",
  ".gif",
  ".webp",
  ".bmp",
  ".ico",
  ".cur",
  ".avif",
];
/** What the backend decodes first (D472): camera raw files show their embedded preview. */
export const DECODED_IMAGE_EXTENSIONS = [
  ".tif",
  ".tiff",
  ".tga",
  ".dds",
  ".hdr",
  ".qoi",
  ".ppm",
  ".pgm",
  ".pbm",
  ".pnm",
  ".psd",
  ".psb",
  ".heic",
  ".heif",
  ".hif",
  ".cr2",
  ".cr3",
  ".crw",
  ".nef",
  ".nrw",
  ".arw",
  ".sr2",
  ".srf",
  ".dng",
  ".orf",
  ".rw2",
  ".raf",
  ".pef",
  ".srw",
  ".3fr",
  ".erf",
  ".kdc",
  ".dcr",
  ".mrw",
  ".mos",
  ".rwl",
  ".iiq",
];
export const IMAGE_EXTENSIONS = [...NATIVE_IMAGE_EXTENSIONS, ...DECODED_IMAGE_EXTENSIONS];

export function needsDecoding(path: string): boolean {
  return DECODED_IMAGE_EXTENSIONS.includes(path.slice(path.lastIndexOf(".")).toLowerCase());
}

export function mimeFor(path: string): string {
  const dot = path.lastIndexOf(".");
  return MIME[path.slice(dot).toLowerCase()] ?? "application/octet-stream";
}

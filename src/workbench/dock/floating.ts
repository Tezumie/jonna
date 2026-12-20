// The floating window (D483): one dock group drawn over the window instead of in the layout.
// The group is an ordinary group of the tree (core/dock: `floating`), so its tabs open, close,
// move and drag like any other; this is only its frame: where it sits, dragging it by its tab
// strip, resizing it from its edges, and filling the dock's area when maximized.
//
// It is mounted on the page's body in a layer of its own, like menus: above the pages a browser
// tab draws outside its element, which also lets an embedded site see it as a cover and hide.

import {
  type Box,
  clampFloatingBox,
  defaultFloatingBox,
  FLOATING_MIN,
  type ResizeEdge,
  resizeFloatingBox,
} from "../../core/dock/index";
import { h, on } from "../../core/dom/index";
import { type Disposable, DisposableStore, toDisposable } from "../../core/lifecycle/index";

const EDGES: readonly ResizeEdge[] = ["n", "s", "e", "w", "ne", "nw", "se", "sw"];

export class FloatingWindow implements Disposable {
  readonly element: HTMLElement;
  private readonly layer: HTMLElement;
  private readonly store = new DisposableStore();
  private readonly drag = this.store.add(new DisposableStore());
  /** Where the window sits when it isn't maximized; null while it is closed. */
  private box: Box | null = null;
  /** The box as drawn: `box` fitted to the page as it is now. */
  private shown: Box | null = null;
  /** The user moved or sized it: it stays where they put it. Until then it follows the page. */
  private chosen = false;
  private maximized = false;
  private content: HTMLElement | null = null;
  private readonly frame: HTMLElement;
  private used = false;

  constructor(
    /** The dock's element: the window fills it when maximized (it opens centered on the page). */
    private readonly dockElement: HTMLElement,
  ) {
    const doc = dockElement.ownerDocument;
    this.element = h("div", {
      class: "dock-floating",
      role: "dialog",
      "aria-label": "Floating window",
      hidden: true,
    });
    for (const edge of EDGES) {
      const handle = h("div", { class: `dock-floating-edge is-${edge}`, "data-edge": edge });
      this.store.add(on(handle, "pointerdown", (e) => this.startResize(e, edge)));
      this.element.append(handle);
    }
    // Where the user last pressed, clicked or typed (see inUse). Something over the page (the
    // palette, a menu) is neither: a file picked in the palette goes where the user was working.
    const used = (e: Event) => {
      const target = e.target instanceof Element ? e.target : null;
      if (!target) return;
      if (this.element.contains(target)) this.used = true;
      else if (target.closest(".workbench")) this.used = false;
    };
    for (const type of ["pointerdown", "click", "keydown"] as const)
      this.store.add(on(doc, type, used, { capture: true }));
    // The entrance plays once: left on, it would play again whenever the element is re-shown.
    this.store.add(
      on(this.element, "animationend", (e) => {
        if (e.target === this.element) this.element.classList.remove("is-opening");
      }),
    );
    // The frame clips the group to the rounded corners; the resize handles sit outside it.
    this.frame = h("div", { class: "dock-floating-frame" });
    this.element.prepend(this.frame);
    this.layer = h("div", { class: "dock-floating-layer" }, this.element);
    doc.body.appendChild(this.layer);
    this.store.add(toDisposable(() => this.layer.remove()));
    // The window follows its area: the IDE's window resized, a side bar opened.
    const observer = new ResizeObserver(() => this.place());
    observer.observe(dockElement);
    this.store.add(toDisposable(() => observer.disconnect()));
    const win = doc.defaultView;
    if (win) this.store.add(on(win, "resize", () => this.place()));
  }

  get open(): boolean {
    return !this.element.hidden;
  }

  /** Whether `node` is in the window (the keyboard focus, a pointer target). */
  contains(node: Node | null): boolean {
    return !!node && this.open && this.element.contains(node);
  }

  /**
   * Whether the user is working in the window: it is open and the last thing they pressed,
   * clicked or typed in was in it, not the rest of the IDE. What opens then opens here (a page's
   * link, a file from the palette); with the window merely open, it opens in the layout.
   */
  inUse(): boolean {
    return this.open && this.used;
  }

  /** Shows `content` (the group's element) in the window, maximized or not. */
  show(content: HTMLElement, maximized: boolean): void {
    if (this.content !== content) {
      this.release();
      this.content = content;
      this.frame.append(content);
    } else if (content.parentElement !== this.frame) this.frame.append(content);
    const opening = this.element.hidden;
    this.element.hidden = false;
    if (opening) this.element.classList.add("is-opening");
    if (opening || maximized !== this.maximized) {
      this.maximized = maximized;
      this.element.classList.toggle("is-maximized", maximized);
      this.place();
    }
  }

  hide(): void {
    if (this.element.hidden) return;
    this.drag.clear();
    this.element.hidden = true;
    this.element.classList.remove("is-opening");
    this.used = false;
    // The next one opens at the starting size and place again, wherever this one was left.
    this.box = null;
    this.shown = null;
    this.chosen = false;
    this.release();
    this.maximized = false;
    this.element.classList.remove("is-maximized");
  }

  /**
   * Lets go of the group's element. Only when it is still here: a group moved back into the
   * layout was put there before this runs, and must stay.
   */
  private release(): void {
    if (this.content?.parentElement === this.frame) this.content.remove();
    this.content = null;
  }

  /** The area the window may use: the page's viewport. */
  private area(): Box {
    const view = this.dockElement.ownerDocument.defaultView;
    return { x: 0, y: 0, w: view?.innerWidth ?? 0, h: view?.innerHeight ?? 0 };
  }

  private dockBox(): Box {
    const r = this.dockElement.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  }

  private place(): void {
    if (this.element.hidden) return;
    const area = this.area();
    if (area.w <= 0 || area.h <= 0) return;
    let box: Box;
    if (this.maximized) box = this.dockBox();
    else {
      // The IDE's window minimized (or squeezed for a moment): the page is a sliver. The window
      // keeps where the user put it; fitted to the sliver, it came back tiny in a corner.
      const sliver = area.w < FLOATING_MIN.w || area.h < FLOATING_MIN.h;
      if (!this.box && sliver) return;
      // Until the user moves or sizes it, it is where a new one opens for the page as it is
      // now (D486): one opened in a small window and never touched was left small and off
      // center once the IDE was maximized, and hung over the edge once it was made smaller.
      if (!this.box || (!this.chosen && !sliver)) this.box = defaultFloatingBox(area);
      // What is drawn fits the page as it is now; `box` stays what the user chose.
      box = clampFloatingBox(this.box, area);
      this.shown = box;
    }
    const { style } = this.element;
    style.left = `${box.x}px`;
    style.top = `${box.y}px`;
    style.width = `${box.w}px`;
    style.height = `${box.h}px`;
  }

  /** A press on the tab strip's empty part: dragging it moves the window. */
  startMove(down: PointerEvent): void {
    if (this.maximized || !this.box) return;
    this.track(down, "is-resizing-move", (dx, dy, start) => ({
      ...start,
      x: start.x + dx,
      y: start.y + dy,
    }));
  }

  private startResize(down: PointerEvent, edge: ResizeEdge): void {
    if (down.button !== 0 || this.maximized || !this.box) return;
    down.preventDefault();
    down.stopPropagation();
    this.track(down, `is-resizing-${edge}`, (dx, dy, start) =>
      resizeFloatingBox(start, edge, dx, dy, this.area()),
    );
  }

  /** Follows the pointer until it is released; `next` gives the box for a distance moved. */
  private track(
    down: PointerEvent,
    mark: string,
    next: (dx: number, dy: number, start: Box) => Box,
  ): void {
    // From where it is drawn: on a page smaller than the user's box, that is what they grab.
    const start = this.shown ?? this.box;
    if (!start) return;
    this.drag.clear();
    const view = this.dockElement.ownerDocument.defaultView ?? window;
    const body = this.dockElement.ownerDocument.body;
    // Pages under the pointer (a browser tab, a webview) would swallow the moves.
    body.classList.add("is-dragging", "is-moving-floating", mark);
    this.drag.add(
      on(view, "pointermove", (e) => {
        this.chosen = true;
        this.box = clampFloatingBox(
          next(e.clientX - down.clientX, e.clientY - down.clientY, start),
          this.area(),
        );
        this.place();
      }),
    );
    const end = () => this.drag.clear();
    this.drag.add(on(view, "pointerup", end));
    this.drag.add(on(view, "pointercancel", end));
    this.drag.add(on(view, "blur", end));
    this.drag.add(
      toDisposable(() => body.classList.remove("is-dragging", "is-moving-floating", mark)),
    );
  }

  dispose(): void {
    this.hide();
    this.store.dispose();
  }
}

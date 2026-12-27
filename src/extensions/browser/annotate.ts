// The browser tab's annotate tool (D582): pointing things out on a page to the agent. Not
// DevTools' element picker, which shows an element in Elements: this one is for the chat. Its
// button is in the tab's toolbar; while it is on, a bar sits under the page with the tools
// (select, pencil, a shape, text), their color and thickness, undo, redo, delete and Add to
// chat. The page half is the bridge's (src-tauri/src/browser/annotate.js): it draws the
// markers, the note box and the shapes in the page itself, so they scroll with it, show in a
// site's own webview, and are in the picture when the page is captured.
//
// An element picked with select goes to the chat at once, as a card with its picture: the note
// typed in the page changes that card. Drawings go when Add to chat is pressed, as a picture of
// the page with them on it.
import {
  ANNOTATE_COLORS,
  ANNOTATE_SHAPES,
  ANNOTATE_WIDTHS,
  type AnnotateShape,
  type AnnotateState,
  type AnnotateToolName,
  elementRegion,
  elementRows,
  elementText,
  isAnnotateShape,
  readAnnotateState,
  readPicked,
  SHAPE_LABELS,
} from "../../core/browser/annotate";
import { h, on } from "../../core/dom/index";
import { DisposableStore } from "../../core/lifecycle/index";
import { effect } from "../../core/reactive/index";
import { type IconName, icon } from "../../ui/Icon";
import { type MenuItem, showMenu } from "../../ui/Menu";
import { setTooltip } from "../../ui/Tooltip";
import { base64, cropShot, MODEL_MAX_SIDE, nextPaint, type Shot } from "../../workbench/screenshot";
import type { Page } from "./page";

export interface AnnotateDeps {
  page: Page;
  /** The tab's id: part of each note's key. */
  tabId: string;
  /** Runs a command and gives its result (the chat's commands). */
  execute(command: string, input: unknown): Promise<unknown>;
  has(command: string): boolean;
  /** The page as shown, as a picture. */
  capture(): Promise<Shot>;
  /** Something went wrong that the person should know. */
  warn(message: string): void;
  /** The tool went on or off (the toolbar button, the tab's state). */
  changed(): void;
}

const SHAPE_ICONS: Record<AnnotateShape, IconName> = {
  line: "slash",
  arrow: "arrow-up-right",
  rect: "square",
  ellipse: "circle",
  step: "circle-dot",
};

/** A picked element's picture is at most this long on its longer side. */
const ELEMENT_MAX_SIDE = 1024;

export class AnnotateTool {
  /** The bar under the page; hidden while the tool is off. */
  readonly bar: HTMLElement;
  active = false;
  tool: AnnotateToolName = "select";
  private shape: AnnotateShape = "arrow";
  private color: (typeof ANNOTATE_COLORS)[number] = ANNOTATE_COLORS[0];
  private width: (typeof ANNOTATE_WIDTHS)[number] = ANNOTATE_WIDTHS[1];
  private state: AnnotateState = {
    marks: 0,
    shapes: 0,
    undo: false,
    redo: false,
    selected: null,
  };
  /** Notes attached and maybe not sent yet, by marker number: taken back when deleted. */
  private readonly keys = new Map<number, string>();
  private nextNumber = 1;
  private nextKey = 1;
  private busy = false;
  private readonly store = new DisposableStore();
  private readonly buttons = new Map<string, HTMLButtonElement>();
  private readonly swatch = h("span", { class: "browser-annotate-swatch" });
  private readonly stroke = h("span", { class: "browser-annotate-stroke" });

  constructor(private readonly deps: AnnotateDeps) {
    const button = (
      id: string,
      content: Element,
      title: string,
      run: (anchor: HTMLButtonElement) => void,
    ) => {
      const b = h("button", { class: "icon-button", type: "button", "data-annotate": id }, content);
      setTooltip(b, title);
      b.setAttribute("aria-label", title);
      this.store.add(on(b, "click", () => run(b)));
      this.buttons.set(id, b);
      return b;
    };
    const add = h(
      "button",
      { class: "button button-secondary browser-annotate-add", type: "button" },
      "Add to chat",
    );
    setTooltip(add, "Add a picture of the page with your drawing to the chat");
    this.store.add(on(add, "click", () => void this.addToChat()));
    this.buttons.set("add", add);
    this.bar = h(
      "div",
      { class: "browser-annotate", hidden: true },
      h(
        "div",
        { class: "browser-annotate-tools", role: "toolbar", "aria-label": "Annotate the page" },
        button("select", icon("mouse-pointer-2"), "Select: point at an element", () =>
          this.setTool("select"),
        ),
        button("pen", icon("pencil"), "Pencil", () => this.setTool("pen")),
        button("shape", icon(SHAPE_ICONS[this.shape]), "Shape", (b) => this.shapeButton(b)),
        button("text", icon("type"), "Text", () => this.setTool("text")),
        button("color", this.swatch, "Color", (b) => this.colorMenu(b)),
        button("width", this.stroke, "Thickness", (b) => this.widthMenu(b)),
        button("undo", icon("undo-2"), "Undo (Ctrl+Z)", () => void this.call("annotate.undo")),
        button("redo", icon("redo-2"), "Redo (Ctrl+Y)", () => void this.call("annotate.redo")),
        button("delete", icon("trash-2"), "Delete", () => void this.remove()),
        add,
        button("close", icon("x"), "Close (Esc)", () => void this.toggle(false)),
      ),
    );
    this.store.add(deps.page.onAnnotate((m) => void this.heard(m)));
    // A page that loaded anew (a reload, a link) has no tool of its own yet: put it back.
    this.store.add(
      effect(() => {
        if (deps.page.connected.value && this.active) void this.start();
        return undefined;
      }),
    );
    this.render();
  }

  /** Whether the chat can take notes at all (the agent extension is there). */
  get available(): boolean {
    return this.deps.has("agent.attachPageNote");
  }

  async toggle(on = !this.active, tool?: AnnotateToolName): Promise<void> {
    if (on && !this.available) return;
    this.active = on;
    if (tool) this.pick(tool);
    this.bar.hidden = !on;
    this.deps.changed();
    if (on) await this.start();
    else {
      // What was pointed out stays, on the page and in the message box: only the tools go.
      this.state = { ...this.state, shapes: 0, undo: false, redo: false, selected: null };
      await this.call("annotate.stop", { keep: true });
    }
    this.render();
  }

  async setTool(tool: AnnotateToolName): Promise<void> {
    this.pick(tool);
    this.render();
    if (this.active) await this.start();
    else await this.toggle(true);
  }

  private pick(tool: AnnotateToolName): void {
    this.tool = tool;
    if (isAnnotateShape(tool)) this.shape = tool;
  }

  /** The color a token holds, as the page needs it (a hex value). */
  private colorValue(): string {
    return getComputedStyle(this.bar).getPropertyValue(this.color[1]).trim();
  }

  private async start(): Promise<void> {
    await this.call("annotate.start", {
      tool: this.tool,
      color: this.colorValue(),
      width: this.width[1],
    });
  }

  private async call<T>(method: string, input: Record<string, unknown> = {}): Promise<T | null> {
    try {
      return await this.deps.page.call<T>(method, input);
    } catch {
      // No page to answer (still loading, or the tab shows none): the tool goes on when it has.
      return null;
    }
  }

  // ---- What the page reports ------------------------------------------------------------------

  private async heard(message: Record<string, unknown>): Promise<void> {
    // Markers outlive the tool: one removed on the page takes its card with it.
    if (message.kind === "removed" && typeof message.n === "number") {
      const key = this.keys.get(message.n);
      this.dropped(message.n);
      if (key) await this.deps.execute("agent.removePageNotes", { keys: [key] }).catch(() => {});
      return;
    }
    // A note still open when the tool closes is kept as it closes.
    if (message.kind === "note") {
      const key = typeof message.n === "number" ? this.keys.get(message.n) : undefined;
      const note = typeof message.note === "string" ? message.note.slice(0, 2000) : "";
      if (key) await this.deps.execute("agent.setPageNote", { key, note }).catch(() => {});
      return;
    }
    if (!this.active) return;
    if (message.kind === "state") {
      this.state = readAnnotateState(message);
      this.render();
    } else if (message.kind === "closed") await this.toggle(false);
    else if (message.kind === "picked") await this.picked(message.element);
  }

  /** An element was clicked: its picture is taken, it goes to the chat, then it gets its marker. */
  private async picked(value: unknown): Promise<void> {
    const element = readPicked(value);
    let n = Number.NaN;
    try {
      if (!element) throw new Error("The page didn't say what was picked.");
      const shot = await this.deps.capture();
      const region = elementRegion(element.rect, element.viewport, shot) ?? {
        x: 0,
        y: 0,
        w: shot.width,
        h: shot.height,
      };
      const fit = Math.min(1, ELEMENT_MAX_SIDE / Math.max(region.w, region.h));
      const picture = await cropShot(shot, region, region.w * fit, region.h * fit);
      const key = `${this.deps.tabId}:${this.nextKey++}`;
      const number = this.nextNumber;
      const done = (await this.deps.execute("agent.attachPageNote", {
        key,
        png: base64(picture.png),
        n: number,
        label: element.label,
        url: element.url,
        rows: elementRows(element),
        sent: elementText(element),
      })) as { attached?: boolean } | null;
      if (done?.attached) {
        n = number;
        this.nextNumber++;
        this.keys.set(n, key);
      }
    } catch (err) {
      this.deps.warn(
        `That element couldn't be added to the chat: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    // Always answered: the page hid its own drawing for the picture and waits to show it again.
    await this.call("annotate.mark", { n });
  }

  private dropped(n: number): void {
    this.keys.delete(n);
    // Numbers start at 1 again once nothing is marked.
    if (!this.keys.size) this.nextNumber = 1;
  }

  /** A note left the message box (its card removed, or sent): its marker leaves the page. */
  async forget(key: string): Promise<boolean> {
    const n = [...this.keys].find(([, k]) => k === key)?.[0];
    if (n === undefined) return false;
    this.dropped(n);
    await this.call("annotate.clear", { n });
    return true;
  }

  /** The element of a note, shown on its page with its note box open (a click on its card). */
  async focus(key: string): Promise<boolean> {
    const n = [...this.keys].find(([, k]) => k === key)?.[0];
    if (n === undefined) return false;
    if (!this.active || this.tool !== "select") await this.setTool("select");
    const done = await this.call<{ focused?: boolean }>("annotate.focus", { n });
    return done?.focused === true;
  }

  // ---- The bar's buttons ----------------------------------------------------------------------

  private shapeButton(anchor: HTMLElement): void {
    // The first press takes the shape used last; pressed again, it offers the others.
    if (this.tool !== this.shape) {
      void this.setTool(this.shape);
      return;
    }
    const items: MenuItem[] = ANNOTATE_SHAPES.map((shape) => ({
      label: SHAPE_LABELS[shape],
      icon: SHAPE_ICONS[shape],
      checked: shape === this.shape,
      run: () => void this.setTool(shape),
    }));
    showMenu(anchor, items, "Shape");
  }

  private colorMenu(anchor: HTMLElement): void {
    const items: MenuItem[] = ANNOTATE_COLORS.map((color) => ({
      label: color[0],
      iconElement: () => {
        const dot = h("span", { class: "browser-annotate-swatch" });
        dot.style.setProperty("--annotate-color", `var(${color[1]})`);
        return dot;
      },
      checked: color === this.color,
      run: () => {
        this.color = color;
        this.restyle();
      },
    }));
    showMenu(anchor, items, "Color");
  }

  private widthMenu(anchor: HTMLElement): void {
    const items: MenuItem[] = ANNOTATE_WIDTHS.map((width) => ({
      label: width[0],
      checked: width === this.width,
      run: () => {
        this.width = width;
        this.restyle();
      },
    }));
    showMenu(anchor, items, "Thickness");
  }

  private restyle(): void {
    this.render();
    void this.call("annotate.style", { color: this.colorValue(), width: this.width[1] });
  }

  /** Delete: the selected shape; with none selected, every drawing and marker. */
  async remove(): Promise<void> {
    const one = await this.call<{ removed?: boolean }>("annotate.clear", { selected: true });
    if (one?.removed) return;
    await this.call("annotate.clear", { shapes: true, marks: true });
    const keys = [...this.keys.values()];
    this.keys.clear();
    this.nextNumber = 1;
    if (keys.length) await this.deps.execute("agent.removePageNotes", { keys }).catch(() => {});
  }

  /** A picture of the page with the drawing on it goes to the chat; the drawing is then cleared. */
  async addToChat(): Promise<{ attached: boolean }> {
    if (this.busy || !this.active) return { attached: false };
    this.busy = true;
    this.render();
    try {
      const posed = await this.call<{ ok?: boolean; shapes?: number; url?: string }>(
        "annotate.pose",
      );
      if (!posed?.ok) throw new Error("The page isn't answering.");
      await nextPaint();
      const shot = await this.deps.capture();
      const fit = Math.min(1, MODEL_MAX_SIDE / Math.max(shot.width, shot.height));
      const picture =
        fit < 1
          ? await cropShot(
              shot,
              { x: 0, y: 0, w: shot.width, h: shot.height },
              shot.width * fit,
              shot.height * fit,
            )
          : shot;
      const url = typeof posed.url === "string" ? posed.url : this.deps.page.url.peek();
      const title = this.deps.page.title.peek();
      const done = (await this.deps.execute("agent.attachPageNote", {
        key: `${this.deps.tabId}:${this.nextKey++}`,
        png: base64(picture.png),
        label: title ? `Drawing on ${title}` : "Drawing on the page",
        url,
        rows: [["Page", url]],
      })) as { attached?: boolean } | null;
      if (!done?.attached) return { attached: false };
      await this.call("annotate.clear", { shapes: true });
      return { attached: true };
    } catch (err) {
      this.deps.warn(
        `The drawing couldn't be added to the chat: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { attached: false };
    } finally {
      this.busy = false;
      this.render();
    }
  }

  private render(): void {
    const set = (id: string, change: (b: HTMLButtonElement) => void) => {
      const b = this.buttons.get(id);
      if (b) change(b);
    };
    const shaping = isAnnotateShape(this.tool);
    for (const id of ["select", "pen", "text"])
      set(id, (b) => {
        b.classList.toggle("is-active", this.tool === id);
        b.setAttribute("aria-pressed", String(this.tool === id));
      });
    set("shape", (b) => {
      b.classList.toggle("is-active", shaping);
      b.setAttribute("aria-pressed", String(shaping));
      b.replaceChildren(icon(SHAPE_ICONS[this.shape]));
      setTooltip(b, `${SHAPE_LABELS[this.shape]} (press again for other shapes)`);
    });
    // Color and thickness are the drawing tools', and a selected shape's.
    const styled = this.tool !== "select" || this.state.selected !== null;
    set("color", (b) => (b.hidden = !styled));
    set("width", (b) => (b.hidden = !styled));
    this.swatch.style.setProperty("--annotate-color", `var(${this.color[1]})`);
    this.stroke.style.setProperty("--annotate-width", `${Math.min(8, this.width[1])}px`);
    const drawn = this.state.shapes > 0;
    const anything = drawn || this.state.marks > 0;
    set("undo", (b) => {
      b.hidden = !drawn && !this.state.redo && !this.state.undo;
      b.disabled = !this.state.undo;
    });
    set("redo", (b) => {
      b.hidden = !drawn && !this.state.redo && !this.state.undo;
      b.disabled = !this.state.redo;
    });
    set("delete", (b) => {
      b.hidden = !anything;
      setTooltip(b, this.state.selected ? "Delete the selected shape" : "Delete everything");
    });
    set("add", (b) => {
      b.hidden = !drawn;
      b.disabled = this.busy;
    });
  }

  /** For `ide://browser`: what the tool is doing. */
  snapshot(): { tool: AnnotateToolName; marks: number; shapes: number } | null {
    return this.active
      ? { tool: this.tool, marks: this.state.marks, shapes: this.state.shapes }
      : null;
  }

  dispose(): void {
    this.store.dispose();
  }
}

// Find in a view's rendered text (D210; any viewer since D472; pages that aren't files since
// D495): the bar, the context keys its shortcuts hang on (Ctrl/Cmd+F, Enter, Escape while the
// view has focus) and the open / close the markdown.find… commands run.
import { h, on } from "../../core/dom/index";
import { DisposableStore } from "../../core/lifecycle/index";
import type { WorkbenchServices } from "../../workbench/services";
import { MarkdownFindBar } from "./previewFindBar";

/** A dock view the find commands work on. */
export interface FindableView {
  /** What `path` in a find command names (a file's path; a page's own name). */
  readonly file: string;
  findBar(): MarkdownFindBar | undefined;
  openFind(options: Parameters<MarkdownFindBar["open"]>[0]): void;
  closeFind(): void;
}

export function isFindableView(view: unknown): view is FindableView {
  const v = view as Partial<FindableView> | null;
  return (
    !!v &&
    typeof v.findBar === "function" &&
    typeof v.openFind === "function" &&
    typeof v.closeFind === "function"
  );
}

export class ViewFind {
  readonly bar: MarkdownFindBar;
  /** Zero-height; goes first in what scrolls (or in the view) and keeps the bar top right. */
  readonly anchor: HTMLElement;
  private readonly store = new DisposableStore();
  private readonly focusKeys: (to?: EventTarget | null) => void;

  /**
   * @param element the view's own (focusable) element
   * @param body the text that is searched
   * @param scroller what scrolls
   * @param commandInput added to each command the bar runs (a file view's path)
   * @param prepare called before a search: a view that draws lazily draws all its text
   */
  constructor(
    services: Pick<WorkbenchServices, "context" | "dispatcher">,
    private readonly element: HTMLElement,
    body: HTMLElement,
    scroller: HTMLElement,
    commandInput: () => Record<string, unknown> = () => ({}),
    private readonly prepare: () => void | Promise<void> = () => {},
  ) {
    const { context, dispatcher } = services;
    const bar = this.store.add(
      new MarkdownFindBar({
        body,
        scroller,
        run: (command, input) =>
          void dispatcher.execute(command, { ...input, ...commandInput() }).catch(() => {}),
      }),
    );
    this.bar = bar;
    // `markdownPreviewFocus` (and its find's): the keys Ctrl+F, Enter, Escape… are this view's.
    const focusKeys = (to: EventTarget | null = document.activeElement) => {
      const inside = to instanceof Node && element.contains(to);
      context.set("markdownPreviewFocus", inside);
      context.set("markdownFindVisible", inside && bar.isOpen);
      context.set("markdownFindInputFocus", inside && bar.holds(to));
    };
    this.focusKeys = focusKeys;
    this.store.add(on(element, "focusin", (e) => focusKeys(e.target)));
    // Where focus goes: inside (the bar, the document) keeps the keys, elsewhere drops them.
    this.store.add(on(element, "focusout", (e) => focusKeys(e.relatedTarget)));
    this.store.add({
      dispose: () => {
        if (!element.contains(document.activeElement)) return;
        context.set("markdownPreviewFocus", false);
        context.set("markdownFindVisible", false);
        context.set("markdownFindInputFocus", false);
      },
    });
    // A click on what isn't focusable (a table cell, a page) still makes the keys this view's.
    this.store.add(
      on(element, "mousedown", () => {
        if (!element.contains(document.activeElement)) element.focus({ preventScroll: true });
      }),
    );
    this.anchor = h("div", { class: "md-find-anchor" }, bar.element);
  }

  /** Opens the find bar (or updates its search); `focus` puts the cursor in it. */
  open(options: Parameters<MarkdownFindBar["open"]>[0]): void {
    this.bar.open(options);
    this.focusKeys();
    const ready = this.prepare();
    if (ready)
      void ready.then(() => !this.store.isDisposed && this.bar.isOpen && this.bar.refresh());
  }

  /** Closes the find bar; focus goes back to the document when it was in the bar. */
  close(): void {
    const hadFocus = this.bar.element.contains(document.activeElement);
    this.bar.close();
    if (hadFocus) this.element.focus({ preventScroll: true });
    this.focusKeys();
  }

  dispose(): void {
    this.store.dispose();
  }
}

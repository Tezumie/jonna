// A doc's tab: the header (copy, mode, comments, share), the page (title, date and author, the
// blocks), the comments beside it and the floating toolbar. Typing changes the doc in place;
// every button runs a `docs.*` command, the same ones agents use.
import type { Json } from "../../core/dock/index";
import { lineShortcut, tabMarkdown } from "../../core/docs/markdown";
import {
  type Block,
  type BlockKind,
  type Doc,
  type DocMode,
  type DocTab,
  itemNumber,
  outline,
  patchBlock,
} from "../../core/docs/model";
import { h, on } from "../../core/dom/index";
import { Emitter } from "../../core/events/index";
import { fsIpc } from "../../core/ipc/fs";
import { openerIpc } from "../../core/ipc/system";
import { DisposableStore } from "../../core/lifecycle/index";
import { effect } from "../../core/reactive/index";
import { icon } from "../../ui/Icon";
import { showMenu } from "../../ui/Menu";
import type { DockView, DockViewContext } from "../../workbench/dock/views";
import { stateField } from "../../workbench/dock/views";
import type { WorkbenchServices } from "../../workbench/services";
import { drawComments } from "./comments";
import { caretAt, placeCaret, readInline, renderInline, splitAtCaret } from "./inline";
import type { DocsStore } from "./store";
import { drawToolbar } from "./toolbar";

export const DOC_VIEW = "doc";
/** The name the person's own changes carry. */
export const YOU = "You";

const TEXT_KINDS: readonly BlockKind[] = [
  "paragraph",
  "heading",
  "bullet",
  "numbered",
  "check",
  "toggle",
  "quote",
  "footnote",
];
const LIST_KINDS: readonly BlockKind[] = ["bullet", "numbered", "check", "toggle"];
const MODE_LABEL: Record<DocMode, string> = {
  editing: "Editing",
  suggesting: "Suggesting",
  viewing: "Viewing",
};

const dateLabel = (ms: number): string =>
  new Date(ms).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

export class DocView implements DockView {
  readonly element: HTMLElement;
  private readonly store = new DisposableStore();
  private readonly drawn = this.store.add(new DisposableStore());
  private readonly header = h("div", { class: "doc-header" });
  private readonly page = h("div", { class: "doc-page" });
  private readonly margin = h("div", { class: "doc-margin" });
  private readonly bar = h("div", {
    class: "doc-toolbar",
    role: "toolbar",
    "aria-label": "Insert",
  });
  private readonly scroller: HTMLElement;
  docId: string;
  private pageId: string | null;
  mode: DocMode;
  /** The block the caret was last in: where the toolbar inserts. */
  focused: string | null = null;
  /** Resolved comments shown too, and the list shown even in a narrow tab. */
  allComments = false;
  private readonly urls = new Set<string>();
  private readonly changed = this.store.add(new Emitter<void>());
  /** The doc's title changed: the tab shows it. */
  readonly onDidChange = this.changed.event;
  private shownTitle = "";

  constructor(
    readonly services: WorkbenchServices,
    readonly docs: DocsStore,
    state: Json,
    private readonly ctx: DockViewContext,
  ) {
    this.docId = String(stateField(state, "doc") ?? "");
    const tab = stateField(state, "tab");
    this.pageId = typeof tab === "string" ? tab : null;
    const mode = stateField(state, "mode");
    this.mode = mode === "suggesting" || mode === "viewing" ? mode : "editing";
    this.scroller = h(
      "div",
      { class: "doc-scroll" },
      h("div", { class: "doc-columns" }, this.page, this.margin),
    );
    this.element = h(
      "div",
      { class: "doc-view", tabindex: "-1" },
      this.header,
      this.scroller,
      this.bar,
    );
    this.store.add(
      effect(() => {
        docs.docs.value;
        // The view's own typing is already on screen: redrawing would move the caret.
        if (docs.origin === this) return undefined;
        this.draw();
        return undefined;
      }),
    );
    this.store.add(
      on(this.element, "focusin", (e) => {
        const row = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-block]");
        if (row?.dataset.block) this.focused = row.dataset.block;
      }),
    );
    const observer = new ResizeObserver(() => this.measure());
    observer.observe(this.element);
    this.store.add({ dispose: () => observer.disconnect() });
    this.store.add({
      dispose: () => {
        for (const url of this.urls) URL.revokeObjectURL(url);
      },
    });
  }

  /** The dock tab this view is in. */
  get tabId(): string {
    return this.ctx.tabId;
  }

  get doc(): Doc | undefined {
    return this.docs.get(this.docId);
  }

  get tab(): DocTab | undefined {
    const doc = this.doc;
    if (!doc) return undefined;
    return doc.tabs.find((t) => t.id === this.pageId) ?? doc.tabs[0];
  }

  get editable(): boolean {
    return this.mode !== "viewing";
  }

  /** Runs a command for the person; a failure shows as a notice. */
  run(command: string, input: Record<string, unknown> = {}): void {
    void this.services.dispatcher
      .execute(command, { doc: this.docId, tab: this.tab?.id, ...input })
      .catch((err: unknown) => {
        this.services.notifications.show("error", err instanceof Error ? err.message : String(err));
      });
  }

  setMode(mode: DocMode): void {
    this.mode = mode;
    this.saveState();
    this.draw();
  }

  showTab(tabId: string): void {
    this.pageId = tabId;
    this.saveState();
    this.draw();
  }

  private saveState(): void {
    this.ctx.updateState(this.serialize());
  }

  private measure(): void {
    this.element.classList.toggle("is-narrow", this.element.clientWidth < 860);
  }

  /** A change the person typed: kept out of this view's own redraw. */
  private typed(blockId: string, patch: Partial<Block>): void {
    this.docs.update(
      this.docId,
      (doc) =>
        patchBlock(doc, blockId, patch, {
          by: YOU,
          now: Date.now(),
          suggest: this.mode === "suggesting",
        }),
      this,
    );
    this.services.persistence.scheduleSave();
  }

  private draw(): void {
    this.drawn.clear();
    const doc = this.doc;
    const tab = this.tab;
    if (!doc || !tab) {
      this.header.replaceChildren();
      this.bar.replaceChildren();
      this.margin.replaceChildren();
      this.page.replaceChildren(h("p", { class: "doc-missing" }, "This doc is no longer here."));
      return;
    }
    if (doc.title !== this.shownTitle) {
      this.shownTitle = doc.title;
      this.changed.fire();
    }
    this.element.dataset.font = doc.font;
    this.element.dataset.mode = this.mode;
    this.drawHeader(doc, tab);
    this.drawPage(doc, tab);
    this.drawn.add(drawComments(this, this.margin, doc, tab));
    this.bar.hidden = !this.editable;
    if (this.editable) this.drawn.add(drawToolbar(this, this.bar, doc, tab));
    this.measure();
  }

  private headerButton(
    label: string,
    glyph: Parameters<typeof icon>[0],
    menu: boolean,
  ): HTMLElement {
    return h(
      "button",
      {
        class: "button button-ghost button-sm doc-header-button",
        type: "button",
        "aria-label": label,
      },
      icon(glyph),
      menu ? icon("chevron-down") : null,
    );
  }

  private drawHeader(doc: Doc, tab: DocTab): void {
    const copy = this.headerButton("Copy and tabs", "copy", true);
    this.drawn.add(
      on(copy, "click", () => {
        showMenu(copy, [
          { label: "Copy as Markdown", run: () => this.run("docs.copy", { format: "markdown" }) },
          { label: "Copy as plain text", run: () => this.run("docs.copy", { format: "text" }) },
          ...doc.tabs.map((t, i) => ({
            label: t.title,
            checked: t.id === tab.id,
            separatorBefore: i === 0,
            run: () => this.showTab(t.id),
          })),
          { label: "New tab", separatorBefore: true, run: () => this.run("docs.addTab") },
          { label: "Rename this tab…", run: () => this.run("docs.renameTab", { tab: tab.id }) },
          {
            label: "Delete this tab",
            destructive: true,
            disabled: doc.tabs.length < 2,
            run: () => this.run("docs.removeTab", { tab: tab.id }),
          },
        ]);
      }),
    );
    const mode = h(
      "button",
      { class: "button button-ghost button-sm doc-mode", type: "button", "data-mode": this.mode },
      icon(this.mode === "viewing" ? "eye" : "pencil"),
      MODE_LABEL[this.mode],
      icon("chevron-down"),
    );
    this.drawn.add(
      on(mode, "click", () => {
        showMenu(mode, [
          {
            label: "Editing",
            tooltip: "Change the text directly",
            checked: this.mode === "editing",
            run: () => this.setMode("editing"),
          },
          {
            label: "Suggesting",
            tooltip: "Your edits become suggestions",
            checked: this.mode === "suggesting",
            run: () => this.setMode("suggesting"),
          },
          {
            label: "Viewing",
            tooltip: "Hide suggestions and comments",
            checked: this.mode === "viewing",
            run: () => this.setMode("viewing"),
          },
        ]);
      }),
    );
    const open = doc.comments.filter((c) => !c.resolved).length;
    const comments = h(
      "button",
      {
        class: "button button-ghost button-sm doc-header-button",
        type: "button",
        "aria-label": "Comments",
      },
      icon("message-square"),
      open ? h("span", { class: "doc-count" }, String(open)) : null,
      icon("chevron-down"),
    );
    this.drawn.add(
      on(comments, "click", () => {
        showMenu(comments, [
          {
            label: this.allComments ? "Show open comments only" : "Show all comments",
            run: () => {
              this.allComments = !this.allComments;
              this.draw();
            },
          },
          {
            label: doc.margin ? "Hide comments in margin" : "Show comments in margin",
            run: () => this.run("docs.setMargin", { on: !doc.margin }),
          },
          {
            label: "Comment on this block",
            separatorBefore: true,
            disabled: !this.focused,
            run: () => this.run("docs.comment", { block: this.focused }),
          },
        ]);
      }),
    );
    const share = h(
      "button",
      { class: "button button-ghost button-sm doc-header-button", type: "button" },
      icon("upload"),
      "Share",
    );
    this.drawn.add(
      on(share, "click", () => {
        showMenu(share, [
          {
            label: "Export as Markdown…",
            run: () => this.run("docs.export", { format: "markdown" }),
          },
          {
            label: "Export as a web page…",
            run: () => this.run("docs.export", { format: "html" }),
          },
          { label: "Copy as Markdown", run: () => this.run("docs.copy", { format: "markdown" }) },
        ]);
      }),
    );
    const tabs =
      doc.tabs.length > 1
        ? h(
            "div",
            { class: "doc-tabs", role: "tablist" },
            doc.tabs.map((t) => {
              const el = h(
                "button",
                {
                  class: { "doc-tab": true, "is-active": t.id === tab.id },
                  type: "button",
                  role: "tab",
                },
                t.title,
              );
              this.drawn.add(on(el, "click", () => this.showTab(t.id)));
              return el;
            }),
          )
        : null;
    this.header.replaceChildren(
      copy,
      ...(tabs ? [tabs] : []),
      h("span", { class: "doc-header-space" }),
      mode,
      comments,
      share,
    );
  }

  private drawPage(doc: Doc, tab: DocTab): void {
    const title = h(
      "h1",
      {
        class: "doc-title",
        contenteditable: this.editable ? "plaintext-only" : "false",
        spellcheck: "true",
      },
      doc.title,
    );
    this.drawn.add(
      on(title, "blur", () => {
        const text = (title.textContent ?? "").trim();
        if (text && text !== doc.title) this.run("docs.rename", { title: text });
      }),
    );
    this.drawn.add(
      on(title, "keydown", (e) => {
        if (e.key !== "Enter") return;
        e.preventDefault();
        const first = tab.blocks[0];
        if (first) this.focusBlock(first.id, "start");
      }),
    );
    const byline = h(
      "div",
      { class: "doc-byline" },
      h("span", { class: "doc-chip" }, dateLabel(doc.created)),
      h("span", { class: "doc-byline-dot" }, "·"),
      h("span", { class: "doc-chip" }, doc.author || YOU),
    );
    const rows: HTMLElement[] = [];
    tab.blocks.forEach((b, index) => {
      // Reading: the doc as accepted so far, without what is only suggested.
      if (!this.editable && b.suggestion?.kind === "insert") return;
      const shown =
        !this.editable && b.suggestion?.kind === "replace" && b.suggestion.before
          ? { ...b, ...b.suggestion.before }
          : b;
      rows.push(this.blockRow(doc, tab, shown, index));
    });
    this.page.replaceChildren(title, byline, ...rows);
  }

  private blockRow(doc: Doc, tab: DocTab, b: Block, index: number): HTMLElement {
    const suggestion = this.editable ? b.suggestion : undefined;
    const row = h("div", {
      class: {
        "doc-block": true,
        "is-suggested": Boolean(suggestion),
        [`is-suggest-${suggestion?.kind ?? "none"}`]: Boolean(suggestion),
      },
      "data-block": b.id,
      "data-kind": b.kind,
      "data-level": b.level ? String(b.level) : undefined,
      style: b.indent ? { "--doc-indent": String(b.indent) } : undefined,
    });
    if (doc.writing?.block === b.id) row.append(h("span", { class: "doc-writer" }, doc.writing.by));
    row.append(this.blockBody(doc, tab, b, index));
    if (!this.editable) return row;
    const count = doc.comments.filter((c) => c.block === b.id && !c.resolved).length;
    const comment = h(
      "button",
      { class: "doc-block-action", type: "button", "aria-label": "Comment", title: "Comment" },
      icon("message-square"),
      count ? String(count) : null,
    );
    this.drawn.add(on(comment, "click", () => this.run("docs.comment", { block: b.id })));
    const actions = h("div", { class: "doc-block-actions" }, comment);
    if (suggestion) {
      const accept = h(
        "button",
        { class: "doc-block-action", type: "button", title: "Accept" },
        icon("check"),
      );
      const reject = h(
        "button",
        { class: "doc-block-action", type: "button", title: "Reject" },
        icon("x"),
      );
      this.drawn.add(
        on(accept, "click", () =>
          this.run("docs.settleSuggestions", { accept: true, block: b.id }),
        ),
      );
      this.drawn.add(
        on(reject, "click", () =>
          this.run("docs.settleSuggestions", { accept: false, block: b.id }),
        ),
      );
      actions.prepend(
        h(
          "span",
          { class: "doc-suggested-by" },
          `${suggestion.by} suggests ${suggestion.kind === "delete" ? "removing this" : suggestion.kind === "insert" ? "adding this" : "this change"}`,
        ),
        accept,
        reject,
      );
    }
    row.append(actions);
    return row;
  }

  private blockBody(doc: Doc, tab: DocTab, b: Block, index: number): HTMLElement {
    switch (b.kind) {
      case "divider":
        return this.plainBlock(b, h("hr", { class: "doc-divider" }));
      case "pending":
        return h("div", { class: "doc-pending" }, `[${b.text}]`);
      case "toc": {
        const entries = outline(tab);
        const list = h(
          "nav",
          { class: "doc-toc", "aria-label": "Table of contents" },
          entries.length
            ? entries.map((e) => {
                const link = h(
                  "button",
                  {
                    class: "doc-toc-link",
                    type: "button",
                    style: { "--doc-indent": String(e.level - 1) },
                  },
                  e.text,
                );
                this.drawn.add(on(link, "click", () => this.reveal(e.block)));
                return link;
              })
            : h("span", { class: "doc-muted" }, "Headings in this tab are listed here."),
        );
        return this.plainBlock(b, list);
      }
      case "table":
        return this.tableBlock(b);
      case "image":
      case "video":
        return this.mediaBlock(b);
      case "code": {
        const code = h(
          "pre",
          {
            class: "doc-code",
            contenteditable: this.editable ? "plaintext-only" : "false",
            spellcheck: "false",
          },
          b.text,
        );
        this.drawn.add(on(code, "input", () => this.typed(b.id, { text: code.textContent ?? "" })));
        this.drawn.add(
          on(code, "keydown", (e) => {
            // Enter writes a line of code; Ctrl+Enter leaves the block.
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              this.run("docs.insert", { kind: "paragraph", after: b.id });
            }
          }),
        );
        return h(
          "div",
          { class: "doc-code-wrap" },
          b.lang ? h("span", { class: "doc-code-lang" }, b.lang) : null,
          code,
        );
      }
      default:
        return this.textBlock(doc, tab, b, index);
    }
  }

  /** A block with nothing to type in: focusable, and Backspace or Delete removes it. */
  private plainBlock(b: Block, content: HTMLElement): HTMLElement {
    const wrap = h(
      "div",
      { class: "doc-plain", tabindex: this.editable ? "0" : undefined },
      content,
    );
    this.drawn.add(
      on(wrap, "keydown", (e) => {
        if (e.target !== wrap || !this.editable) return;
        if (e.key === "Backspace" || e.key === "Delete") {
          e.preventDefault();
          this.run("docs.remove", { block: b.id, suggest: this.mode === "suggesting" });
        } else if (e.key === "Enter") {
          e.preventDefault();
          this.run("docs.insert", { kind: "paragraph", after: b.id });
        }
      }),
    );
    return wrap;
  }

  private tableBlock(b: Block): HTMLElement {
    const rows = b.rows ?? [];
    const table = h("table", { class: "doc-table" });
    rows.forEach((cells, r) => {
      const tr = h("tr");
      cells.forEach((cell, c) => {
        const td = h(
          r === 0 ? "th" : "td",
          { contenteditable: this.editable ? "plaintext-only" : "false" },
          cell,
        );
        this.drawn.add(
          on(td, "input", () => {
            const next = (
              this.docs.get(this.docId) ? (this.blockNow(b.id)?.rows ?? rows) : rows
            ).map((row) => [...row]);
            const line = next[r];
            if (line) line[c] = td.textContent ?? "";
            this.typed(b.id, { rows: next });
          }),
        );
        tr.append(td);
      });
      table.append(tr);
    });
    const wrap = h("div", { class: "doc-table-wrap" }, table);
    if (this.editable) {
      const button = (label: string, input: Record<string, unknown>) => {
        const el = h("button", { class: "button button-ghost button-sm", type: "button" }, label);
        this.drawn.add(on(el, "click", () => this.run("docs.table", { block: b.id, ...input })));
        return el;
      };
      wrap.append(
        h(
          "div",
          { class: "doc-table-actions" },
          button("Add row", { change: "addRow" }),
          button("Add column", { change: "addColumn" }),
          button("Remove row", { change: "removeRow" }),
          button("Remove column", { change: "removeColumn" }),
          button("Delete table", { change: "delete" }),
        ),
      );
    }
    return wrap;
  }

  private mediaBlock(b: Block): HTMLElement {
    const media =
      b.kind === "video"
        ? h("video", { class: "doc-media", controls: "true", preload: "metadata" })
        : h("img", { class: "doc-media", alt: b.text });
    void this.mediaUrl(b.src ?? "").then((url) => {
      if (url) media.setAttribute("src", url);
    });
    const caption = h(
      "div",
      {
        class: "doc-caption",
        contenteditable: this.editable ? "plaintext-only" : "false",
        "data-placeholder": "Caption",
      },
      b.text,
    );
    this.drawn.add(
      on(caption, "input", () => this.typed(b.id, { text: caption.textContent ?? "" })),
    );
    return this.plainBlock(b, h("figure", { class: "doc-figure" }, media, caption));
  }

  /** A web address as it is; a file read into a blob (the page can't load paths). */
  private async mediaUrl(src: string): Promise<string | null> {
    if (!src) return null;
    if (/^(https?:|data:|blob:)/i.test(src)) return src;
    try {
      const bytes = await fsIpc.read(this.services.workspace.resolve(src));
      const url = URL.createObjectURL(new Blob([bytes as BlobPart]));
      this.urls.add(url);
      return url;
    } catch {
      return null;
    }
  }

  private marker(tab: DocTab, b: Block, index: number): HTMLElement | null {
    switch (b.kind) {
      case "bullet":
        return h("span", { class: "doc-marker" }, "•");
      case "numbered":
        return h("span", { class: "doc-marker" }, `${itemNumber(tab.blocks, index)}.`);
      case "footnote":
        return h("span", { class: "doc-marker" }, `${b.note ?? 1}.`);
      case "check": {
        const box = h("input", {
          class: "doc-check",
          type: "checkbox",
          disabled: this.editable ? undefined : "true",
        });
        box.checked = Boolean(b.checked);
        this.drawn.add(on(box, "change", () => this.typed(b.id, { checked: box.checked })));
        return box;
      }
      case "toggle": {
        const arrow = h(
          "button",
          {
            class: { "doc-toggle": true, "is-open": Boolean(b.open) },
            type: "button",
            "aria-label": b.open ? "Collapse" : "Expand",
          },
          icon("chevron-right"),
        );
        this.drawn.add(
          on(arrow, "click", () => this.run("docs.patch", { block: b.id, open: !b.open })),
        );
        return arrow;
      }
      default:
        return null;
    }
  }

  private textBlock(_doc: Doc, tab: DocTab, b: Block, index: number): HTMLElement {
    const text = h("div", {
      class: "doc-text",
      contenteditable: this.editable ? "true" : "false",
      spellcheck: "true",
      "data-placeholder":
        b.kind === "heading"
          ? "Heading"
          : index === 0 && tab.blocks.length === 1
            ? "Start writing, or ask the agent"
            : "",
    });
    renderInline(text, b.text);
    this.drawn.add(on(text, "input", () => this.onInput(b, text)));
    this.drawn.add(on(text, "keydown", (e) => this.onKey(e, tab, b, text)));
    this.drawn.add(on(text, "click", (e) => this.onChip(e, b, text)));
    const line = h("div", { class: "doc-line" }, this.marker(tab, b, index), text);
    if (b.kind !== "toggle" || !b.open) return line;
    const body = h(
      "div",
      {
        class: "doc-toggle-body",
        contenteditable: this.editable ? "plaintext-only" : "false",
        "data-placeholder": "Hidden until opened",
      },
      b.body ?? "",
    );
    this.drawn.add(on(body, "input", () => this.typed(b.id, { body: body.textContent ?? "" })));
    return h("div", { class: "doc-toggle-wrap" }, line, body);
  }

  private blockNow(id: string): Block | undefined {
    return this.tab?.blocks.find((x) => x.id === id);
  }

  private onInput(b: Block, text: HTMLElement): void {
    const value = readInline(text);
    const shortcut = b.kind === "paragraph" ? lineShortcut(value.replace(/\u00a0/g, " ")) : null;
    if (shortcut) {
      this.run("docs.patch", { block: b.id, text: "", ...shortcut });
      queueMicrotask(() => this.focusBlock(b.id, "start"));
      return;
    }
    if (b.kind === "paragraph" && (value === "---" || value === "```")) {
      this.run("docs.patch", { block: b.id, text: "", kind: value === "---" ? "divider" : "code" });
      if (value === "---") this.run("docs.insert", { kind: "paragraph", after: b.id });
      else queueMicrotask(() => this.focusBlock(b.id, "start"));
      return;
    }
    this.typed(b.id, { text: value });
    // Suggesting: the block shows as a suggestion from the first key on.
    if (this.mode === "suggesting") text.closest(".doc-block")?.classList.add("is-suggested");
  }

  private onKey(e: KeyboardEvent, tab: DocTab, b: Block, text: HTMLElement): void {
    const mod = e.ctrlKey || e.metaKey;
    const now = this.blockNow(b.id) ?? b;
    if (mod && e.shiftKey && (e.code === "Digit7" || e.code === "Digit8" || e.code === "Digit9")) {
      e.preventDefault();
      const kind = e.code === "Digit7" ? "numbered" : e.code === "Digit8" ? "bullet" : "check";
      this.run("docs.patch", { block: b.id, kind: now.kind === kind ? "paragraph" : kind });
      queueMicrotask(() => this.focusBlock(b.id, "end"));
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      // Enter on an empty list item ends the list.
      if (LIST_KINDS.includes(now.kind) && !readInline(text)) {
        this.run("docs.patch", { block: b.id, kind: "paragraph", indent: 0 });
        queueMicrotask(() => this.focusBlock(b.id, "start"));
        return;
      }
      const rest = splitAtCaret(text);
      this.typed(b.id, { text: readInline(text) });
      const kind = LIST_KINDS.includes(now.kind) && now.kind !== "toggle" ? now.kind : "paragraph";
      this.run("docs.insert", {
        kind,
        text: rest,
        after: b.id,
        indent: kind === "paragraph" ? 0 : (now.indent ?? 0),
        focus: "start",
      });
      return;
    }
    if (e.key === "Tab" && LIST_KINDS.includes(now.kind)) {
      e.preventDefault();
      const indent = Math.max(0, Math.min(4, (now.indent ?? 0) + (e.shiftKey ? -1 : 1)));
      this.run("docs.patch", { block: b.id, indent });
      queueMicrotask(() => this.focusBlock(b.id, "end"));
      return;
    }
    if (e.key === "Backspace" && caretAt(text, "start")) {
      const index = tab.blocks.findIndex((x) => x.id === b.id);
      const before = this.tab?.blocks[index - 1];
      if (now.kind !== "paragraph") {
        e.preventDefault();
        this.run("docs.patch", { block: b.id, kind: "paragraph", indent: 0 });
        queueMicrotask(() => this.focusBlock(b.id, "start"));
        return;
      }
      if (!before) return;
      e.preventDefault();
      this.run("docs.join", { block: b.id, suggest: this.mode === "suggesting" });
      return;
    }
    if (e.key === "ArrowUp" && caretAt(text, "start")) {
      const previous = this.neighbor(b.id, -1);
      if (previous) {
        e.preventDefault();
        this.focusBlock(previous, "end");
      }
      return;
    }
    if (e.key === "ArrowDown" && caretAt(text, "end")) {
      const next = this.neighbor(b.id, 1);
      if (next) {
        e.preventDefault();
        this.focusBlock(next, "start");
      }
    }
  }

  /** A click on a date or choice chip changes it; Ctrl+click on a link opens it. */
  private onChip(e: MouseEvent, b: Block, text: HTMLElement): void {
    const target = e.target as HTMLElement | null;
    const link = target?.closest<HTMLElement>("a[data-href]");
    if (link && (e.ctrlKey || e.metaKey || !this.editable)) {
      e.preventDefault();
      void openerIpc.openUrl(link.dataset.href ?? "").catch(() => {});
      return;
    }
    if (!this.editable) return;
    const chip = target?.closest<HTMLElement>(".doc-chip");
    if (!chip) return;
    const commit = () => this.typed(b.id, { text: readInline(text) });
    if (chip.dataset.date !== undefined) {
      void this.services.quickInput
        .prompt({ prompt: "Date", value: chip.dataset.date, placeholder: "2026-12-31" })
        .then((value) => {
          if (value === undefined || !value.trim()) return;
          chip.dataset.date = value.trim();
          chip.textContent = value.trim();
          commit();
        });
      return;
    }
    if (chip.dataset.choice === undefined) return;
    const options = chip.dataset.choice.split("|").filter(Boolean);
    showMenu(chip, [
      ...options.map((option) => ({
        label: option,
        checked: option === chip.dataset.value,
        run: () => {
          chip.dataset.value = option;
          chip.textContent = option;
          commit();
        },
      })),
      {
        label: "Edit options…",
        separatorBefore: true,
        run: () => {
          void this.services.quickInput
            .prompt({ prompt: "Options, separated by commas", value: options.join(", ") })
            .then((value) => {
              const next = (value ?? "")
                .split(",")
                .map((o) => o.trim())
                .filter(Boolean);
              if (!next.length) return;
              chip.dataset.choice = next.join("|");
              if (!next.includes(chip.dataset.value ?? "")) {
                chip.dataset.value = next[0] ?? "";
                chip.textContent = next[0] ?? "";
              }
              commit();
            });
        },
      },
    ]);
  }

  /** The nearest block above or below that can hold the caret. */
  private neighbor(blockId: string, step: -1 | 1): string | null {
    const blocks = this.tab?.blocks ?? [];
    let i = blocks.findIndex((x) => x.id === blockId) + step;
    while (i >= 0 && i < blocks.length) {
      const b = blocks[i];
      if (b && TEXT_KINDS.includes(b.kind)) return b.id;
      i += step;
    }
    return null;
  }

  focusBlock(blockId: string, edge: "start" | "end"): void {
    const row = this.page.querySelector<HTMLElement>(`[data-block="${blockId}"]`);
    const target = row?.querySelector<HTMLElement>(".doc-text, .doc-code, .doc-plain, th, td");
    if (!target) return;
    this.focused = blockId;
    if (target.isContentEditable) placeCaret(target, edge);
    else target.focus();
  }

  reveal(blockId: string): void {
    const row = this.page.querySelector<HTMLElement>(`[data-block="${blockId}"]`);
    row?.scrollIntoView({ block: "center", behavior: "smooth" });
    row?.classList.add("is-revealed");
    const timer = setTimeout(() => row?.classList.remove("is-revealed"), 1200);
    this.drawn.add({ dispose: () => clearTimeout(timer) });
  }

  /** The tab's text as an agent or a paste would see it. */
  markdown(): string {
    const tab = this.tab;
    return tab ? tabMarkdown(tab) : "";
  }

  update(state: Json): void {
    const doc = stateField(state, "doc");
    if (typeof doc === "string" && doc !== this.docId) {
      this.docId = doc;
      this.pageId = null;
      this.draw();
    }
  }

  title(): string {
    return this.doc?.title ?? "Doc";
  }

  focus(): void {
    const first = this.focused ?? this.tab?.blocks[0]?.id;
    if (first && this.editable) this.focusBlock(first, "end");
    else this.element.focus();
  }

  serialize(): Json {
    return { doc: this.docId, tab: this.tab?.id ?? null, mode: this.mode };
  }

  dispose(): void {
    this.store.dispose();
  }
}

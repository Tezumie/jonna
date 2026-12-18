// The JSON tree (D472), dock view "jsonTree" with state `{ path }`: a .json file (or one value a
// line: .jsonl, .ndjson) as a tree that folds, opened from the editor like the Markdown preview
// and live as the file is edited. Rows are made when their parent opens, and a long list a part
// at a time, so a file of a million entries opens at once; what was open stays open across an
// edit (by path).
import type { Json } from "../../core/dock/index";
import { h, on } from "../../core/dom/index";
import { icon } from "../../ui/Icon";
import type { DockViewDescriptor, TabAction } from "../../workbench/dock/views";
import type { WorkbenchServices } from "../../workbench/services";
import { plural, sizeLabel } from "./tables";
import { FileView, fileDescriptor } from "./views";

export const JSON_EXTENSIONS = [".json", ".jsonl", ".ndjson", ".geojson", ".webmanifest", ".har"];

/** Children shown of one parent before "Show more". */
const CHUNK = 200;
/** "Expand all" (and find) opens at most this many rows. */
const MAX_OPEN = 20_000;
const MAX_TEXT = 64 * 1024 * 1024;
/** A string longer than this is cut in its row (the hover has more). */
const MAX_STRING = 400;

const isContainer = (v: unknown): v is Record<string, unknown> | unknown[] =>
  typeof v === "object" && v !== null;
const sizeOf = (v: Record<string, unknown> | unknown[]): number =>
  Array.isArray(v) ? v.length : Object.keys(v).length;

/** `$.items[3].name`, `$["odd key"]`. */
export function childPath(parent: string, key: string | number): string {
  if (typeof key === "number") return `${parent}[${key}]`;
  return /^[A-Za-z_$][\w$]*$/.test(key) ? `${parent}.${key}` : `${parent}[${JSON.stringify(key)}]`;
}

/** One value a line; a line that isn't JSON is kept as an error entry. */
export function parseLines(text: string): { values: unknown[]; bad: number } {
  const values: unknown[] = [];
  let bad = 0;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      values.push(JSON.parse(line));
    } catch {
      bad++;
      values.push({ "(not JSON)": line.length > 200 ? `${line.slice(0, 200)}…` : line });
    }
  }
  return { values, bad };
}

export class JsonTreeView extends FileView {
  private readonly info = h("div", { class: "viewer-info" }, "Reading the file…");
  private readonly scroller = h("div", { class: "json-scroller", tabindex: "0" });
  private readonly tree = h("div", { class: "json-tree", role: "tree" });
  /** Paths that are open. */
  private readonly open = new Set<string>(["$"]);
  /** How many children of a path are shown (past the first CHUNK). */
  private readonly shown = new Map<string, number>();
  private root: unknown;
  private error: string | null = null;
  private lines = false;
  private token = 0;
  private stale = false;

  constructor(path: string, services: WorkbenchServices) {
    super(path, services, "json-view");
    this.lines = /\.(jsonl|ndjson)$/i.test(path);
    const { anchor } = this.enableFind(this.tree, this.scroller);
    this.scroller.append(anchor, this.tree);
    this.element.append(this.info, this.scroller);
    this.store.add(
      on(this.tree, "click", (e) => {
        const target = e.target as Element;
        const more = target.closest<HTMLElement>("[data-more]");
        if (more?.dataset.more !== undefined) {
          this.act("more", more.dataset.more);
          return;
        }
        // Selecting text in a row isn't a click on it.
        if (!getSelection()?.isCollapsed) return;
        const row = target.closest<HTMLElement>(".json-row.is-parent");
        if (row?.dataset.path !== undefined) this.act("toggle", row.dataset.path);
      }),
    );
    this.followDocument(() => void this.render());
    void this.render();
  }

  override onShow(): void {
    super.onShow();
    if (this.stale) void this.render();
  }

  private async render(): Promise<void> {
    // Hidden: read again when shown (typing in the file shouldn't rebuild a tree nobody sees).
    if (!this.visible && this.tree.childElementCount) {
      this.stale = true;
      return;
    }
    this.stale = false;
    const token = ++this.token;
    try {
      const text = await this.text();
      if (this.store.isDisposed || token !== this.token) return;
      if (text.length > MAX_TEXT)
        throw new Error(`${sizeLabel(text.length)} is too large to show as a tree (limit 64 MB).`);
      let bad = 0;
      if (this.lines) {
        const parsed = parseLines(text);
        this.root = parsed.values;
        bad = parsed.bad;
      } else this.root = JSON.parse(text);
      this.error = null;
      const root = this.root;
      const what = this.lines
        ? `${plural(Array.isArray(root) ? root.length : 0, "line")}${bad ? ` (${bad} not JSON)` : ""}`
        : Array.isArray(root)
          ? `Array · ${plural(root.length, "item")}`
          : isContainer(root)
            ? `Object · ${plural(sizeOf(root), "key")}`
            : typeof root;
      this.info.textContent = `${this.lines ? "JSON Lines" : "JSON"} · ${what} · ${sizeLabel(text.length)}`;
      this.draw();
    } catch (err) {
      if (this.store.isDisposed || token !== this.token) return;
      // The last good tree stays while the file is mid-edit.
      this.error = err instanceof Error ? err.message : String(err);
      this.info.textContent = `Not valid JSON: ${this.error}`;
      if (!this.tree.childElementCount)
        this.tree.replaceChildren(h("div", { class: "empty-state" }, this.error));
    }
    this.changed.fire();
  }

  private draw(): void {
    const top = this.scroller.scrollTop;
    this.tree.replaceChildren(...this.rows(null, this.root, "$", 0));
    this.scroller.scrollTop = top;
    this.findBar()?.refresh();
  }

  private valueNode(value: unknown): HTMLElement {
    if (value === null) return h("span", { class: "json-null" }, "null");
    if (typeof value === "string") {
      const cut = value.length > MAX_STRING;
      return h(
        "span",
        { class: "json-string", ...(cut && { title: value.slice(0, 4000) }) },
        JSON.stringify(cut ? `${value.slice(0, MAX_STRING)}…` : value),
      );
    }
    if (typeof value === "number") return h("span", { class: "json-number" }, String(value));
    if (typeof value === "boolean") return h("span", { class: "json-boolean" }, String(value));
    return h("span", { class: "json-null" }, String(value));
  }

  /** The row of `value` and, when it's open, its children's. */
  private rows(
    key: string | number | null,
    value: unknown,
    path: string,
    depth: number,
  ): HTMLElement[] {
    const style = { "--json-depth": String(depth) };
    const label =
      key === null
        ? null
        : h("span", { class: typeof key === "number" ? "json-index" : "json-key" }, String(key));
    if (!isContainer(value)) {
      return [
        h(
          "div",
          { class: "json-row", role: "treeitem", style },
          h("span", { class: "json-twist" }),
          label,
          label ? h("span", { class: "json-colon" }, ": ") : null,
          this.valueNode(value),
        ),
      ];
    }
    const count = sizeOf(value);
    const isOpen = this.open.has(path);
    const array = Array.isArray(value);
    const row = h(
      "div",
      {
        class: "json-row is-parent",
        role: "treeitem",
        "aria-expanded": String(isOpen),
        "data-path": path,
        style,
      },
      h("span", { class: "json-twist" }, icon(isOpen ? "chevron-down" : "chevron-right")),
      label,
      label ? h("span", { class: "json-colon" }, ": ") : null,
      h(
        "span",
        { class: "json-summary" },
        array ? `[ ${plural(count, "item")} ]` : `{ ${plural(count, "key")} }`,
      ),
    );
    if (!isOpen) return [row];
    const out: HTMLElement[] = [row];
    const limit = Math.min(count, this.shown.get(path) ?? CHUNK);
    const keys = array ? null : Object.keys(value);
    for (let i = 0; i < limit; i++) {
      const k = keys ? (keys[i] as string) : i;
      const child = array ? value[i] : (value as Record<string, unknown>)[k as string];
      out.push(...this.rows(k, child, childPath(path, k), depth + 1));
    }
    if (limit < count)
      out.push(
        h(
          "div",
          { class: "json-row json-more", style: { "--json-depth": String(depth + 1) } },
          h("span", { class: "json-twist" }),
          h(
            "button",
            { class: "button", type: "button", "data-more": path },
            `Show ${Math.min(CHUNK * 5, count - limit).toLocaleString("en-US")} more of ${count.toLocaleString("en-US")}`,
          ),
        ),
      );
    return out;
  }

  /** Opens every container (the first MAX_OPEN rows' worth); returns whether all of it fit. */
  private openAll(): boolean {
    let budget = MAX_OPEN;
    const walk = (value: unknown, path: string): void => {
      if (!isContainer(value) || budget <= 0) return;
      this.open.add(path);
      const array = Array.isArray(value);
      const keys = array ? null : Object.keys(value);
      const count = array ? value.length : (keys as string[]).length;
      const limit = Math.min(count, this.shown.get(path) ?? CHUNK);
      budget -= limit;
      for (let i = 0; i < limit && budget > 0; i++) {
        const k = keys ? (keys[i] as string) : i;
        walk(
          array ? value[i] : (value as Record<string, unknown>)[k as string],
          childPath(path, k),
        );
      }
    };
    walk(this.root, "$");
    return budget > 0;
  }

  /** Find searches what is drawn: everything is opened first (up to the limit). */
  override prepareFind(): void {
    if (this.error || this.root === undefined) return;
    this.openAll();
    this.draw();
  }

  actions(): TabAction[] {
    const input = { path: this.path };
    return [
      {
        icon: "list-chevrons-up-down",
        title: "Expand all",
        command: "viewer.action",
        input: { ...input, action: "expandAll" },
      },
      {
        icon: "list-collapse",
        title: "Collapse all",
        command: "viewer.action",
        input: { ...input, action: "collapseAll" },
      },
      {
        icon: "code",
        title: "Open source",
        command: "viewer.togglePreview",
        input: { path: this.path, tabId: "$tab" },
      },
    ];
  }

  override viewerInfo(): Json {
    const root = this.root;
    return {
      kind: this.lines ? "jsonl" : "json",
      type: Array.isArray(root) ? "array" : root === null ? "null" : typeof root,
      size: isContainer(root) ? sizeOf(root) : 0,
      open: [...this.open].slice(0, 200),
      error: this.error,
    };
  }

  /** "toggle" (a path like `$.items[0]`), "expandAll", "collapseAll", "more" (a path). */
  override viewerAction(action: string, value?: unknown): unknown {
    const path = String(value ?? "$");
    if (action === "toggle") {
      if (this.open.has(path)) this.open.delete(path);
      else this.open.add(path);
    } else if (action === "expandAll") {
      this.openAll();
    } else if (action === "collapseAll") {
      this.open.clear();
      this.open.add("$");
      this.shown.clear();
    } else if (action === "more") {
      this.shown.set(path, (this.shown.get(path) ?? CHUNK) + CHUNK * 5);
    } else return super.viewerAction(action, value);
    this.draw();
    return this.viewerInfo();
  }
}

export function jsonViewerDescriptors(services: WorkbenchServices): DockViewDescriptor[] {
  return [
    fileDescriptor(
      "jsonTree",
      (name) => `Preview ${name}`,
      (path) => new JsonTreeView(path, services),
    ),
  ];
}

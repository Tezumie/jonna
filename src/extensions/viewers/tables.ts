// The table the data viewers share (D472: a database's rows, a Parquet file, a spreadsheet's
// sheet): a sticky header, numbered rows, cells cut to one line with the whole value a hover
// away, numbers to the right, "no value" told apart from an empty text. A page of rows at a
// time: the viewer owns the paging and sorting and hands each page over.
import { h, on } from "../../core/dom/index";
import { DisposableStore } from "../../core/lifecycle/index";
import { type IconName, icon } from "../../ui/Icon";
import { setTooltip } from "../../ui/Tooltip";

/** The most text a cell shows (the hover has more). */
const MAX_CELL = 300;
const MAX_TITLE = 2000;

export interface TablePage {
  columns: string[];
  /** A line under each column's name (its type). */
  kinds?: string[];
  rows: unknown[][];
  /** The number of the first row shown (1-based). */
  firstRow: number;
  sort?: { column: string; descending: boolean } | null;
  /** A cell without a value is left empty (a sheet), not marked NULL (a database). */
  blankNulls?: boolean;
}

/** A cell as text, and how it's drawn. */
export function cellText(value: unknown): {
  text: string;
  kind: "null" | "number" | "text" | "note";
} {
  if (value === null || value === undefined) return { text: "NULL", kind: "null" };
  if (typeof value === "number" || typeof value === "bigint")
    return { text: String(value), kind: "number" };
  if (typeof value === "boolean") return { text: String(value), kind: "number" };
  if (typeof value === "string") return { text: value, kind: "text" };
  if (value instanceof Date)
    return {
      text: Number.isNaN(value.getTime())
        ? ""
        : value
            .toISOString()
            .replace(/T00:00:00\.000Z$/, "")
            .replace(/\.000Z$/, "Z"),
      kind: "text",
    };
  if (value instanceof Uint8Array) return { text: `${value.length} bytes`, kind: "note" };
  if (typeof value === "object") {
    const o = value as Record<string, unknown>;
    // The database's cells that aren't plain values (core/ipc/viewers.ts).
    if (typeof o.blob === "number") return { text: `${o.blob} bytes`, kind: "note" };
    if (typeof o.int === "string") return { text: o.int, kind: "number" };
    if (typeof o.text === "string" && typeof o.more === "number")
      return { text: `${o.text}… (${o.more} more characters)`, kind: "text" };
    try {
      return {
        text: JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? String(v) : v)) ?? "",
        kind: "text",
      };
    } catch {
      return { text: String(value), kind: "text" };
    }
  }
  return { text: String(value), kind: "text" };
}

export class DataTable {
  readonly element = h("div", { class: "csv-scroller data-table-scroller", tabindex: "0" });
  private readonly store = new DisposableStore();
  /** Called with a column's name when its header is clicked. */
  onSort: ((column: string) => void) | null = null;

  constructor() {
    this.store.add(
      on(this.element, "click", (e) => {
        const th = (e.target as Element).closest<HTMLElement>("th[data-column]");
        if (th?.dataset.column !== undefined && this.onSort) this.onSort(th.dataset.column);
      }),
    );
  }

  set(page: TablePage): void {
    const sortable = this.onSort !== null;
    const head = h(
      "tr",
      null,
      h("th", { class: "csv-index" }, ""),
      ...page.columns.map((name, i) => {
        const sorted = page.sort?.column === name ? page.sort : null;
        const kind = page.kinds?.[i];
        return h(
          "th",
          {
            class: sortable ? "is-sortable" : "",
            "data-column": name,
            title: sortable ? `Sort by ${name}` : name,
            "aria-sort": sorted ? (sorted.descending ? "descending" : "ascending") : "none",
          },
          h(
            "span",
            { class: "data-th" },
            h("span", { class: "data-th-name" }, name),
            sorted ? icon(sorted.descending ? "arrow-down" : "arrow-up") : null,
          ),
          kind ? h("span", { class: "data-th-kind" }, kind) : null,
        );
      }),
    );
    const body = page.rows.map((row, r) =>
      h(
        "tr",
        null,
        h("td", { class: "csv-index" }, String(page.firstRow + r)),
        ...page.columns.map((_name, c) => {
          const value = row[c];
          const { text, kind } =
            page.blankNulls && (value === null || value === undefined)
              ? { text: "", kind: "text" as const }
              : cellText(value);
          const shown = text.length > MAX_CELL ? `${text.slice(0, MAX_CELL)}…` : text;
          return h(
            "td",
            {
              class: kind === "text" ? "" : `data-cell-${kind}`,
              ...(text.length > 40 && { title: text.slice(0, MAX_TITLE) }),
            },
            shown,
          );
        }),
      ),
    );
    this.element.replaceChildren(
      h(
        "table",
        { class: "csv-table data-table" },
        h("thead", null, head),
        h("tbody", null, ...body),
      ),
    );
    this.element.scrollTop = 0;
  }

  /** A message in place of the rows (an error, "no rows"). */
  message(text: string): void {
    this.element.replaceChildren(h("div", { class: "empty-state" }, text));
  }

  dispose(): void {
    this.store.dispose();
  }
}

/** "Rows 1–500 of 12,340" with previous / next. */
export class Pager {
  readonly element = h("div", { class: "data-pager" });
  private readonly label = h("span", { class: "data-pager-label" });
  private readonly previous: HTMLButtonElement;
  private readonly next: HTMLButtonElement;

  constructor(onStep: (direction: 1 | -1) => void) {
    const button = (name: IconName, tip: string, direction: 1 | -1) => {
      const b = h(
        "button",
        { class: "icon-button", type: "button", "aria-label": tip },
        icon(name),
      );
      setTooltip(b, tip);
      b.addEventListener("click", () => onStep(direction));
      return b;
    };
    this.previous = button("arrow-left", "Previous rows", -1);
    this.next = button("arrow-right", "Next rows", 1);
    this.element.append(this.label, this.previous, this.next);
  }

  /** `total` null: unknown (then `more` says whether rows follow). */
  set(first: number, count: number, total: number | null, more: boolean): void {
    const fmt = (n: number) => n.toLocaleString("en-US");
    const range = count ? `${fmt(first)}–${fmt(first + count - 1)}` : "0";
    this.label.textContent = total === null ? `Rows ${range}` : `Rows ${range} of ${fmt(total)}`;
    this.previous.disabled = first <= 1;
    this.next.disabled = total === null ? !more : first + count - 1 >= total;
    this.element.hidden = false;
  }

  hide(): void {
    this.element.hidden = true;
  }
}

export function sizeLabel(bytes: number): string {
  if (bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

/** "1 table", "3 tables". */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
}

// The database viewer (D472), dock view "databaseView" with state `{ path }`: an SQLite file's
// tables and views beside a page of the chosen one's rows (sorted by a clicked column), and a
// field for a query of the reader's own. Read-only: the backend opens the file that way and
// refuses a statement that would change it (src-tauri/src/viewers/database.rs).
import type { Json } from "../../core/dock/index";
import { h, on } from "../../core/dom/index";
import {
  type SqliteOverview,
  type SqliteRows,
  type SqliteTable,
  viewersIpc,
} from "../../core/ipc/viewers";
import { icon } from "../../ui/Icon";
import { setTooltip } from "../../ui/Tooltip";
import type { DockViewDescriptor } from "../../workbench/dock/views";
import type { WorkbenchServices } from "../../workbench/services";
import { DataTable, Pager, plural, sizeLabel } from "./tables";
import { FileView, fileDescriptor } from "./views";

export const DATABASE_EXTENSIONS = [".sqlite", ".sqlite3", ".db", ".db3", ".s3db", ".sl3"];

const PAGE = 200;

export class DatabaseView extends FileView {
  private readonly info = h("div", { class: "viewer-info" }, "Reading the database…");
  private readonly list = h("div", { class: "db-tables", role: "listbox", "aria-label": "Tables" });
  private readonly table = this.store.add(new DataTable());
  private readonly pager = new Pager((direction) => this.act("page", direction));
  private readonly query = h("input", {
    class: "input db-query",
    type: "text",
    spellcheck: "false",
    placeholder: "Query (read-only): SELECT … then Enter",
    "aria-label": "Query",
  }) as HTMLInputElement;
  private readonly status = h("span", { class: "db-status" });
  private overview: SqliteOverview | null = null;
  private selected: string | null = null;
  /** The query whose rows are shown, when it isn't a table's page. */
  private sql: string | null = null;
  private offset = 0;
  private sort: { column: string; descending: boolean } | null = null;
  private shown: SqliteRows | null = null;
  private error: string | null = null;
  private token = 0;

  constructor(path: string, services: WorkbenchServices) {
    super(path, services, "database-view");
    const run = h(
      "button",
      { class: "icon-button", type: "button", "aria-label": "Run the query" },
      icon("play"),
    );
    setTooltip(run, "Run the query (Enter)");
    this.store.add(on(run, "click", () => this.act("query", this.query.value)));
    this.store.add(
      on(this.query, "keydown", (e) => {
        if (e.key !== "Enter") return;
        e.preventDefault();
        this.act("query", this.query.value);
      }),
    );
    this.store.add(
      on(this.list, "click", (e) => {
        const item = (e.target as Element).closest<HTMLElement>("[data-table]");
        if (item?.dataset.table !== undefined) this.act("table", item.dataset.table);
      }),
    );
    this.table.onSort = (column) => {
      // A query's rows come in its own order.
      if (this.sql === null) this.act("sort", column);
    };
    const body = h("div", { class: "db-rows" }, this.table.element);
    const { anchor } = this.enableFind(this.table.element, this.table.element);
    body.prepend(anchor);
    this.element.append(
      this.info,
      h(
        "div",
        { class: "db-body" },
        this.list,
        h(
          "div",
          { class: "db-main" },
          h("div", { class: "db-bar" }, this.query, run, this.status, this.pager.element),
          body,
        ),
      ),
    );
    this.pager.hide();
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      const overview = await viewersIpc.sqliteOverview(this.path);
      if (this.store.isDisposed) return;
      if (!overview.sqlite) {
        this.notSqlite();
        return;
      }
      this.overview = overview;
      const tables = overview.tables.filter((t) => t.kind === "table").length;
      const views = overview.tables.length - tables;
      this.info.textContent = [
        "SQLite",
        plural(tables, "table"),
        ...(views ? [plural(views, "view")] : []),
        sizeLabel(overview.size),
        "read-only",
      ].join(" · ");
      this.renderList();
      const first = overview.tables[0];
      if (first) await this.showTable(first.name);
      else this.table.message("This database has no tables.");
    } catch (err) {
      if (this.store.isDisposed) return;
      this.info.textContent = "SQLite";
      this.fail(err);
    }
  }

  /** `.db` is anybody's extension: what isn't SQLite is offered as bytes. */
  private notSqlite(): void {
    const open = h("button", { class: "button", type: "button" }, "Open in the hex viewer");
    this.store.add(
      on(open, "click", () => {
        void this.services.dispatcher
          .execute("editor.reopenWith", { path: this.path, with: "hex" })
          .catch(() => {});
      }),
    );
    this.element.replaceChildren(
      h(
        "div",
        { class: "empty-state" },
        h("div", null, "This file isn't an SQLite database."),
        open,
      ),
    );
  }

  private renderList(): void {
    const item = (t: SqliteTable) =>
      h(
        "button",
        {
          class: `db-table${t.name === this.selected && this.sql === null ? " is-selected" : ""}`,
          type: "button",
          role: "option",
          "aria-selected": String(t.name === this.selected && this.sql === null),
          "data-table": t.name,
          title: t.columns.map((c) => `${c.name}${c.kind ? ` ${c.kind}` : ""}`).join("\n"),
        },
        icon(t.kind === "view" ? "eye" : "rows-3"),
        h("span", { class: "db-table-name" }, t.name),
        h(
          "span",
          { class: "db-table-count" },
          t.rows === null ? "" : t.rows.toLocaleString("en-US"),
        ),
      );
    this.list.replaceChildren(...(this.overview?.tables ?? []).map(item));
  }

  private fail(err: unknown): void {
    this.error = err instanceof Error ? err.message : String(err);
    this.shown = null;
    this.pager.hide();
    this.table.message(this.error);
    this.changed.fire();
  }

  private async showTable(name: string): Promise<void> {
    if (name !== this.selected || this.sql !== null) {
      this.offset = 0;
      this.sort = null;
    }
    this.selected = name;
    this.sql = null;
    this.renderList();
    await this.fetch();
  }

  private async fetch(): Promise<void> {
    const token = ++this.token;
    this.status.textContent = "";
    try {
      const rows =
        this.sql !== null
          ? await viewersIpc.sqliteQuery(this.path, this.sql, 1000)
          : await viewersIpc.sqliteRows(this.path, this.selected ?? "", {
              offset: this.offset,
              limit: PAGE,
              ...(this.sort && { orderBy: this.sort.column, descending: this.sort.descending }),
            });
      if (this.store.isDisposed || token !== this.token) return;
      this.error = null;
      this.shown = rows;
      const table = this.overview?.tables.find((t) => t.name === this.selected);
      this.table.set({
        columns: rows.columns,
        ...(this.sql === null &&
          table && {
            kinds: rows.columns.map((c) => table.columns.find((k) => k.name === c)?.kind ?? ""),
          }),
        rows: rows.rows,
        firstRow: this.offset + 1,
        sort: this.sql === null ? this.sort : null,
      });
      if (this.sql !== null) {
        this.pager.hide();
        this.status.textContent = `${plural(rows.rows.length, "row")}${rows.truncated ? " (the first 1,000)" : ""}`;
      } else this.pager.set(this.offset + 1, rows.rows.length, rows.total, rows.truncated);
      if (!rows.rows.length && !rows.columns.length)
        this.table.message("The statement returned nothing.");
      this.findBar()?.refresh();
      this.changed.fire();
    } catch (err) {
      if (this.store.isDisposed || token !== this.token) return;
      this.fail(err);
    }
  }

  override viewerInfo(): Json {
    return {
      kind: "sqlite",
      tables: (this.overview?.tables ?? []).map((t) => ({
        name: t.name,
        kind: t.kind,
        rows: t.rows,
      })),
      table: this.sql === null ? this.selected : null,
      query: this.sql,
      offset: this.offset,
      rows: this.shown?.rows.length ?? 0,
      total: this.shown?.total ?? null,
      sort: this.sort,
      error: this.error,
    };
  }

  /** "table" (name), "query" (SQL), "sort" (column), "page" (1 / -1). */
  override async viewerAction(action: string, value?: unknown): Promise<unknown> {
    if (action === "table") {
      await this.showTable(String(value ?? ""));
    } else if (action === "query") {
      const sql = String(value ?? "").trim();
      if (!sql) {
        if (this.selected) await this.showTable(this.selected);
        return this.viewerInfo();
      }
      this.sql = sql;
      this.query.value = sql;
      this.offset = 0;
      this.renderList();
      await this.fetch();
    } else if (action === "sort") {
      const column = String(value ?? "");
      this.sort =
        this.sort?.column === column
          ? this.sort.descending
            ? null
            : { column, descending: true }
          : { column, descending: false };
      this.offset = 0;
      await this.fetch();
    } else if (action === "page") {
      const total = this.shown?.total ?? null;
      const next = this.offset + (Number(value) < 0 ? -PAGE : PAGE);
      if (next < 0 || (total !== null && next >= total)) return this.viewerInfo();
      this.offset = next;
      await this.fetch();
    } else return super.viewerAction(action, value);
    return this.viewerInfo();
  }
}

export function databaseViewerDescriptors(services: WorkbenchServices): DockViewDescriptor[] {
  return [
    fileDescriptor(
      "databaseView",
      (name) => name,
      (path) => new DatabaseView(path, services),
    ),
  ];
}

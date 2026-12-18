// Table files that aren't text (D472), each a dock view with state `{ path }`:
// - "parquetView": a Parquet file's rows, a page at a time. hyparquet (MIT, no dependencies of
//   its own) reads just the parts of the file a page needs, through `fsIpc.readRange`, so a file
//   of gigabytes opens at once; its compressors (hyparquet-compressors, MIT) load with it.
// - "sheetView": an Excel workbook (.xlsx, .xlsm): its sheets as tables, read here from the
//   workbook's XML (a ZIP: zipRead.ts). Values, not formulas' text or formatting; dates as dates.
import type { Json } from "../../core/dock/index";
import { h, on } from "../../core/dom/index";
import { fsIpc } from "../../core/ipc/fs";
import type { DockViewDescriptor } from "../../workbench/dock/views";
import type { WorkbenchServices } from "../../workbench/services";
import { DataTable, Pager, plural, sizeLabel } from "./tables";
import { FileView, fileDescriptor } from "./views";
import { openZip, type ZipFile } from "./zipRead";

export const PARQUET_EXTENSIONS = [".parquet"];
export const SHEET_EXTENSIONS = [".xlsx", ".xlsm"];

const PAGE = 200;
/** A workbook larger than this isn't read (it is unpacked in memory). */
const MAX_WORKBOOK = 100 * 1024 * 1024;
/** Rows kept of one sheet (the rest is counted). */
const MAX_SHEET_ROWS = 100_000;

type Hyparquet = typeof import("hyparquet");
type Metadata = Awaited<ReturnType<Hyparquet["parquetMetadataAsync"]>>;

export class ParquetView extends FileView {
  private readonly info = h("div", { class: "viewer-info" }, "Reading the file…");
  private readonly table = this.store.add(new DataTable());
  private readonly pager = new Pager((direction) => this.act("page", direction));
  private lib: Hyparquet | null = null;
  private compressors: import("hyparquet").Compressors | undefined;
  private source: import("hyparquet").AsyncBuffer | null = null;
  private metadata: Metadata | null = null;
  private columns: string[] = [];
  private kinds: string[] = [];
  private total = 0;
  private offset = 0;
  private shown = 0;
  private error: string | null = null;
  private token = 0;

  constructor(path: string, services: WorkbenchServices) {
    super(path, services, "data-view");
    const { anchor } = this.enableFind(this.table.element, this.table.element);
    this.element.append(
      this.info,
      h("div", { class: "db-bar" }, this.pager.element),
      h("div", { class: "db-rows" }, anchor, this.table.element),
    );
    this.pager.hide();
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      const stat = await fsIpc.stat(this.path);
      const [lib, extra] = await Promise.all([
        import("hyparquet"),
        import("hyparquet-compressors"),
      ]);
      if (this.store.isDisposed) return;
      this.lib = lib;
      this.compressors = extra.compressors;
      const path = this.path;
      this.source = {
        byteLength: stat.size,
        slice: async (start, end) => {
          const bytes = await fsIpc.readRange(path, start, (end ?? stat.size) - start);
          return bytes.buffer.slice(
            bytes.byteOffset,
            bytes.byteOffset + bytes.byteLength,
          ) as ArrayBuffer;
        },
      };
      const metadata = await lib.parquetMetadataAsync(this.source);
      if (this.store.isDisposed) return;
      this.metadata = metadata;
      const schema = lib.parquetSchema(metadata);
      this.columns = schema.children.map((c) => c.element.name);
      this.kinds = schema.children.map((c) => {
        const e = c.element;
        if (c.children.length) return e.converted_type === "LIST" ? "list" : "group";
        return String(e.logical_type?.type ?? e.converted_type ?? e.type ?? "").toLowerCase();
      });
      this.total = Number(metadata.num_rows);
      this.info.textContent = [
        "Parquet",
        plural(this.total, "row"),
        plural(this.columns.length, "column"),
        plural(metadata.row_groups.length, "row group"),
        sizeLabel(stat.size),
      ].join(" · ");
      await this.fetch();
    } catch (err) {
      if (this.store.isDisposed) return;
      this.info.textContent = "Parquet";
      this.fail(err);
    }
  }

  private fail(err: unknown): void {
    this.error = err instanceof Error ? err.message : String(err);
    this.pager.hide();
    this.table.message(`This file can't be read as Parquet: ${this.error}`);
    this.changed.fire();
  }

  private async fetch(): Promise<void> {
    const { lib, source: file, metadata } = this;
    if (!lib || !file || !metadata) return;
    const token = ++this.token;
    try {
      let rows: unknown[][] = [];
      await lib.parquetRead({
        file,
        metadata,
        rowStart: this.offset,
        rowEnd: Math.min(this.total, this.offset + PAGE),
        ...(this.compressors && { compressors: this.compressors }),
        onComplete: (data) => {
          rows = data;
        },
      });
      if (this.store.isDisposed || token !== this.token) return;
      this.error = null;
      this.shown = rows.length;
      this.table.set({
        columns: this.columns,
        kinds: this.kinds,
        rows,
        firstRow: this.offset + 1,
      });
      this.pager.set(this.offset + 1, rows.length, this.total, false);
      this.findBar()?.refresh();
      this.changed.fire();
    } catch (err) {
      if (this.store.isDisposed || token !== this.token) return;
      this.fail(err);
    }
  }

  override viewerInfo(): Json {
    return {
      kind: "parquet",
      rows: this.total,
      columns: this.columns.map((name, i) => ({ name, type: this.kinds[i] ?? "" })),
      offset: this.offset,
      shown: this.shown,
      error: this.error,
    };
  }

  /** "page" (1 / -1), "row" (a row number to start the page at). */
  override async viewerAction(action: string, value?: unknown): Promise<unknown> {
    if (action === "page") {
      const next = this.offset + (Number(value) < 0 ? -PAGE : PAGE);
      if (next < 0 || next >= this.total) return this.viewerInfo();
      this.offset = next;
    } else if (action === "row") {
      const row = Math.floor(Number(value));
      if (!Number.isFinite(row)) throw new Error("`value` is the row number to show from.");
      this.offset = Math.max(0, Math.min(Math.max(0, this.total - 1), row - 1));
    } else return super.viewerAction(action, value);
    await this.fetch();
    return this.viewerInfo();
  }
}

// ---- Excel workbooks ----

interface Sheet {
  name: string;
  file: string;
  /** Read when first shown. */
  rows: unknown[][] | null;
  width: number;
  truncated: boolean;
}

/** "A" → 0, "AB" → 27. */
function columnIndex(ref: string): number {
  let n = 0;
  for (let i = 0; i < ref.length; i++) {
    const c = ref.charCodeAt(i);
    if (c < 65 || c > 90) break;
    n = n * 26 + (c - 64);
  }
  return n - 1;
}

/** 0 → "A", 27 → "AB". */
function columnName(index: number): string {
  let n = index + 1;
  let out = "";
  while (n > 0) {
    out = String.fromCharCode(65 + ((n - 1) % 26)) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function xml(text: string): Document {
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.getElementsByTagName("parsererror").length)
    throw new Error("A part of the workbook isn't valid XML.");
  return doc;
}

/** Excel's built-in number formats that are dates or times. */
const DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 30, 36, 45, 46, 47, 50, 57]);

/** A serial day number as a date (Excel's day 1 is 1900-01-01, with its leap-year bug kept). */
function serialDate(serial: number, date1904: boolean): Date {
  const days = date1904 ? serial + 1462 : serial;
  return new Date(Math.round((days - 25569) * 86_400_000));
}

export class SheetView extends FileView {
  private readonly info = h("div", { class: "viewer-info" }, "Reading the workbook…");
  private readonly tabs = h("div", { class: "sheet-tabs", role: "tablist" });
  private readonly table = this.store.add(new DataTable());
  private readonly pager = new Pager((direction) => this.act("page", direction));
  private zip: ZipFile | null = null;
  private sheets: Sheet[] = [];
  private strings: string[] = [];
  /** Which cell styles are dates. */
  private dateStyles: boolean[] = [];
  private date1904 = false;
  private current = 0;
  private offset = 0;
  private error: string | null = null;
  private size = 0;

  constructor(path: string, services: WorkbenchServices) {
    super(path, services, "data-view");
    this.store.add(
      on(this.tabs, "click", (e) => {
        const tab = (e.target as Element).closest<HTMLElement>("[data-sheet]");
        if (tab?.dataset.sheet !== undefined) this.act("sheet", Number(tab.dataset.sheet));
      }),
    );
    const { anchor } = this.enableFind(this.table.element, this.table.element);
    this.element.append(
      this.info,
      h("div", { class: "db-bar" }, this.tabs, this.pager.element),
      h("div", { class: "db-rows" }, anchor, this.table.element),
    );
    this.pager.hide();
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      const stat = await fsIpc.stat(this.path);
      this.size = stat.size;
      if (stat.size > MAX_WORKBOOK)
        throw new Error(`${sizeLabel(stat.size)} is too large to read here (limit 100 MB).`);
      const zip = openZip(await fsIpc.read(this.path));
      if (!zip) throw new Error("This isn't an Excel workbook (.xlsx), or it's damaged.");
      this.zip = zip;
      const workbookText = await zip.text("xl/workbook.xml");
      if (!workbookText)
        throw new Error("This isn't an Excel workbook (.xlsx): it has no workbook part.");
      const workbook = xml(workbookText);
      this.date1904 =
        workbook.getElementsByTagName("workbookPr")[0]?.getAttribute("date1904") === "1";
      // Each sheet's file, by the relationship its entry names.
      const targets = new Map<string, string>();
      const rels = await zip.text("xl/_rels/workbook.xml.rels");
      if (rels)
        for (const r of Array.from(xml(rels).getElementsByTagName("Relationship"))) {
          const target = r.getAttribute("Target") ?? "";
          targets.set(
            r.getAttribute("Id") ?? "",
            target.startsWith("/") ? target.slice(1) : `xl/${target}`,
          );
        }
      this.sheets = Array.from(workbook.getElementsByTagName("sheet")).map((s, i) => {
        const id =
          s.getAttribute("r:id") ??
          s.getAttributeNS(
            "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
            "id",
          ) ??
          "";
        return {
          name: s.getAttribute("name") ?? `Sheet ${i + 1}`,
          file: targets.get(id) ?? `xl/worksheets/sheet${i + 1}.xml`,
          rows: null,
          width: 0,
          truncated: false,
        };
      });
      const shared = await zip.text("xl/sharedStrings.xml");
      if (shared)
        this.strings = Array.from(xml(shared).getElementsByTagName("si")).map((si) =>
          // Rich text is runs of <t>; phonetic hints (<rPh>) aren't the cell's text.
          Array.from(si.getElementsByTagName("t"))
            .filter((t) => t.parentElement?.localName !== "rPh")
            .map((t) => t.textContent ?? "")
            .join(""),
        );
      const styles = await zip.text("xl/styles.xml");
      if (styles) this.readStyles(xml(styles));
      if (this.store.isDisposed) return;
      if (!this.sheets.length) throw new Error("The workbook has no sheets.");
      this.renderTabs();
      await this.show();
    } catch (err) {
      if (this.store.isDisposed) return;
      this.error = err instanceof Error ? err.message : String(err);
      this.info.textContent = "Excel workbook";
      this.table.message(this.error);
      this.changed.fire();
    }
  }

  private readStyles(doc: Document): void {
    const custom = new Map<number, string>();
    for (const f of Array.from(doc.getElementsByTagName("numFmt")))
      custom.set(Number(f.getAttribute("numFmtId")), f.getAttribute("formatCode") ?? "");
    const cellXfs = doc.getElementsByTagName("cellXfs")[0];
    this.dateStyles = Array.from(cellXfs?.getElementsByTagName("xf") ?? []).map((xf) => {
      const id = Number(xf.getAttribute("numFmtId"));
      if (DATE_FORMATS.has(id)) return true;
      const code = custom.get(id);
      if (!code) return false;
      // A format that names days, months, years, hours or seconds outside quotes and brackets.
      const bare = code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, "");
      return /[dmyhs]/i.test(bare) && !/General/i.test(bare);
    });
  }

  private async read(sheet: Sheet): Promise<void> {
    const text = await this.zip?.text(sheet.file);
    if (!text) throw new Error(`The workbook has no ${sheet.file}.`);
    const doc = xml(text);
    const rows: unknown[][] = [];
    let width = 0;
    let truncated = false;
    for (const row of Array.from(doc.getElementsByTagName("row"))) {
      const r = Number(row.getAttribute("r")) || rows.length + 1;
      if (r > MAX_SHEET_ROWS) {
        truncated = true;
        break;
      }
      // Rows the file leaves out are empty rows.
      while (rows.length < r - 1) rows.push([]);
      const cells: unknown[] = [];
      let next = 0;
      for (const c of Array.from(row.getElementsByTagName("c"))) {
        const ref = c.getAttribute("r");
        const at = ref ? columnIndex(ref) : next;
        next = at + 1;
        if (at < 0 || at > 16_383) continue;
        const kind = c.getAttribute("t");
        const v = c.getElementsByTagName("v")[0]?.textContent ?? null;
        let value: unknown = null;
        if (kind === "inlineStr")
          value = Array.from(c.getElementsByTagName("t"))
            .map((t) => t.textContent ?? "")
            .join("");
        else if (v === null) value = null;
        else if (kind === "s") value = this.strings[Number(v)] ?? "";
        else if (kind === "b") value = v === "1";
        else if (kind === "str" || kind === "e") value = v;
        else if (kind === "d") value = v;
        else {
          const n = Number(v);
          value = Number.isNaN(n)
            ? v
            : this.dateStyles[Number(c.getAttribute("s") ?? -1)]
              ? serialDate(n, this.date1904)
              : n;
        }
        cells[at] = value;
        if (value !== null && at + 1 > width) width = at + 1;
      }
      rows.push(cells);
    }
    // Empty rows at the end aren't the sheet's.
    while (rows.length && !rows[rows.length - 1]?.some((v) => v !== null && v !== undefined))
      rows.pop();
    sheet.rows = rows;
    sheet.width = width;
    sheet.truncated = truncated;
  }

  private renderTabs(): void {
    this.tabs.replaceChildren(
      ...this.sheets.map((s, i) =>
        h(
          "button",
          {
            class: `sheet-tab${i === this.current ? " is-selected" : ""}`,
            type: "button",
            role: "tab",
            "aria-selected": String(i === this.current),
            "data-sheet": String(i),
          },
          s.name,
        ),
      ),
    );
  }

  private async show(): Promise<void> {
    const sheet = this.sheets[this.current];
    if (!sheet) return;
    try {
      if (!sheet.rows) await this.read(sheet);
      if (this.store.isDisposed) return;
      const rows = sheet.rows ?? [];
      this.error = null;
      this.info.textContent = [
        "Excel workbook",
        plural(this.sheets.length, "sheet"),
        `${plural(rows.length, "row")} × ${plural(sheet.width, "column")} in ${sheet.name}`,
        sizeLabel(this.size),
        ...(sheet.truncated ? [`the first ${MAX_SHEET_ROWS.toLocaleString("en-US")} rows`] : []),
      ].join(" · ");
      if (!rows.length) {
        this.pager.hide();
        this.table.message("This sheet is empty.");
      } else {
        const page = rows.slice(this.offset, this.offset + PAGE);
        this.table.set({
          columns: Array.from({ length: sheet.width }, (_, i) => columnName(i)),
          rows: page,
          firstRow: this.offset + 1,
          blankNulls: true,
        });
        this.pager.set(this.offset + 1, page.length, rows.length, false);
      }
      this.findBar()?.refresh();
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
      this.pager.hide();
      this.table.message(this.error);
    }
    this.changed.fire();
  }

  override viewerInfo(): Json {
    const sheet = this.sheets[this.current];
    return {
      kind: "workbook",
      sheets: this.sheets.map((s) => s.name),
      sheet: sheet?.name ?? null,
      rows: sheet?.rows?.length ?? 0,
      columns: sheet?.width ?? 0,
      offset: this.offset,
      error: this.error,
    };
  }

  /** "sheet" (its number from 0, or its name), "page" (1 / -1). */
  override async viewerAction(action: string, value?: unknown): Promise<unknown> {
    if (action === "sheet") {
      const index =
        typeof value === "string" && Number.isNaN(Number(value))
          ? this.sheets.findIndex((s) => s.name === value)
          : Number(value);
      if (!this.sheets[index]) throw new Error("The workbook has no such sheet.");
      this.current = index;
      this.offset = 0;
      this.renderTabs();
    } else if (action === "page") {
      const total = this.sheets[this.current]?.rows?.length ?? 0;
      const next = this.offset + (Number(value) < 0 ? -PAGE : PAGE);
      if (next < 0 || next >= total) return this.viewerInfo();
      this.offset = next;
    } else return super.viewerAction(action, value);
    await this.show();
    return this.viewerInfo();
  }
}

export function sheetViewerDescriptors(services: WorkbenchServices): DockViewDescriptor[] {
  return [
    fileDescriptor(
      "parquetView",
      (name) => name,
      (path) => new ParquetView(path, services),
    ),
    fileDescriptor(
      "sheetView",
      (name) => name,
      (path) => new SheetView(path, services),
    ),
  ];
}

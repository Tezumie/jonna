// More viewers (D120), dock views with state `{ path }`:
// - "fontPreview": a font file (.ttf .otf .woff .woff2) — its name, a sample at several sizes and
//   the printable ASCII glyphs; loaded with the FontFace API from the file's bytes (no URL).
// (Notebooks moved to the editor: editor/notebook, D188.)
// - "archive": a ZIP archive's contents (.zip .jar .war .vsix .whl .nupkg .epub .apk) as a
//   table: path, size, compressed size, modified date.

import type { Json } from "../../core/dock/index";
import { h } from "../../core/dom/index";
import { fsIpc } from "../../core/ipc/fs";
import { IpcError } from "../../core/ipc/invoke";
import { type ArchiveListing, viewersIpc } from "../../core/ipc/viewers";
import { basename } from "../../core/paths/index";
import type { DockViewDescriptor } from "../../workbench/dock/views";
import type { WorkbenchServices } from "../../workbench/services";
import { parseZip } from "./formats";
import { FileView, fileDescriptor } from "./views";

export const FONT_EXTENSIONS = [".ttf", ".otf", ".woff", ".woff2"];
export const ARCHIVE_EXTENSIONS = [
  ".zip",
  ".jar",
  ".war",
  ".ear",
  ".vsix",
  ".whl",
  ".nupkg",
  ".epub",
  ".apk",
  ".aar",
  ".ipa",
  ".xpi",
  ".crx",
  ".tar",
  ".tgz",
  ".tar.gz",
  ".gz",
  ".tbz2",
  ".tar.bz2",
  ".bz2",
  ".txz",
  ".tar.xz",
  ".xz",
  ".7z",
  ".rar",
];
/** Office files are ZIPs too: "Reopen with… → Archive contents" lists their parts. */
export const ZIPPED_DOCUMENT_EXTENSIONS = [
  ".docx",
  ".docm",
  ".xlsx",
  ".xlsm",
  ".pptx",
  ".pptm",
  ".odt",
  ".ods",
  ".odp",
];

const FORMAT_NAMES: Record<string, string> = {
  zip: "ZIP",
  tar: "tar",
  "tar.gz": "tar, gzip",
  "tar.bz2": "tar, bzip2",
  "tar.xz": "tar, xz",
  gz: "gzip",
  bz2: "bzip2",
  xz: "xz",
  "7z": "7z",
  rar: "RAR",
};

const MAX_BYTES = 50 * 1024 * 1024;

function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

async function readLimited(path: string): Promise<Uint8Array> {
  const stat = await fsIpc.stat(path);
  if (stat.size > MAX_BYTES)
    throw new Error(`${sizeLabel(stat.size)} is too large to show here (limit 50 MB).`);
  return fsIpc.read(path);
}

const SAMPLE = "The quick brown fox jumps over the lazy dog";
const SIZES = [12, 16, 24, 36, 48, 72];
let fontCounter = 0;

class FontView extends FileView {
  private face: FontFace | null = null;

  constructor(path: string, services: WorkbenchServices) {
    super(path, services, "font-view");
    this.store.add({
      dispose: () => {
        if (this.face) document.fonts.delete(this.face);
      },
    });
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      const bytes = await readLimited(this.path);
      if (this.store.isDisposed) return;
      const family = `__ide_font_preview_${++fontCounter}`;
      const face = new FontFace(family, bytes.slice().buffer as ArrayBuffer);
      await face.load();
      if (this.store.isDisposed) return;
      document.fonts.add(face);
      this.face = face;
      const font = (size: number) => ({ "font-family": `"${family}"`, "font-size": `${size}px` });
      const glyphs = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)).join("");
      this.element.append(
        h("div", { class: "viewer-info" }, `${basename(this.path)} · ${sizeLabel(bytes.length)}`),
        h(
          "div",
          { class: "font-body" },
          h(
            "div",
            { class: "font-name", style: font(40) },
            basename(this.path).replace(/\.[^.]+$/, ""),
          ),
          ...SIZES.map((size) =>
            h(
              "div",
              { class: "font-sample" },
              h("span", { class: "font-size" }, `${size}`),
              h("span", { style: font(size) }, SAMPLE),
            ),
          ),
          h("div", { class: "font-glyphs", style: font(28) }, glyphs),
        ),
      );
    } catch (err) {
      this.element.append(
        h(
          "div",
          { class: "empty-state" },
          `This font can't be shown: ${err instanceof Error ? err.message : String(err)}`,
        ),
      );
    }
  }
}

class ArchiveView extends FileView {
  constructor(path: string, services: WorkbenchServices) {
    super(path, services, "archive-view");
    void this.load();
  }

  private listing: ArchiveListing | null = null;

  /**
   * The archive's list: read by the backend from the file on disk (any size; tar, 7z and RAR
   * too, D472), else (a remote window's file) a ZIP's from its bytes.
   */
  private async list(): Promise<ArchiveListing> {
    try {
      return await viewersIpc.archiveList(this.path);
    } catch (err) {
      // What the backend read and couldn't make sense of is the answer; only "can't read it
      // from here" falls back.
      if (!(err instanceof IpcError) || !/remote/i.test(err.message)) throw err;
    }
    const bytes = await readLimited(this.path);
    const zip = parseZip(bytes);
    if (!zip) throw new Error("This isn't a ZIP archive (or it's damaged).");
    const files = zip.entries.filter((e) => !e.dir);
    return {
      format: "zip",
      entries: zip.entries.map((e) => ({
        name: e.name,
        dir: e.dir,
        size: e.size,
        compressed: e.compressed,
        modifiedMs: e.modified ? e.modified.getTime() : null,
        encrypted: e.encrypted,
      })),
      files: files.length,
      unpacked: files.reduce((t, e) => t + Math.max(0, e.size), 0),
      truncated: false,
      comment: zip.comment,
      packed: bytes.length,
    };
  }

  override viewerInfo(): Json {
    const l = this.listing;
    return l
      ? {
          kind: "archive",
          format: l.format,
          files: l.files,
          unpacked: l.unpacked,
          packed: l.packed,
        }
      : { kind: "archive" };
  }

  private async load(): Promise<void> {
    try {
      const listing = await this.list();
      if (this.store.isDisposed) return;
      this.listing = listing;
      const files = listing.entries.filter((e) => !e.dir);
      const sorted = [...files].sort((a, b) => a.name.localeCompare(b.name));
      const shown = sorted.slice(0, 5000);
      const scroller = h("div", { class: "csv-scroller" });
      const { anchor } = this.enableFind(scroller, scroller);
      this.element.append(
        h(
          "div",
          { class: "viewer-info" },
          [
            FORMAT_NAMES[listing.format] ?? listing.format,
            `${listing.files.toLocaleString("en-US")} ${listing.files === 1 ? "file" : "files"}`,
            ...(listing.unpacked ? [`${sizeLabel(listing.unpacked)} unpacked`] : []),
            `${sizeLabel(listing.packed)} packed`,
            ...(listing.comment ? [listing.comment] : []),
            ...(shown.length < listing.files
              ? [`showing the first ${shown.length.toLocaleString("en-US")}`]
              : []),
          ].join(" · "),
        ),
        anchor,
        scroller,
      );
      if (!shown.length) {
        scroller.append(h("div", { class: "empty-state" }, "No files are listed in this archive."));
        return;
      }
      scroller.append(
        h(
          "table",
          { class: "csv-table archive-table" },
          h(
            "thead",
            null,
            h(
              "tr",
              null,
              h("th", null, "Path"),
              h("th", null, "Size"),
              h("th", null, "Packed"),
              h("th", null, "Modified"),
            ),
          ),
          h(
            "tbody",
            null,
            ...shown.map((e) =>
              h(
                "tr",
                null,
                h(
                  "td",
                  { class: "archive-name", title: e.name },
                  `${e.name}${e.encrypted ? " (encrypted)" : ""}`,
                ),
                h("td", { class: "archive-size" }, e.size < 0 ? "" : sizeLabel(e.size)),
                h("td", { class: "archive-size" }, e.compressed < 0 ? "" : sizeLabel(e.compressed)),
                h("td", null, e.modifiedMs === null ? "" : new Date(e.modifiedMs).toLocaleString()),
              ),
            ),
          ),
        ),
      );
      this.findBar()?.refresh();
    } catch (err) {
      this.element.append(
        h("div", { class: "empty-state" }, err instanceof Error ? err.message : String(err)),
      );
    }
  }
}

export function richViewerDescriptors(services: WorkbenchServices): DockViewDescriptor[] {
  return [
    fileDescriptor(
      "fontPreview",
      (name) => name,
      (path) => new FontView(path, services),
    ),
    fileDescriptor(
      "archive",
      (name) => name,
      (path) => new ArchiveView(path, services),
    ),
  ];
}

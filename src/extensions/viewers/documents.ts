// Office documents as readable text (D472), dock view "documentView" with state `{ path }`:
// Word (.docx), PowerPoint (.pptx) and OpenDocument text / slides (.odt, .odp). Each is a ZIP of
// XML (zipRead.ts); the text is read from it with its structure (headings, paragraphs, lists,
// tables, bold / italic, a slide per section) and drawn with the Markdown preview's typography.
// Not a layout engine: fonts, colors, page breaks, pictures and positions aren't reproduced,
// which the view says. Only text nodes and a fixed set of elements are made: nothing of the
// file's markup reaches the page.
import type { Json } from "../../core/dock/index";
import { h } from "../../core/dom/index";
import { fsIpc } from "../../core/ipc/fs";
import type { DockViewDescriptor } from "../../workbench/dock/views";
import type { WorkbenchServices } from "../../workbench/services";
import { plural, sizeLabel } from "./tables";
import { FileView, fileDescriptor } from "./views";
import { openZip, type ZipFile } from "./zipRead";

export const DOCUMENT_EXTENSIONS = [".docx", ".docm", ".pptx", ".pptm", ".odt", ".odp"];

const MAX_BYTES = 100 * 1024 * 1024;

function xml(text: string): Document {
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.getElementsByTagName("parsererror").length)
    throw new Error("A part of the document isn't valid XML.");
  return doc;
}

/** Child elements by local name (namespaces differ by producer; local names don't). */
const kids = (el: Element, name: string): Element[] =>
  Array.from(el.children).filter((c) => c.localName === name);
const kid = (el: Element, name: string): Element | undefined => kids(el, name)[0];
/** An attribute by local name, whatever its prefix. */
function attr(el: Element | undefined, name: string): string | null {
  if (!el) return null;
  for (const a of Array.from(el.attributes)) if (a.localName === name) return a.value;
  return null;
}

interface Counts {
  words: number;
  pictures: number;
}

function countWords(text: string, counts: Counts): void {
  counts.words += text.trim() ? text.trim().split(/\s+/).length : 0;
}

// ---- Word ----

/** A run's text nodes, with tabs and line breaks, wrapped as the run is styled. */
function wordRun(run: Element, counts: Counts): Node[] {
  const out: Node[] = [];
  for (const c of Array.from(run.children)) {
    if (c.localName === "t") {
      countWords(c.textContent ?? "", counts);
      out.push(document.createTextNode(c.textContent ?? ""));
    } else if (c.localName === "tab") out.push(document.createTextNode("\t"));
    else if (c.localName === "br" || c.localName === "cr") out.push(h("br"));
    else if (c.localName === "drawing" || c.localName === "pict" || c.localName === "object") {
      counts.pictures++;
      out.push(h("span", { class: "doc-picture" }, "picture"));
    }
  }
  const props = kid(run, "rPr");
  const on = (name: string) => {
    const el = props ? kid(props, name) : undefined;
    return (
      !!el && attr(el, "val") !== "0" && attr(el, "val") !== "false" && attr(el, "val") !== "none"
    );
  };
  let nodes = out;
  const wrap = (tag: "strong" | "em" | "u" | "s" | "sup" | "sub") => {
    nodes = [h(tag, null, ...nodes)];
  };
  if (!nodes.length) return nodes;
  if (on("b")) wrap("strong");
  if (on("i")) wrap("em");
  if (on("u")) wrap("u");
  if (on("strike")) wrap("s");
  const vert = attr(props ? kid(props, "vertAlign") : undefined, "val");
  if (vert === "superscript") wrap("sup");
  if (vert === "subscript") wrap("sub");
  return nodes;
}

function wordInline(parent: Element, counts: Counts): Node[] {
  const out: Node[] = [];
  for (const c of Array.from(parent.children)) {
    if (c.localName === "r") out.push(...wordRun(c, counts));
    // Links, tracked insertions, content controls and fields hold runs of their own.
    else if (
      ["hyperlink", "ins", "smartTag", "sdt", "sdtContent", "fldSimple"].includes(c.localName)
    )
      out.push(...wordInline(c, counts));
  }
  return out;
}

function wordBlocks(parent: Element, counts: Counts): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (const c of Array.from(parent.children)) {
    if (c.localName === "p") {
      const props = kid(c, "pPr");
      const style = attr(props ? kid(props, "pStyle") : undefined, "val") ?? "";
      const nodes = wordInline(c, counts);
      const heading = /^(?:heading|berschrift|titre|ttulo)\s*([1-6])$/i.exec(
        style.replace(/[^\w\s]/g, ""),
      );
      const numbered = props ? kid(props, "numPr") : undefined;
      if (/^title$/i.test(style)) out.push(h("h1", null, ...nodes));
      else if (heading) out.push(h(`h${heading[1]}` as "h1", null, ...nodes));
      else if (numbered || /^list/i.test(style)) {
        const level = Number(attr(kid(numbered ?? c, "ilvl"), "val") ?? 0) || 0;
        out.push(
          h(
            "p",
            { class: "doc-list-item", style: { "--doc-level": String(Math.min(level, 8)) } },
            ...nodes,
          ),
        );
      } else if (nodes.length) out.push(h("p", null, ...nodes));
      // An empty paragraph is spacing: the stylesheet spaces paragraphs already.
    } else if (c.localName === "tbl") {
      out.push(
        h(
          "table",
          null,
          h(
            "tbody",
            null,
            ...kids(c, "tr").map((row) =>
              h(
                "tr",
                null,
                ...kids(row, "tc").map((cell) => h("td", null, ...wordBlocks(cell, counts))),
              ),
            ),
          ),
        ),
      );
    } else if (c.localName === "sdt") {
      const content = kid(c, "sdtContent");
      if (content) out.push(...wordBlocks(content, counts));
    }
  }
  return out;
}

async function word(
  zip: ZipFile,
  counts: Counts,
): Promise<{ label: string; blocks: HTMLElement[] }> {
  const text = await zip.text("word/document.xml");
  if (!text) throw new Error("This isn't a Word document (.docx): it has no document part.");
  const body = xml(text).getElementsByTagNameNS("*", "body")[0];
  return { label: "Word document", blocks: body ? wordBlocks(body, counts) : [] };
}

// ---- PowerPoint ----

/** "slide2.xml" before "slide10.xml". */
const byNumber = (a: string, b: string) =>
  Number(/(\d+)\.xml$/.exec(a)?.[1] ?? 0) - Number(/(\d+)\.xml$/.exec(b)?.[1] ?? 0);

async function powerpoint(
  zip: ZipFile,
  counts: Counts,
): Promise<{ label: string; blocks: HTMLElement[]; slides: number }> {
  const slides = zip.names.filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort(byNumber);
  if (!slides.length) throw new Error("This isn't a PowerPoint file (.pptx): it has no slides.");
  const blocks: HTMLElement[] = [];
  for (const [i, name] of slides.entries()) {
    const doc = xml((await zip.text(name)) ?? "<x/>");
    const section = h(
      "section",
      { class: "doc-slide" },
      h("div", { class: "doc-slide-number" }, `Slide ${i + 1}`),
    );
    for (const shape of Array.from(doc.getElementsByTagNameNS("*", "sp"))) {
      const kind = attr(shape.getElementsByTagNameNS("*", "ph")[0], "type") ?? "";
      const title = kind === "title" || kind === "ctrTitle";
      for (const p of Array.from(shape.getElementsByTagNameNS("*", "p"))) {
        const line = Array.from(p.getElementsByTagNameNS("*", "t"))
          .map((t) => t.textContent ?? "")
          .join("");
        if (!line.trim()) continue;
        countWords(line, counts);
        const level = Number(attr(kid(p, "pPr"), "lvl") ?? 0) || 0;
        section.append(
          title
            ? h("h2", null, line)
            : h(
                "p",
                { class: "doc-list-item", style: { "--doc-level": String(Math.min(level, 8)) } },
                line,
              ),
        );
      }
    }
    counts.pictures += doc.getElementsByTagNameNS("*", "pic").length;
    for (const table of Array.from(doc.getElementsByTagNameNS("*", "tbl")))
      section.append(
        h(
          "table",
          null,
          h(
            "tbody",
            null,
            ...kids(table, "tr").map((row) =>
              h(
                "tr",
                null,
                ...kids(row, "tc").map((cell) =>
                  h(
                    "td",
                    null,
                    Array.from(cell.getElementsByTagNameNS("*", "t"))
                      .map((t) => t.textContent ?? "")
                      .join(" "),
                  ),
                ),
              ),
            ),
          ),
        ),
      );
    if (section.childElementCount === 1)
      section.append(h("p", { class: "doc-empty" }, "No text on this slide."));
    blocks.push(section);
  }
  return { label: "PowerPoint presentation", blocks, slides: slides.length };
}

// ---- OpenDocument ----

/** Text with its spaces, tabs and line breaks (which OpenDocument writes as elements). */
function odfInline(el: Element, counts: Counts): Node[] {
  const out: Node[] = [];
  for (const c of Array.from(el.childNodes)) {
    if (c.nodeType === 3) {
      countWords(c.textContent ?? "", counts);
      out.push(document.createTextNode(c.textContent ?? ""));
    } else if (c instanceof Element) {
      if (c.localName === "s")
        out.push(document.createTextNode(" ".repeat(Number(attr(c, "c") ?? 1) || 1)));
      else if (c.localName === "tab") out.push(document.createTextNode("\t"));
      else if (c.localName === "line-break") out.push(h("br"));
      else if (c.localName === "frame" || c.localName === "image") {
        counts.pictures++;
        out.push(h("span", { class: "doc-picture" }, "picture"));
      } else if (c.localName !== "note" && c.localName !== "annotation")
        out.push(...odfInline(c, counts));
    }
  }
  return out;
}

function odfBlocks(parent: Element, counts: Counts, level = 0): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (const c of Array.from(parent.children)) {
    if (c.localName === "h") {
      const n = Math.min(6, Math.max(1, Number(attr(c, "outline-level") ?? 1) || 1));
      out.push(h(`h${n}` as "h1", null, ...odfInline(c, counts)));
    } else if (c.localName === "p") {
      const nodes = odfInline(c, counts);
      if (nodes.length)
        out.push(
          level
            ? h(
                "p",
                {
                  class: "doc-list-item",
                  style: { "--doc-level": String(Math.min(level - 1, 8)) },
                },
                ...nodes,
              )
            : h("p", null, ...nodes),
        );
    } else if (c.localName === "list") {
      for (const item of kids(c, "list-item")) out.push(...odfBlocks(item, counts, level + 1));
    } else if (c.localName === "table") {
      // This table's own rows (also inside header-row groups), not a nested table's.
      const rows = Array.from(c.getElementsByTagNameNS("*", "table-row")).filter((r) => {
        let up = r.parentElement;
        while (up && up.localName !== "table") up = up.parentElement;
        return up === c;
      });
      out.push(
        h(
          "table",
          null,
          h(
            "tbody",
            null,
            ...rows.map((row) =>
              h(
                "tr",
                null,
                ...kids(row, "table-cell").map((cell) => h("td", null, ...odfBlocks(cell, counts))),
              ),
            ),
          ),
        ),
      );
    } else if (c.localName === "page") {
      // A slide: its text boxes in order.
      const number = out.filter((b) => b.classList.contains("doc-slide")).length + 1;
      const section = h(
        "section",
        { class: "doc-slide" },
        h("div", { class: "doc-slide-number" }, `Slide ${number}`),
      );
      for (const box of Array.from(c.getElementsByTagNameNS("*", "text-box")))
        section.append(...odfBlocks(box, counts));
      if (section.childElementCount === 1)
        section.append(h("p", { class: "doc-empty" }, "No text on this slide."));
      out.push(section);
    } else if (
      ["section", "text", "presentation", "body", "frame", "text-box"].includes(c.localName)
    ) {
      out.push(...odfBlocks(c, counts, level));
    }
  }
  return out;
}

async function openDocument(
  zip: ZipFile,
  counts: Counts,
  slides: boolean,
): Promise<{ label: string; blocks: HTMLElement[]; slides?: number }> {
  const text = await zip.text("content.xml");
  if (!text) throw new Error("This isn't an OpenDocument file: it has no content part.");
  const body = xml(text).getElementsByTagNameNS("*", "body")[0];
  const blocks = body ? odfBlocks(body, counts) : [];
  return slides
    ? {
        label: "OpenDocument presentation",
        blocks,
        slides: blocks.filter((b) => b.classList.contains("doc-slide")).length,
      }
    : { label: "OpenDocument text", blocks };
}

export class DocumentView extends FileView {
  private readonly info = h("div", { class: "viewer-info" }, "Reading the document…");
  private readonly scroller = h("div", { class: "doc-scroller" });
  private readonly body = h("div", { class: "md md-document doc-body" });
  private summary: Json = { kind: "document" };

  constructor(path: string, services: WorkbenchServices) {
    super(path, services, "document-view");
    const { anchor } = this.enableFind(this.body, this.scroller);
    this.scroller.append(anchor, this.body);
    this.element.append(this.info, this.scroller);
    void this.load();
  }

  private async load(): Promise<void> {
    const ext = this.path.slice(this.path.lastIndexOf(".")).toLowerCase();
    try {
      const stat = await fsIpc.stat(this.path);
      if (stat.size > MAX_BYTES)
        throw new Error(`${sizeLabel(stat.size)} is too large to read here (limit 100 MB).`);
      const zip = openZip(await fsIpc.read(this.path));
      if (!zip)
        throw new Error(
          "This file can't be read as a document: it isn't in the format its name says (an old .doc or .ppt saved under a new name, or a damaged file).",
        );
      const counts: Counts = { words: 0, pictures: 0 };
      const result: { label: string; blocks: HTMLElement[]; slides?: number } =
        ext === ".pptx" || ext === ".pptm"
          ? await powerpoint(zip, counts)
          : ext === ".odt"
            ? await openDocument(zip, counts, false)
            : ext === ".odp"
              ? await openDocument(zip, counts, true)
              : await word(zip, counts);
      if (this.store.isDisposed) return;
      this.info.textContent = [
        result.label,
        ...(result.slides !== undefined ? [plural(result.slides, "slide")] : []),
        plural(counts.words, "word"),
        ...(counts.pictures ? [`${plural(counts.pictures, "picture")} not shown`] : []),
        sizeLabel(stat.size),
        "text only: the layout isn't reproduced",
      ].join(" · ");
      this.summary = {
        kind: "document",
        format: result.label,
        words: counts.words,
        pictures: counts.pictures,
        ...(result.slides !== undefined && { slides: result.slides }),
      };
      if (result.blocks.length) this.body.replaceChildren(...result.blocks);
      else
        this.body.replaceChildren(h("div", { class: "empty-state" }, "This document has no text."));
      this.findBar()?.refresh();
      this.changed.fire();
    } catch (err) {
      if (this.store.isDisposed) return;
      const message = err instanceof Error ? err.message : String(err);
      this.info.textContent = "Document";
      this.summary = { kind: "document", error: message };
      this.body.replaceChildren(h("div", { class: "empty-state" }, message));
    }
  }

  override viewerInfo(): Json {
    return this.summary;
  }
}

export function documentViewerDescriptors(services: WorkbenchServices): DockViewDescriptor[] {
  return [
    fileDescriptor(
      "documentView",
      (name) => name,
      (path) => new DocumentView(path, services),
    ),
  ];
}

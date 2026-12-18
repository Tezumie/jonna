// Pieces of the PDF viewer (pdf.ts) built from what pdf.js reports about a document: the outline
// as a list, a page's links as elements over it, the password prompt, the error text. What a
// link or an outline entry leads to is kept beside its element (`targets`); the view follows it.
import type { PDFPageProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { h, on } from "../../core/dom/index";
import type { DisposableStore } from "../../core/lifecycle/index";
import { icon } from "../../ui/Icon";
import { setLinkTooltip, setTooltip } from "../../ui/Tooltip";

/** Where a link or an outline entry leads. */
export interface LinkTarget {
  url?: string;
  dest?: string | readonly unknown[];
  action?: string;
}

export interface OutlineNode {
  title: string;
  bold?: boolean;
  italic?: boolean;
  dest: string | readonly unknown[] | null;
  url: string | null;
  items: readonly OutlineNode[];
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

export const isPageRef = (value: unknown): value is { num: number; gen: number } =>
  isRecord(value) && typeof value.num === "number" && typeof value.gen === "number";

const isDest = (value: unknown): value is string | readonly unknown[] =>
  (typeof value === "string" && value !== "") || Array.isArray(value);

export function errorMessage(err: unknown): string {
  const name = isRecord(err) && typeof err.name === "string" ? err.name : "";
  if (name === "InvalidPDFException")
    return "This file can't be shown: it's damaged or isn't a PDF.";
  const message = err instanceof Error ? err.message : String(err);
  return `This PDF can't be shown: ${message}`;
}

/**
 * The outline's entries as nested rows, closed below the first level; at most `budget.rows` of
 * them (an outline can list every paragraph of a long document).
 */
export function outlineItems(
  nodes: readonly OutlineNode[],
  targets: WeakMap<Element, LinkTarget>,
  budget: { rows: number },
  depth = 0,
): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (const node of nodes) {
    if (budget.rows-- <= 0) break;
    const children = Array.isArray(node.items) ? node.items : [];
    const twist = h(
      "button",
      {
        class: { "pdf-outline-twist": true, "is-leaf": !children.length },
        type: "button",
        tabindex: children.length ? "0" : "-1",
        "aria-label": "Show or hide the entries under this one",
      },
      icon("chevron-right"),
    );
    const text = typeof node.title === "string" ? node.title.trim() : "";
    const title = h(
      "button",
      {
        class: {
          "pdf-outline-title": true,
          "is-bold": !!node.bold,
          "is-italic": !!node.italic,
        },
        type: "button",
      },
      text || "Untitled",
    );
    if (text) setTooltip(title, text, undefined, { placement: "right", ariaLabel: false });
    if (typeof node.url === "string" && node.url) targets.set(title, { url: node.url });
    else if (isDest(node.dest)) targets.set(title, { dest: node.dest });
    const item = h(
      "div",
      { class: "pdf-outline-item", role: "treeitem" },
      h(
        "div",
        { class: "pdf-outline-row", style: { "padding-left": `${depth * 12}px` } },
        twist,
        title,
      ),
    );
    if (children.length) {
      item.setAttribute("aria-expanded", "false");
      item.append(
        h(
          "div",
          { class: "pdf-outline-children", role: "group", hidden: true },
          ...outlineItems(children, targets, budget, depth + 1),
        ),
      );
    }
    out.push(item);
  }
  return out;
}

/**
 * The link annotations among `annotations` as elements placed in percent of the page (a zoom
 * doesn't move them). `viewport` is the page at any scale, turned as it is shown.
 */
export function linkElements(
  annotations: readonly unknown[],
  viewport: ReturnType<PDFPageProxy["getViewport"]>,
  targets: WeakMap<Element, LinkTarget>,
): HTMLElement[] {
  const links: HTMLElement[] = [];
  const percent = (value: number, of: number): string => `${((value / of) * 100).toFixed(3)}%`;
  for (const annotation of annotations) {
    if (!isRecord(annotation) || annotation.subtype !== "Link") continue;
    const rect = annotation.rect;
    if (!Array.isArray(rect) || rect.length < 4) continue;
    let target: LinkTarget;
    if (typeof annotation.url === "string" && annotation.url) target = { url: annotation.url };
    else if (isDest(annotation.dest)) target = { dest: annotation.dest };
    else if (typeof annotation.action === "string") target = { action: annotation.action };
    else continue;
    // Two corners in points, from the page's bottom left, to the turned page's pixels.
    const [x1 = 0, y1 = 0] = viewport
      .convertToViewportPoint(Number(rect[0]), Number(rect[1]))
      .map(Number);
    const [x2 = 0, y2 = 0] = viewport
      .convertToViewportPoint(Number(rect[2]), Number(rect[3]))
      .map(Number);
    if (![x1, y1, x2, y2].every(Number.isFinite)) continue;
    const el = h("a", {
      class: "pdf-link",
      role: "link",
      tabindex: "0",
      style: {
        left: percent(Math.min(x1, x2), viewport.width),
        top: percent(Math.min(y1, y2), viewport.height),
        width: percent(Math.abs(x2 - x1), viewport.width),
        height: percent(Math.abs(y2 - y1), viewport.height),
      },
    });
    if (target.url) setLinkTooltip(el, target.url);
    else el.setAttribute("aria-label", "Link in the document");
    targets.set(el, target);
    links.push(el);
  }
  return links;
}

/**
 * The prompt shown in place of a protected document: a password field and Open. `submit` gets
 * what was typed; pdf.js answers with the document, or by asking again (`wrong`).
 */
export function passwordPrompt(
  store: DisposableStore,
  wrong: boolean,
  submit: (password: string) => void,
): { element: HTMLElement; input: HTMLInputElement } {
  const input = h("input", {
    class: "input pdf-password-input",
    type: "password",
    autocomplete: "off",
    "aria-label": "Password",
  });
  const open = h("button", { class: "button", type: "button" }, "Open");
  const send = (): void => {
    if (!input.value || open.disabled) return;
    open.disabled = true;
    submit(input.value);
  };
  store.add(on(open, "click", send));
  store.add(
    on(input, "keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        send();
      }
    }),
  );
  const element = h(
    "div",
    { class: "empty-state pdf-password" },
    icon("lock"),
    h("div", { class: "empty-state-title" }, "This PDF is protected"),
    h(
      "div",
      { class: "empty-state-text" },
      wrong ? "That password didn't open it. Try again." : "Enter its password to open it.",
    ),
    h("div", { class: "pdf-password-row" }, input, open),
  );
  return { element, input };
}

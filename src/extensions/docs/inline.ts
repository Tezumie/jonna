// A block's inline Markdown drawn as DOM (bold, links, date and choice chips, footnote marks),
// and read back from the DOM after the person typed. Chips are not editable text: a click
// changes them through `onChip`.

import { type InlineToken, inlineMarkdown, parseInline } from "../../core/docs/markdown";
import { h } from "../../core/dom/index";

export function renderInline(host: HTMLElement, text: string): void {
  host.replaceChildren();
  for (const token of parseInline(text)) {
    switch (token.type) {
      case "text":
        host.append(token.text);
        break;
      case "bold":
        host.append(h("strong", null, token.text));
        break;
      case "italic":
        host.append(h("em", null, token.text));
        break;
      case "strike":
        host.append(h("s", null, token.text));
        break;
      case "code":
        host.append(h("code", null, token.text));
        break;
      case "link":
        host.append(h("a", { "data-href": token.href, title: token.href }, token.text));
        break;
      case "date":
        host.append(
          h(
            "span",
            { class: "doc-chip", contenteditable: "false", "data-date": token.value },
            token.value,
          ),
        );
        break;
      case "choice":
        host.append(
          h(
            "span",
            {
              class: "doc-chip doc-chip-choice",
              contenteditable: "false",
              "data-choice": token.options.join("|"),
              "data-value": token.value,
            },
            token.value || "Choose",
          ),
        );
        break;
      case "note":
        host.append(
          h(
            "sup",
            { class: "doc-note-mark", contenteditable: "false", "data-note": String(token.number) },
            String(token.number),
          ),
        );
        break;
    }
  }
}

function tokenOf(node: Node): InlineToken | null {
  if (node.nodeType === 3) return { type: "text", text: node.textContent ?? "" };
  if (node.nodeType !== 1) return null;
  const el = node as HTMLElement;
  const text = el.textContent ?? "";
  if (el.dataset.date !== undefined) return { type: "date", value: el.dataset.date };
  if (el.dataset.choice !== undefined)
    return {
      type: "choice",
      options: el.dataset.choice.split("|").filter(Boolean),
      value: el.dataset.value ?? "",
    };
  if (el.dataset.note !== undefined) return { type: "note", number: Number(el.dataset.note) };
  if (!text) return null;
  switch (el.tagName) {
    case "STRONG":
    case "B":
      return { type: "bold", text };
    case "EM":
    case "I":
      return { type: "italic", text };
    case "S":
    case "STRIKE":
    case "DEL":
      return { type: "strike", text };
    case "CODE":
      return { type: "code", text };
    case "A":
      return { type: "link", text, href: el.dataset.href ?? el.getAttribute("href") ?? "" };
    default:
      return { type: "text", text };
  }
}

/** The inline Markdown of what `host` shows now. */
export function readInline(host: Node): string {
  const tokens: InlineToken[] = [];
  for (const child of Array.from(host.childNodes)) {
    const token = tokenOf(child);
    if (token) tokens.push(token);
  }
  // A line break the browser leaves in an emptied line is not text.
  return inlineMarkdown(tokens).replace(/\n$/, "");
}

/** Is the caret at the very start (or end) of `el`, with nothing selected? */
export function caretAt(el: HTMLElement, edge: "start" | "end"): boolean {
  const selection = el.ownerDocument.getSelection();
  if (!selection?.isCollapsed || !selection.focusNode) return false;
  if (!el.contains(selection.focusNode)) return false;
  const range = el.ownerDocument.createRange();
  range.selectNodeContents(el);
  if (edge === "start") range.setEnd(selection.focusNode, selection.focusOffset);
  else range.setStart(selection.focusNode, selection.focusOffset);
  return range.toString().length === 0;
}

/** Takes what is after the caret out of `el` and returns it as inline Markdown. */
export function splitAtCaret(el: HTMLElement): string {
  const selection = el.ownerDocument.getSelection();
  if (!selection?.focusNode || !el.contains(selection.focusNode)) return "";
  if (!selection.isCollapsed) selection.deleteFromDocument();
  const range = el.ownerDocument.createRange();
  range.selectNodeContents(el);
  const focus = selection.focusNode;
  if (!focus) return "";
  range.setStart(focus, selection.focusOffset);
  const holder = el.ownerDocument.createElement("div");
  holder.append(range.extractContents());
  return readInline(holder);
}

/** Puts the caret at the start or end of `el`. */
export function placeCaret(el: HTMLElement, edge: "start" | "end"): void {
  el.focus();
  const selection = el.ownerDocument.getSelection();
  if (!selection) return;
  const range = el.ownerDocument.createRange();
  range.selectNodeContents(el);
  range.collapse(edge === "start");
  selection.removeAllRanges();
  selection.addRange(range);
}

// Syntax colors for the code blocks of a chat (D510): the editor's own colorizer, so a block
// looks as its file would in the editor, in the current theme. Kept cheap: one block at a
// time with the page free in between, nothing past a size, and what was colored is kept, so
// drawing a message again costs a copy.

import type { Disposable } from "../../../core/lifecycle/index";
import { DisposableStore } from "../../../core/lifecycle/index";
import { type ReadonlySignal, signal } from "../../../core/reactive/index";
import type { WorkbenchServices } from "../../../workbench/services";

/** A longer block stays plain: coloring it would cost more than it helps in a chat. */
const MAX_CODE = 20_000;
/** How many colored blocks are kept. */
const KEPT = 120;

export interface CodeColors extends Disposable {
  /** Colored nodes for `code`: at once when kept, later otherwise, null when it stays plain. */
  highlight(code: string, lang: string): Node[] | null | Promise<Node[] | null>;
  /** Goes up when the theme changed: blocks drawn before carry the old theme's colors. */
  readonly version: ReadonlySignal<number>;
}

/**
 * The engine's HTML rebuilt from its text and token classes only (nothing else of it reaches
 * the page). Its classes are the editor's, whose colors the theme sets for the whole window.
 */
function tokenNodes(html: string): DocumentFragment {
  const parsed = new DOMParser().parseFromString(html, "text/html");
  const out = document.createDocumentFragment();
  const rebuild = (from: Node, to: Node) => {
    for (const child of Array.from(from.childNodes)) {
      // The engine writes spaces as no-break spaces; copied from the chat they must be spaces.
      if (child.nodeType === Node.TEXT_NODE)
        to.appendChild(new Text((child.textContent ?? "").replace(/\u00a0/g, " ")));
      else if (!(child instanceof Element)) continue;
      else if (child.tagName === "BR") to.appendChild(new Text("\n"));
      else if (child.tagName === "SPAN") {
        const span = document.createElement("span");
        const classes = (child.getAttribute("class") ?? "")
          .split(/\s+/)
          .filter((c) => /^mtk[a-z0-9]+$/i.test(c));
        if (classes.length) span.className = classes.join(" ");
        rebuild(child, span);
        to.appendChild(span);
      } else rebuild(child, to);
    }
  };
  rebuild(parsed.body, out);
  // The engine ends the last line too; a code block doesn't end with an empty one.
  const last = out.lastChild;
  if (last instanceof Text && last.data.endsWith("\n")) last.data = last.data.slice(0, -1);
  return out;
}

export function createCodeColors(services: WorkbenchServices): CodeColors {
  const store = new DisposableStore();
  const version = signal(0);
  const kept = new Map<string, DocumentFragment | null>();
  const copy = (nodes: DocumentFragment | null): Node[] | null =>
    nodes ? Array.from(nodes.cloneNode(true).childNodes) : null;
  // One block at a time: a long chat opened at once would otherwise color them all in a row.
  let queue: Promise<unknown> = Promise.resolve();
  let disposed = false;
  store.add({
    dispose: () => {
      disposed = true;
      kept.clear();
    },
  });
  store.add(
    services.theme.onDidChange(() => {
      kept.clear();
      version.value = version.peek() + 1;
    }),
  );
  return {
    version,
    highlight(code, lang) {
      if (!lang || code.length > MAX_CODE) return null;
      const key = `${lang}\n${code}`;
      const have = kept.get(key);
      if (have !== undefined) return copy(have);
      const at = version.peek();
      const colored = queue.then(async () => {
        if (disposed || at !== version.peek()) return null;
        const again = kept.get(key);
        if (again !== undefined) return copy(again);
        const html = await services.documents.highlight(code, lang).catch(() => null);
        const nodes = html ? tokenNodes(html) : null;
        if (at === version.peek() && !disposed) {
          if (kept.size >= KEPT) {
            const oldest = kept.keys().next().value;
            if (oldest !== undefined) kept.delete(oldest);
          }
          kept.set(key, nodes);
        }
        // The page gets a turn before the next block.
        await new Promise((resolve) => setTimeout(resolve, 0));
        return copy(nodes);
      });
      queue = colored.catch(() => null);
      return colored;
    },
    dispose: () => store.dispose(),
  };
}

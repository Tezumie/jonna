// The comments beside a doc: a card per thread, in the order of the blocks they are on. Open
// threads by default; "Show all comments" adds the resolved ones. Reading mode shows none.

import type { Doc, DocComment, DocTab } from "../../core/docs/model";
import { h, on } from "../../core/dom/index";
import { type Disposable, DisposableStore } from "../../core/lifecycle/index";
import { icon } from "../../ui/Icon";
import type { DocView } from "./view";

const when = (ms: number): string =>
  new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

export function drawComments(view: DocView, host: HTMLElement, doc: Doc, tab: DocTab): Disposable {
  const store = new DisposableStore();
  const order = new Map(tab.blocks.map((b, i) => [b.id, i]));
  const threads = doc.comments
    .filter((c) => order.has(c.block) && (view.allComments || !c.resolved))
    .sort((a, b) => (order.get(a.block) ?? 0) - (order.get(b.block) ?? 0) || a.at - b.at);
  const shown = view.mode !== "viewing" && (doc.margin || view.allComments) && threads.length > 0;
  host.hidden = !shown;
  host.classList.toggle("is-forced", view.allComments);
  if (!shown) {
    host.replaceChildren();
    return store;
  }

  const action = (
    label: string,
    glyph: Parameters<typeof icon>[0],
    run: () => void,
  ): HTMLElement => {
    const el = h(
      "button",
      { class: "doc-block-action", type: "button", title: label, "aria-label": label },
      icon(glyph),
    );
    store.add(on(el, "click", run));
    return el;
  };

  const card = (c: DocComment): HTMLElement => {
    const reply = h("input", {
      class: "input doc-reply",
      type: "text",
      placeholder: "Reply",
      "aria-label": "Reply",
    });
    store.add(
      on(reply, "keydown", (e) => {
        if (e.key !== "Enter" || !reply.value.trim()) return;
        e.preventDefault();
        view.run("docs.comment", { parent: c.id, text: reply.value.trim() });
      }),
    );
    const el = h(
      "div",
      { class: { "doc-comment": true, "is-resolved": Boolean(c.resolved) }, "data-comment": c.id },
      h(
        "div",
        { class: "doc-comment-head" },
        h("span", { class: "doc-comment-by" }, c.by),
        h("span", { class: "doc-muted" }, when(c.at)),
        h("span", { class: "doc-header-space" }),
        action("Ask the agent about this", "sparkles", () =>
          view.run("docs.askAgent", { comment: c.id }),
        ),
        action(c.resolved ? "Reopen" : "Resolve", c.resolved ? "rotate-ccw" : "check", () =>
          view.run("docs.resolveComment", { comment: c.id, resolved: !c.resolved }),
        ),
        action("Delete", "trash-2", () => view.run("docs.removeComment", { comment: c.id })),
      ),
      h("div", { class: "doc-comment-text" }, c.text),
      c.replies.map((r) =>
        h(
          "div",
          { class: "doc-comment-reply" },
          h("span", { class: "doc-comment-by" }, r.by),
          h("span", { class: "doc-muted" }, when(r.at)),
          h("div", { class: "doc-comment-text" }, r.text),
        ),
      ),
      c.resolved ? null : reply,
    );
    store.add(
      on(el, "click", (e) => {
        if ((e.target as HTMLElement).closest("button, input")) return;
        view.reveal(c.block);
      }),
    );
    return el;
  };

  host.replaceChildren(...threads.map(card));
  return store;
}

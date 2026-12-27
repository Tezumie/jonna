// The floating toolbar at the bottom of a doc: table, picture or video, lists, more to insert,
// counts and font, and Ask the agent. Every item runs a `docs.*` command.

import { counts, type Doc, type DocTab } from "../../core/docs/model";
import { h, on } from "../../core/dom/index";
import { type Disposable, DisposableStore } from "../../core/lifecycle/index";
import { type IconName, icon } from "../../ui/Icon";
import { type MenuItem, showMenu } from "../../ui/Menu";
import type { DocView } from "./view";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function drawToolbar(view: DocView, bar: HTMLElement, doc: Doc, tab: DocTab): Disposable {
  const store = new DisposableStore();
  const insert = (kind: string, extra: Record<string, unknown> = {}) =>
    view.run("docs.insert", { kind, after: view.focused ?? undefined, focus: "start", ...extra });

  const button = (
    label: string,
    glyph: IconName,
    items: (() => MenuItem[]) | null,
    run?: () => void,
  ): HTMLElement => {
    const el = h(
      "button",
      { class: "doc-tool", type: "button", "aria-label": label, title: label },
      icon(glyph),
      items ? icon("chevron-down") : null,
    );
    // The caret stays where it is: the toolbar inserts at it.
    store.add(on(el, "mousedown", (e) => e.preventDefault()));
    store.add(
      on(el, "click", () => {
        if (items) showMenu(el, items(), label);
        else run?.();
      }),
    );
    return el;
  };

  const ask = h(
    "button",
    { class: "doc-tool doc-tool-ask", type: "button" },
    icon("sparkles"),
    "Ask the agent",
  );
  store.add(on(ask, "mousedown", (e) => e.preventDefault()));
  store.add(
    on(ask, "click", () => view.run("docs.askAgent", { block: view.focused ?? undefined })),
  );

  bar.replaceChildren(
    button("Table", "rows-3", null, () => insert("table")),
    button("Picture or video", "image", () => [
      {
        label: "Image…",
        icon: "image",
        run: () =>
          view.run("docs.insertMedia", { kind: "image", after: view.focused ?? undefined }),
      },
      {
        label: "Video…",
        icon: "file-video",
        run: () =>
          view.run("docs.insertMedia", { kind: "video", after: view.focused ?? undefined }),
      },
    ]),
    button("Lists", "list", () => [
      {
        label: "Bulleted list",
        icon: "list",
        keybinding: "Ctrl+Shift+8",
        run: () => insert("bullet"),
      },
      {
        label: "Numbered list",
        icon: "list-tree",
        keybinding: "Ctrl+Shift+7",
        run: () => insert("numbered"),
      },
      {
        label: "Checklist",
        icon: "list-checks",
        keybinding: "Ctrl+Shift+9",
        run: () => insert("check"),
      },
      { label: "Toggle list", icon: "list-collapse", run: () => insert("toggle") },
    ]),
    button("Insert", "plus", () => [
      { label: "Heading", icon: "case-upper", run: () => insert("heading", { level: 2 }) },
      { label: "Quote", icon: "text-wrap", run: () => insert("quote") },
      { label: "Code block", icon: "code", run: () => insert("code") },
      { label: "Divider", icon: "minus", run: () => insert("divider") },
      { label: "Table of contents", icon: "list-tree", run: () => insert("toc") },
      {
        label: "Dropdown",
        icon: "chevron-down",
        separatorBefore: true,
        run: () =>
          view.run("docs.insertInline", { what: "choice", block: view.focused ?? undefined }),
      },
      {
        label: "Date",
        icon: "calendar",
        run: () =>
          view.run("docs.insertInline", { what: "date", block: view.focused ?? undefined }),
      },
      {
        label: "Footnote",
        icon: "file-text",
        run: () =>
          view.run("docs.insertInline", { what: "footnote", block: view.focused ?? undefined }),
      },
    ]),
    button("More", "ellipsis", () => {
      const { words, characters } = counts(tab);
      return [
        { label: `${plural(words, "word", "words")} in this tab`, disabled: true },
        { label: plural(characters, "character", "characters"), disabled: true },
        {
          label: "Font styles",
          icon: "type",
          separatorBefore: true,
          submenu: [
            {
              label: "Serif",
              checked: doc.font === "serif",
              run: () => view.run("docs.setFont", { font: "serif" }),
            },
            {
              label: "Sans",
              checked: doc.font === "sans",
              run: () => view.run("docs.setFont", { font: "sans" }),
            },
          ],
        },
        {
          label: "Accept all suggestions",
          separatorBefore: true,
          run: () => view.run("docs.settleSuggestions", { accept: true }),
        },
        {
          label: "Reject all suggestions",
          run: () => view.run("docs.settleSuggestions", { accept: false }),
        },
      ];
    }),
    ask,
  );
  return store;
}

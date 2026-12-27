// The docs commands: what the doc's buttons run and what agents call. Each change goes through
// the model (core/docs), is kept with the workspace, and shows in every open tab of the doc.
import type { Caller } from "../../core/dispatcher/types";
import { docHtml } from "../../core/docs/html";
import { docMarkdown, parseMarkdown, tabMarkdown } from "../../core/docs/markdown";
import {
  addComment,
  addTab,
  BLOCK_KINDS,
  type Block,
  block,
  createDoc,
  DOC_FONTS,
  type Doc,
  type Edit,
  findTab,
  insertBlocks,
  locate,
  nextFootnote,
  patchBlock,
  plainText,
  removeBlock,
  removeComment,
  removeTab,
  renameTab,
  replaceBlock,
  replyToComment,
  resolveComment,
  settleSuggestions,
  suggestionCount,
} from "../../core/docs/model";
import { fsIpc } from "../../core/ipc/fs";
import { clipboardIpc, dialogIpc } from "../../core/ipc/system";
import type { DisposableStore } from "../../core/lifecycle/index";
import { s } from "../../core/schema/index";
import { confirmAction } from "../../ui/Dialog";
import type { WorkbenchServices } from "../../workbench/services";
import type { DocsStore } from "./store";
import { DOC_VIEW, type DocView, YOU } from "./view";

/** The name a caller's changes and comments carry. */
function nameOf(caller: Caller): string {
  switch (caller.kind) {
    case "user":
    case "test":
      return YOU;
    case "acp":
      return caller.agent;
    case "mcp":
      return caller.client;
    case "frontend":
      return caller.name;
    default:
      return "Agent";
  }
}

const today = (): string => new Date().toISOString().slice(0, 10);

export function registerDocsCommands(
  sub: DisposableStore,
  services: WorkbenchServices,
  store: DocsStore,
  views: ReadonlySet<DocView>,
): void {
  const { dispatcher, dock, quickInput, workspace, persistence } = services;
  const docInput = {
    doc: s.string().describe("The doc's id (docs.list), or its exact title"),
    tab: s.string().describe("A tab's id or title (default: the first tab)").optional(),
  };
  const changed = () => persistence.scheduleSave();
  const edit = (caller: Caller, suggest?: boolean): Edit => ({
    by: nameOf(caller),
    now: Date.now(),
    suggest: suggest === true,
  });
  const change = (id: string, fn: (doc: Doc) => Doc): Doc => {
    const next = store.update(id, fn);
    changed();
    return next;
  };
  const summary = (doc: Doc) => ({
    id: doc.id,
    title: doc.title,
    author: doc.author,
    created: new Date(doc.created).toISOString(),
    updated: new Date(doc.updated).toISOString(),
    tabs: doc.tabs.map((t) => ({
      id: t.id,
      title: t.title,
      blocks: t.blocks.length,
      pending: t.blocks
        .filter((b) => b.kind === "pending")
        .map((b) => ({ block: b.id, intent: b.text })),
    })),
    openComments: doc.comments.filter((c) => !c.resolved).length,
    suggestions: suggestionCount(doc),
  });
  const focusLater = (docId: string, blockId: string, edge: "start" | "end") => {
    // After the views redrew with the new block.
    queueMicrotask(() => {
      for (const view of views) if (view.docId === docId) view.focusBlock(blockId, edge);
    });
  };
  const openDoc = (doc: Doc): string => {
    for (const view of views) if (view.docId === doc.id) return view.tabId;
    return dock.openView(DOC_VIEW, { doc: doc.id }, "main", true);
  };
  const register: typeof dispatcher.register = (c) =>
    sub.add(dispatcher.register({ category: "Docs", ...c }));

  register({
    id: "docs.create",
    title: "New doc…",
    description:
      "Creates a doc: a document the person and agents write together, with comments and suggestions, shown in a tab. Use it when the person asks for a document to keep, share or work on (a report, plan, proposal, policy, guide, notes for others), not for an answer in chat and not for files that belong in the code (a README, source docs). Create it first with its title and `sections` (one line each on what the section will hold: each becomes a pending block), so the person sees the outline at once; then research and fill each section with docs.write, naming its pending block. `markdown` instead writes the whole text at once. Returns the doc's id and its pending blocks.",
    input: s.object({
      title: s.string().describe("The doc's title, in sentence case").optional(),
      sections: s.array(s.string()).describe("What each section will hold, in order").optional(),
      markdown: s.string().describe("The doc's text as Markdown, instead of sections").optional(),
      open: s.boolean().describe("Show it in a tab (default true)").optional(),
    }),
    effects: ["write"],
    agent: "core",
    run: async ({ title, sections, markdown, open }, ctx) => {
      let name = title?.trim();
      if (!name && ctx.caller.kind === "user") {
        name = (
          await quickInput.prompt({
            prompt: "Title of the new doc",
            placeholder: "e.g. Launch plan",
          })
        )?.trim();
        if (name === undefined) return { made: false };
      }
      let doc = createDoc(name ?? "", nameOf(ctx.caller), Date.now(), sections ?? []);
      const tab = doc.tabs[0];
      if (markdown?.trim() && tab)
        doc = { ...doc, tabs: [{ ...tab, blocks: parseMarkdown(markdown) }] };
      store.add(doc);
      changed();
      const tabId = open === false ? null : openDoc(doc);
      return { made: true, tabId, ...summary(doc) };
    },
  });

  register({
    id: "docs.list",
    title: "List docs",
    description:
      "The docs kept with the open workspace: id, title, author, tabs with their pending blocks, open comments and waiting suggestions.",
    input: s.empty(),
    effects: ["read"],
    agent: "discoverable",
    run: () => ({ docs: store.docs.peek().map(summary) }),
  });

  register({
    id: "docs.read",
    title: "Read a doc",
    description:
      "A doc's text as Markdown, each block preceded by a comment with its id (`<!-- block b… -->`, with `suggested-…` when it is a waiting suggestion), plus its comments with the block each is on. Pending blocks read `[[pending: what goes here]]`. Read it before changing a doc someone else may have edited.",
    input: s.object(docInput),
    effects: ["read"],
    agent: "core",
    run: ({ doc: id, tab }) => {
      const doc = store.find(id);
      const tabs = tab ? [findTab(doc, tab)] : doc.tabs;
      return {
        ...summary(doc),
        text: tabs.map((t) => ({
          tab: t.id,
          title: t.title,
          markdown: tabMarkdown(t, { ids: true }),
        })),
        comments: doc.comments.map((c) => ({
          id: c.id,
          block: c.block,
          by: c.by,
          text: c.text,
          resolved: c.resolved === true,
          replies: c.replies.map((r) => ({ by: r.by, text: r.text })),
        })),
      };
    },
  });

  register({
    id: "docs.write",
    title: "Write in a doc",
    description:
      'Writes Markdown into a doc. With `block`: replaces that block (fill a pending section this way: a `## Heading` and its text), or with `where: "after"` adds after it. Without `block`: adds at the end of the tab. `suggest: true` makes it a suggestion the person accepts or rejects, which is right when changing text the person wrote; filling pending sections and your own text needs none. `next` names the block you will write next, so the doc shows where you are working. Headings, lists, checklists (`- [ ]`), quotes, code fences, tables, `![caption](path)` pictures, `---`, `[[toc]]`, footnotes (`text[^1]` and `[^1]: note`), `{{date:2026-12-31}}` and `{{choice:A|B=A}}` are understood. Returns the new blocks\' ids.',
    input: s.object({
      ...docInput,
      markdown: s.string(),
      block: s.string().describe("The block to replace or to add after").optional(),
      where: s.enum(["replace", "after"]).optional(),
      suggest: s.boolean().optional(),
      next: s
        .string()
        .describe("The block you fill next (shows a tag with your name there)")
        .optional(),
    }),
    effects: ["write"],
    agent: "core",
    run: ({ doc: id, tab, markdown, block: target, where, suggest, next }, ctx) => {
      const added = parseMarkdown(markdown);
      if (!added.length) throw new Error("Nothing to write: `markdown` is empty.");
      const e = edit(ctx.caller, suggest);
      const doc = change(id, (d) => {
        let out: Doc;
        if (target && where !== "after") out = replaceBlock(d, target, added, e);
        else if (target) {
          const at = locate(d, target);
          if (!at) throw new Error(`No block ${target} in this doc.`);
          out = insertBlocks(d, at.tab.id, target, added, e);
        } else out = insertBlocks(d, findTab(d, tab).id, undefined, added, e);
        const writing = next && locate(out, next) ? { block: next, by: e.by } : undefined;
        return { ...out, writing };
      });
      return {
        blocks: added.map((b) => b.id),
        pending: summary(doc).tabs.flatMap((t) => t.pending),
      };
    },
  });

  register({
    id: "docs.open",
    title: "Open a doc…",
    description: "Shows a doc in a tab (the person picks one when none is named).",
    input: s.object({ doc: s.string().optional() }),
    effects: [],
    agent: "discoverable",
    run: async ({ doc: id }) => {
      let target = id;
      if (!target) {
        const all = store.docs.peek();
        if (!all.length) throw new Error("No docs here yet (New doc… makes one).");
        const picked = await quickInput.pick(
          all.map((d) => ({
            label: d.title,
            description: new Date(d.updated).toLocaleDateString(),
            id: d.id,
          })),
          { placeholder: "Open a doc" },
        );
        if (!picked) return { opened: false };
        target = picked.id;
      }
      const doc = store.find(target);
      return { opened: true, tabId: openDoc(doc), id: doc.id };
    },
  });

  register({
    id: "docs.delete",
    title: "Delete a doc",
    description: "Deletes a doc with its comments for good. Asks first when run by the person.",
    input: s.object({ doc: docInput.doc, tab: docInput.tab }),
    effects: ["destructive"],
    agent: "discoverable",
    run: async ({ doc: id }, ctx) => {
      const doc = store.find(id);
      if (
        ctx.caller.kind === "user" &&
        !(await confirmAction(
          "Delete this doc?",
          `"${doc.title}" and its comments are deleted. This can't be undone.`,
          "Delete doc",
          true,
        ))
      )
        return { deleted: false };
      for (const view of views) if (view.docId === doc.id) dock.closeTab(view.tabId);
      store.remove(doc.id);
      changed();
      return { deleted: true };
    },
  });

  register({
    id: "docs.rename",
    title: "Rename a doc",
    description: "Changes a doc's title.",
    input: s.object({ ...docInput, title: s.string() }),
    effects: ["write"],
    agent: "discoverable",
    run: ({ doc: id, title }) => {
      const name = title.trim();
      if (!name) throw new Error("A doc needs a title.");
      return summary(change(id, (d) => ({ ...d, title: name, updated: Date.now() })));
    },
  });

  register({
    id: "docs.insert",
    title: "Insert a block",
    description:
      "Adds one block to a doc after `after` (default: at the tab's end): a paragraph, heading, list item (bullet, numbered, check, toggle), quote, code block, divider, table of contents or an empty table. For text, docs.write with Markdown is simpler.",
    input: s.object({
      ...docInput,
      kind: s.enum(BLOCK_KINDS),
      text: s.string().optional(),
      after: s.string().optional(),
      level: s.integer({ min: 1, max: 3 }).optional(),
      indent: s.integer({ min: 0, max: 4 }).optional(),
      focus: s.enum(["start", "end"]).describe("Put the caret in it").optional(),
      suggest: s.boolean().optional(),
    }),
    effects: ["write"],
    agent: "hidden",
    run: ({ doc: id, tab, kind, text, after, level, indent, focus, suggest }, ctx) => {
      const extra: Partial<Block> = {};
      if (kind === "heading") extra.level = level ?? 2;
      if (indent) extra.indent = indent;
      if (kind === "check") extra.checked = false;
      if (kind === "toggle") Object.assign(extra, { open: true, body: "" });
      if (kind === "table")
        extra.rows = [
          ["", "", ""],
          ["", "", ""],
          ["", "", ""],
        ];
      const added = block(kind, text ?? "", extra);
      change(id, (d) => {
        const at = after ? locate(d, after) : null;
        const tabId = at?.tab.id ?? findTab(d, tab).id;
        // A list started on an empty line takes that line instead of adding one under it.
        const here = at ? at.tab.blocks[at.index] : undefined;
        if (
          here &&
          here.kind === "paragraph" &&
          !here.text &&
          !text &&
          kind !== "paragraph" &&
          focus
        ) {
          added.id = here.id;
          return patchBlock(d, here.id, { ...extra, kind }, edit(ctx.caller, suggest));
        }
        return insertBlocks(d, tabId, at ? after : undefined, [added], edit(ctx.caller, suggest));
      });
      if (focus) focusLater(store.find(id).id, added.id, focus);
      return { block: added.id };
    },
  });

  register({
    id: "docs.insertMedia",
    title: "Insert a picture or video",
    description:
      "Adds a picture or a video to a doc from `src` (a path in the workspace, or a web address). Without `src` the person picks a file.",
    input: s.object({
      ...docInput,
      kind: s.enum(["image", "video"]),
      src: s.string().optional(),
      caption: s.string().optional(),
      after: s.string().optional(),
    }),
    effects: ["write"],
    agent: "discoverable",
    run: async ({ doc: id, tab, kind, src, caption, after }, ctx) => {
      let source = src;
      if (!source) {
        const extensions =
          kind === "image" ? ["png", "jpg", "jpeg", "gif", "webp", "svg"] : ["mp4", "webm", "mov"];
        const picked = await dialogIpc.pickFile(
          kind === "image" ? "Choose a picture" : "Choose a video",
          workspace.root.peek() ?? undefined,
          [{ name: kind === "image" ? "Pictures" : "Videos", extensions }],
        );
        if (!picked) return { inserted: false };
        source = workspace.relative(picked);
      }
      const added = block(kind, caption ?? "", { src: source });
      change(id, (d) => {
        const at = after ? locate(d, after) : null;
        return insertBlocks(
          d,
          at?.tab.id ?? findTab(d, tab).id,
          at ? after : undefined,
          [added],
          edit(ctx.caller),
        );
      });
      return { inserted: true, block: added.id };
    },
  });

  register({
    id: "docs.insertInline",
    title: "Insert a date, dropdown or footnote",
    description:
      "Adds to the end of a text block: a date chip (today), a dropdown chip the reader picks a value in (`options`), or a footnote mark with its note at the end of the tab.",
    input: s.object({
      ...docInput,
      what: s.enum(["date", "choice", "footnote"]),
      block: s.string().optional(),
      options: s.array(s.string()).optional(),
      text: s.string().describe("The footnote's text").optional(),
    }),
    effects: ["write"],
    agent: "hidden",
    run: async ({ doc: id, tab, what, block: target, options, text }, ctx) => {
      const doc = store.find(id);
      const blocks = findTab(doc, tab).blocks;
      const at =
        (target ? locate(doc, target) : null) ?? locate(doc, blocks[blocks.length - 1]?.id ?? "");
      const host = at?.tab.blocks[at.index];
      if (!at || !host) throw new Error("No block to put it in.");
      const e = edit(ctx.caller);
      const space = host.text && !host.text.endsWith(" ") ? " " : "";
      if (what === "date") {
        change(doc.id, (d) =>
          patchBlock(d, host.id, { text: `${host.text}${space}{{date:${today()}}}` }, e),
        );
        return { block: host.id };
      }
      if (what === "choice") {
        let list = options;
        if (!list?.length && ctx.caller.kind === "user") {
          const typed = await quickInput.prompt({
            prompt: "Options, separated by commas",
            value: "To do, In progress, Done",
          });
          if (typed === undefined) return { block: null };
          list = typed
            .split(",")
            .map((o) => o.trim())
            .filter(Boolean);
        }
        const choices = list?.length ? list : ["To do", "In progress", "Done"];
        change(doc.id, (d) =>
          patchBlock(
            d,
            host.id,
            { text: `${host.text}${space}{{choice:${choices.join("|")}=${choices[0] ?? ""}}}` },
            e,
          ),
        );
        return { block: host.id };
      }
      const number = nextFootnote(doc);
      const note = block("footnote", text ?? "", { note: number });
      change(doc.id, (d) =>
        insertBlocks(
          patchBlock(d, host.id, { text: `${host.text}[^${number}]` }, e),
          at.tab.id,
          undefined,
          [note],
          e,
        ),
      );
      focusLater(doc.id, note.id, "end");
      return { block: note.id, note: number };
    },
  });

  register({
    id: "docs.patch",
    title: "Change a block",
    description:
      "Changes one block of a doc: its text (inline Markdown), its kind, a heading's level, a list item's depth, a checklist item's tick or whether a toggle is open.",
    input: s.object({
      ...docInput,
      block: s.string(),
      text: s.string().optional(),
      kind: s.enum(BLOCK_KINDS).optional(),
      level: s.integer({ min: 1, max: 3 }).optional(),
      indent: s.integer({ min: 0, max: 4 }).optional(),
      checked: s.boolean().optional(),
      open: s.boolean().optional(),
      body: s.string().optional(),
      suggest: s.boolean().optional(),
    }),
    effects: ["write"],
    agent: "discoverable",
    run: ({ doc: id, tab: _tab, block: target, suggest, ...patch }, ctx) => {
      const clean = Object.fromEntries(
        Object.entries(patch).filter(([, v]) => v !== undefined),
      ) as Partial<Block>;
      if (clean.kind === "heading" && clean.level === undefined) clean.level = 2;
      if (clean.kind === "toggle" && clean.open === undefined) clean.open = true;
      change(id, (d) => patchBlock(d, target, clean, edit(ctx.caller, suggest)));
      return { block: target };
    },
  });

  register({
    id: "docs.remove",
    title: "Remove a block",
    description: "Removes one block from a doc (with `suggest`, as a suggestion to remove it).",
    input: s.object({ ...docInput, block: s.string(), suggest: s.boolean().optional() }),
    effects: ["write"],
    agent: "discoverable",
    run: ({ doc: id, block: target, suggest }, ctx) => {
      const before = store.find(id);
      const at = locate(before, target);
      const neighbor = at
        ? (at.tab.blocks[at.index - 1] ?? at.tab.blocks[at.index + 1])
        : undefined;
      change(id, (d) => removeBlock(d, target, edit(ctx.caller, suggest)));
      if (neighbor && ctx.caller.kind === "user") focusLater(before.id, neighbor.id, "end");
      return { removed: true };
    },
  });

  register({
    id: "docs.join",
    title: "Join a block with the one before",
    description:
      "Backspace at a line's start: its text joins the text block before it; after a block with no text, the empty line goes instead.",
    input: s.object({ ...docInput, block: s.string(), suggest: s.boolean().optional() }),
    effects: ["write"],
    agent: "hidden",
    run: ({ doc: id, block: target, suggest }, ctx) => {
      const doc = store.find(id);
      const at = locate(doc, target);
      const self = at?.tab.blocks[at.index];
      const before = at?.tab.blocks[at.index - 1];
      if (!at || !self || !before) return { joined: false };
      const e = edit(ctx.caller, suggest);
      const textual = !["divider", "toc", "table", "image", "video", "code", "pending"].includes(
        before.kind,
      );
      if (!textual) {
        // Next to a table or a picture: an empty line goes, a line with text stays.
        if (self.text) return { joined: false };
        change(doc.id, (d) => removeBlock(d, self.id, e));
        focusLater(doc.id, before.id, "end");
        return { joined: true };
      }
      change(doc.id, (d) =>
        removeBlock(patchBlock(d, before.id, { text: before.text + self.text }, e), self.id, e),
      );
      focusLater(doc.id, before.id, "end");
      return { joined: true };
    },
  });

  register({
    id: "docs.table",
    title: "Change a table",
    description: "Adds or removes a table's last row or column in a doc, or deletes the table.",
    input: s.object({
      ...docInput,
      block: s.string(),
      change: s.enum(["addRow", "addColumn", "removeRow", "removeColumn", "delete"]),
    }),
    effects: ["write"],
    agent: "discoverable",
    run: ({ doc: id, block: target, change: what }, ctx) => {
      const e = edit(ctx.caller);
      change(id, (d) => {
        const at = locate(d, target);
        const table = at?.tab.blocks[at.index];
        if (table?.kind !== "table") throw new Error("That block is not a table.");
        if (what === "delete") return removeBlock(d, target, e);
        const rows = (table.rows ?? []).map((r) => [...r]);
        const width = rows[0]?.length ?? 0;
        if (what === "addRow") rows.push(Array<string>(Math.max(1, width)).fill(""));
        else if (what === "addColumn") for (const r of rows) r.push("");
        else if (what === "removeRow" && rows.length > 1) rows.pop();
        else if (what === "removeColumn" && width > 1) for (const r of rows) r.pop();
        return patchBlock(d, target, { rows }, { ...e, suggest: false });
      });
      return { block: target };
    },
  });

  register({
    id: "docs.comment",
    title: "Comment on a doc",
    description:
      "Adds a comment on a block of a doc, or with `parent` a reply in that comment's thread. Answer a comment addressed to you with a reply in its thread, and make the edit it asks for with docs.write. Without `text` the person is asked for it.",
    input: s.object({
      ...docInput,
      block: s.string().optional(),
      parent: s.string().describe("The comment to reply to").optional(),
      text: s.string().optional(),
    }),
    effects: ["write"],
    agent: "discoverable",
    run: async ({ doc: id, tab, block: target, parent, text }, ctx) => {
      let words = text?.trim();
      if (!words && ctx.caller.kind === "user")
        words = (
          await quickInput.prompt({
            prompt: parent ? "Reply" : "Comment",
            placeholder: "What should change, or a question",
          })
        )?.trim();
      if (!words) return { commented: false };
      const by = nameOf(ctx.caller);
      if (parent) {
        change(id, (d) => replyToComment(d, parent, words ?? "", by, Date.now()));
        return { commented: true, comment: parent };
      }
      const doc = store.find(id);
      const on = target ?? findTab(doc, tab).blocks[0]?.id;
      if (!on) throw new Error("No block to comment on.");
      let made = "";
      change(doc.id, (d) => {
        const result = addComment(d, on, words ?? "", by, Date.now());
        made = result.id;
        return result.doc;
      });
      return { commented: true, comment: made };
    },
  });

  register({
    id: "docs.resolveComment",
    title: "Resolve a comment",
    description:
      "Marks a comment thread of a doc as resolved (or with `resolved: false` opens it again).",
    input: s.object({ ...docInput, comment: s.string(), resolved: s.boolean().optional() }),
    effects: ["write"],
    agent: "discoverable",
    run: ({ doc: id, comment, resolved }) => {
      change(id, (d) => resolveComment(d, comment, resolved !== false, Date.now()));
      return { comment, resolved: resolved !== false };
    },
  });

  register({
    id: "docs.removeComment",
    title: "Delete a comment",
    description: "Deletes a comment thread from a doc.",
    input: s.object({ ...docInput, comment: s.string() }),
    effects: ["write"],
    agent: "hidden",
    run: ({ doc: id, comment }) => {
      change(id, (d) => removeComment(d, comment, Date.now()));
      return { removed: true };
    },
  });

  register({
    id: "docs.settleSuggestions",
    title: "Accept or reject suggestions",
    description:
      "Accepts (or with `accept: false` rejects) the suggestion on one block of a doc, or every waiting suggestion when no block is named.",
    input: s.object({ ...docInput, accept: s.boolean(), block: s.string().optional() }),
    effects: ["write"],
    agent: "discoverable",
    run: ({ doc: id, accept, block: target }) => {
      const doc = change(id, (d) => settleSuggestions(d, accept, target, Date.now()));
      return { waiting: suggestionCount(doc) };
    },
  });

  register({
    id: "docs.setFont",
    title: "Set a doc's font",
    description: "A doc's font: serif or sans.",
    input: s.object({ ...docInput, font: s.enum(DOC_FONTS) }),
    effects: ["write"],
    agent: "hidden",
    run: ({ doc: id, font }) => {
      change(id, (d) => ({ ...d, font }));
      return { font };
    },
  });

  register({
    id: "docs.setMargin",
    title: "Show or hide comments beside a doc",
    description: "Whether a doc's comments are drawn beside its text.",
    input: s.object({ ...docInput, on: s.boolean() }),
    effects: ["write"],
    agent: "hidden",
    run: ({ doc: id, on }) => {
      change(id, (d) => ({ ...d, margin: on }));
      return { margin: on };
    },
  });

  register({
    id: "docs.addTab",
    title: "Add a tab to a doc",
    description: "Adds a tab (a page of its own) to a doc.",
    input: s.object({ ...docInput, title: s.string().optional() }),
    effects: ["write"],
    agent: "discoverable",
    run: ({ doc: id, title }) => {
      let made = "";
      const doc = change(id, (d) => {
        const result = addTab(d, title ?? "", Date.now());
        made = result.id;
        return result.doc;
      });
      for (const view of views) if (view.docId === doc.id) view.showTab(made);
      return { tab: made };
    },
  });

  register({
    id: "docs.renameTab",
    title: "Rename a doc's tab",
    description: "Renames a tab of a doc (the person is asked for the name when none is given).",
    input: s.object({ ...docInput, title: s.string().optional() }),
    effects: ["write"],
    agent: "discoverable",
    run: async ({ doc: id, tab, title }) => {
      const doc = store.find(id);
      const target = findTab(doc, tab);
      const name = title ?? (await quickInput.prompt({ prompt: "Tab name", value: target.title }));
      if (!name?.trim()) return { renamed: false };
      change(doc.id, (d) => renameTab(d, target.id, name, Date.now()));
      return { renamed: true };
    },
  });

  register({
    id: "docs.removeTab",
    title: "Delete a doc's tab",
    description:
      "Deletes a tab of a doc with what it holds. The last tab stays. Asks first when run by the person.",
    input: s.object(docInput),
    effects: ["destructive"],
    agent: "discoverable",
    run: async ({ doc: id, tab }, ctx) => {
      const doc = store.find(id);
      const target = findTab(doc, tab);
      if (
        ctx.caller.kind === "user" &&
        !(await confirmAction(
          "Delete this tab?",
          `"${target.title}" and what it holds are deleted. This can't be undone.`,
          "Delete tab",
          true,
        ))
      )
        return { removed: false };
      change(doc.id, (d) => removeTab(d, target.id, Date.now()));
      return { removed: true };
    },
  });

  register({
    id: "docs.copy",
    title: "Copy a doc",
    description: "Copies a doc's text to the clipboard, as Markdown or as plain text.",
    input: s.object({ ...docInput, format: s.enum(["markdown", "text"]).optional() }),
    effects: [],
    agent: "hidden",
    run: async ({ doc: id, format }) => {
      const doc = store.find(id);
      const text =
        format === "text"
          ? [doc.title, ...doc.tabs.flatMap((t) => t.blocks.map(plainText).filter(Boolean))].join(
              "\n\n",
            )
          : docMarkdown(doc, { accepted: true });
      await clipboardIpc.writeText(text);
      services.notifications.show("info", "Copied.");
      return { characters: text.length };
    },
  });

  register({
    id: "docs.export",
    title: "Export a doc…",
    description:
      "Saves a doc as a file in the workspace: Markdown, or a web page (HTML) that opens anywhere. Suggestions not yet accepted are left out. `path` is relative to the workspace; the person is asked when none is given.",
    input: s.object({
      ...docInput,
      format: s.enum(["markdown", "html"]).optional(),
      path: s.string().optional(),
    }),
    effects: ["write"],
    agent: "discoverable",
    run: async ({ doc: id, format, path }, ctx) => {
      const doc = store.find(id);
      const html = format === "html";
      const slug =
        doc.title
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-|-$/g, "") || "doc";
      let target = path;
      if (!target && ctx.caller.kind === "user")
        target = await quickInput.prompt({
          prompt: "Save as (in the workspace)",
          value: `${slug}.${html ? "html" : "md"}`,
        });
      if (!target?.trim()) return { exported: false };
      if (!workspace.root.peek()) throw new Error("Open a folder to export into.");
      const full = workspace.resolve(target.trim());
      const text = html ? docHtml(doc) : docMarkdown(doc, { accepted: true });
      await fsIpc.write(full, new TextEncoder().encode(text));
      return { exported: true, path: workspace.relative(full) };
    },
  });

  register({
    id: "docs.askAgent",
    title: "Ask the agent about a doc",
    description:
      "Sends a request about a doc to the agent's chat: the person's words with the doc's id, and the block or comment it is about.",
    input: s.object({
      ...docInput,
      text: s.string().optional(),
      block: s.string().optional(),
      comment: s.string().optional(),
    }),
    effects: [],
    agent: "hidden",
    run: async ({ doc: id, text, block: target, comment }) => {
      const doc = store.find(id);
      const thread = comment ? doc.comments.find((c) => c.id === comment) : undefined;
      const words =
        text ??
        (thread
          ? thread.text
          : await quickInput.prompt({
              prompt: "Ask the agent about this doc",
              placeholder: "e.g. Fill in the summary",
            }));
      if (!words?.trim()) return { sent: false };
      const about = thread
        ? ` It is comment ${thread.id} on block ${thread.block}: reply in its thread (docs.comment with parent) and make the change with docs.write.`
        : target
          ? ` The caret is in block ${target}.`
          : "";
      const message = `About the doc "${doc.title}" (id ${doc.id}; docs.read shows it): ${words.trim()}${about}`;
      void dispatcher.execute("agent.send", { message, wait: false }).catch((err: unknown) => {
        services.notifications.show("error", err instanceof Error ? err.message : String(err));
      });
      return { sent: true };
    },
  });
}

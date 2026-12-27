// Docs: a document people and agents write together. A doc has a title, tabs of blocks,
// comments on blocks and suggestions (a block's change waiting to be accepted). Everything here
// is plain data and pure functions, so the view, the commands and the tests share one model.
// A block's `text` is inline Markdown (bold, italic, code, links) plus two inline marks of our
// own: `{{date:2026-12-27}}` and `{{choice:Draft|Review|Done=Draft}}`; `[^n]` is a footnote mark.

export const BLOCK_KINDS = [
  "paragraph",
  "heading",
  "bullet",
  "numbered",
  "check",
  "toggle",
  "quote",
  "code",
  "divider",
  "toc",
  "table",
  "image",
  "video",
  "footnote",
  "pending",
] as const;
export type BlockKind = (typeof BLOCK_KINDS)[number];

export const DOC_MODES = ["editing", "suggesting", "viewing"] as const;
export type DocMode = (typeof DOC_MODES)[number];

export const DOC_FONTS = ["serif", "sans"] as const;
export type DocFont = (typeof DOC_FONTS)[number];

/** A change to a block that waits for Accept or Reject. */
export interface Suggestion {
  /** "insert": the block is new; "delete": it would go; "replace": its text changed. */
  kind: "insert" | "delete" | "replace";
  by: string;
  at: number;
  /** For "replace": the block as it was. */
  before?: { kind: BlockKind; text: string; level?: number };
}

export interface Block {
  id: string;
  kind: BlockKind;
  /** Inline Markdown. A code block: its code. An image or video: its caption. Pending: what will be written there. */
  text: string;
  /** Heading: 1 to 3. */
  level?: number;
  /** List items: how deep (0 to 4). */
  indent?: number;
  /** Checklist item. */
  checked?: boolean;
  /** Toggle item: open or closed, and the text inside it. */
  open?: boolean;
  body?: string;
  /** Code block's language. */
  lang?: string;
  /** Table cells, rows of equal length; the first row is the header. */
  rows?: string[][];
  /** Image or video: a path or URL. */
  src?: string;
  /** Footnote: its number. */
  note?: number;
  suggestion?: Suggestion;
}

export interface DocReply {
  by: string;
  text: string;
  at: number;
}

export interface DocComment {
  id: string;
  /** The block it is on. */
  block: string;
  by: string;
  text: string;
  at: number;
  resolved?: boolean;
  replies: DocReply[];
}

export interface DocTab {
  id: string;
  title: string;
  blocks: Block[];
}

export interface Doc {
  id: string;
  title: string;
  author: string;
  created: number;
  updated: number;
  tabs: DocTab[];
  comments: DocComment[];
  font: DocFont;
  /** Comments drawn beside the text (false: only in the list). */
  margin: boolean;
  /** Who is writing where right now (an agent filling a section): shown as a tag on the block. */
  writing?: { block: string; by: string };
}

let counter = 0;
/** A short id, unique within this run and unlikely to repeat across runs. */
export function newId(prefix: string): string {
  counter += 1;
  return `${prefix}${Date.now().toString(36)}${counter.toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
}

export function block(kind: BlockKind, text = "", extra: Partial<Block> = {}): Block {
  return { id: newId("b"), kind, text, ...extra };
}

/** A new doc: its title and, for each section named, a pending block that says what goes there. */
export function createDoc(
  title: string,
  author: string,
  now: number,
  sections: readonly string[] = [],
): Doc {
  const blocks = sections.length ? sections.map((s) => block("pending", s)) : [block("paragraph")];
  return {
    id: newId("d"),
    title: title.trim() || "Untitled",
    author,
    created: now,
    updated: now,
    tabs: [{ id: newId("t"), title: "Tab 1", blocks }],
    comments: [],
    font: "serif",
    margin: true,
  };
}

export function findTab(doc: Doc, tab?: string): DocTab {
  const found = tab ? doc.tabs.find((t) => t.id === tab || t.title === tab) : doc.tabs[0];
  if (!found) throw new Error(tab ? `No tab "${tab}" in this doc.` : "This doc has no tab.");
  return found;
}

/** The tab that holds `blockId`, and where. */
export function locate(doc: Doc, blockId: string): { tab: DocTab; index: number } | null {
  for (const tab of doc.tabs) {
    const index = tab.blocks.findIndex((b) => b.id === blockId);
    if (index >= 0) return { tab, index };
  }
  return null;
}

const withTab = (doc: Doc, tabId: string, blocks: Block[], now: number): Doc => ({
  ...doc,
  updated: now,
  tabs: doc.tabs.map((t) => (t.id === tabId ? { ...t, blocks } : t)),
});

/** A tab never ends up empty: there is always a line to type in. */
const neverEmpty = (blocks: Block[]): Block[] => (blocks.length ? blocks : [block("paragraph")]);

export interface Edit {
  /** Who makes the change. */
  by: string;
  now: number;
  /** True: the change becomes a suggestion instead of happening. */
  suggest?: boolean;
}

/** Changes a block's fields. Suggesting: the block keeps what it was until accepted. */
export function patchBlock(doc: Doc, blockId: string, patch: Partial<Block>, edit: Edit): Doc {
  const at = locate(doc, blockId);
  if (!at) throw new Error(`No block ${blockId} in this doc.`);
  const blocks = at.tab.blocks.map((b): Block => {
    if (b.id !== blockId) return b;
    const next: Block = { ...b, ...patch, id: b.id };
    const textual = patch.text !== undefined || patch.kind !== undefined;
    if (!edit.suggest || !textual || b.suggestion) return next;
    return {
      ...next,
      suggestion: {
        kind: "replace",
        by: edit.by,
        at: edit.now,
        before: { kind: b.kind, text: b.text, ...(b.level ? { level: b.level } : {}) },
      },
    };
  });
  return withTab(doc, at.tab.id, blocks, edit.now);
}

/** Puts `added` after block `after` (null: at the tab's start; undefined: at its end). */
export function insertBlocks(
  doc: Doc,
  tabId: string,
  after: string | null | undefined,
  added: readonly Block[],
  edit: Edit,
): Doc {
  const tab = findTab(doc, tabId);
  const marked: Block[] = edit.suggest
    ? added.map((b) => ({
        ...b,
        suggestion: { kind: "insert" as const, by: edit.by, at: edit.now },
      }))
    : [...added];
  const index =
    after === null
      ? 0
      : after === undefined
        ? tab.blocks.length
        : tab.blocks.findIndex((b) => b.id === after) + 1;
  const at = index <= 0 && after ? tab.blocks.length : index;
  const blocks = [...tab.blocks.slice(0, at), ...marked, ...tab.blocks.slice(at)];
  return withTab(doc, tab.id, blocks, edit.now);
}

/** Removes a block. Suggesting: it stays, marked as going. Comments on a removed block go too. */
export function removeBlock(doc: Doc, blockId: string, edit: Edit): Doc {
  const at = locate(doc, blockId);
  if (!at) return doc;
  const target = at.tab.blocks[at.index];
  if (edit.suggest && target && target.suggestion?.kind !== "insert") {
    const blocks = at.tab.blocks.map((b) =>
      b.id === blockId
        ? { ...b, suggestion: { kind: "delete" as const, by: edit.by, at: edit.now } }
        : b,
    );
    return withTab(doc, at.tab.id, blocks, edit.now);
  }
  const blocks = neverEmpty(at.tab.blocks.filter((b) => b.id !== blockId));
  const next = withTab(doc, at.tab.id, blocks, edit.now);
  return { ...next, comments: next.comments.filter((c) => c.block !== blockId) };
}

/** Replaces one block by several (an agent filling a pending section). */
export function replaceBlock(doc: Doc, blockId: string, added: readonly Block[], edit: Edit): Doc {
  const at = locate(doc, blockId);
  if (!at) throw new Error(`No block ${blockId} in this doc.`);
  const before = at.tab.blocks[at.index - 1]?.id ?? null;
  if (edit.suggest) {
    return removeBlock(insertBlocks(doc, at.tab.id, blockId, added, edit), blockId, edit);
  }
  const without = withTab(
    doc,
    at.tab.id,
    at.tab.blocks.filter((b) => b.id !== blockId),
    edit.now,
  );
  const next = insertBlocks(without, at.tab.id, before, added, edit);
  // Comments on the replaced block move to the first block that took its place.
  const first = added[0]?.id;
  return {
    ...next,
    comments: first
      ? next.comments.map((c) => (c.block === blockId ? { ...c, block: first } : c))
      : next.comments.filter((c) => c.block !== blockId),
    writing: next.writing?.block === blockId ? undefined : next.writing,
  };
}

/** Moves a block up or down by one within its tab. */
export function moveBlock(doc: Doc, blockId: string, by: -1 | 1, now: number): Doc {
  const at = locate(doc, blockId);
  if (!at) return doc;
  const to = at.index + by;
  if (to < 0 || to >= at.tab.blocks.length) return doc;
  const blocks = [...at.tab.blocks];
  const [moved] = blocks.splice(at.index, 1);
  if (moved) blocks.splice(to, 0, moved);
  return withTab(doc, at.tab.id, blocks, now);
}

/** Accepts (true) or rejects one block's suggestion, or every suggestion when no block is named. */
export function settleSuggestions(
  doc: Doc,
  accept: boolean,
  blockId: string | undefined,
  now: number,
): Doc {
  let comments = doc.comments;
  const tabs = doc.tabs.map((tab) => {
    const blocks: Block[] = [];
    for (const b of tab.blocks) {
      const sug = b.suggestion;
      if (!sug || (blockId && b.id !== blockId)) {
        blocks.push(b);
        continue;
      }
      const { suggestion: _dropped, ...plain } = b;
      const gone = accept ? sug.kind === "delete" : sug.kind === "insert";
      if (gone) {
        comments = comments.filter((c) => c.block !== b.id);
        continue;
      }
      if (!accept && sug.kind === "replace" && sug.before) {
        blocks.push({ ...plain, ...sug.before, level: sug.before.level });
        continue;
      }
      blocks.push(plain);
    }
    return { ...tab, blocks: neverEmpty(blocks) };
  });
  return { ...doc, tabs, comments, updated: now };
}

export function suggestionCount(doc: Doc): number {
  return doc.tabs.reduce((n, t) => n + t.blocks.filter((b) => b.suggestion).length, 0);
}

export function addComment(
  doc: Doc,
  blockId: string,
  text: string,
  by: string,
  now: number,
): { doc: Doc; id: string } {
  if (!locate(doc, blockId)) throw new Error(`No block ${blockId} in this doc.`);
  const id = newId("c");
  const comment: DocComment = { id, block: blockId, by, text, at: now, replies: [] };
  return { doc: { ...doc, updated: now, comments: [...doc.comments, comment] }, id };
}

export function replyToComment(doc: Doc, id: string, text: string, by: string, now: number): Doc {
  if (!doc.comments.some((c) => c.id === id)) throw new Error(`No comment ${id} in this doc.`);
  return {
    ...doc,
    updated: now,
    comments: doc.comments.map((c) =>
      c.id === id ? { ...c, replies: [...c.replies, { by, text, at: now }] } : c,
    ),
  };
}

export function resolveComment(doc: Doc, id: string, resolved: boolean, now: number): Doc {
  return {
    ...doc,
    updated: now,
    comments: doc.comments.map((c) => (c.id === id ? { ...c, resolved } : c)),
  };
}

export function removeComment(doc: Doc, id: string, now: number): Doc {
  return { ...doc, updated: now, comments: doc.comments.filter((c) => c.id !== id) };
}

export function addTab(doc: Doc, title: string, now: number): { doc: Doc; id: string } {
  const id = newId("t");
  const tab: DocTab = {
    id,
    title: title.trim() || `Tab ${doc.tabs.length + 1}`,
    blocks: [block("paragraph")],
  };
  return { doc: { ...doc, updated: now, tabs: [...doc.tabs, tab] }, id };
}

export function renameTab(doc: Doc, tabId: string, title: string, now: number): Doc {
  return {
    ...doc,
    updated: now,
    tabs: doc.tabs.map((t) => (t.id === tabId ? { ...t, title: title.trim() || t.title } : t)),
  };
}

/** Removes a tab with its comments; the last tab stays. */
export function removeTab(doc: Doc, tabId: string, now: number): Doc {
  if (doc.tabs.length <= 1) throw new Error("A doc keeps at least one tab.");
  const gone = doc.tabs.find((t) => t.id === tabId);
  if (!gone) return doc;
  const ids = new Set(gone.blocks.map((b) => b.id));
  return {
    ...doc,
    updated: now,
    tabs: doc.tabs.filter((t) => t.id !== tabId),
    comments: doc.comments.filter((c) => !ids.has(c.block)),
  };
}

/** The text a reader sees in a block, without Markdown marks (for counts and outlines). */
export function plainText(b: Block): string {
  const cells = b.rows ? b.rows.flat().join(" ") : "";
  const raw = `${b.text} ${b.body ?? ""} ${cells}`;
  return raw
    .replace(/\{\{date:([^}]*)\}\}/g, "$1")
    .replace(/\{\{choice:[^=}]*=([^}]*)\}\}/g, "$1")
    .replace(/\[\^(\d+)\]/g, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Words and characters in a tab, as the "more" menu shows them. Pending blocks don't count. */
export function counts(tab: DocTab): { words: number; characters: number } {
  let words = 0;
  let characters = 0;
  for (const b of tab.blocks) {
    if (b.kind === "pending" || b.suggestion?.kind === "delete") continue;
    const text = plainText(b);
    if (!text) continue;
    words += text.split(" ").length;
    characters += text.length;
  }
  return { words, characters };
}

export interface OutlineEntry {
  block: string;
  level: number;
  text: string;
}

/** The tab's headings, for a table of contents. */
export function outline(tab: DocTab): OutlineEntry[] {
  return tab.blocks
    .filter((b) => b.kind === "heading" && plainText(b))
    .map((b) => ({ block: b.id, level: b.level ?? 1, text: plainText(b) }));
}

/** The next free footnote number in a doc. */
export function nextFootnote(doc: Doc): number {
  let max = 0;
  for (const t of doc.tabs) for (const b of t.blocks) if (b.note && b.note > max) max = b.note;
  return max + 1;
}

/** The number a numbered item shows: its place in the run of numbered items at its depth. */
export function itemNumber(blocks: readonly Block[], index: number): number {
  const self = blocks[index];
  const depth = self?.indent ?? 0;
  let n = 1;
  for (let i = index - 1; i >= 0; i--) {
    const b = blocks[i];
    if (b?.kind !== "numbered") break;
    const d = b.indent ?? 0;
    if (d < depth) break;
    if (d === depth) n += 1;
  }
  return n;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Reads saved docs back, dropping anything that isn't one (an older or damaged save). */
export function restoreDocs(data: unknown): Doc[] {
  if (!Array.isArray(data)) return [];
  const docs: Doc[] = [];
  for (const raw of data) {
    if (!isRecord(raw) || typeof raw.id !== "string" || !Array.isArray(raw.tabs)) continue;
    const tabs: DocTab[] = [];
    for (const t of raw.tabs) {
      if (!isRecord(t) || typeof t.id !== "string" || !Array.isArray(t.blocks)) continue;
      const blocks = t.blocks.filter(
        (b): b is Block =>
          isRecord(b) &&
          typeof b.id === "string" &&
          typeof b.text === "string" &&
          (BLOCK_KINDS as readonly string[]).includes(String(b.kind)),
      );
      tabs.push({
        id: t.id,
        title: typeof t.title === "string" ? t.title : "Tab",
        blocks: neverEmpty(blocks),
      });
    }
    if (!tabs.length) continue;
    const created = typeof raw.created === "number" ? raw.created : 0;
    docs.push({
      id: raw.id,
      title: typeof raw.title === "string" ? raw.title : "Untitled",
      author: typeof raw.author === "string" ? raw.author : "",
      created,
      updated: typeof raw.updated === "number" ? raw.updated : created,
      tabs,
      comments: Array.isArray(raw.comments)
        ? raw.comments.filter(
            (c): c is DocComment =>
              isRecord(c) &&
              typeof c.id === "string" &&
              typeof c.block === "string" &&
              typeof c.text === "string" &&
              Array.isArray(c.replies),
          )
        : [],
      font: raw.font === "sans" ? "sans" : "serif",
      margin: raw.margin !== false,
    });
  }
  return docs;
}

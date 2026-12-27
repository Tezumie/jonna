// Docs as Markdown: what an agent reads and writes, and what Export saves. Reading turns
// Markdown into blocks; writing turns blocks back. With `ids`, each block is preceded by a
// comment naming it, so an agent can say which block to replace or comment on.
import { type Block, type BlockKind, block, type Doc, type DocTab, itemNumber } from "./model";

const HEADING = /^(#{1,6})\s+(.*)$/;
const BULLET = /^(\s*)[-*+]\s+(.*)$/;
const NUMBERED = /^(\s*)\d+[.)]\s+(.*)$/;
const CHECK = /^\[( |x|X)\]\s+(.*)$/;
const FENCE = /^(```+|~~~+)\s*([\w+#.-]*)\s*$/;
const DIVIDER = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
const TABLE_ROW = /^\s*\|(.+)\|\s*$/;
const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const MEDIA = /^!\[([^\]]*)\]\(([^)\s]+)\)\s*$/;
const FOOTNOTE = /^\[\^(\d+)\]:\s*(.*)$/;
const PENDING = /^\[\[pending:\s*(.*)\]\]$/;
const TOGGLE_OPEN = /^<details(\s+open)?>\s*<summary>(.*)<\/summary>\s*$/;
const VIDEO_FILE = /\.(mp4|webm|mov|m4v|ogv)(\?.*)?$/i;

const cells = (line: string): string[] =>
  (TABLE_ROW.exec(line)?.[1] ?? "").split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));

const depth = (spaces: string): number =>
  Math.min(4, Math.floor(spaces.replace(/\t/g, "  ").length / 2));

/** Markdown to blocks. Unknown syntax stays as paragraph text, so nothing is lost. */
export function parseMarkdown(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const out: Block[] = [];
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) out.push(block("paragraph", paragraph.join(" ")));
    paragraph = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();
    if (!trimmed) {
      flush();
      continue;
    }
    // A comment naming a block (what `toMarkdown` writes with `ids`): not content.
    if (/^<!--\s*block\s+\S+\s*-->$/.test(trimmed)) continue;
    const fence = FENCE.exec(trimmed);
    if (fence) {
      flush();
      const code: string[] = [];
      const mark = fence[1] ?? "```";
      i += 1;
      while (i < lines.length && !(lines[i] ?? "").trim().startsWith(mark)) {
        code.push(lines[i] ?? "");
        i += 1;
      }
      out.push(block("code", code.join("\n"), fence[2] ? { lang: fence[2] } : {}));
      continue;
    }
    const heading = HEADING.exec(trimmed);
    if (heading) {
      flush();
      out.push(
        block("heading", heading[2] ?? "", { level: Math.min(3, (heading[1] ?? "#").length) }),
      );
      continue;
    }
    if (DIVIDER.test(trimmed)) {
      flush();
      out.push(block("divider"));
      continue;
    }
    if (trimmed === "[[toc]]") {
      flush();
      out.push(block("toc"));
      continue;
    }
    const pending = PENDING.exec(trimmed);
    if (pending) {
      flush();
      out.push(block("pending", pending[1] ?? ""));
      continue;
    }
    const toggle = TOGGLE_OPEN.exec(trimmed);
    if (toggle) {
      flush();
      const body: string[] = [];
      i += 1;
      while (i < lines.length && (lines[i] ?? "").trim() !== "</details>") {
        if ((lines[i] ?? "").trim()) body.push((lines[i] ?? "").trim());
        i += 1;
      }
      out.push(
        block("toggle", toggle[2] ?? "", { open: Boolean(toggle[1]), body: body.join("\n") }),
      );
      continue;
    }
    const media = MEDIA.exec(trimmed);
    if (media) {
      flush();
      const src = media[2] ?? "";
      out.push(block(VIDEO_FILE.test(src) ? "video" : "image", media[1] ?? "", { src }));
      continue;
    }
    const footnote = FOOTNOTE.exec(trimmed);
    if (footnote) {
      flush();
      out.push(block("footnote", footnote[2] ?? "", { note: Number(footnote[1]) }));
      continue;
    }
    if (TABLE_ROW.test(line) && TABLE_RULE.test(lines[i + 1] ?? "")) {
      flush();
      const rows = [cells(line)];
      i += 2;
      while (i < lines.length && TABLE_ROW.test(lines[i] ?? "")) {
        rows.push(cells(lines[i] ?? ""));
        i += 1;
      }
      i -= 1;
      const width = Math.max(...rows.map((r) => r.length));
      out.push(
        block("table", "", { rows: rows.map((r) => [...r, ...Array(width - r.length).fill("")]) }),
      );
      continue;
    }
    if (trimmed.startsWith(">")) {
      flush();
      const quote: string[] = [];
      while (i < lines.length && (lines[i] ?? "").trim().startsWith(">")) {
        quote.push((lines[i] ?? "").trim().replace(/^>\s?/, ""));
        i += 1;
      }
      i -= 1;
      out.push(block("quote", quote.join(" ")));
      continue;
    }
    const bullet = BULLET.exec(line);
    if (bullet) {
      flush();
      const indent = depth(bullet[1] ?? "");
      const check = CHECK.exec(bullet[2] ?? "");
      if (check) out.push(block("check", check[2] ?? "", { indent, checked: check[1] !== " " }));
      else out.push(block("bullet", bullet[2] ?? "", { indent }));
      continue;
    }
    const numbered = NUMBERED.exec(line);
    if (numbered) {
      flush();
      out.push(block("numbered", numbered[2] ?? "", { indent: depth(numbered[1] ?? "") }));
      continue;
    }
    paragraph.push(trimmed);
  }
  flush();
  return out;
}

const escapeCell = (c: string): string => c.replace(/\|/g, "\\|").replace(/\n/g, " ");

function blockMarkdown(b: Block, blocks: readonly Block[], index: number): string {
  const pad = "  ".repeat(b.indent ?? 0);
  switch (b.kind) {
    case "heading":
      return `${"#".repeat(Math.min(3, Math.max(1, b.level ?? 1)))} ${b.text}`;
    case "bullet":
      return `${pad}- ${b.text}`;
    case "numbered":
      return `${pad}${itemNumber(blocks, index)}. ${b.text}`;
    case "check":
      return `${pad}- [${b.checked ? "x" : " "}] ${b.text}`;
    case "toggle":
      return `<details${b.open ? " open" : ""}><summary>${b.text}</summary>\n\n${b.body ?? ""}\n\n</details>`;
    case "quote":
      return `> ${b.text}`;
    case "code":
      return `\`\`\`${b.lang ?? ""}\n${b.text}\n\`\`\``;
    case "divider":
      return "---";
    case "toc":
      return "[[toc]]";
    case "image":
    case "video":
      return `![${b.text}](${b.src ?? ""})`;
    case "footnote":
      return `[^${b.note ?? 1}]: ${b.text}`;
    case "pending":
      return `[[pending: ${b.text}]]`;
    case "table": {
      const rows = b.rows ?? [];
      const head = rows[0] ?? [];
      const line = (r: readonly string[]) => `| ${r.map(escapeCell).join(" | ")} |`;
      return [
        line(head),
        `| ${head.map(() => "---").join(" | ")} |`,
        ...rows.slice(1).map(line),
      ].join("\n");
    }
    default:
      return b.text;
  }
}

const LIST: readonly BlockKind[] = ["bullet", "numbered", "check"];

export interface MarkdownOptions {
  /** Name each block in a comment before it (for agents). */
  ids?: boolean;
  /** Leave out what is only suggested to be added, and keep what is suggested to go: the doc as accepted so far. */
  accepted?: boolean;
}

/** A tab as Markdown. List items stay together; other blocks are a blank line apart. */
export function tabMarkdown(tab: DocTab, options: MarkdownOptions = {}): string {
  const parts: string[] = [];
  let previous: Block | undefined;
  tab.blocks.forEach((b, index) => {
    if (options.accepted && b.suggestion?.kind === "insert") return;
    const shown =
      options.accepted && b.suggestion?.kind === "replace" && b.suggestion.before
        ? { ...b, ...b.suggestion.before }
        : b;
    const tight = !options.ids && previous && LIST.includes(previous.kind) && LIST.includes(b.kind);
    if (parts.length) parts.push(tight ? "\n" : "\n\n");
    if (options.ids) {
      const note = b.suggestion ? ` suggested-${b.suggestion.kind} by ${b.suggestion.by}` : "";
      parts.push(`<!-- block ${b.id}${note} -->\n`);
    }
    parts.push(blockMarkdown(shown, tab.blocks, index));
    previous = b;
  });
  return parts.join("");
}

/** A whole doc as Markdown: its title, then each tab (named when there are several). */
export function docMarkdown(doc: Doc, options: MarkdownOptions = {}): string {
  const many = doc.tabs.length > 1;
  const tabs = doc.tabs.map((t) => (many ? `## ${t.title}\n\n` : "") + tabMarkdown(t, options));
  return `# ${doc.title}\n\n${tabs.join("\n\n")}\n`;
}

export type InlineToken =
  | { type: "text"; text: string }
  | { type: "bold" | "italic" | "strike" | "code"; text: string }
  | { type: "link"; text: string; href: string }
  | { type: "date"; value: string }
  | { type: "choice"; options: string[]; value: string }
  | { type: "note"; number: number };

const INLINE =
  /\{\{date:([^}]*)\}\}|\{\{choice:([^=}]*)=([^}]*)\}\}|\[\^(\d+)\]|`([^`]+)`|\*\*([^*]+)\*\*|~~([^~]+)~~|\*([^*\s][^*]*)\*|_([^_\s][^_]*)_|\[([^\]]+)\]\(([^)\s]+)\)/g;

/** A block's inline Markdown as tokens for drawing. Formatting doesn't nest: one mark per run. */
export function parseInline(text: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    const at = m.index ?? 0;
    if (at > last) tokens.push({ type: "text", text: text.slice(last, at) });
    last = at + m[0].length;
    if (m[1] !== undefined) tokens.push({ type: "date", value: m[1] });
    else if (m[2] !== undefined)
      tokens.push({ type: "choice", options: m[2].split("|").filter(Boolean), value: m[3] ?? "" });
    else if (m[4] !== undefined) tokens.push({ type: "note", number: Number(m[4]) });
    else if (m[5] !== undefined) tokens.push({ type: "code", text: m[5] });
    else if (m[6] !== undefined) tokens.push({ type: "bold", text: m[6] });
    else if (m[7] !== undefined) tokens.push({ type: "strike", text: m[7] });
    else if (m[8] !== undefined) tokens.push({ type: "italic", text: m[8] });
    else if (m[9] !== undefined) tokens.push({ type: "italic", text: m[9] });
    else if (m[10] !== undefined) tokens.push({ type: "link", text: m[10], href: m[11] ?? "" });
  }
  if (last < text.length) tokens.push({ type: "text", text: text.slice(last) });
  return tokens;
}

/** Tokens back to inline Markdown (what the editor writes after a change). */
export function inlineMarkdown(tokens: readonly InlineToken[]): string {
  return tokens
    .map((t) => {
      switch (t.type) {
        case "bold":
          return `**${t.text}**`;
        case "italic":
          return `*${t.text}*`;
        case "strike":
          return `~~${t.text}~~`;
        case "code":
          return `\`${t.text}\``;
        case "link":
          return `[${t.text}](${t.href})`;
        case "date":
          return `{{date:${t.value}}}`;
        case "choice":
          return `{{choice:${t.options.join("|")}=${t.value}}}`;
        case "note":
          return `[^${t.number}]`;
        default:
          return t.text;
      }
    })
    .join("");
}

/**
 * What typing at the start of a line turns it into ("# " a heading, "- " a bullet…), or null.
 * `text` is the line so far, ending with the space just typed.
 */
export function lineShortcut(text: string): Partial<Block> | null {
  switch (text) {
    case "# ":
      return { kind: "heading", level: 1 };
    case "## ":
      return { kind: "heading", level: 2 };
    case "### ":
      return { kind: "heading", level: 3 };
    case "- ":
    case "* ":
      return { kind: "bullet" };
    case "1. ":
      return { kind: "numbered" };
    case "[] ":
    case "[ ] ":
      return { kind: "check", checked: false };
    case "> ":
      return { kind: "quote" };
    case ">> ":
      return { kind: "toggle", open: true, body: "" };
    default:
      return null;
  }
}

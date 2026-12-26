// A turn's file changes as one card (D154), instead of a card per file stacking up under the
// work line. The header says what happened ("Changed 10 files +412 −8", or "3 files to review")
// and holds Accept all / Reject all while something waits for review; it opens to one quiet row
// per file (its icon, a letter for added / deleted, a bar for how much changed that gives way to
// the counts under the pointer, Open diff, and Accept / Reject while pending). Few files waiting
// for review start open; everything else starts closed. Once nothing waits, the header has Undo
// (D500): the files back to before this turn, from its checkpoint.
import { h, on } from "../../../core/dom/index";
import { basename, dirname } from "../../../core/paths/index";
import { fileIcon, icon } from "../../../ui/Icon";
import { setTooltip } from "../../../ui/Tooltip";
import type { AgentSession } from "../session";

/** Files the open card lists before "Show more" (D579); the card starts open. */
const SHOWN_FIRST = 4;

export interface ChangesHost {
  session: AgentSession;
  root(): string;
  /** A path as the workspace names it (relative; "api/…" in another folder, D251). */
  relative(path: string): string;
  run(command: string, input?: unknown): void;
  /** Open / closed as the user left it (by card id); absent: the default. */
  opened: Map<string, boolean>;
  /** Cards whose whole list the user asked for ("Show more"), by card id. */
  shownAll: Set<string>;
  /** The turn the card is for: a newer turn's proposal of the same file isn't its to accept. */
  turn?: number | undefined;
  /** The agent isn't working (Undo would race its next write). */
  idle(): boolean;
  rerender(): void;
}

interface Row {
  path: string;
  pending: boolean;
  added: number;
  removed: number;
  created: boolean;
  deleted: boolean;
  /** Its proposal was rejected: nothing was written (no diff to show). */
  rejected?: boolean;
  /** A later turn changed it again (its proposal is reviewed on that turn's card). */
  later?: boolean;
  /** Its change was undone: the file is back to what it held before this turn (D500). */
  undone?: boolean;
}

const NONE = { pending: false, added: 0, removed: 0, created: false, deleted: false };

/** Whether this card's turn still has its checkpoint: what Undo puts back. */
function canUndo(host: ChangesHost): boolean {
  return host.turn !== undefined && host.session.checkpoints.includes(host.turn);
}

/** Line counts per proposal (a full diff: computed once per proposed text, not every frame). */
const stats = new WeakMap<object, { added: number; removed: number }>();

function rows(paths: readonly string[], host: ChangesHost): Row[] {
  const cs = host.session.changeset;
  return paths.map((path) => {
    const file = cs.get(path);
    if (file && host.turn !== undefined && file.turn > host.turn)
      return {
        path,
        pending: false,
        added: 0,
        removed: 0,
        created: false,
        deleted: false,
        later: true,
      };
    if (file) {
      let stat = stats.get(file);
      if (!stat) {
        stat = cs.stat(file);
        stats.set(file, stat);
      }
      return {
        path,
        pending: true,
        ...stat,
        created: file.original === null,
        deleted: file.deleted === true,
      };
    }
    if (host.turn !== undefined && cs.wasUndone(path, host.turn))
      return { path, ...NONE, undone: true };
    const applied = cs.appliedStat(path, host.turn);
    // Rejected in this card's turn, with nothing of it applied (D160).
    if (!applied && cs.wasRejected(path, host.turn))
      return {
        path,
        pending: false,
        added: 0,
        removed: 0,
        created: false,
        deleted: false,
        rejected: true,
      };
    return {
      path,
      pending: false,
      added: applied?.added ?? 0,
      removed: applied?.removed ?? 0,
      created: applied?.created ?? false,
      deleted: applied?.deleted ?? false,
    };
  });
}

/** What the card depends on (re-rendered only when it changes). */
export function changesSignature(id: string, paths: readonly string[], host: ChangesHost): string {
  const open = host.opened.get(id);
  return `${open ?? ""}|${host.shownAll.has(id)}|${host.idle()}|${canUndo(host)}|${rows(paths, host)
    .map(
      (r) =>
        `${r.path}:${r.pending ? "p" : r.rejected ? "r" : r.later ? "l" : r.undone ? "u" : "a"}:${r.added}/${r.removed}:${r.created}${r.deleted}`,
    )
    .join("|")}`;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function stat(added: number, removed: number): HTMLElement {
  return h(
    "span",
    { class: "agent-changes-stat" },
    added ? h("span", { class: "is-added" }, `+${added}`) : null,
    added && removed ? " " : null,
    removed ? h("span", { class: "is-removed" }, `−${removed}`) : null,
  );
}

/** Widest bar, and the narrowest one a changed file gets. */
const BAR_MAX = 56;
const BAR_MIN = 6;

/**
 * How much a file changed beside the others: a bar as long as its share of the largest change,
 * green for added lines and red for removed. The counts take its place under the pointer.
 */
function bar(added: number, removed: number, largest: number): HTMLElement | null {
  const total = added + removed;
  if (!total) return null;
  const width = Math.max(BAR_MIN, Math.round((total / Math.max(largest, 1)) * BAR_MAX));
  return h(
    "span",
    { class: "agent-changes-bar", "aria-hidden": "true", style: { width: `${width}px` } },
    added ? h("span", { class: "is-added", style: { "flex-grow": String(added) } }) : null,
    removed ? h("span", { class: "is-removed", style: { "flex-grow": String(removed) } }) : null,
  );
}

export function renderChanges(
  id: string,
  paths: readonly string[],
  host: ChangesHost,
): HTMLElement {
  const list = rows(paths, host);
  const pending = list.filter((r) => r.pending);
  const added = list.reduce((n, r) => n + r.added, 0);
  const removed = list.reduce((n, r) => n + r.removed, 0);
  // Open unless the user closed it, with the first few files and the rest behind "Show more".
  const open = host.opened.get(id) ?? true;
  const hidden = host.shownAll.has(id) ? 0 : Math.max(0, list.length - SHOWN_FIRST);
  const session = host.session.id;
  // Rejected files are listed (the card doesn't just shrink) but don't count as changed. New
  // files read as created, not changed (D160).
  const done = list.filter((r) => !r.rejected && !r.pending && !r.undone && !r.later);
  const undone = list.filter((r) => r.undone).length;
  const largest = list.reduce((n, r) => Math.max(n, r.added + r.removed), 0);
  const created = done.filter((r) => r.created).length;
  const edited = done.length - created;
  const rejected = list.filter((r) => r.rejected).length;
  const what = [
    created ? `${edited ? "created" : "Created"} ${plural(created, "file")}` : "",
    edited ? `changed ${plural(edited, "file")}` : "",
  ]
    .filter(Boolean)
    .join(", ");
  const did = what ? what.charAt(0).toUpperCase() + what.slice(1) : "";
  const label = pending.length
    ? did
      ? `${did} · ${pending.length} to review`
      : `${plural(pending.length, "file")} to review`
    : did
      ? `${did}${rejected ? ` · ${rejected} rejected` : ""}${undone ? ` · ${undone} undone` : ""}`
      : undone
        ? `Undid ${plural(undone, "change")}${rejected ? ` · ${rejected} rejected` : ""}`
        : rejected
          ? `Rejected ${plural(rejected, "change")}`
          : plural(list.length, "file");
  const toggle = h(
    "button",
    { class: "agent-changes-toggle", type: "button", "aria-expanded": String(open) },
    icon("file-diff"),
    h("span", { class: "agent-changes-label" }, label),
    stat(added, removed),
    h("span", { class: "agent-changes-chevron" }, icon(open ? "chevron-down" : "chevron-right")),
  );
  on(toggle, "click", () => {
    host.opened.set(id, !open);
    host.rerender();
  });
  const button = (text: string, cls: string, run: () => void) => {
    const b = h("button", { class: `button ${cls} button-sm`, type: "button" }, text);
    on(b, "click", run);
    return b;
  };
  const pendingPaths = pending.map((r) => r.path);
  // Undo (D500): only once nothing here waits for review (Reject is the undo until then), the
  // agent is idle, and the turn's checkpoint is still there.
  const turn = host.turn;
  const undo =
    !pending.length && done.length && turn !== undefined && host.idle() && canUndo(host)
      ? button("Undo", "button-ghost agent-changes-undo", () =>
          host.run("agent.restoreCheckpoint", { session, turn }),
        )
      : null;
  if (undo) setTooltip(undo, "Put the files back as they were before this turn");
  const head = h(
    "div",
    { class: "agent-changes-head" },
    toggle,
    pending.length
      ? h(
          "span",
          { class: "agent-changes-actions" },
          button(pending.length > 1 ? "Reject all" : "Reject", "button-ghost", () =>
            host.run("agent.rejectAll", { session, paths: pendingPaths }),
          ),
          button(pending.length > 1 ? "Accept all" : "Accept", "button-accent", () =>
            host.run("agent.acceptAll", { session, paths: pendingPaths }),
          ),
        )
      : undo
        ? h("span", { class: "agent-changes-actions" }, undo)
        : null,
  );
  return h(
    "div",
    { class: { "agent-changes-card": true, "is-open": open, "has-pending": pending.length > 0 } },
    head,
    open
      ? h(
          "div",
          { class: "agent-changes-list" },
          ...list.slice(0, list.length - hidden).map((r) => fileRow(r, host, largest)),
          hidden ? showMore(id, hidden, host) : null,
        )
      : null,
  );
}

function showMore(id: string, hidden: number, host: ChangesHost): HTMLElement {
  const more = h("button", { class: "agent-changes-more", type: "button" }, `Show ${hidden} more`);
  on(more, "click", () => {
    host.shownAll.add(id);
    host.rerender();
  });
  return more;
}

function letter(text: string, cls: string, meaning: string): HTMLElement {
  return h("span", { class: `agent-changes-letter ${cls}`, "aria-label": meaning }, text);
}

function fileRow(r: Row, host: ChangesHost, largest: number): HTMLElement {
  const session = host.session.id;
  const rel = host.relative(r.path) || r.path;
  const dir = dirname(rel);
  // A file a later turn changed again: its current proposal (reviewed on that turn's card).
  const openDiff = () =>
    r.pending || r.later
      ? host.run("agent.openReviewDiff", { path: r.path, session })
      : host.run("agent.openAppliedDiff", { session, path: r.path });
  const name = h(
    "button",
    { class: "agent-changes-file", type: "button" },
    icon(fileIcon(basename(r.path))),
    h("span", { class: "agent-changes-name" }, basename(r.path)),
    dir && dir !== "." ? h("span", { class: "agent-changes-dir" }, dir) : null,
    // Source control's letters: A for a file the agent made, D for one it deleted.
    r.deleted
      ? letter("D", "is-deleted", "Deleted")
      : r.created
        ? letter("A", "is-added", "Added")
        : null,
  );
  if (r.rejected) {
    name.setAttribute("disabled", "");
    setTooltip(name, `${rel}: the change was rejected, nothing was written`);
  } else if (r.undone) {
    name.setAttribute("disabled", "");
    setTooltip(name, `${rel}: the change was undone`);
  } else {
    setTooltip(name, r.pending ? `Review the change to ${rel}` : `Show what changed in ${rel}`);
    on(name, "click", openDiff);
  }
  const iconButton = (glyph: "check" | "x", label: string, run: () => void) => {
    const b = h(
      "button",
      { class: "icon-button agent-changes-act", type: "button", "aria-label": label },
      icon(glyph),
    );
    setTooltip(b, label);
    on(b, "click", run);
    return b;
  };
  return h(
    "div",
    { class: { "agent-changes-row": true, "is-pending": r.pending } },
    name,
    r.rejected ? h("span", { class: "agent-changes-tag" }, "rejected") : null,
    r.undone ? h("span", { class: "agent-changes-tag" }, "undone") : null,
    r.later ? h("span", { class: "agent-changes-tag" }, "changed again later") : null,
    bar(r.added, r.removed, largest),
    stat(r.added, r.removed),
    r.pending
      ? h(
          "span",
          { class: "agent-changes-row-actions" },
          iconButton("x", "Reject", () =>
            host.run("agent.reviewChange", { session, path: r.path, action: "reject" }),
          ),
          iconButton("check", "Accept", () =>
            host.run("agent.reviewChange", { session, path: r.path, action: "accept" }),
          ),
        )
      : null,
  );
}

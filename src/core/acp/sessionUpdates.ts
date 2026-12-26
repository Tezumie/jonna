// The newer session updates an external agent sends when the client says it takes them (D562):
// notices, compaction, several plans, a suggested next prompt, and the places a session can be
// rewound to or forked from. Read leniently (agents differ, drafts change); what doesn't parse
// is null and the caller falls back to what it did before. DOM-free; tested.

/** What the IDE declares in `initialize` so the agent sends these instead of its fallbacks. */
export function sessionCapabilities(options: { suggestions: boolean }): Record<string, unknown> {
  return {
    compaction: {},
    notices: {},
    // Places to rewind to / fork from (`cursor_update`), and rewinding itself.
    cursors: {},
    rewind: {},
    // One more model request a turn: only when the user turned it on.
    ...(options.suggestions && { promptSuggestions: {} }),
  };
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** The text of content blocks (`[{type:"text",text}]`), or of a plain string. */
export function blocksText(v: unknown): string {
  if (typeof v === "string") return v;
  if (!Array.isArray(v)) {
    const one = v as { type?: unknown; text?: unknown } | null;
    return one?.type === "text" ? str(one.text) : "";
  }
  return v
    .map((b) =>
      (b as { type?: unknown })?.type === "text" ? str((b as { text?: unknown }).text) : "",
    )
    .join("");
}

export interface AgentNotice {
  severity: "info" | "warning" | "error";
  title: string;
  description: string;
}

/** `notice`: something the agent tells the user outside its answer. */
export function parseNotice(u: unknown): AgentNotice | null {
  const o = u as {
    sessionUpdate?: unknown;
    severity?: unknown;
    title?: unknown;
    description?: unknown;
  };
  if (o?.sessionUpdate !== "notice") return null;
  const title = str(o.title).trim();
  const description = str(o.description).trim();
  if (!title && !description) return null;
  const severity = o.severity === "error" ? "error" : o.severity === "warning" ? "warning" : "info";
  return { severity, title: title || description, description: title ? description : "" };
}

/** One line for the chat, and the whole text when that line was cut. */
export function noticeLine(n: AgentNotice): { text: string; detail?: string } {
  const whole = n.description ? `${n.title}: ${n.description}` : n.title;
  const flat = whole.replace(/\s+/g, " ").trim();
  if (flat.length <= 300) return { text: flat };
  return { text: `${flat.slice(0, 299)}…`, detail: whole };
}

export type CompactionUpdate =
  | {
      kind: "state";
      id: string;
      status: "in_progress" | "completed" | "failed" | "cancelled";
      /** The whole summary, when the update carries it. */
      summary: string | null;
      error: string;
      /** "manual" (the user's /compact) or "auto", when the agent says. */
      trigger: "manual" | "auto" | null;
    }
  | { kind: "chunk"; id: string; text: string };

/** `compaction_update` / `compaction_summary_chunk`: the agent summarizing its own context. */
export function parseCompaction(u: unknown): CompactionUpdate | null {
  const o = u as Record<string, unknown> | null;
  if (o?.sessionUpdate === "compaction_summary_chunk") {
    const id = str(o.compactionId);
    const text = blocksText(o.content);
    return id && text ? { kind: "chunk", id, text } : null;
  }
  if (o?.sessionUpdate !== "compaction_update") return null;
  const id = str(o.compactionId);
  const status = o.status;
  if (
    !id ||
    (status !== "in_progress" &&
      status !== "completed" &&
      status !== "failed" &&
      status !== "cancelled")
  )
    return null;
  const summary = o.summary === undefined || o.summary === null ? null : blocksText(o.summary);
  const error =
    typeof o.error === "string" ? o.error : str((o.error as { message?: unknown } | null)?.message);
  // Where one agent says what started it (its own extension field).
  const meta = o._meta as { jetbrains?: { air?: { contextCompaction?: { trigger?: unknown } } } };
  const t = meta?.jetbrains?.air?.contextCompaction?.trigger;
  const trigger = t === "manual" ? "manual" : t === "auto" ? "auto" : null;
  return { kind: "state", id, status, summary: summary?.trim() ? summary : null, error, trigger };
}

export interface PlanEntry {
  text: string;
  status: "pending" | "in_progress" | "done";
}

/** A plan's entries, as the chat's plan steps (at most 60). */
export function planEntries(entries: unknown): PlanEntry[] {
  return (Array.isArray(entries) ? entries : []).slice(0, 60).flatMap((e) => {
    const entry = e as { content?: unknown; status?: unknown } | null;
    const text = typeof entry?.content === "string" ? entry.content.trim() : "";
    if (!text) return [];
    const status: PlanEntry["status"] =
      entry?.status === "completed"
        ? "done"
        : entry?.status === "in_progress"
          ? "in_progress"
          : "pending";
    return [{ text, status }];
  });
}

/**
 * A checklist an agent keeps with a to-do step and sends no plan for (D573: OpenCode's
 * `todowrite`, whose input is the whole list each time): that step's entries, or null for a
 * step that isn't one or carries no list yet (its input is still to come). Null too for a list
 * none of whose entries can be read (another tool's shape): an agent that also sends a plan
 * would have it emptied by its own to-do step. An empty list is a cleared plan.
 */
export function todoCallEntries(call: unknown): PlanEntry[] | null {
  const input = (call as { rawInput?: unknown } | null)?.rawInput as { todos?: unknown } | null;
  if (!Array.isArray(input?.todos)) return null;
  const entries = todoEntries(input.todos);
  return input.todos.length && !entries.length ? null : entries;
}

function todoEntries(todos: unknown[]): PlanEntry[] {
  return planEntries(
    todos.map((t) => {
      const todo = t as { content?: unknown; status?: unknown } | null;
      // A step given up is over too: left as pending the list would never be finished.
      return {
        content: todo?.content,
        status: todo?.status === "cancelled" ? "completed" : todo?.status,
      };
    }),
  );
}

/** Whether a step is an agent's to-do tool, by the name it shows. */
export function isTodoCall(call: unknown): boolean {
  const c = call as { name?: unknown; title?: unknown } | null;
  const named = (v: unknown) => typeof v === "string" && /^todo_?write$/i.test(v.trim());
  return named(c?.name) || named(c?.title);
}

export type PlanChange =
  | { kind: "items"; planId: string; entries: PlanEntry[] }
  | { kind: "markdown"; planId: string; content: string }
  | { kind: "removed"; planId: string };

/** `plan_update` / `plan_removed`: one of several plans, by id (the older `plan` has none). */
export function parsePlanChange(u: unknown): PlanChange | null {
  const o = u as { sessionUpdate?: unknown; planId?: unknown; plan?: unknown } | null;
  if (o?.sessionUpdate === "plan_removed") {
    const planId = str(o.planId);
    return planId ? { kind: "removed", planId } : null;
  }
  if (o?.sessionUpdate !== "plan_update") return null;
  const plan = o.plan as { type?: unknown; planId?: unknown; entries?: unknown; content?: unknown };
  const planId = str(plan?.planId);
  if (!planId) return null;
  if (plan.type === "markdown") return { kind: "markdown", planId, content: str(plan.content) };
  if (plan.type === "items" || Array.isArray(plan.entries))
    return { kind: "items", planId, entries: planEntries(plan.entries) };
  return null;
}

/**
 * Whose plan an id is: a subagent's (`plan:<its launch step>`, by the steps the chat knows) or
 * the conversation's own. An agent's other ids (one fixed name, an item's id) are its main plan.
 */
export function planOwner(planId: string, isStep: (toolCallId: string) => boolean): string | null {
  const at = planId.indexOf(":");
  if (at < 0) return null;
  const rest = planId.slice(at + 1);
  return planId.slice(0, at) === "plan" && rest && isStep(rest) ? rest : null;
}

/**
 * The prompt the agent suggests next. Two forms: `prompt_suggestions_update` (content blocks)
 * and `session_info_update` with `_meta.promptSuggestions` (plain text); an agent may send both.
 * `undefined`: this update says nothing about suggestions; `null`: it clears them.
 */
export function parseSuggestion(u: unknown): string | null | undefined {
  const o = u as { sessionUpdate?: unknown; suggestions?: unknown; _meta?: unknown } | null;
  let list: unknown;
  if (o?.sessionUpdate === "prompt_suggestions_update") list = o.suggestions;
  else if (o?.sessionUpdate === "session_info_update") {
    const meta = (o._meta as { promptSuggestions?: { suggestions?: unknown } } | null)
      ?.promptSuggestions;
    if (!meta) return undefined;
    list = meta.suggestions;
  } else return undefined;
  if (!Array.isArray(list)) return null;
  for (const raw of list) {
    const s = raw as { prompt?: unknown; text?: unknown } | null;
    const text = (
      typeof raw === "string"
        ? raw
        : typeof s?.text === "string" && s.text.trim()
          ? s.text
          : blocksText(s?.prompt)
    )
      .replace(/\s+/g, " ")
      .trim();
    // A hint in the message box: one line, nothing huge.
    if (text) return text.length > 400 ? null : text;
  }
  return null;
}

export interface SessionCursor {
  id: string;
  rewind: boolean;
  fork: boolean;
  /** No longer usable (`capabilities: null`). */
  dead: boolean;
}

/** `cursor_update`: a place in the agent's session it can rewind to or fork from. */
export function parseCursor(u: unknown): SessionCursor | null {
  const o = u as { sessionUpdate?: unknown; cursorId?: unknown; capabilities?: unknown } | null;
  if (o?.sessionUpdate !== "cursor_update") return null;
  const id = str(o.cursorId);
  if (!id) return null;
  const caps = o.capabilities as { rewind?: unknown; fork?: unknown } | null | undefined;
  const has = (v: unknown) => typeof v === "object" && v !== null;
  return { id, rewind: has(caps?.rewind), fork: has(caps?.fork), dead: caps === null };
}

/**
 * The cursors of a chat's messages: the one announced as a message is taken ("before" it) lets
 * the agent forget that message and everything after. Kept by the IDE's own message ids.
 */
export class MessageCursors {
  private readonly byMessage = new Map<string, string>();
  /** The message a prompt was just sent for, until its cursor arrives. */
  private waiting: string | null = null;

  constructor(saved?: Record<string, string>) {
    if (saved && typeof saved === "object" && !Array.isArray(saved))
      for (const [k, v] of Object.entries(saved))
        if (typeof v === "string" && v) this.byMessage.set(k, v);
  }

  /** A prompt for this message goes out now. */
  sent(messageId: string | null): void {
    this.waiting = messageId;
  }

  /** The turn is over: a cursor that didn't come won't. */
  turnEnded(): void {
    this.waiting = null;
  }

  /** Takes a cursor update; true when the kept cursors changed. */
  take(c: SessionCursor): boolean {
    // Gone, or no longer a place to rewind to.
    if (c.dead || !c.rewind) {
      let changed = false;
      for (const [k, v] of this.byMessage)
        if (v === c.id) {
          this.byMessage.delete(k);
          changed = true;
        }
      return changed;
    }
    // One place per message: a cursor announced again, or one that stands after an answer
    // (rewinding there would keep the message), isn't this message's.
    if (!this.waiting || c.id.startsWith("after:")) return false;
    for (const v of this.byMessage.values()) if (v === c.id) return false;
    this.byMessage.set(this.waiting, c.id);
    this.waiting = null;
    return true;
  }

  get(messageId: string): string | null {
    return this.byMessage.get(messageId) ?? null;
  }

  /** After a rewind or a cut: only these messages remain. */
  keep(messageIds: ReadonlySet<string>): void {
    for (const k of [...this.byMessage.keys()]) if (!messageIds.has(k)) this.byMessage.delete(k);
  }

  clear(): void {
    this.byMessage.clear();
    this.waiting = null;
  }

  toJSON(): Record<string, string> {
    // The newest ones: an old chat needn't carry hundreds.
    return Object.fromEntries([...this.byMessage].slice(-200));
  }
}

export interface AgentSessionInfo {
  id: string;
  title: string;
  cwd: string;
  /** ms since the epoch; 0 when the agent didn't say. */
  updatedAt: number;
}

/** A `session/list` answer: the agent's saved sessions and where the next page starts. */
export function parseSessionList(r: unknown): {
  sessions: AgentSessionInfo[];
  next: string | null;
} {
  const o = r as { sessions?: unknown; nextCursor?: unknown } | null;
  const sessions: AgentSessionInfo[] = [];
  for (const raw of Array.isArray(o?.sessions) ? o.sessions : []) {
    const s = raw as { sessionId?: unknown; title?: unknown; cwd?: unknown; updatedAt?: unknown };
    const id = str(s?.sessionId);
    if (!id || sessions.some((x) => x.id === id)) continue;
    const at = typeof s.updatedAt === "string" ? Date.parse(s.updatedAt) : Number(s.updatedAt);
    sessions.push({
      id,
      title: str(s.title).replace(/\s+/g, " ").trim(),
      cwd: str(s.cwd),
      updatedAt: Number.isFinite(at) ? at : 0,
    });
  }
  const next = str(o?.nextCursor);
  return { sessions, next: next || null };
}

/** What the agent can do with sessions (`agentCapabilities.sessionCapabilities.<name>: {}`). */
export interface SessionAbilities {
  fork: boolean;
  list: boolean;
  resume: boolean;
  title: boolean;
  close: boolean;
}

export function parseSessionAbilities(agentCapabilities: unknown): SessionAbilities {
  const caps = (agentCapabilities as { sessionCapabilities?: Record<string, unknown> } | null)
    ?.sessionCapabilities;
  const has = (name: string) => typeof caps?.[name] === "object" && caps[name] !== null;
  return {
    fork: has("fork"),
    list: has("list"),
    resume: has("resume"),
    title: has("title"),
    close: has("close"),
  };
}

// What an external agent says about its session besides its answer and steps (D562): notices,
// its own compaction, several plans, a suggested next prompt and the places it can be rewound to.
// `core/acp/sessionUpdates.ts` reads them; this puts them in the chat the way the IDE's own agent
// shows the same things (a notice line, the "Summarized…" row, the plan card, the box's hint).
// An agent that sends none of them is shown as before.
//
// To take this out: delete this file and its calls in `acp.ts` (every one goes through
// `this.extras`), and the capabilities in `core/acp/client.ts` `initialize`.

import type { SessionUpdate } from "../../core/acp/client";
import {
  MessageCursors,
  noticeLine,
  type PlanEntry,
  parseCompaction,
  parseCursor,
  parseNotice,
  parsePlanChange,
  parseSuggestion,
  planOwner,
} from "../../core/acp/sessionUpdates";
import type { Item } from "../../core/agent/conversation";
import { newId } from "./ids";
import type { AgentSession } from "./session";

type SummaryItem = Extract<Item, { type: "summary" }>;
type AssistantItem = Extract<Item, { type: "assistant" }>;

/** The setting behind the suggested next prompt (on unless the user turns it off, D575). */
export const SUGGEST_SETTING = "agent.promptSuggestions.enabled";

export interface ExtrasHost {
  /** Whether a step with this id is known (a subagent's plan is named after its launch). */
  isStep(toolCallId: string): boolean;
  /** A subagent's own checklist, for its run. */
  subagentPlan(launchStep: string, entries: PlanEntry[]): void;
  /** The agent's answer so far ends here (something else comes between). */
  breakAnswer(): void;
}

export class AgentSessionExtras {
  readonly cursors: MessageCursors;
  /** The compaction under way: its row in the chat. */
  private compacting: { id: string; item: SummaryItem; chunks: boolean } | null = null;
  /** The compaction that finished last (a later update may still say what started it). */
  private compacted: { id: string; item: SummaryItem } | null = null;
  /** The plan the chat's card shows, by the agent's id for it. */
  private mainPlan: string | null = null;
  /** A plan written as a document (not Claude Code's, which its own card showed): its message. */
  private readonly planDocs = new Map<string, AssistantItem>();

  constructor(
    private readonly session: AgentSession,
    private readonly agentName: string,
    private readonly host: ExtrasHost,
  ) {
    this.cursors = new MessageCursors(session.acpCursors);
  }

  private suggestionsOn(): boolean {
    return this.session.services.settings.peek<boolean>(SUGGEST_SETTING) !== false;
  }

  /**
   * Takes an update when it is one of these. True: nothing else is to be done with it.
   * `loading`: the replay of a session picked up again, which the chat shows already.
   */
  take(u: SessionUpdate, loading: boolean): boolean {
    const s = this.session;
    const suggestion = parseSuggestion(u);
    if (suggestion !== undefined) {
      if (!loading) {
        s.suggestion.value = this.suggestionsOn() ? suggestion : null;
        s.bump();
      }
      // A session_info_update may name the chat too: that part is still the caller's.
      return u.sessionUpdate === "prompt_suggestions_update";
    }
    const kind = u.sessionUpdate;
    if (kind === "session_rewound") return true;
    const cursor = parseCursor(u);
    if (kind === "cursor_update") {
      if (cursor && !loading && this.cursors.take(cursor)) s.acpCursors = this.cursors.toJSON();
      return true;
    }
    const notice = parseNotice(u);
    if (kind === "notice") {
      if (notice && !loading) {
        const line = noticeLine(notice);
        const last = s.items[s.items.length - 1];
        // The same thing said twice in a row (a server that keeps failing) is one line.
        if (!(last?.type === "notice" && last.text === line.text)) {
          this.host.breakAnswer();
          s.items.push({
            type: "notice",
            id: newId("n"),
            text: line.text,
            tone: notice.severity === "error" ? "error" : "info",
            ...(line.detail && { detail: line.detail }),
          });
          s.bump();
        }
      }
      return true;
    }
    if (kind === "compaction_update" || kind === "compaction_summary_chunk") {
      const c = parseCompaction(u);
      if (c && !loading) this.compaction(c);
      return true;
    }
    if (kind === "plan_update" || kind === "plan_removed") {
      const p = parsePlanChange(u);
      if (p && !loading) this.plan(p);
      return true;
    }
    return false;
  }

  private compaction(c: NonNullable<ReturnType<typeof parseCompaction>>): void {
    const s = this.session;
    let now = this.compacting?.id === c.id ? this.compacting : null;
    if (c.kind === "chunk") {
      if (!now) return;
      now.item.text += c.text;
      now.chunks = true;
      s.bump();
      return;
    }
    if (c.status === "in_progress") {
      if (now) return;
      // One at a time: an earlier one that never ended is dropped.
      this.dropCompaction();
      this.host.breakAnswer();
      const lastUser = s.items.findLast((it) => it.type === "user");
      const item: SummaryItem = {
        type: "summary",
        id: newId("i"),
        text: "",
        count: s.items.filter((it) => it.type !== "summary" && it.type !== "notice").length,
        // The user's own /compact, or the agent's context getting full.
        auto: c.trigger
          ? c.trigger === "auto"
          : !(lastUser?.type === "user" && /^\/compact\b/i.test(lastUser.text.trim())),
        pending: true,
      };
      s.items.push(item);
      this.compacting = { id: c.id, item, chunks: false };
      s.bump();
      return;
    }
    if (c.status === "completed") {
      // A second "completed" (the agent's figures about it) or one for a compaction the chat
      // never saw start (a replay): nothing to show.
      if (!now) {
        // The agent's figures about the one just finished say what started it.
        if (c.trigger && this.compacted?.id === c.id) {
          this.compacted.item.auto = c.trigger === "auto";
          s.bump();
        }
        if (!c.summary) return;
        this.compaction({ ...c, status: "in_progress", summary: null });
        now = this.compacting;
        if (!now) return;
      }
      if (c.summary && (!now.chunks || c.summary.length >= now.item.text.length))
        now.item.text = c.summary;
      if (c.trigger) now.item.auto = c.trigger === "auto";
      delete now.item.pending;
      this.compacted = { id: now.id, item: now.item };
      this.compacting = null;
      // What came before is no longer in the agent's memory: it can't be rewound into.
      this.cursors.clear();
      s.acpCursors = {};
      s.bump();
      return;
    }
    // Failed or cancelled: no summary was made.
    if (!now) return;
    this.dropCompaction();
    if (c.status === "failed")
      s.items.push({
        type: "notice",
        id: newId("n"),
        text: `${this.agentName} couldn't summarize the conversation${c.error ? `: ${c.error.replace(/\s+/g, " ").slice(0, 200)}` : "."}`,
        tone: "error",
      });
    s.bump();
  }

  private dropCompaction(): void {
    const now = this.compacting;
    if (!now) return;
    this.compacting = null;
    const at = this.session.items.indexOf(now.item);
    if (at >= 0) this.session.items.splice(at, 1);
  }

  /** The turn ended or the agent stopped: a compaction that didn't finish isn't shown as one. */
  settle(): void {
    if (!this.compacting) return;
    this.dropCompaction();
    this.session.bump();
  }

  private plan(p: NonNullable<ReturnType<typeof parsePlanChange>>): void {
    const s = this.session;
    if (p.kind === "removed") {
      if (p.planId === this.mainPlan) {
        this.mainPlan = null;
        s.plan.value = [];
        s.bump();
      }
      return;
    }
    if (p.kind === "items") {
      const owner = planOwner(p.planId, (id) => this.host.isStep(id));
      if (owner) this.host.subagentPlan(owner, p.entries);
      else {
        this.mainPlan = p.planId;
        s.plan.value = p.entries;
      }
      s.bump();
      return;
    }
    // A plan as a document. One agent shows its plan on the card it asks approval with, and
    // sends the document after: not shown a second time. Any other agent's is a message of
    // its own, rewritten in place as the plan changes.
    if (/^plan-mode(:|$)/.test(p.planId) || !p.content.trim()) return;
    let doc = this.planDocs.get(p.planId);
    if (!doc || !s.items.includes(doc)) {
      this.host.breakAnswer();
      doc = {
        type: "assistant",
        id: newId("i"),
        text: "",
        thinking: "",
        streaming: false,
        model: this.agentName,
        modelKey: `acp/${this.agentName}`,
      };
      this.planDocs.set(p.planId, doc);
      s.items.push(doc);
    }
    doc.text = p.content;
    s.bump();
  }
}

/** A subagent's checklist as the text of a step in its run. */
export function planText(entries: readonly PlanEntry[]): { summary: string; detail: string } {
  const done = entries.filter((e) => e.status === "done").length;
  const mark = (e: PlanEntry) =>
    e.status === "done" ? "✓" : e.status === "in_progress" ? "→" : "○";
  return {
    summary: `${done} of ${entries.length} done`,
    detail: entries.map((e) => `${mark(e)} ${e.text}`).join("\n"),
  };
}

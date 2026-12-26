// An external agent's subagents (D498). ACP has no subagent of its own: an agent that runs one
// (Claude Code's Agent / Task tool) sends the launch as a step, and marks each step and message
// the subagent makes with the launching step's id under `_meta.claudeCode.parentToolUseId`.
// These read both, so the chat can show a subagent as a run of its own (Background tasks).
//
// Other agents mark theirs their own way (D573, each read from the agent itself):
// - Qwen Code names the launching step too: `_meta.parentToolCallId`.
// - Copilot marks a subagent's updates with the subagent's id, not the step's:
//   `_meta["github.com/copilot"].agentId`.
// - OpenCode marks them with the child session: `_meta["opencode/child-session"]` (`id`, `title`).
// The last two say which subagent, not which step launched it: `ChildLinks` pairs them.

type Meta = Record<string, unknown> | null | undefined;

const metaOf = (update: unknown): Meta => (update as { _meta?: Meta } | null)?._meta;
const text = (v: unknown): string => (typeof v === "string" ? v : "");

/** The step that launched the subagent an update comes from, or null: the agent's own. */
export function parentCallOf(update: unknown): string | null {
  const meta = metaOf(update);
  const own = meta?.claudeCode as { parentToolUseId?: unknown } | null | undefined;
  return text(own?.parentToolUseId) || text(meta?.parentToolCallId) || null;
}

/** Which subagent an update is from, where the agent names the subagent and not its step. */
export function childMarkOf(update: unknown): { key: string; title: string } | null {
  const meta = metaOf(update);
  const copilot = meta?.["github.com/copilot"] as { agentId?: unknown } | null | undefined;
  const agentId = text(copilot?.agentId);
  if (agentId) return { key: `copilot:${agentId}`, title: "" };
  const child = meta?.["opencode/child-session"] as { id?: unknown; title?: unknown } | null;
  const id = text(child?.id);
  return id ? { key: `opencode:${id}`, title: text(child?.title) } : null;
}

export interface SubagentLaunch {
  /** Which subagent it starts ("Explore", "general-purpose"), or "subagent" when unnamed. */
  agent: string;
  /** The launch's short description, or "". */
  description: string;
  /** The task it was given, or "". */
  task: string;
  /** Started to run on while the agent goes on (the launching step ends at once). */
  background: boolean;
}

/**
 * What a step's input says when it launches a subagent: a subagent's name, or a task with a
 * description (an unnamed launch). Null for every other step.
 */
export function subagentLaunch(rawInput: unknown): SubagentLaunch | null {
  if (!rawInput || typeof rawInput !== "object" || Array.isArray(rawInput)) return null;
  const input = rawInput as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const description = text(input.description);
  const task = text(input.prompt);
  // Claude Code's `subagent_type`, Copilot's `agent_type`; OpenCode's plain `agent` only counts
  // beside a task, since other steps may have a field of that name.
  const agent =
    text(input.subagent_type) ||
    text(input.subagentType) ||
    text(input.agent_type) ||
    (task ? text(input.agent) : "");
  if (!agent && !(task && description)) return null;
  return {
    agent: agent || "subagent",
    description,
    task,
    background:
      input.run_in_background === true ||
      input.runInBackground === true ||
      input.background === true,
  };
}

/**
 * Pairs the subagents an agent names by their own id (`childMarkOf`) with the steps that
 * launched them (D573). A subagent first heard of takes the launch whose description is its
 * title, else the oldest launch still running that has no subagent yet, else the latest one
 * started to run on. With none of those it stays unpaired, and its updates are the agent's own
 * as before.
 */
export class ChildLinks {
  private readonly waiting: { callId: string; launch: SubagentLaunch; ended: boolean }[] = [];
  private readonly heard = new Set<string>();
  private readonly paired = new Map<string, string>();

  /** A step of the agent's own, each time it is heard of. */
  step(callId: string, launch: SubagentLaunch | null, ended: boolean): void {
    if (!launch) return;
    const at = this.waiting.findIndex((w) => w.callId === callId);
    const known = this.waiting[at];
    if (known) {
      known.launch = launch;
      known.ended = ended;
      // Over with no subagent heard of: only one started to run on can still get one.
      if (ended && !launch.background) this.waiting.splice(at, 1);
    } else if (!this.heard.has(callId)) {
      this.heard.add(callId);
      if (!ended || launch.background) this.waiting.push({ callId, launch, ended });
    }
  }

  /** The agent said which step launched a subagent (Copilot's events, D574). */
  link(key: string, callId: string): void {
    this.paired.set(key, callId);
    const at = this.waiting.findIndex((w) => w.callId === callId);
    if (at >= 0) this.waiting.splice(at, 1);
  }

  /**
   * The turn is over: a launch whose step never ended (a stopped turn) is over with it, and
   * mustn't take a later turn's subagent. `all`: the agent stopped, so the ones started to run
   * on are over too.
   */
  settle(all: boolean): void {
    for (let at = this.waiting.length - 1; at >= 0; at--)
      if (all || !this.waiting[at]?.launch.background) this.waiting.splice(at, 1);
  }

  /** The step that launched the subagent of this key, when it is paired. */
  callOf(key: string): string | null {
    return this.paired.get(key) ?? null;
  }

  /** The step that launched the subagent an update comes from, or null. */
  parentOf(update: unknown): string | null {
    const direct = parentCallOf(update);
    if (direct) return direct;
    const mark = childMarkOf(update);
    if (!mark) return null;
    const known = this.paired.get(mark.key);
    if (known) return known;
    let at = mark.title ? this.waiting.findIndex((w) => w.launch.description === mark.title) : -1;
    if (at < 0) at = this.waiting.findIndex((w) => !w.ended);
    if (at < 0) at = this.waiting.length - 1;
    const taken = this.waiting[at];
    if (!taken) return null;
    this.waiting.splice(at, 1);
    this.paired.set(mark.key, taken.callId);
    return taken.callId;
  }
}

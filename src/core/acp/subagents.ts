// An external agent's subagents (D498). ACP has no subagent of its own: an agent that runs one
// (Claude Code's Agent / Task tool) sends the launch as a step, and marks each step and message
// the subagent makes with the launching step's id under `_meta.claudeCode.parentToolUseId`.
// These read both, so the chat can show a subagent as a run of its own (Background tasks).

/** The step that launched the subagent an update comes from, or null: the agent's own. */
export function parentCallOf(update: unknown): string | null {
  const meta = (update as { _meta?: unknown } | null)?._meta;
  const own = (meta as { claudeCode?: unknown } | null | undefined)?.claudeCode;
  const id = (own as { parentToolUseId?: unknown } | null | undefined)?.parentToolUseId;
  return typeof id === "string" && id ? id : null;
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
  const agent = text(input.subagent_type) || text(input.subagentType);
  const description = text(input.description);
  const task = text(input.prompt);
  if (!agent && !(task && description)) return null;
  return {
    agent: agent || "subagent",
    description,
    task,
    background: input.run_in_background === true || input.runInBackground === true,
  };
}

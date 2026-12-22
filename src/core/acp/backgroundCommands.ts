// An external agent's own background commands (D524). ACP has no background command: an agent
// that runs one inside itself (Claude Code's Bash with run_in_background) sends the launch as
// a step that ends at once, answers with the id it gave the command, and later reads or stops
// it with steps that name that id. These read the three, so the chat can list such a command
// among its background tasks. DOM-free, tested.

const record = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** The command a step starts in the background, or null for every other step. */
export function backgroundCommand(
  rawInput: unknown,
): { command: string; description: string } | null {
  const input = record(rawInput);
  if (!input) return null;
  if (input.run_in_background !== true && input.runInBackground !== true) return null;
  const command = text(input.command);
  // A subagent started in the background has a prompt, not a command: not this.
  return command ? { command, description: text(input.description) } : null;
}

/** The id the agent gave a command it started ("… running in background with ID: b8c6"). */
export function backgroundId(output: string): string | null {
  return /running in (?:the )?background with ID:\s*([\w-]+)/i.exec(output)?.[1] ?? null;
}

/** The background command a later step reads or stops, by the id in its input. */
export function backgroundReference(rawInput: unknown): string | null {
  const input = record(rawInput);
  if (!input) return null;
  return text(input.bash_id) || text(input.shell_id) || text(input.task_id) || null;
}

export type BackgroundEnd = "done" | "failed" | "stopped";

/**
 * How a step that read or stopped a command says it stands: its `<status>` (completed, failed,
 * killed) with the exit code deciding a completed one, or null while it still runs or the
 * step says nothing of it.
 */
export function backgroundEnd(output: string): BackgroundEnd | null {
  const status = /<status>\s*([a-z_]+)\s*<\/status>/i.exec(output)?.[1]?.toLowerCase();
  const code = /<exit_code>\s*(-?\d+)\s*<\/exit_code>/i.exec(output)?.[1];
  if (status === "killed" || status === "stopped" || status === "cancelled") return "stopped";
  if (status === "failed" || status === "error") return "failed";
  if (status === "completed" || status === "done" || status === "exited")
    return code !== undefined && code !== "0" ? "failed" : "done";
  // A stop's own answer ("Successfully killed shell: b8c6", "... stopped").
  if (/\b(successfully\s+)?(killed|stopped)\b/i.test(output) && !status) return "stopped";
  return null;
}

/** What the command printed, out of a read step's answer (its `<stdout>` / `<stderr>`). */
export function backgroundOutput(output: string): string {
  const parts = [...output.matchAll(/<(stdout|stderr|output)>\n?([\s\S]*?)\n?<\/\1>/gi)]
    .map((m) => m[2] ?? "")
    .filter(Boolean);
  return parts.join("\n");
}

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
  // Claude Code's flag, or Copilot's `mode: "async"` (D574).
  const background =
    input.run_in_background === true || input.runInBackground === true || input.mode === "async";
  if (!background) return null;
  const command = text(input.command);
  // A subagent started in the background has a prompt, not a command: not this.
  return command ? { command, description: text(input.description) } : null;
}

/** The id the agent gave a command it started ("… running in background with ID: b8c6"). */
export function backgroundId(output: string): string | null {
  return (
    /running in (?:the )?background with ID:\s*([\w-]+)/i.exec(output)?.[1] ??
    // Copilot: "<command started in detached background with shellId: 0>".
    /started in (?:detached )?background with shellId:\s*([\w-]+)/i.exec(output)?.[1] ??
    null
  );
}

/** The background command a later step reads or stops, by the id in its input. */
export function backgroundReference(rawInput: unknown): string | null {
  const input = record(rawInput);
  if (!input) return null;
  // An id may come as a number (Copilot's shells are numbered from 0).
  const id = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? String(v) : text(v));
  return id(input.bash_id) || id(input.shell_id) || id(input.shellId) || id(input.task_id) || null;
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

/**
 * A background task the agent itself reports (D525): Claude Code's adapter sends
 * `async_task_spawned`, `async_task_progress` and `async_task_state_update` to a client that
 * says it takes them (`ASYNC_TASKS_META`), and stops one on `ASYNC_TASK_STOP`.
 */
export const ASYNC_TASKS_META = {
  jetbrains: { air: { version: 1, capabilities: ["asyncTasks"] } },
} as const;
export const ASYNC_TASK_STOP = "_session/async_task/stop";

export interface AsyncTaskUpdate {
  kind: "spawned" | "progress" | "state";
  id: string;
  /** The step that started it, when the agent names it. */
  toolCallId?: string;
  /** "shell", "monitor", "workflow", "task", or "turn" (the agent working by itself). */
  taskType?: string;
  description?: string;
  canStop?: boolean;
  /** `state` only: how it ended, or null while it runs. */
  end?: BackgroundEnd | null;
  summary?: string;
  /** The file its output is written to as it runs (a shell task's, D561), an absolute path. */
  outputFilePath?: string;
}

/** Reads one of the three updates; null for every other update. */
export function asyncTaskUpdate(update: unknown): AsyncTaskUpdate | null {
  const u = record(update);
  if (!u) return null;
  const kind =
    u.sessionUpdate === "async_task_spawned"
      ? "spawned"
      : u.sessionUpdate === "async_task_progress"
        ? "progress"
        : u.sessionUpdate === "async_task_state_update"
          ? "state"
          : null;
  const id = text(u.asyncTaskId);
  if (!kind || !id) return null;
  const state = text(u.state);
  return {
    kind,
    id,
    ...(text(u.toolCallId) && { toolCallId: text(u.toolCallId) }),
    ...(text(u.taskType) && { taskType: text(u.taskType) }),
    ...(text(u.description) && { description: text(u.description) }),
    ...(typeof u.canStop === "boolean" && { canStop: u.canStop }),
    ...(kind === "state" && {
      end:
        state === "completed"
          ? "done"
          : state === "failed"
            ? "failed"
            : state === "stopped"
              ? "stopped"
              : null,
    }),
    ...(text(u.summary) && { summary: text(u.summary) }),
    ...(text(u.outputFilePath) && { outputFilePath: text(u.outputFilePath) }),
  };
}

/** Is `path` absolute, on Windows (a drive or a share) or POSIX? */
const absolute = (path: string): boolean => /^(?:[A-Za-z]:[\\/]|\/|\\\\)/.test(path);

/**
 * The file a background command's output goes to (D561), out of the launch step's answer
 * ("… Output is being written to: C:\…\tasks\b8c6.output. …"): for an agent whose reports
 * don't name it. The path may hold spaces; it ends at its first `.output` that a full stop,
 * white space or the text's end follows.
 */
export function backgroundOutputPath(output: string): string | null {
  const found = /output is being written to:[ \t]*([^\r\n]*?\.output)(?=\.?(?:\s|$))/i.exec(output);
  const path = found?.[1]?.trim() ?? "";
  return absolute(path) ? path : null;
}

/** One read of the output file from `OutputTail.offset` (Rust: `acp_task_output_read`). */
export interface OutputFileRead {
  text: string;
  /** Where the next read starts, in bytes. */
  nextOffset: number;
  /** The file's size now, in bytes (0 while there is none). */
  size: number;
}

/** Where a command's output file has been read to. */
export interface OutputTail {
  /** Where the next read starts, in bytes. */
  offset: number;
  /**
   * A last line kept back from the shown output: the agent's end mark (`[exited with code 0]`,
   * `[killed]`), or the start of what may become one.
   */
  held: string;
}

export const newOutputTail = (): OutputTail => ({ offset: 0, held: "" });

/** How the file itself says the command ended. */
export interface OutputEndMark {
  how: BackgroundEnd;
  exitCode: number | null;
}

const END_MARK = /^\[(?:exited with code (-?\d+)|killed)\]\r?\n?$/;
const END_MARK_START = /^\[exited with code -?\d*$/;
const END_MARK_TEXTS = ["[exited with code ", "[killed]"];

function endMark(line: string): OutputEndMark | null {
  const found = END_MARK.exec(line);
  if (!found) return null;
  if (found[1] === undefined) return { how: "stopped", exitCode: null };
  const exitCode = Number(found[1]);
  return { how: exitCode === 0 ? "done" : "failed", exitCode };
}

/** Could `line` (no line break yet) still become the end mark? */
const mayBecomeEndMark = (line: string): boolean =>
  line.length > 0 &&
  !line.includes("\n") &&
  (END_MARK_TEXTS.some((t) => t.startsWith(line)) || END_MARK_START.test(line));

/**
 * Where to read from when the file is `size` bytes and `offset` of them were read: on, unless
 * more than `limit` is waiting (the list keeps no more than that), then only its last `limit`.
 */
export function outputTailFrom(offset: number, size: number, limit: number): number {
  if (size < offset) return size;
  return size - offset > limit ? size - limit : offset;
}

export interface OutputTailStep {
  tail: OutputTail;
  /** What to add to the shown output. */
  append: string;
  /** The end mark, while it is the file's last line (it isn't shown). */
  mark: OutputEndMark | null;
  /** The mark stood through a read that brought nothing new: the command is over. */
  settled: boolean;
}

/**
 * Takes one read into the tail. The end mark the agent writes as the file's last line is kept
 * out of the output and given as `mark`; a line a command prints that only looks like one is
 * shown as soon as more follows it. `last`: no read comes after this one, so nothing that is
 * not the mark stays kept back.
 */
export function tailOutput(tail: OutputTail, read: OutputFileRead, last = false): OutputTailStep {
  const pending = tail.held + read.text;
  // The last line: after the last line break that isn't the text's own end.
  const lineStart = pending.lastIndexOf("\n", pending.length - 2) + 1;
  const lastLine = pending.slice(lineStart);
  const mark = endMark(lastLine);
  const hold = mark !== null || (!last && mayBecomeEndMark(lastLine));
  return {
    tail: { offset: read.nextOffset, held: hold ? lastLine : "" },
    append: hold ? pending.slice(0, lineStart) : pending,
    mark,
    settled: mark !== null && read.text === "",
  };
}

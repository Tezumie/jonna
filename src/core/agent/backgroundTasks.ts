// The Background tasks view (D326, after Claude Code's app): everything a chat has working on
// its own, in one list. Subagents (delegate, explore, forks, helpers in worktrees), background
// commands and monitors, a watched pull request, terminal tabs its agent works in (D559). The
// DOM-free part: the rows' shape, running and finished, the chip's two lines under the
// conversation, times and counts.

import { formatElapsed } from "./chatDetails";

export type TaskKind = "subagent" | "helper" | "command" | "monitor" | "pr" | "terminal";
export type TaskStatus = "running" | "done" | "failed" | "stopped";

export interface BackgroundTask {
  kind: TaskKind;
  /** The run's id: "s…"/"b…" (a subagent), a helper's chat id, "bg3" (a command). */
  id: string;
  /** What it is: a subagent's short description, a command's purpose or line. */
  title: string;
  /** The second line: the agent's name, the command line, the address. */
  detail?: string;
  status: TaskStatus;
  startedAt: number;
  endedAt: number | null;
  /** A subagent's own tool calls: how many, how many failed. */
  steps?: { total: number; failed: number };
  /** One of the user's agents doing a task in a chat of its own (D539): that chat's id. */
  chat?: string;
  /** Stop is offered (it runs and the IDE can stop it). */
  canStop: boolean;
  /** Its work can be shown as a transcript (subagents, helpers working in this window). */
  transcript: boolean;
  /** D352: a watched pull request's auto-merge is on. */
  autoMerge?: boolean;
  /**
   * A running command that serves an address (a dev server, D367): it's up, not working toward
   * an end, so it shows a server icon, not a spinner, and counts as a server.
   */
  serving?: boolean;
  /** Hosts the command sandbox refused a background command (D372). */
  blockedHosts?: readonly string[];
  /** A terminal tab's task (D559): the terminal's id while its tab is open. */
  terminal?: number;
}

/**
 * What "Stop all" stops (D527): the running work the IDE can stop. Not a watched pull request
 * (a watch isn't work, and it has its own switch), not what only its agent runs, and not a
 * terminal tab (D559): what runs there is stopped one at a time, from its row or in the tab.
 */
export function stoppableTasks(tasks: readonly BackgroundTask[]): BackgroundTask[] {
  return tasks.filter(
    (t) => t.status === "running" && t.canStop && t.kind !== "pr" && t.kind !== "terminal",
  );
}

export type TaskAction =
  | "open"
  | "chat"
  | "toChat"
  | "output"
  | "copy"
  | "terminal"
  | "copyOutput"
  | "stop"
  | "end"
  | "dismiss"
  | "clear";

/**
 * What a row's right-click menu offers (D526), in order. A running task the IDE can stop has
 * Stop; one only its agent runs (no Stop: an external agent's own command or subagent) has
 * "Mark as ended", so a row whose end was never reported can always be put away; a finished
 * one has Dismiss. `finishedCount`: how many finished ones the chat lists (Clear finished).
 *
 * A terminal tab (D559): Show terminal and Copy output while the tab is open, Stop (the
 * interrupt) when a command is known to run there, and Dismiss at any time: the row only points
 * at the tab, which stays.
 */
export function taskActions(t: BackgroundTask, finishedCount: number): TaskAction[] {
  const out: TaskAction[] = [];
  if (t.kind === "terminal") {
    if (t.terminal !== undefined) out.push("terminal", "copyOutput");
    if (t.status === "running" && t.canStop) out.push("stop");
    out.push("dismiss");
    if (finishedCount > 0) out.push("clear");
    return out;
  }
  if (t.transcript || t.kind === "subagent") out.push("open");
  if (t.chat) out.push("chat");
  // A subagent's task can go on in a chat of its own (D556): a finished one, or a running one
  // the IDE can stop first.
  else if (t.kind === "subagent" && (t.status !== "running" || t.canStop)) out.push("toChat");
  if (t.kind === "command" || t.kind === "monitor") out.push("output", "copy");
  if (t.status === "running") {
    if (t.canStop) out.push("stop");
    else if (t.kind === "subagent" || t.kind === "command" || t.kind === "monitor") out.push("end");
  } else out.push("dismiss");
  if (finishedCount > 0) out.push("clear");
  return out;
}

/** "Refused by the sandbox: a.com, b.com and 3 more" (D372). */
export function blockedHostsLine(hosts: readonly string[]): string {
  const shown = hosts.slice(0, 3).join(", ");
  const more = hosts.length - 3;
  return `Refused by the sandbox: ${shown}${more > 0 ? ` and ${more} more` : ""}`;
}

/** Finished rows shown before "Show more". */
export const FINISHED_SHOWN = 10;

/**
 * The view's two sections: running ones oldest first (as they were started), finished ones
 * newest first. Finished before `clearedAt` (the trash button) are left out.
 */
export function splitTasks(
  tasks: readonly BackgroundTask[],
  clearedAt = 0,
): { running: BackgroundTask[]; finished: BackgroundTask[] } {
  const running = tasks
    .filter((t) => t.status === "running")
    .sort((a, b) => a.startedAt - b.startedAt);
  const finished = tasks
    .filter((t) => t.status !== "running" && (t.endedAt ?? t.startedAt) > clearedAt)
    .sort((a, b) => (b.endedAt ?? b.startedAt) - (a.endedAt ?? a.startedAt));
  return { running, finished };
}

export interface TaskCounts {
  /** Running and working (not a server that's up). */
  running: number;
  /** Servers up (D367). */
  serving: number;
  /** Terminal tabs with something running (D559), servers aside. */
  terminals: number;
  done: number;
  failed: number;
  stopped: number;
  total: number;
}

export function taskCounts(tasks: readonly BackgroundTask[]): TaskCounts {
  const count = (s: TaskStatus) => tasks.filter((t) => t.status === s).length;
  const serving = tasks.filter((t) => t.status === "running" && t.serving).length;
  const terminals = tasks.filter(
    (t) => t.status === "running" && !t.serving && t.kind === "terminal",
  ).length;
  return {
    running: count("running") - serving - terminals,
    serving,
    terminals,
    done: count("done"),
    failed: count("failed"),
    stopped: count("stopped"),
    total: tasks.length,
  };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What the rows are, in one word: commands, subagents, or tasks when they're mixed. */
function noun(tasks: readonly BackgroundTask[]): [string, string] {
  const commands = tasks.every(
    (t) => t.kind === "command" || t.kind === "monitor" || t.kind === "terminal",
  );
  const agents = tasks.every((t) => t.kind === "subagent" || t.kind === "helper");
  return commands
    ? ["background command", "background commands"]
    : agents
      ? ["subagent", "subagents"]
      : ["background task", "background tasks"];
}

/**
 * The chip under the conversation (Claude Code's "12 background commands completed, 1 failed, 3
 * running"): its title and the counts. Null when there's nothing to show.
 */
export function chipLines(
  tasks: readonly BackgroundTask[],
): { title: string; detail: string } | null {
  if (!tasks.length) return null;
  const c = taskCounts(tasks);
  const [one, many] = noun(tasks);
  const title = plural(c.total, one, many);
  const parts = [
    ...(c.done ? [`${c.done} completed`] : []),
    ...(c.failed ? [`${c.failed} failed`] : []),
    ...(c.stopped ? [`${c.stopped} stopped`] : []),
    ...(c.running ? [`${c.running} running`] : []),
    ...(c.serving ? [`${plural(c.serving, "server")} running`] : []),
    ...(c.terminals
      ? [`${c.terminals} running in ${c.terminals === 1 ? "a terminal" : "terminals"}`]
      : []),
  ];
  return { title, detail: parts.join(", ") };
}

/**
 * The chip's icon: a spinner only while something works; servers that are up show a server
 * (D367), terminal tabs with something running a terminal (D559: the tab is the user's to keep
 * open as long as they like, and a spinner would turn all that time); else the list.
 */
export function chipLook(
  tasks: readonly BackgroundTask[],
): "working" | "serving" | "terminal" | "idle" {
  const running = tasks.filter((t) => t.status === "running");
  if (running.some((t) => !t.serving && t.kind !== "terminal")) return "working";
  if (running.some((t) => t.serving)) return "serving";
  return running.length ? "terminal" : "idle";
}

/** The time on a row: how long it has run (live), how long it ran, or "Stopped". */
export function taskTime(task: BackgroundTask, now: number): string {
  if (task.status === "running") return formatElapsed(now - task.startedAt);
  if (task.status === "stopped") return "Stopped";
  return formatElapsed((task.endedAt ?? now) - task.startedAt);
}

/** A subagent's "N tasks" line and its failures ("1 failed"), or null before its first call. */
export function stepsLabel(
  steps: BackgroundTask["steps"],
): { text: string; failed: string } | null {
  if (!steps || steps.total === 0) return null;
  return {
    text: plural(steps.total, "task"),
    failed: steps.failed ? `${steps.failed} failed` : "",
  };
}

/** A subagent's title: the short description it was given, else its task's first line. */
export function subagentTitle(description: unknown, task: string): string {
  const own = typeof description === "string" ? description.trim().replace(/\s+/g, " ") : "";
  if (own) return own.length > 80 ? `${own.slice(0, 79)}…` : own;
  const first = task.trim().split("\n")[0]?.trim() ?? "";
  const line = first.replace(/\s+/g, " ");
  return line.length > 60 ? `${line.slice(0, 59)}…` : line || "Subagent";
}

/** A command's status from how it ended. */
export function commandStatus(
  status: "running" | "exited" | "killed" | "failed",
  exitCode: number | null,
): TaskStatus {
  if (status === "running") return "running";
  if (status === "killed") return "stopped";
  if (status === "failed") return "failed";
  return exitCode === 0 || exitCode === null ? "done" : "failed";
}

/**
 * What a finished subagent's transcript keeps: its brief (the first item) and its last `max - 1`
 * items. A running one keeps everything (its loop owns the list).
 */
export function capItems<T>(items: readonly T[], max: number): T[] {
  if (items.length <= max) return [...items];
  const first = items[0];
  return first === undefined ? [] : [first, ...items.slice(items.length - (max - 1))];
}

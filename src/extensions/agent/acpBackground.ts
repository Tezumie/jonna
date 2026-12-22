// An external agent's own background commands among the chat's background tasks (D524, D525).
// The agent runs them inside itself (Claude Code's Bash with run_in_background), so the IDE has
// neither the process nor its live output. Two sources say what goes on:
//  - the agent's own reports (D525, `asyncTaskUpdate`): each task's start and end, and whether
//    it can be stopped, by a request to the agent. An agent that sends them is believed;
//  - else its steps (D524): the launching step starts a row, a step that reads or stops the
//    command ends it, and so does the agent going on by itself once its only one finished.
// Commands the agent runs through the IDE's terminals are listed with their live output by
// `acp.ts` itself (D476).
//
// To take this out: delete this file and its calls in `acp.ts` (every one goes through
// `this.background`), and `stoppable` in `backgroundProcesses.ts`.

import {
  type AsyncTaskUpdate,
  type BackgroundEnd,
  backgroundCommand,
  backgroundEnd,
  backgroundId,
  backgroundOutput,
  backgroundReference,
} from "../../core/acp/backgroundCommands";
import type { ToolCallFields } from "../../core/acp/client";
import { type BackgroundProcess, backgroundProcesses } from "./backgroundProcesses";

interface Entry {
  /** The id the agent gave it in the launching step's answer, once known. */
  agentId: string | null;
  /** The id it has in the agent's reports, once one named it. */
  taskId: string | null;
  process: BackgroundProcess | null;
  write(chunk: string): void;
  end(how: BackgroundEnd): void;
}

export class AgentBackgroundCommands {
  /** Launching step id (or `task:<id>` for one no step started) → its command. */
  private readonly entries = new Map<string, Entry>();
  /** The agent reports its tasks itself: nothing is guessed from its steps' timing. */
  private reports = false;
  /** Reported tasks that are no command (the agent working by itself). */
  private readonly notListed = new Set<string>();

  constructor(
    private readonly session: string,
    private readonly agentName: string,
    /** Asks the agent to stop a task it reported; false when it didn't. */
    private readonly stopTask: (taskId: string) => Promise<boolean>,
  ) {}

  private running(): Entry[] {
    return [...new Set(this.entries.values())].filter((e) => e.process?.status === "running");
  }

  /** A step of the agent's own, with the text it answered (`detail`). */
  step(f: ToolCallFields, detail: string): void {
    const ran = f.status === "completed" || f.status === "failed";
    const own = this.entries.get(f.toolCallId);
    if (own) {
      // The launch's answer names the command for the steps that read it later.
      if (!own.agentId && ran) own.agentId = backgroundId(detail);
      // It couldn't be started.
      if (f.status === "failed") own.end("failed");
      return;
    }
    const launch = backgroundCommand(f.rawInput);
    if (launch) {
      if (f.status !== "failed") this.begin(f.toolCallId, launch.command, ran ? detail : "");
      return;
    }
    // A step that reads or stops one of them.
    const ref = backgroundReference(f.rawInput);
    if (!ref || !ran) return;
    const entry = this.running().find((e) => e.agentId === ref || e.taskId === ref);
    if (!entry) return;
    const printed = backgroundOutput(detail);
    if (printed) entry.write(`${printed}\n`);
    const how = backgroundEnd(detail);
    if (how) entry.end(how);
  }

  /** The agent's own report of a task: its start, what changed, its end. */
  reported(u: AsyncTaskUpdate): void {
    this.reports = true;
    if (u.taskType === "turn") this.notListed.add(u.id);
    if (this.notListed.has(u.id)) return;
    const known = [...this.entries.values()];
    let entry =
      known.find((e) => e.taskId === u.id) ??
      (u.toolCallId ? this.entries.get(u.toolCallId) : undefined) ??
      known.find((e) => e.agentId === u.id);
    if (!entry && u.kind === "spawned") {
      // One no step of ours started. Under its step too, should that step come later.
      entry = this.begin(`task:${u.id}`, u.description ?? "Background task", "") ?? undefined;
      if (entry && u.toolCallId) this.entries.set(u.toolCallId, entry);
    }
    if (!entry) return;
    entry.taskId = u.id;
    if (u.kind === "spawned" && entry.process?.status === "running") {
      // The agent stops it for us, unless it says it can't.
      entry.process.stoppable = u.canStop !== false;
      backgroundProcesses.noteChanged();
    }
    if (u.kind === "state" && u.end) {
      if (u.summary) entry.write(`${u.summary}\n`);
      entry.end(u.end);
    }
  }

  private begin(key: string, command: string, answer: string): Entry | null {
    let write: (chunk: string) => void = () => {};
    let finish: (how: BackgroundEnd) => void = () => {};
    const entry: Entry = {
      agentId: backgroundId(answer),
      taskId: null,
      process: null,
      write: (chunk) => write(chunk),
      end: (how) => finish(how),
    };
    try {
      entry.process = backgroundProcesses.startWith(this.session, command, ".", () => ({
        run: (onChunk) => {
          write = onChunk;
          onChunk(
            `Running inside ${this.agentName}. Its output shows here when the agent reads it.\n`,
          );
          return new Promise((resolve) => {
            finish = (how) =>
              resolve({
                exitCode: how === "done" ? 0 : how === "failed" ? 1 : null,
                cancelled: how === "stopped",
              });
          });
        },
        // Stop: the agent ends it (D525). Its own report of the end may come first or never.
        cancel: async () => {
          if (entry.taskId && !(await this.stopTask(entry.taskId)))
            write(`${this.agentName} didn't confirm the stop.\n`);
          finish("stopped");
        },
        // Until the agent reports it as a task it can stop, nothing here can end it.
        stoppable: false,
        // "Mark as ended" (D526): the row is over, whatever the agent's process does.
        release: () => finish("stopped"),
      }));
    } catch {
      // The chat's limit of running commands: it runs on unlisted.
      return null;
    }
    this.entries.set(key, entry);
    return entry;
  }

  /**
   * The agent went on by itself between turns and is quiet again: that is what it does once a
   * background command of its finished. With one running, that one; with several it isn't
   * known which, and they wait for the agent to read them. Not for an agent that reports its
   * tasks: it says which ended.
   */
  wentOn(): void {
    if (this.reports) return;
    const running = this.running();
    if (running.length === 1) running[0]?.end("done");
  }

  /** The agent itself stopped: its commands went with it. */
  stopAll(): void {
    for (const entry of this.running()) entry.end("stopped");
  }
}

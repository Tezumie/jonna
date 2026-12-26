// An external agent's own background commands among the chat's background tasks (D524, D525).
// The agent runs them inside itself (Claude Code's Bash with run_in_background), so the IDE
// doesn't have the process. Two sources say what goes on:
//  - the agent's own reports (D525, `asyncTaskUpdate`): each task's start and end, and whether
//    it can be stopped, by a request to the agent. An agent that sends them is believed;
//  - else its steps (D524): the launching step starts a row, a step that reads or stops the
//    command ends it, and so does the agent going on by itself once its only one finished.
// Its live output (D561) is the file the agent writes it to, where it names one: in a report
// (`outputFilePath`), else in the launching step's answer. That file is read on a timer while
// the command runs and once more at its end; from its first text on, it alone is the row's
// output, and what the agent's steps read of it is left out. Without a file the row shows what
// the agent read, as before. A replayed session starts none of this: `acp.ts` passes neither
// its steps nor its reports on.
// Commands the agent runs through the IDE's terminals are listed with their live output by
// `acp.ts` itself (D476).
//
// To take this out: delete this file and its calls in `acp.ts` (every one goes through
// `this.background`), and `stoppable` and `emptyNote` in `backgroundProcesses.ts`.

import {
  type AsyncTaskUpdate,
  type BackgroundEnd,
  backgroundCommand,
  backgroundEnd,
  backgroundId,
  backgroundOutput,
  backgroundOutputPath,
  backgroundReference,
  newOutputTail,
  type OutputEndMark,
  type OutputFileRead,
  type OutputTail,
  outputTailFrom,
  tailOutput,
} from "../../core/acp/backgroundCommands";
import type { ToolCallFields } from "../../core/acp/client";
import { acpAgentsIpc } from "../../core/ipc/acpAgents";
import { type BackgroundProcess, backgroundProcesses } from "./backgroundProcesses";
import { BUFFER_LIMIT } from "./processOutput";

/** How often a running command's output file is read. */
const OUTPUT_POLL_MS = 1000;
/** Most reads of one file in a row (256 KiB each): a flood is caught up with over a few polls. */
const READS_PER_POLL = 4;

/** A command's output file being followed (D561). */
interface Following {
  readonly path: string;
  tail: OutputTail;
  /** The file's own end mark, while it is its last line. */
  mark: OutputEndMark | null;
  /** The read under way, if any. */
  reading: Promise<void> | null;
  /** The file can't be read (not where such files are, or no native side): left alone. */
  off: boolean;
}

interface Entry {
  /** The id the agent gave it in the launching step's answer, once known. */
  agentId: string | null;
  /** The id it has in the agent's reports, once one named it. */
  taskId: string | null;
  process: BackgroundProcess | null;
  /** A reported task that is no shell command (a monitor, a workflow): its file isn't read. */
  notShell: boolean;
  following: Following | null;
  /** Its end is under way (the file's last read). */
  ending: boolean;
  write(chunk: string): void;
  /** Ends it, after a last read of its output file. */
  end(how: BackgroundEnd): void;
  /** Ends it at once. */
  endNow(how: BackgroundEnd): void;
}

export class AgentBackgroundCommands {
  /** Launching step id (or `task:<id>` for one no step started) → its command. */
  private readonly entries = new Map<string, Entry>();
  /** The agent reports its tasks itself: nothing is guessed from its steps' timing. */
  private reports = false;
  /** Reported tasks that are no command (the agent working by itself). */
  private readonly notListed = new Set<string>();
  /** The one timer that reads the followed output files, while any command with one runs. */
  private pollTimer: ReturnType<typeof setInterval> | undefined;

  constructor(
    private readonly session: string,
    private readonly agentName: string,
    /** Asks the agent to stop a task it reported; false when it didn't. */
    private readonly stopTask: (taskId: string) => Promise<boolean>,
    /** Reads a piece of a command's output file. */
    private readonly readOutput: (
      path: string,
      offset: number,
    ) => Promise<OutputFileRead> = acpAgentsIpc.readTaskOutput,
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
      // And the file its output goes to, when no report did.
      if (ran) this.follow(own, backgroundOutputPath(detail));
      // It couldn't be started.
      if (f.status === "failed") own.end("failed");
      return;
    }
    const launch = backgroundCommand(f.rawInput);
    if (launch) {
      if (f.status !== "failed") {
        const entry = this.begin(f.toolCallId, launch.command, ran ? detail : "");
        if (entry && ran) this.follow(entry, backgroundOutputPath(detail));
      }
      return;
    }
    // A step that reads or stops one of them.
    const ref = backgroundReference(f.rawInput);
    if (!ref || !ran) return;
    const entry = this.running().find((e) => e.agentId === ref || e.taskId === ref);
    if (!entry) return;
    // What it printed, unless its file says so already (D561).
    const printed = backgroundOutput(detail);
    if (printed && !this.fileRead(entry)) entry.write(`${printed}\n`);
    const how = backgroundEnd(detail);
    if (how) entry.end(how);
  }

  /** The agent said the command it gave this id is over (Copilot's detached shell, D574). */
  ended(agentId: string, how: BackgroundEnd): void {
    this.running()
      .find((e) => e.agentId === agentId)
      ?.end(how);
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
    if (u.kind === "spawned" && u.taskType && u.taskType !== "shell") entry.notShell = true;
    this.follow(entry, u.outputFilePath ?? null);
    if (u.kind === "spawned" && entry.process?.status === "running") {
      // The agent stops it for us, unless it says it can't.
      entry.process.stoppable = u.canStop !== false;
      backgroundProcesses.noteChanged();
    }
    if (u.kind === "state" && u.end) {
      // The agent's own words about the end, where the output itself isn't there to read.
      if (u.summary && !this.fileRead(entry)) entry.write(`${u.summary}\n`);
      entry.end(u.end);
    }
  }

  /** The entry's output comes from its file: something was read from it. */
  private fileRead(entry: Entry): boolean {
    return !!entry.following && !entry.following.off && entry.following.tail.offset > 0;
  }

  /** Starts reading the file a running command writes its output to. */
  private follow(entry: Entry, path: string | null): void {
    if (!path || entry.following || entry.notShell) return;
    if (entry.process?.status !== "running" || entry.ending) return;
    entry.following = { path, tail: newOutputTail(), mark: null, reading: null, off: false };
    // Its output will show: the note that it only shows once the agent reads it goes.
    entry.process.emptyNote = undefined;
    void this.readFile(entry, false);
    this.pollTimer ??= setInterval(() => this.poll(), OUTPUT_POLL_MS);
  }

  /** Reads every running command's file; the timer ends with the last of them. */
  private poll(): void {
    let left = 0;
    for (const entry of this.running()) {
      if (!entry.following || entry.following.off || entry.ending) continue;
      left++;
      void this.readFile(entry, false);
    }
    if (!left) this.stopPolling();
  }

  private stopPolling(): void {
    clearInterval(this.pollTimer);
    this.pollTimer = undefined;
  }

  /**
   * Takes what the file got since the last read into the row's output. One read at a time per
   * file: a call during another waits for that one and reads after it only when `last`.
   */
  private async readFile(entry: Entry, last: boolean): Promise<void> {
    const following = entry.following;
    if (!following || following.off) return;
    if (following.reading) {
      await following.reading;
      if (!last) return;
    }
    const run = (async () => {
      try {
        for (let i = 0; i < READS_PER_POLL; i++) {
          const from = following.tail.offset;
          const read = await this.readOutput(following.path, from);
          // Far behind: only the end the list would keep.
          const skipTo = outputTailFrom(read.nextOffset, read.size, BUFFER_LIMIT);
          const caughtUp = skipTo === read.nextOffset && read.nextOffset >= read.size;
          const step = tailOutput(
            following.tail,
            { ...read, nextOffset: skipTo },
            last && (caughtUp || i === READS_PER_POLL - 1),
          );
          following.tail = step.tail;
          following.mark = step.mark;
          if (step.append) entry.write(step.append);
          // An agent that reports its tasks says when one ends; for another, the file does.
          if (step.settled && step.mark && !this.reports && !last) entry.end(step.mark.how);
          if (caughtUp || step.tail.offset === from) break;
        }
      } catch {
        // Not a file that may be read, or no native side to read it: as before D561.
        following.off = true;
        if (entry.process?.status === "running" && following.tail.offset === 0)
          entry.process.emptyNote = this.emptyNote();
      }
    })();
    following.reading = run;
    await run;
    if (following.reading === run) following.reading = null;
  }

  private emptyNote(): string {
    return `Running inside ${this.agentName}. Its output shows here when the agent reads it.`;
  }

  private begin(key: string, command: string, answer: string): Entry | null {
    let write: (chunk: string) => void = () => {};
    let finish: (how: BackgroundEnd) => void = () => {};
    const entry: Entry = {
      agentId: backgroundId(answer),
      taskId: null,
      process: null,
      notShell: false,
      following: null,
      ending: false,
      write: (chunk) => write(chunk),
      end: (how) => {
        if (entry.ending) return;
        entry.ending = true;
        if (!entry.following || entry.following.off) return finish(how);
        // What it printed last, then the end.
        void this.readFile(entry, true).then(() => finish(how));
      },
      endNow: (how) => {
        entry.ending = true;
        finish(how);
      },
    };
    try {
      entry.process = backgroundProcesses.startWith(this.session, command, ".", () => ({
        run: (onChunk) => {
          write = onChunk;
          return new Promise((resolve) => {
            finish = (how) => {
              // The file's last line may say how it ended more exactly than the agent did.
              const code = entry.following?.mark?.exitCode;
              resolve({
                exitCode: how === "done" ? 0 : how === "failed" ? code || 1 : null,
                cancelled: how === "stopped",
              });
            };
          });
        },
        // Stop: the agent ends it (D525). Its own report of the end may come first or never.
        cancel: async () => {
          if (entry.taskId && !(await this.stopTask(entry.taskId)))
            write(`${this.agentName} didn't confirm the stop.\n`);
          entry.end("stopped");
        },
        // Until the agent reports it as a task it can stop, nothing here can end it.
        stoppable: false,
        // "Mark as ended" (D526): the row is over, whatever the agent's process does.
        release: () => entry.endNow("stopped"),
      }));
      // Until a file of its output is known (D561).
      entry.process.emptyNote = this.emptyNote();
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

  /** The agent itself stopped: its commands went with it, and no file is read any more. */
  stopAll(): void {
    this.stopPolling();
    for (const entry of this.running()) entry.endNow("stopped");
  }
}

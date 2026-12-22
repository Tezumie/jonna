// An external agent's own background commands among the chat's background tasks (D524). The
// agent runs them inside itself (Claude Code's Bash with run_in_background), so the IDE has
// neither the process nor its output: a row says it runs, shows what the agent read of it, and
// ends when the agent reads that it ended, stops it, or goes on by itself once it finished.
// It can't be stopped from here (ask the agent to). Commands the agent runs through the IDE's
// terminals are listed with their live output by `acp.ts` itself (D476).
//
// To take this out: delete this file and its calls in `acp.ts` (every one goes through
// `this.background`), and `stoppable` in `backgroundProcesses.ts`.

import {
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
  /** The id the agent gave it (in the launching step's answer), once known. */
  agentId: string | null;
  process: BackgroundProcess;
  write(chunk: string): void;
  end(how: BackgroundEnd): void;
}

export class AgentBackgroundCommands {
  /** Launching step id → its command. */
  private readonly entries = new Map<string, Entry>();

  constructor(
    private readonly session: string,
    private readonly agentName: string,
  ) {}

  private running(): Entry[] {
    return [...this.entries.values()].filter((e) => e.process.status === "running");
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
    const entry = this.running().find((e) => e.agentId === ref);
    if (!entry) return;
    const printed = backgroundOutput(detail);
    if (printed) entry.write(`${printed}\n`);
    const how = backgroundEnd(detail);
    if (how) entry.end(how);
  }

  private begin(callId: string, command: string, answer: string): void {
    let write: (chunk: string) => void = () => {};
    let finish: (how: BackgroundEnd) => void = () => {};
    let process: BackgroundProcess;
    try {
      process = backgroundProcesses.startWith(this.session, command, ".", () => ({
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
        // The process is the agent's: nothing here can end it.
        cancel: async () => {},
        stoppable: false,
      }));
    } catch {
      // The chat's limit of running commands: it runs on unlisted.
      return;
    }
    this.entries.set(callId, {
      agentId: backgroundId(answer),
      process,
      write: (chunk) => write(chunk),
      end: (how) => finish(how),
    });
  }

  /**
   * The agent went on by itself between turns and is quiet again: that is what it does once a
   * background command of its finished. With one running, that one; with several it isn't
   * known which, and they wait for the agent to read them.
   */
  wentOn(): void {
    const running = this.running();
    if (running.length === 1) running[0]?.end("done");
  }

  /** The agent itself stopped: its commands went with it. */
  stopAll(): void {
    for (const entry of this.running()) entry.end("stopped");
  }
}

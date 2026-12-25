// Terminals an agent works in (D559): when a chat's agent (the IDE's own, caller `agent`, or an
// external one through the IDE's MCP server, caller `acp`) opens a terminal or types a command
// into one, the terminal is followed for that chat's Background tasks view: what runs there,
// when it starts and ends (shell integration's marks), its title and folder, when it closes.
// The list itself is `core/agent/terminalTasks.ts`; this file only reports to it.
//
// A terminal the user opened and typed in themselves is never reported: only a command run as
// an agent starts the following. From then on whatever runs there counts, the user's too.

import { agentTerminals } from "../../core/agent/terminalTasks";
import type { Caller } from "../../core/dispatcher/types";
import { ptyIpc } from "../../core/ipc/process";
import { toDisposable } from "../../core/lifecycle/index";
import { effect } from "../../core/reactive/index";
import type { TerminalInstance, TerminalService } from "./service";

/** The chat an agent's call belongs to; null for the user, tests, extensions, other clients. */
export function agentSession(caller: Caller): string | null {
  return caller.kind === "agent" || caller.kind === "acp" ? caller.session : null;
}

export interface AgentTabs {
  /**
   * `caller` opened terminal `t` or is about to type into it (call it before typing, so the
   * command's start mark finds the line). `command`: the line it types and runs there. Nothing
   * happens for a caller that isn't a chat's agent.
   */
  note(caller: Caller, t: TerminalInstance, command?: string): void;
}

export function createAgentTabs(terminals: TerminalService): AgentTabs {
  /** Terminals whose events are already reported. */
  const wired = new Set<number>();

  const wire = (t: TerminalInstance): void => {
    if (wired.has(t.id)) return;
    wired.add(t.id);
    const id = t.id;
    t.store.add(
      t.onDidStartCommand(() => {
        agentTerminals.commandStarted(id, Date.now());
        // A line the user typed: Rust's command record has it (once the shell said it).
        void ptyIpc
          .commands(id, 1)
          .then((r) => {
            if (r.running?.command) agentTerminals.commandLine(id, r.running.command);
          })
          .catch(() => {});
      }),
    );
    t.store.add(
      t.onDidFinishCommand((exitCode) =>
        agentTerminals.commandFinished(id, exitCode, Date.now(), t.renderer.lastCommand()?.command),
      ),
    );
    t.store.add(
      effect(() => {
        const serving = terminals.servers.value.some((srv) => srv.terminalId === id);
        agentTerminals.describe(id, { title: t.title.value, cwd: t.cwd.value, serving });
        // The shell ended though its tab may stay ("process exited").
        if (t.exitCode.value !== null) agentTerminals.closed(id, Date.now());
        return undefined;
      }),
    );
    // The tab closed (or the page let the terminal go).
    t.store.add(
      toDisposable(() => {
        wired.delete(id);
        agentTerminals.closed(id, Date.now());
      }),
    );
  };

  return {
    note(caller, t, command) {
      const session = agentSession(caller);
      if (session === null || t.exitCode.peek() !== null) return;
      // The shell's marks are trusted once its first prompt was seen; a line typed before that
      // counts as running until a mark says otherwise.
      const integration = t.info.integration && (command === undefined || t.promptReady.peek());
      // Before `wire`: the listeners report to a terminal that is already followed.
      agentTerminals.touch(
        session,
        t.id,
        {
          title: t.title.peek(),
          cwd: t.cwd.peek() || t.info.cwd,
          integration,
          busy: !integration || t.busy(),
        },
        Date.now(),
        command,
      );
      wire(t);
    },
  };
}

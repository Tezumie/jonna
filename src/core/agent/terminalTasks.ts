// Terminal tabs an agent works in, as background tasks of its chat (D559). An agent runs things
// in the IDE's real terminals through the terminal commands (terminal.start, terminal.runCommand,
// terminal.sendText, terminal.create…), as caller `agent` or `acp` of its chat: a dev server it
// started there, a watcher. Such a tab is listed among that chat's background tasks: running
// while a command runs in it, ended when the command ended or the tab closed.
//
// DOM-free: the terminal extension reports what happens (agentTabs.ts there), the agent
// extension reads `tasks(session)`. Kept in memory only: a restart starts empty, as the shells
// themselves do.
//
// A terminal is the user's as much as the agent's. Nothing here keeps a chat working, wakes an
// agent or is stopped with the chat: the list only points at the tab.

import { type ReadonlySignal, signal } from "../reactive/index";
import type { BackgroundTask, TaskStatus } from "./backgroundTasks";

/** What the terminal extension knows about a tab when an agent touches it. */
export interface TerminalFacts {
  /** The tab's title ("pwsh · ide", or its given name). */
  title: string;
  /** The shell's folder. */
  cwd: string;
  /**
   * The shell marks where its commands start and end (shell integration): the IDE can tell
   * whether one runs. Without it, whatever is in the tab counts as running until it closes.
   */
  integration: boolean;
  /** A command (or a full-screen program) runs there now. */
  busy: boolean;
}

interface TerminalState {
  terminal: number;
  /** The chats whose agents touched it. */
  sessions: Set<string>;
  title: string;
  cwd: string;
  integration: boolean;
  /** The line that runs or last ran there, when known. */
  command: string | null;
  /** A line an agent typed at the prompt that hasn't started yet. */
  pending: string | null;
  running: boolean;
  /** Something has run there since an agent first touched it (else it isn't listed). */
  ran: boolean;
  startedAt: number;
  endedAt: number | null;
  exitCode: number | undefined;
  /** The tab and its shell are still there. */
  open: boolean;
  /** Stop was asked for (an interrupt was sent): the end that follows is "stopped". */
  interrupted: boolean;
  /** It ended by a Stop, or by its tab closing while it ran. */
  stopped: boolean;
  /** It printed a local server's address (D367). */
  serving: boolean;
}

/** Ended terminals remembered after their tab closed (their rows stay until cleared). */
const CLOSED_KEPT = 100;
const TITLE_MAX = 200;

/** The id of a terminal's task in a chat's list. */
export function terminalTaskId(terminal: number): string {
  return `term${terminal}`;
}

/** A command line as a row's title: its first line, spaces collapsed, cut. Null for none. */
export function commandTitle(text: string | null | undefined): string | null {
  const first = (text ?? "").replace(/\r/g, "\n").trim().split("\n")[0]?.trim() ?? "";
  const line = first.replace(/\s+/g, " ");
  if (!line) return null;
  return line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 1)}…` : line;
}

export class AgentTerminals {
  private readonly states = new Map<number, TerminalState>();
  private readonly changes = signal(0);
  /** Bumped on every change: an effect that reads it follows the list. */
  readonly version: ReadonlySignal<number> = this.changes;

  private bump(): void {
    this.changes.value = this.changes.peek() + 1;
  }

  /** The terminal is followed (an agent touched it and it wasn't forgotten since). */
  tracked(terminal: number): boolean {
    return this.states.has(terminal);
  }

  /**
   * An agent of chat `session` opened the terminal or typed into it. `command`: the line it
   * typed and ran there (Enter included), if any.
   */
  touch(
    session: string,
    terminal: number,
    facts: TerminalFacts,
    now: number,
    command?: string,
  ): void {
    let st = this.states.get(terminal);
    if (!st) {
      // Without shell integration nothing says when a command ends: it runs while the tab does.
      const running = !facts.integration || facts.busy;
      st = {
        terminal,
        sessions: new Set(),
        title: facts.title,
        cwd: facts.cwd,
        integration: facts.integration,
        command: null,
        pending: null,
        running,
        ran: running,
        startedAt: now,
        endedAt: null,
        exitCode: undefined,
        open: true,
        interrupted: false,
        stopped: false,
        serving: false,
      };
      this.states.set(terminal, st);
    }
    if (!st.open) return;
    st.sessions.add(session);
    st.title = facts.title;
    st.cwd = facts.cwd;
    const line = commandTitle(command);
    if (line) {
      if (!facts.integration) {
        // No marks (yet): the line counts as running from now. A start mark that does arrive
        // takes over (commandStarted).
        st.integration = false;
        st.command = line;
        st.ran = true;
        if (!st.running) {
          st.running = true;
          st.startedAt = now;
          st.endedAt = null;
          st.exitCode = undefined;
          st.stopped = false;
        }
      } else if (!facts.busy) st.pending = line;
      // Integration and busy: the text went to the program that runs there, not to the shell.
    }
    this.bump();
  }

  /** The shell says a command started (its "executed" mark). */
  commandStarted(terminal: number, now: number): void {
    const st = this.states.get(terminal);
    if (!st?.open) return;
    // A line counted as running before the shell's marks were known to work is this command.
    const carried = !st.integration && st.running ? st.command : null;
    st.integration = true;
    st.command = st.pending ?? carried;
    st.pending = null;
    st.running = true;
    st.ran = true;
    st.startedAt = now;
    st.endedAt = null;
    st.exitCode = undefined;
    st.interrupted = false;
    st.stopped = false;
    this.bump();
  }

  /** The running command's line, learned after it started (one the user typed). */
  commandLine(terminal: number, line: string): void {
    const st = this.states.get(terminal);
    const title = commandTitle(line);
    if (!st?.running || st.command || !title) return;
    st.command = title;
    this.bump();
  }

  /**
   * The shell says a command ended. Ignored when none was running: shells report an end at
   * every prompt, the first one included.
   */
  commandFinished(
    terminal: number,
    exitCode: number | undefined,
    now: number,
    line?: string,
  ): void {
    const st = this.states.get(terminal);
    if (!st?.running || !st.integration) return;
    st.running = false;
    st.endedAt = now;
    st.exitCode = exitCode;
    st.stopped = st.interrupted;
    st.interrupted = false;
    st.serving = false;
    st.command ??= commandTitle(line);
    this.bump();
  }

  /** The tab's title, folder or server changed. */
  describe(terminal: number, facts: { title?: string; cwd?: string; serving?: boolean }): void {
    const st = this.states.get(terminal);
    if (!st?.open) return;
    const title = facts.title ?? st.title;
    const cwd = facts.cwd ?? st.cwd;
    const serving = facts.serving ?? st.serving;
    if (title === st.title && cwd === st.cwd && serving === st.serving) return;
    st.title = title;
    st.cwd = cwd;
    st.serving = serving;
    this.bump();
  }

  /** Stop was pressed and the interrupt sent: the command's end will read "stopped". */
  interrupted(terminal: number): void {
    const st = this.states.get(terminal);
    if (st?.running) st.interrupted = true;
  }

  /** The tab closed or its shell ended. What ran there is over; nothing listed is lost. */
  closed(terminal: number, now: number): void {
    const st = this.states.get(terminal);
    if (!st?.open) return;
    st.open = false;
    st.pending = null;
    st.serving = false;
    if (st.running) {
      st.running = false;
      st.endedAt = now;
      st.stopped = true;
    }
    // Nothing ever ran there: nothing to show for it.
    if (!st.ran) this.states.delete(terminal);
    this.trim();
    this.bump();
  }

  /** Dismiss: the chat's list forgets the terminal. The tab and what runs there stay. */
  forget(session: string, terminal: number): boolean {
    const st = this.states.get(terminal);
    if (!st?.sessions.delete(session)) return false;
    if (st.sessions.size === 0) this.states.delete(terminal);
    this.bump();
    return true;
  }

  /** Clear finished: the chat's ended terminals leave its list. */
  clearFinished(session: string): void {
    let changed = false;
    for (const st of [...this.states.values()]) {
      if (st.running || !st.ran || !st.sessions.has(session)) continue;
      // An open tab stays followed (its next command is listed again); a closed one is done.
      if (st.open) continue;
      st.sessions.delete(session);
      if (st.sessions.size === 0) this.states.delete(st.terminal);
      changed = true;
    }
    if (changed) this.bump();
  }

  /** The terminal behind a task id of this chat, while its tab is open. */
  terminalOf(session: string, id: string): number | null {
    for (const st of this.states.values())
      if (st.open && st.sessions.has(session) && terminalTaskId(st.terminal) === id)
        return st.terminal;
    return null;
  }

  /** The chat's terminals as background tasks. Reactive through `version`. */
  tasks(session: string): BackgroundTask[] {
    this.changes.value;
    const out: BackgroundTask[] = [];
    for (const st of this.states.values()) {
      if (!st.ran || !st.sessions.has(session)) continue;
      const title = st.command ?? st.title;
      const status: TaskStatus = st.running
        ? "running"
        : st.stopped
          ? "stopped"
          : st.exitCode !== undefined && st.exitCode !== 0
            ? "failed"
            : "done";
      out.push({
        kind: "terminal",
        id: terminalTaskId(st.terminal),
        title: title || "Terminal",
        detail:
          st.title && st.title !== title
            ? `Terminal: ${st.title}`
            : st.cwd
              ? `Terminal in ${st.cwd}`
              : "Terminal",
        status,
        startedAt: st.startedAt,
        endedAt: st.running ? null : (st.endedAt ?? st.startedAt),
        // Stop types the interrupt (Ctrl+C), which only means something when a command is
        // known to run there.
        canStop: st.running && st.open && st.integration,
        transcript: false,
        ...(st.open && { terminal: st.terminal }),
        ...(st.running && st.serving && { serving: true }),
      });
    }
    return out;
  }

  /** Closed terminals past the cap are dropped, oldest end first. */
  private trim(): void {
    const closed = [...this.states.values()].filter((st) => !st.open);
    if (closed.length <= CLOSED_KEPT) return;
    closed.sort((a, b) => (a.endedAt ?? a.startedAt) - (b.endedAt ?? b.startedAt));
    for (const st of closed.slice(0, closed.length - CLOSED_KEPT)) this.states.delete(st.terminal);
  }

  /** Forgets everything (tests, the window closing). */
  reset(): void {
    this.states.clear();
    this.bump();
  }
}

/** The window's terminals an agent works in. */
export const agentTerminals = new AgentTerminals();

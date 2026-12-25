// What an external agent may ask the IDE for over ACP (PLAN §8.1): leave to go on (the inline
// permission cards), reading and writing files (reads see the chat's pending edits, writes go to
// the changeset; with no folder open they stay in the chat's private folder, D208) and terminals
// (non-interactive exec runs, listed among the chat's background commands once they run long,
// D476). Requests into risky folders and changes to other agents' configuration ask first (D213).
// Apart from `acp.ts` because it is one job read by itself: the answers to the agent's requests,
// not the session's own course (its start, its turns, its updates).
//
// To take this out: move the class's methods back into `AcpBackend` in `acp.ts` (they reach its
// state through `RequestsHost` and the maps handed over; every call goes through
// `this.requests`).

import type { AcpHost, SessionUpdate, ToolCallFields } from "../../core/acp/client";
import { ownChoices, permissionPreview, prettyCommand } from "../../core/acp/display";
import { insideFolder } from "../../core/acp/turnChanges";
import type { Item } from "../../core/agent/conversation";
import { scratchIpc } from "../../core/ipc/agent";
import { type ExecResult, execIpc } from "../../core/ipc/process";
import { isIdeToolRequest } from "../../core/mcp/agentAccess";
import { pathKey, relativePath, samePath } from "../../core/paths/index";
import { product } from "../../core/product";
import {
  commandTouchesConfig,
  configQuestionDetail,
  type ProtectedConfig,
} from "../../core/security/agentConfigFiles";
import type { WorkbenchServices } from "../../workbench/services";
import { type ExternalAgentConfig, shellArg } from "./acpAgents";
import { agentHost } from "./agentHost";
import { backgroundProcesses } from "./backgroundProcesses";
import { isThisWorkspace } from "./chatWorkspace";
import { newId } from "./ids";
import { mayDeleteFiles } from "./permissions";
import { noteQuota } from "./planUsage";
import { askProtectedWrite, askRiskyAccess, protectedTarget, riskyTargets } from "./riskyGuard";
import type { AgentSession } from "./session";
import { deniedCall, externalCommandCall } from "./unattended";

type ToolItem = Extract<Item, { type: "tool" }>;

export interface Terminal {
  output: string;
  done: Promise<ExecResult>;
  result?: ExecResult;
  limit: number;
}

/** How long an agent's own terminal runs before it shows among the chat's background commands. */
const LISTED_AFTER_MS = 8000;

/** `dir` as the background list names a folder: relative to the agent's root ("." the root). */
function relativeLabel(dir: string, root: string | null): string {
  return (root && relativePath(root, dir)) || ".";
}

/** What the requests read of the agent's session as it is now, and what they tell it. */
export interface RequestsHost {
  /** The folder the agent's process and session were started in. */
  root(): string | null;
  /** No folder was open: `root` is the chat's private folder. */
  scratch(): boolean;
  /** Whether the agent got the IDE's tools. */
  ideTools(): "on" | "off" | "unsupported";
  /** The step running now. */
  lastTool(): ToolItem | undefined;
  /** A session update from the agent. */
  update(u: SessionUpdate): void;
  /** The chat changed: its views draw again. */
  bump(): void;
}

/** The session's maps the requests read and write (the session owns them). */
export interface RequestsMaps {
  /** The chat's steps, by tool call id. */
  tools: ReadonlyMap<string, ToolItem>;
  /** The agent's terminals, by id. */
  terminals: Map<string, Terminal>;
  /** The step each terminal's output shows on. */
  terminalSteps: ReadonlyMap<string, ToolItem>;
  /** Files this turn wrote through fs/write_text_file. */
  acpWrites: Set<string>;
}

export class AgentRequests {
  private readonly tools: ReadonlyMap<string, ToolItem>;
  private readonly terminals: Map<string, Terminal>;
  private readonly terminalSteps: ReadonlyMap<string, ToolItem>;
  private readonly acpWrites: Set<string>;

  constructor(
    private readonly services: WorkbenchServices,
    private readonly session: AgentSession,
    private readonly config: ExternalAgentConfig,
    maps: RequestsMaps,
    private readonly backend: RequestsHost,
  ) {
    this.tools = maps.tools;
    this.terminals = maps.terminals;
    this.terminalSteps = maps.terminalSteps;
    this.acpWrites = maps.acpWrites;
  }

  // The session's state under the names the methods below were written with.
  private get root(): string | null {
    return this.backend.root();
  }
  private get scratch(): boolean {
    return this.backend.scratch();
  }
  private get ideTools(): "on" | "off" | "unsupported" {
    return this.backend.ideTools();
  }
  private get lastTool(): ToolItem | undefined {
    return this.backend.lastTool();
  }
  private onUpdate(u: SessionUpdate): void {
    this.backend.update(u);
  }
  private bump(): void {
    this.backend.bump();
  }

  /**
   * A path the agent asked to read or write: inside the folder it works in (the open folder, or
   * the chat's private folder with none), or refused (D208). D251: in a multi-root workspace any
   * of the workspace's folders (ACP has one working folder, the first; the others are reachable).
   */
  private confine(path: string): string {
    const root = this.root;
    const windows = this.services.platform === "windows";
    const folders =
      root &&
      (this.movedIn() ||
        (!this.scratch && samePath(root, this.services.workspace.root.peek() ?? "")))
        ? this.services.workspace.folderPaths()
        : [];
    const inside = (folder: string) => insideFolder(folder, path, windows);
    if (!root || !(inside(root) || folders.some(inside)))
      throw new Error(
        `${path} is outside the folder${folders.length > 1 ? "s" : ""} ${this.config.name} works in${root ? ` (${folders.length > 1 ? folders.join(", ") : root})` : ""}.`,
      );
    return root;
  }

  /**
   * Started with no folder, or in another one (D492), and its chat moved into the open folder
   * since (agent.openFolder, D470): for the rest of the turn its process still works where it
   * started, but the chat's files are the open folder's, so requests about them go the way of any
   * other chat's.
   */
  private movedIn(): boolean {
    const open = this.services.workspace.root.peek();
    return (
      !!open &&
      (this.scratch || !this.root || !samePath(this.root, open)) &&
      isThisWorkspace(this.services, this.session.folder.peek())
    );
  }

  /** Whether `path` is in the chat's private folder (written and read there, nothing to review). */
  private inScratch(path: string): boolean {
    return (
      this.scratch &&
      !!this.root &&
      insideFolder(this.root, path, this.services.platform === "windows")
    );
  }

  /**
   * D213: a file or terminal request into a Downloads folder asks first (once per chat and
   * folder), as do writes to other agents' configuration and startup files (every time). Throws
   * when the user says no.
   */
  private async guard(name: string, args: Record<string, unknown>): Promise<void> {
    if (this.scratch && !this.movedIn()) return;
    const ask = (req: Parameters<AgentSession["ask"]>[0]) => this.session.ask(req);
    // Each risky folder the request works in asks on its own (D251: any workspace folder).
    for (const target of riskyTargets(this.services, name, args))
      if (
        !(await askRiskyAccess(
          this.services,
          this.session.id,
          ask,
          target.match,
          target.what,
          this.config.name,
        ))
      )
        throw new Error(
          `The user didn't allow ${this.config.name} to work in ${target.match.folder}: files there may come from the web. Don't try again; tell the user what you need.`,
        );
    const config = protectedTarget(this.services, name, args);
    if (config && !(await askProtectedWrite(ask, config.subject, config.found, this.config.name)))
      throw new Error(
        `The user didn't allow changing ${config.subject}. ${config.found.reason} Don't change it another way.`,
      );
  }

  /** A protected config file a permission request is about (its locations or command line). */
  private configRisk(
    toolCall: ToolCallFields,
    title: string,
  ): { subject: string; found: ProtectedConfig } | null {
    if (toolCall.kind === "read" || toolCall.kind === "search" || toolCall.kind === "fetch")
      return null;
    for (const loc of toolCall.locations ?? []) {
      const hit = protectedTarget(this.services, "write_file", { path: loc.path });
      if (hit) return hit;
    }
    const line = commandTouchesConfig(title, product.workspaceFolderName);
    return line ? { subject: line.subject, found: line } : null;
  }

  host(): AcpHost {
    const s = this.session;
    return {
      update: (_sid, u) => this.onUpdate(u),
      quota: (snapshot) => noteQuota(this.services, this.config.name, snapshot),
      requestPermission: async ({ toolCall, options }) => {
        const raw =
          toolCall.title ??
          this.tools.get(toolCall.toolCallId)?.summary ??
          "Allow the agent to continue?";
        // One of the IDE's own tools (D420): not asked here. The command it runs goes through
        // the IDE's permission policy as this chat's agent, which asks what needs asking.
        if (this.ideTools === "on" && isIdeToolRequest(raw, product.nameShort, toolCall.kind)) {
          const allow = options.find((o) => o.kind === "allow_once");
          if (allow) return { outcome: "selected", optionId: allow.optionId };
        }
        // A command as the user would type it, not its shell's full path and quoting (D208).
        const title = toolCall.kind === "execute" ? prettyCommand(raw).command || raw : raw;
        // Deletion protection (D179): a delete asks even with full access, and only once.
        const protect =
          this.services.settings.peek<boolean>("agent.deleteProtection") === true &&
          (toolCall.kind === "delete" || mayDeleteFiles(title));
        // D213: the agent changing another agent's config or a startup file (it writes them
        // itself, after asking) asks even with full access, every time, with the reason.
        const config = this.scratch && !this.movedIn() ? null : this.configRisk(toolCall, title);
        const always =
          protect || config ? undefined : options.find((o) => o.kind === "allow_always");
        const pick = (kinds: string[]) => options.find((o) => kinds.includes(o.kind));
        // A run with nobody at the window (unattended.ts): the command itself is what its lists
        // read, never this card's title (the agent's name is in front of it). The line as the
        // agent sent it is held against the deny list too: the tidied one may leave words out.
        const call = externalCommandCall(toolCall.kind, title);
        const refused =
          call && raw !== title
            ? deniedCall(agentHost(this.services).permissions ?? null, call.name, { command: raw })
            : null;
        if (refused) {
          s.toldDecision({
            title: `${this.config.name}: ${title}`,
            kind: "agent",
            code: raw,
            tool: call?.name ?? "run_command",
            answer: "deny",
            by: "policy",
            rule: refused,
          });
          const no = pick(["reject_once", "reject_always"]);
          return no ? { outcome: "selected", optionId: no.optionId } : { outcome: "cancelled" };
        }
        // What it asks about, shown on the card (D489): the change it proposes, or the plan it
        // wants to carry out. Before, only the title showed.
        const shown = config ? null : permissionPreview(toolCall);
        // Its own answers, when they say more than allow or deny (two ways to go ahead, a
        // change of mode): the card shows them as they are. Not for a delete or a config file,
        // which keep the IDE's plain Deny / Allow.
        const choices = protect || config ? null : ownChoices(toolCall, options);
        let picked: string | null = null;
        const answer = await s.ask(
          {
            title: `${this.config.name}: ${title}`,
            heading: config ? "Change an agent or startup configuration file?" : title,
            detail: config
              ? `${this.config.name} wants to change ${config.subject}. ${configQuestionDetail(config.found)}`
              : this.config.name,
            ...(config && { code: title }),
            ...(shown && { code: shown }),
            ...(choices && {
              choices,
              pick: (id: string) => {
                picked = id;
              },
            }),
            kind: "agent",
            ...(always && !choices && { always: always.name }),
            danger: toolCall.kind === "delete" || protect || !!config,
            ...((protect || config) && { evenWithFullAccess: true }),
          },
          call,
        );
        if (picked !== null && options.some((o) => o.optionId === picked))
          return { outcome: "selected", optionId: picked };
        const chosen =
          answer === "always"
            ? (always ?? pick(["allow_once"]))
            : answer === "once"
              ? pick(["allow_once", "allow_always"])
              : pick(["reject_once", "reject_always"]);
        return chosen
          ? { outcome: "selected", optionId: chosen.optionId }
          : { outcome: "cancelled" };
      },
      readTextFile: async ({ path, line, limit }) => {
        const root = this.confine(path);
        await this.guard("read_file", { path });
        const text = this.inScratch(path)
          ? await scratchIpc.read(root, path)
          : ((await s.changeset.current(path)) ?? "");
        if (!line && !limit) return text;
        const lines = text.split("\n");
        const start = Math.max(0, (line ?? 1) - 1);
        return lines.slice(start, limit ? start + limit : undefined).join("\n");
      },
      writeTextFile: async ({ path, content }) => {
        const root = this.confine(path);
        await this.guard("write_file", { path });
        if (this.inScratch(path)) {
          // The chat's private folder: written as asked (nothing of the user's to review).
          await scratchIpc.write(root, path, content);
          if (!this.lastTool)
            s.items.push({
              type: "tool",
              id: newId("i"),
              callId: newId("c"),
              name: "acp:edit",
              args: { title: `Write ${path.split(/[\\/]/).pop() ?? path}` },
              status: "done",
              summary: "in the chat's own folder",
            });
          this.bump();
          return;
        }
        this.acpWrites.add(pathKey(path));
        await s.changeset.propose(path, content, s.turn);
        if (s.autoApply.peek()) await s.changeset.accept([path]);
        const item = this.lastTool;
        if (item) item.changes = [...new Set([...(item.changes ?? []), path])];
        else
          s.items.push({
            type: "tool",
            id: newId("i"),
            callId: newId("c"),
            name: "acp:edit",
            args: { title: `Write ${path}` },
            status: "done",
            summary: "",
            changes: [path],
          });
        this.bump();
      },
      createTerminal: async ({ command, args, cwd }) => {
        const id = newId("t");
        const line = [
          command,
          ...(args ?? []).map((a) => shellArg(a, this.services.platform === "windows")),
        ].join(" ");
        const term: Terminal = {
          output: "",
          limit: 256 * 1024,
          done: Promise.resolve({
            exitCode: null,
            timedOut: false,
            cancelled: true,
            durationMs: 0,
          }),
        };
        // Downloads and other agents' config files (D213): asked like the built-in agent's.
        try {
          await this.guard("run_command", { command: line, ...(cwd && { cwd }) });
        } catch (err) {
          term.output = err instanceof Error ? err.message : String(err);
          this.terminals.set(id, term);
          return id;
        }
        // A run's deny list (unattended.ts): the agent's own terminals are command lines too.
        const denied = deniedCall(agentHost(this.services).permissions ?? null, "run_command", {
          command: line,
        });
        if (denied) {
          s.toldDecision({
            title: `${this.config.name}: ${line}`,
            kind: "command",
            code: line,
            tool: "run_command",
            answer: "deny",
            by: "policy",
            rule: denied,
          });
          term.output = `This run's permission policy refuses this command (denied: ${denied}). Do without it.`;
          this.terminals.set(id, term);
          return id;
        }
        // Deletion protection (D179): the agent's own terminals check their command line too.
        if (
          this.services.settings.peek<boolean>("agent.deleteProtection") === true &&
          mayDeleteFiles(line)
        ) {
          const answer = await s.ask({
            title: `${this.config.name}: run \`${line}\``,
            heading: "Run a command that may delete files",
            code: line,
            detail: this.config.name,
            kind: "command",
            danger: true,
            evenWithFullAccess: true,
          });
          if (answer === "deny") {
            term.output = "The user denied running this command (it may delete files).";
            this.terminals.set(id, term);
            return id;
          }
        }
        // In the chat's private folder unless it names another (which must be inside it, D208).
        const dir = cwd ?? (this.scratch ? this.root : null);
        // Who else reads its output: the chat's background list, once it's there (below).
        const followers = new Set<(chunk: string) => void>();
        term.done = execIpc
          .run(id, line, { ...(dir && { cwd: dir }), timeoutMs: 3_600_000 }, (chunk) => {
            term.output = (term.output + chunk).slice(-term.limit);
            // On the step that embeds this terminal (D489), else the step running now.
            const shownOn = this.terminalSteps.get(id) ?? this.lastTool;
            if (shownOn) s.outputs.set(shownOn.id, term.output);
            for (const follow of followers) follow(chunk);
            this.bump();
          })
          .then((r) => {
            term.result = r;
            return r;
          });
        this.terminals.set(id, term);
        // Still running after a while (a server, a watcher): it joins the chat's background
        // commands (D476), where the user sees it, reads its output and can stop it, as with the
        // IDE's own agent's. Short commands never show there.
        const listed = setTimeout(() => {
          if (term.result || !this.terminals.has(id)) return;
          try {
            backgroundProcesses.startWith(
              s.id,
              line,
              dir ? relativeLabel(dir, this.root) : ".",
              () => ({
                run: (onChunk) => {
                  if (term.output) onChunk(term.output);
                  followers.add(onChunk);
                  return term.done;
                },
                cancel: () => execIpc.cancel(id).catch(() => {}),
              }),
            );
          } catch {
            // The chat's limit of running commands: it runs on unlisted.
          }
        }, LISTED_AFTER_MS);
        void term.done.finally(() => clearTimeout(listed));
        return id;
      },
      terminalOutput: (id) => {
        const t = this.terminals.get(id);
        return {
          output: t?.output ?? "",
          truncated: false,
          exitStatus: t?.result
            ? {
                exitCode: t.result.exitCode,
                signal: t.result.cancelled || t.result.timedOut ? "SIGKILL" : null,
              }
            : null,
        };
      },
      waitForTerminalExit: async (id) => {
        const r = await (this.terminals.get(id)?.done ?? Promise.resolve(null));
        return {
          exitCode: r?.exitCode ?? null,
          signal: r && (r.cancelled || r.timedOut) ? "SIGKILL" : null,
        };
      },
      killTerminal: (id) => void execIpc.cancel(id).catch(() => {}),
      releaseTerminal: (id) => {
        void execIpc.cancel(id).catch(() => {});
        this.terminals.delete(id);
      },
    };
  }
}

// External agents over ACP (PLAN §8.1): Claude Code, Gemini CLI, Codex… run as subprocesses and
// use the same panel. The IDE answers their requests: file reads see the session's pending edits;
// file writes go to the changeset (review, or auto-apply); permission prompts are the inline cards;
// terminals are non-interactive exec runs. Presets + agent.externalAgents (user settings) are in
// acpAgents.ts.
// D208: with no folder open the agent runs in the chat's private folder (its file requests stay
// inside it); each turn's usage goes to the usage log; files it wrote itself are found after the
// turn and put under review; Codex's Guardian reviews fold into the step they reviewed.
// Parts of the backend in files of their own, each reached through one field: what the agent asks
// the IDE for (acpRequests.ts), its mode and model settings (acpSettings.ts), the turn's changes
// (acpChanges.ts), and the earlier ones (acpSubagents, acpBackground, acpReviews,
// acpSessionUpdates).

import { asyncTaskUpdate } from "../../core/acp/backgroundCommands";
import {
  AcpClient,
  type AcpCommand,
  type AcpMcpServer,
  type AcpSetting,
  type ContentBlock,
  parseAvailableCommands,
  type SessionUpdate,
  type ToolCallFields,
} from "../../core/acp/client";
import { dialectUpdate } from "../../core/acp/dialects";
import { mcpToolOf, packageRunner, prettyCommand, updateCost } from "../../core/acp/display";
import { writesWithoutAsking } from "../../core/acp/modes";
import { isTodoCall, planEntries, todoCallEntries } from "../../core/acp/sessionUpdates";
import { ChildLinks, subagentLaunch } from "../../core/acp/subagents";
import { nextImageId } from "../../core/agent/chatImages";
import type { Item } from "../../core/agent/conversation";
import { scratchIpc } from "../../core/ipc/agent";
import { execIpc, type StdioProcess, startStdioProcess } from "../../core/ipc/process";
import { mcpIpc } from "../../core/ipc/system";
import type { Disposable } from "../../core/lifecycle/index";
import { ideMcpServer, mcpAgentAccess } from "../../core/mcp/agentAccess";
import { samePath } from "../../core/paths/index";
import { product } from "../../core/product";
import { effect } from "../../core/reactive/index";
import type { WorkbenchServices } from "../../workbench/services";
import { expandArgs } from "../lsp/servers";
import { type ExternalAgentConfig, launchEnv } from "./acpAgents";
import { AgentBackgroundCommands } from "./acpBackground";
import { TurnChanges, TurnWatch } from "./acpChanges";
import { AgentRequests, type Terminal } from "./acpRequests";
import { AgentReviews } from "./acpReviews";
import { AgentSessionExtras, SUGGEST_SETTING } from "./acpSessionUpdates";
import { AgentSettings, LAUNCH_SETTING } from "./acpSettings";
import { AgentSubagents } from "./acpSubagents";
import { chatFolderOwner } from "./chatFolder";
import { agentNamedChat } from "./chatTitle";
import { registerSlashSource } from "./composerExtras";
import { newId } from "./ids";
import { noteQuota, registerQuotaReader } from "./planUsage";
import { askRiskyAccess } from "./riskyGuard";
import type { AgentSession } from "./session";
import { setChatFolder } from "./toolRoots";
import { recordAgentUsage } from "./usageLog";

export { LAUNCH_SETTING } from "./acpSettings";
export { cachedSettings } from "./acpSettingsCache";

/** Each chat's external agent's own slash commands (`available_commands_update`, D200). */
const agentCommands = new Map<string, { agent: string; commands: AcpCommand[] }>();

/**
 * Commands that stay the IDE's in an external agent's chat even when the agent has one of the
 * same name (D489): they act on the chat as the IDE keeps it (its tab, its transcript, its
 * model), which the agent doesn't know about.
 */
const IDE_KEEPS = new Set([
  "clear",
  "new",
  "reset",
  "model",
  "fork",
  "resume",
  "rename",
  "export",
  "copy",
  "rewind",
  "undo",
  "usage",
  "help",
  "plugin",
]);

/**
 * Whether `/name …` typed in this chat is the external agent's own command (D489): the agent
 * says it has one of that name, and the IDE doesn't keep it. Before, the IDE's command of the
 * same name always ran, so an agent's /compact, /context, /memory, /mcp or /review couldn't be
 * reached, and "Compact session" summarized with the IDE's own model, leaving the agent's
 * context as full as it was. /compact with an agent that names no such command is still the
 * agent's: the IDE has nothing to compact there.
 */
export function agentOwnsSlash(session: AgentSession, message: string): boolean {
  const name = /^\/([\w:-]+)/.exec(message.trim())?.[1];
  if (!name || IDE_KEEPS.has(name)) return false;
  if (!session.model.peek()?.startsWith("acp/")) return false;
  const entry = agentCommands.get(session.id);
  if (entry && session.model.peek() === `acp/${entry.agent}`)
    if (entry.commands.some((c) => c.name === name)) return true;
  return name === "compact";
}

/** The external agent's commands in the composer's slash list (sent to the agent as typed). */
export function registerAgentSlashCommands(): Disposable {
  const source = registerSlashSource({
    list: (session) => {
      const entry = session ? agentCommands.get(session.id) : undefined;
      if (!session || !entry || session.model.peek() !== `acp/${entry.agent}`) return [];
      return entry.commands.map((c) => ({
        name: c.name,
        description: `${c.description}${c.hint ? ` (${c.hint})` : ""}`.slice(0, 120),
        source: entry.agent,
      }));
    },
  });
  return {
    dispose: () => {
      source.dispose();
      agentCommands.clear();
    },
  };
}

/** How each chat's agent reaches the IDE's tools (D223): `ide://agent/ideTools`. */
const ideToolsTransport = new Map<string, "http" | "stdio">();

export function registerIdeToolsState(services: WorkbenchServices): Disposable {
  return services.state.register("ide://agent/ideTools", {
    description:
      "External agents that have the IDE's tools (D211, D223), by chat id: how they reach the IDE's MCP server, `http` (agents that take HTTP MCP servers) or `stdio` (the IDE's executable as a proxy, for agents that take only stdio ones).",
    get: () => Object.fromEntries(ideToolsTransport),
  });
}

/** One running external agent bound to one IDE session. */
/** An agent writing between turns is done once it has said nothing for this long (D485). */
const QUIET_MS = 2500;

export class AcpBackend {
  private process: StdioProcess | undefined;
  private client: AcpClient | undefined;
  private acpSession: string | undefined;
  private readonly tools = new Map<string, Extract<Item, { type: "tool" }>>();
  private readonly terminals = new Map<string, Terminal>();
  /** The step each terminal's output shows on: the one whose content embeds it (D489). */
  private readonly terminalSteps = new Map<string, Extract<Item, { type: "tool" }>>();
  private assistant: Extract<Item, { type: "assistant" }> | undefined;
  private lastTool: Extract<Item, { type: "tool" }> | undefined;
  private stderr: string[] = [];
  /** Inside `session/load`: the agent replays the chat, which the transcript already has. */
  private loading = false;
  /**
   * Started without the chat's history (a restart, and the agent can't load sessions): the next
   * prompt carries a recap (D200).
   */
  private historyMissing = false;
  private readonly reviews: AgentReviews;
  /** Its subagents, each a run in the Background tasks view (D498). */
  private readonly subagents: AgentSubagents;
  /** Notices, compaction, plans by id, the suggested prompt, rewind places (D562). */
  private readonly extras: AgentSessionExtras;
  /** Commands it runs in the background inside itself, listed among the chat's (D524). */
  private readonly background: AgentBackgroundCommands;
  /** What it asks the IDE for: permissions, files, terminals (`acpRequests.ts`). */
  private readonly requests: AgentRequests;
  /** Its mode and its model settings (`acpSettings.ts`). */
  private readonly settings: AgentSettings;
  /** What each step named and when it ran, and the turn's changes put under review. */
  private readonly changes: TurnChanges;
  /** The launching step of each subagent's step: an update of one can come without its mark. */
  private readonly childSteps = new Map<string, string>();
  /** Which step launched each subagent, for agents that name the subagent only (D573). */
  private links = new ChildLinks();
  /** The steps that are an agent's to-do tool: the chat's plan, not steps of their own (D573). */
  private readonly todoCalls = new Set<string>();
  /** This agent among those the Usage page can ask for plan usage, while it runs. */
  private quotaReader: { dispose(): void } | undefined;
  /** This turn's look at the folder before it began (D208), for the files the agent changed. */
  private watch: TurnWatch | null = null;
  /** The session's cost so far as the agent last reported it (usage_update), in dollars. */
  private lastCost: number | null = null;
  /** `lastCost` when the turn began (null: unknown, a loaded session that never said). */
  private costBase: number | null = null;

  constructor(
    private readonly services: WorkbenchServices,
    private readonly session: AgentSession,
    readonly config: ExternalAgentConfig,
  ) {
    this.reviews = new AgentReviews(() => session.items, this.tools);
    this.subagents = new AgentSubagents(session.id, config.name);
    this.extras = new AgentSessionExtras(session, config.name, {
      isStep: (id) => this.tools.has(id),
      subagentPlan: (launch, entries) => this.subagents.plan(this.subagentOf(launch), entries),
      breakAnswer: () => {
        if (this.assistant) this.assistant.streaming = false;
        this.assistant = undefined;
      },
    });
    this.background = new AgentBackgroundCommands(session.id, config.name, (task) =>
      this.client && this.acpSession
        ? this.client.stopAsyncTask(this.acpSession, task)
        : Promise.resolve(false),
    );
    this.changes = new TurnChanges(session, config, this.tools, {
      watch: () => this.watch,
      bump: () => this.bump(),
    });
    this.requests = new AgentRequests(
      services,
      session,
      config,
      {
        tools: this.tools,
        terminals: this.terminals,
        terminalSteps: this.terminalSteps,
        acpWrites: this.changes.acpWrites,
      },
      {
        root: () => this.root,
        scratch: () => this.scratch,
        ideTools: () => this.ideTools,
        lastTool: () => this.lastTool,
        update: (u) => this.onUpdate(u),
        bump: () => this.bump(),
      },
    );
    this.settings = new AgentSettings(services, session, config, {
      client: () => this.client,
      acpSession: () => this.acpSession,
      scratch: () => this.scratch,
      start: () => this.start(),
      stop: () => this.stop(),
      markLostContext: () => {
        this.lostContext = true;
      },
      bump: () => this.bump(),
    });
  }

  /** The subagent that the step `parent` launched (D498). */
  private subagentOf(parent: string) {
    const step = this.tools.get(parent);
    const args = step?.args as { input?: unknown; title?: unknown } | undefined;
    return this.subagents.of(
      parent,
      args?.input,
      typeof args?.title === "string" ? args.title : "",
    );
  }

  private bump(): void {
    this.session.version.value = this.session.version.peek() + 1;
  }

  /** A turn the user's message started is running (its end settles what it wrote). */
  private inTurn = false;
  private quietTimer: ReturnType<typeof setTimeout> | undefined;

  /**
   * What the agent writes by itself, between turns (Claude Code going on once a background
   * command of its finished): no turn's end marks it done, so a pause does. Without this the
   * answer kept its writing cursor for good (D485).
   */
  private settleWhenQuiet(): void {
    if (this.inTurn) return;
    clearTimeout(this.quietTimer);
    const settle = () => {
      if (this.inTurn) return;
      // A step of its own is still running (a long command prints nothing): not over yet.
      if (this.between && [...this.tools.values()].some((t) => t.status === "running")) {
        this.quietTimer = setTimeout(settle, QUIET_MS);
        return;
      }
      // Only after it went on by itself: this also runs when nothing was written.
      // A subagent ending makes it go on too: then it isn't known which ended.
      if (this.between && !this.subagents.anyRunning()) this.background.wentOn();
      void this.endBetween();
      // One started to run on that the agent reports the end of (D574) is still running in
      // a pause: its model thinking is as quiet as its end.
      this.subagents.settle("done", !this.client?.reportsChildren);
      if (!this.assistant?.streaming) return;
      this.assistant.streaming = false;
      this.bump();
    };
    this.quietTimer = setTimeout(settle, QUIET_MS);
  }

  /**
   * Work between turns (D489): the folder is watched from the agent's first sign of it until it
   * goes quiet, and what it changed then goes under review like a turn's changes, with a
   * checkpoint. Before, files changed this way never showed for review.
   */
  private between: { watch: TurnWatch; earlier: Set<Extract<Item, { type: "tool" }>> } | null =
    null;

  private beginBetween(): void {
    if (this.inTurn || this.between || this.loading || this.scratch || !this.root) return;
    this.changes.acpWrites.clear();
    this.changes.stepPaths.clear();
    this.changes.stepWindows.clear();
    this.terminalSteps.clear();
    this.changes.turnStartedAt = Date.now();
    const watch = new TurnWatch(this.services, this.root, (p) => this.changes.writtenThroughAcp(p));
    const mine = { watch, earlier: new Set(this.tools.values()) };
    this.between = mine;
    void watch
      .start()
      .then(() => {
        if (this.between === mine && !this.inTurn) this.watch = watch;
      })
      .catch(() => {});
  }

  /** Ends the watch on work between turns: its changes go under review. */
  private async endBetween(): Promise<void> {
    const mine = this.between;
    if (!mine) return;
    this.between = null;
    if (this.watch === mine.watch) this.watch = null;
    const s = this.session;
    try {
      await this.changes.collectChanges(mine.watch, mine.earlier, () => false).catch(() => {});
    } finally {
      mine.watch.dispose();
    }
    for (const item of this.tools.values())
      if (!mine.earlier.has(item) && item.status === "running") item.status = "done";
    if (s.changeset.files.peek().some((f) => f.turn === s.turn) && !s.checkpoints.includes(s.turn))
      s.checkpoints.push(s.turn);
    this.bump();
    await s.save().catch(() => {});
  }

  /** Whether the agent is doing work of its own between turns (Stop reaches it then too). */
  get workingBetweenTurns(): boolean {
    return this.between !== null;
  }

  /**
   * The replay of one of the agent's saved sessions is being shown as this chat (D562,
   * agent.openAgentSession): its messages and steps become the chat's, and nothing is run,
   * watched or listed as a task for them.
   */
  private replaying = false;
  /** The user's message the replay is writing. */
  private replayUser: Extract<Item, { type: "user" }> | undefined;

  private onUpdate(u: SessionUpdate): void {
    const s = this.session;
    if (!this.replaying) this.settleWhenQuiet();
    if (u.sessionUpdate === "available_commands_update") {
      agentCommands.set(s.id, { agent: this.config.name, commands: parseAvailableCommands(u) });
      this.bump();
      return;
    }
    if (u.sessionUpdate === "usage_update") {
      this.onUsage(u);
      return;
    }
    // What OpenCode and Copilot say beside the protocol (D574): which step launched a
    // subagent, a subagent's end, a detached command's end.
    const said = dialectUpdate(u);
    if (said) {
      if (this.replaying || this.loading) return;
      if (said.sessionUpdate === "child_link") this.links.link(said.child, said.toolCallId);
      else if (said.sessionUpdate === "background_ended")
        this.background.ended(said.id, said.status);
      else {
        const launch = this.links.callOf(said.child);
        if (launch) this.subagents.finish(this.subagentOf(launch), said.status);
      }
      return;
    }
    // A background task of its own that it reports (D525).
    const task = asyncTaskUpdate(u);
    if (task) {
      if (!this.replaying) this.background.reported(task);
      return;
    }
    if (this.extras.take(u, this.loading || this.replaying)) return;
    // The agent named its session: the chat takes the name while it has none of its own.
    if (u.sessionUpdate === "session_info_update") {
      if (!this.loading) agentNamedChat(s, (u as { title?: unknown }).title);
      return;
    }
    // The replay of a loaded session: the chat shows it already (only settings are taken).
    if (this.loading && u.sessionUpdate !== "config_option_update") return;
    if (
      !this.replaying &&
      (u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update")
    )
      this.beginBetween();
    const text = (c: unknown) =>
      (c as { type?: string; text?: string })?.type === "text"
        ? ((c as { text: string }).text ?? "")
        : "";
    if (this.replaying) {
      // What a subagent did isn't replayed as a run of its own: the launching step stands for it.
      if (this.links.parentOf(u)) return;
      if (u.sessionUpdate === "user_message_chunk") {
        const chunk = text((u as { content: unknown }).content);
        if (!chunk) return;
        if (!this.replayUser || s.items[s.items.length - 1] !== this.replayUser) {
          s.turn++;
          this.replayUser = { type: "user", id: newId("u"), text: "", turn: s.turn };
          s.items.push(this.replayUser);
          this.assistant = undefined;
        }
        this.replayUser.text += chunk;
        this.bump();
        return;
      }
    }
    // A subagent's own words go to its run, not into the agent's answer (D498).
    const parent =
      u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update"
        ? (this.links.parentOf(u) ?? this.childSteps.get((u as ToolCallFields).toolCallId) ?? null)
        : this.links.parentOf(u);
    if (
      parent &&
      (u.sessionUpdate === "agent_message_chunk" || u.sessionUpdate === "agent_thought_chunk")
    ) {
      this.subagents.write(
        this.subagentOf(parent),
        u.sessionUpdate === "agent_message_chunk" ? "text" : "thinking",
        text((u as { content: unknown }).content),
      );
      return;
    }
    // A subagent's own checklist isn't the chat's plan.
    if (parent && u.sessionUpdate === "plan") return;
    if (u.sessionUpdate === "agent_message_chunk" || u.sessionUpdate === "agent_thought_chunk") {
      const last = s.items[s.items.length - 1];
      if (!this.assistant || last !== this.assistant) {
        this.assistant = {
          type: "assistant",
          id: newId("i"),
          text: "",
          thinking: "",
          streaming: true,
          model: this.config.name,
          // Which agent wrote it, for the chat lists' logo (D405).
          modelKey: `acp/${this.config.name}`,
        };
        s.items.push(this.assistant);
      }
      // Writing again after a pause between turns.
      else if (!this.inTurn) this.assistant.streaming = true;
      const content = (u as { content: unknown }).content as
        | { type?: string; data?: unknown; mimeType?: unknown }
        | undefined;
      // An image in the agent's message (D381): a chat image with an id, like a model's.
      if (
        u.sessionUpdate === "agent_message_chunk" &&
        content?.type === "image" &&
        typeof content.data === "string"
      ) {
        const media = this.assistant.media ?? [];
        media.push({
          id: nextImageId(s.items),
          mime: typeof content.mimeType === "string" ? content.mimeType : "image/png",
          data: content.data,
          source: this.config.name,
        });
        this.assistant.media = media;
        this.bump();
        return;
      }
      const chunk = text(content);
      if (u.sessionUpdate === "agent_message_chunk") this.assistant.text += chunk;
      else this.assistant.thinking += chunk;
    } else if (u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update") {
      const f = u as ToolCallFields;
      if (this.assistant && !parent) this.assistant.streaming = false;
      // Codex's Guardian reviewing a step: one line on that step (D208).
      if (this.reviews.isReview(f)) {
        this.reviews.take(f);
        this.bump();
        return;
      }
      // Its to-do tool (D573): the list is the chat's plan, or the subagent's own, as a plan
      // update's would be, and the step isn't shown beside it.
      if (this.todoCalls.has(f.toolCallId) || isTodoCall(f)) {
        this.todoCalls.add(f.toolCallId);
        const entries = todoCallEntries(f);
        if (entries && parent) this.subagents.plan(this.subagentOf(parent), entries);
        else if (entries) s.plan.value = entries;
        this.bump();
        return;
      }
      let item = this.tools.get(f.toolCallId);
      if (!item) {
        item = {
          type: "tool",
          id: newId("i"),
          callId: f.toolCallId,
          name: `acp:${f.kind ?? "other"}`,
          args: {},
          status: "running",
        };
        this.tools.set(f.toolCallId, item);
        // A subagent's step shows on its run (D498); the chat keeps the step that launched it.
        if (parent) {
          this.childSteps.set(f.toolCallId, parent);
          this.subagents.addStep(this.subagentOf(parent), item);
        } else {
          s.items.push(item);
          this.reviews.attach(item);
        }
      }
      const args = item.args as Record<string, unknown>;
      // A connector of the agent's own (its Suno, its GitHub): noted for the Connectors card.
      const mcp = mcpToolOf(f);
      if (mcp) {
        args.mcpServer = mcp.server;
        args.mcpTool = mcp.tool;
      }
      if (f.title && item.name === "acp:execute") {
        // `"C:\…\powershell.exe" -Command 'npm run check'` → `npm run check`, tagged PowerShell.
        const pretty = prettyCommand(f.title);
        args.title = pretty.command || f.title;
        if (pretty.shell) args.shell = pretty.shell;
        else delete args.shell;
      } else if (f.title) args.title = f.title;
      if (f.locations?.[0]?.path) {
        args.path = f.locations[0].path;
        // Where in the file (D489): the row opens it there.
        const line = f.locations[0].line;
        if (typeof line === "number" && line > 0) args.line = line;
        else delete args.line;
      }
      // The files it names, read before it changes them (D208: the turn's changed files).
      const ran = f.status === "completed" || f.status === "failed";
      // When it ran (D403): a file no step names is the agent's only if it changed meanwhile.
      // Made for any step this turn hasn't timed yet, a reused id too (D407); one first heard of
      // already finished ran some time before: from the turn's start.
      let window = this.changes.stepWindows.get(f.toolCallId);
      if (!window) {
        window = {
          kind: f.kind ?? "other",
          start: ran ? this.changes.turnStartedAt : Date.now(),
          end: null,
        };
        this.changes.stepWindows.set(f.toolCallId, window);
      }
      if (f.kind) window.kind = f.kind;
      if (ran && window.end === null) window.end = Date.now();
      const named = this.changes.stepPaths.get(f.toolCallId) ?? new Set<string>();
      this.changes.stepPaths.set(f.toolCallId, named);
      for (const loc of f.locations ?? [])
        if (loc.path) {
          this.watch?.note(loc.path, undefined, ran);
          named.add(loc.path);
        }
      for (const c of f.content ?? [])
        if (c.type === "diff" && c.path) {
          this.watch?.note(c.path, c.oldText ?? null, ran);
          named.add(c.path);
        }
      if (f.rawInput !== undefined) args.input = f.rawInput;
      if (!parent) this.links.step(f.toolCallId, subagentLaunch(args.input), ran);
      const wasRunning = item.status === "running";
      if (f.status === "completed") item.status = "done";
      else if (f.status === "failed") item.status = "error";
      else item.status = "running";
      // Done: what it changed shows on its card now, not only after the turn (D223).
      if (wasRunning && ran && named.size && this.watch)
        void this.changes.liveChanges(this.watch, item, [...named]);
      const parts = (f.content ?? []).map((c) =>
        c.type === "content" ? text(c.content) : c.type === "diff" ? `Edit ${c.path}` : "",
      );
      if (parts.some(Boolean)) item.detail = parts.filter(Boolean).join("\n").slice(0, 8000);
      // What the step returned when it sent no content of its own (D489): a command's output,
      // a search's matches.
      else if (ran && !item.detail && f.rawOutput !== undefined) {
        const raw =
          typeof f.rawOutput === "string" ? f.rawOutput : JSON.stringify(f.rawOutput, null, 2);
        if (raw && raw !== "{}" && raw !== "null") item.detail = raw.slice(0, 8000);
      }
      // A terminal the step embeds: its output shows on this step, whichever runs meanwhile.
      for (const c of f.content ?? [])
        if (c.type === "terminal" && c.terminalId) {
          this.terminalSteps.set(c.terminalId, item);
          const output = this.terminals.get(c.terminalId)?.output;
          if (output) s.outputs.set(item.id, output);
        }
      // Pictures a step returns (a screenshot, a connector's image) show in the chat with ids,
      // as the IDE's own agent's do (D489). Each update carries the step's whole content.
      const pictures = (f.content ?? []).flatMap((c) => {
        const block = c.type === "content" ? (c.content as { type?: string }) : null;
        const image =
          block?.type === "image" ? (block as { data?: unknown; mimeType?: unknown }) : null;
        return image && typeof image.data === "string" && image.data
          ? [
              {
                mime: typeof image.mimeType === "string" ? image.mimeType : "image/png",
                data: image.data,
              },
            ]
          : [];
      });
      if (pictures.length && item.media?.length !== pictures.length) {
        item.media = [];
        for (const p of pictures.slice(0, 8))
          item.media.push({
            id: nextImageId(s.items),
            ...p,
            source: typeof args.title === "string" ? args.title : this.config.name,
          });
      }
      if (parent) this.subagents.changed();
      else if (!this.replaying) {
        this.subagents.step(f);
        // An update needn't repeat the step's input: the one kept from its start.
        this.background.step({ ...f, rawInput: args.input }, item.detail ?? "");
      }
      this.lastTool =
        item.status === "running" ? item : this.lastTool === item ? undefined : this.lastTool;
    } else if (u.sessionUpdate === "current_mode_update" && this.client?.modes) {
      // The agent changed its own mode (a plan mode's exit): the next turn picks again. To one
      // that writes without asking while the IDE asks: put back at once.
      const id = (u as { currentModeId?: unknown }).currentModeId;
      if (typeof id === "string") {
        const leftQuiet = this.settings.quietMode !== null && id !== this.settings.quietMode;
        this.client.modes = { ...this.client.modes, current: id };
        // It left its plan mode (the user approved its plan on the agent's own card): the chat
        // is in Agent mode from here, so the mode shown is the one it works in (D489).
        if (leftQuiet && this.inTurn && s.work() === "plan") {
          this.settings.quietMode = null;
          s.setWork("agent");
        }
        if (writesWithoutAsking(this.client.modes, id))
          void this.settings.syncMode().catch(() => {});
      }
      this.bump();
      return;
    } else if (u.sessionUpdate === "config_option_update" && this.client) {
      // The agent changed its model or reasoning level itself (D193).
      const next = this.client.updateSettings((u as { configOptions?: unknown }).configOptions);
      this.settings.publish([
        ...this.settings.shown.filter((s) => s.configId === LAUNCH_SETTING),
        ...next,
      ]);
      return;
    } else if (u.sessionUpdate === "plan") {
      // The agent's plan is the chat's plan (D489): the card under the message, the details'
      // Plan card and /todos show it, updated in place. Before, each update (Claude Code sends
      // one per step) left another "Plan:" notice in the conversation.
      s.plan.value = planEntries((u as { entries?: unknown }).entries);
    }
    this.bump();
  }

  /**
   * `usage_update` (ACP, stable): how full the agent's context is (the chat's meter) and, from
   * some agents (Claude Code), the session's cost so far.
   */
  private onUsage(u: SessionUpdate): void {
    const v = u as { used?: unknown; size?: unknown };
    const used = typeof v.used === "number" && v.used > 0 ? Math.round(v.used) : 0;
    const size = typeof v.size === "number" && v.size > 0 ? Math.round(v.size) : 0;
    const cost = updateCost(u);
    if (cost !== null) {
      this.lastCost = cost;
      // A loaded session's cost so far isn't this chat's next turn.
      if (this.loading) this.costBase = cost;
    }
    if (used && size && !this.loading) {
      this.session.usage.value = { tokens: used, limit: size, estimated: false };
      this.bump();
    }
  }

  /** One usage record for the turn that just ended (D208), and the chat's own totals. */
  private recordTurn(): void {
    const usage = this.client?.lastUsage ?? null;
    const cost =
      this.lastCost !== null && this.costBase !== null
        ? Math.max(0, this.lastCost - this.costBase)
        : null;
    this.costBase = this.lastCost ?? this.costBase;
    const model = this.settings.shown.find((s) => s.category === "model");
    // By model when the agent splits the turn (D223, `_meta.quota.model_usage`: Claude Code's
    // subagents on another model): one record per model, the first carrying the request and the
    // cost; the rows are the fuller count (they include subagents), so they replace `usage`.
    const rows = this.client?.lastModelUsage ?? [];
    if (rows.length > 1) {
      const current = model?.current ?? "";
      const main = Math.max(
        0,
        rows.findIndex((r) => current && (r.model === current || r.model.startsWith(current))),
      );
      const ordered = [rows[main], ...rows.filter((_, i) => i !== main)].filter((r) => !!r);
      for (const [i, r] of ordered.entries())
        recordAgentUsage(this.services, {
          session: this.session.id,
          agent: this.config.name,
          model: r.model,
          usage: r.usage,
          cost: i === 0 ? cost : null,
          ...(i > 0 && { part: true }),
        });
    } else
      recordAgentUsage(this.services, {
        session: this.session.id,
        agent: this.config.name,
        model: model?.current ?? "",
        usage,
        cost,
      });
    const t = this.session.totals.peek();
    this.session.totals.value = {
      requests: t.requests + 1,
      input: t.input + (usage?.input ?? 0),
      cacheRead: t.cacheRead + (usage?.cacheRead ?? 0),
      cacheWrite: t.cacheWrite + (usage?.cacheWrite ?? 0),
      output: t.output + (usage?.output ?? 0),
    };
    if (cost !== null && cost > 0)
      this.session.cost.value =
        Math.round(((this.session.cost.peek() ?? 0) + cost) * 10_000) / 10_000;
  }

  /** The folder the agent's process and session were started in. */
  root: string | null = null;
  /** No folder was open: `root` is the chat's private folder in app data (D208). */
  scratch = false;

  /** Whether the agent was started for this window's folder (`null`: none open). */
  startedFor(folder: string | null): boolean {
    if (!this.root) return true;
    return folder === null ? this.scratch : !this.scratch && samePath(this.root, folder);
  }
  /** Its session was picked up with session/load after a restart (D200). */
  resumed = false;

  /** The start whose process is the agent's now (a mark, compared by identity). */
  private run: object | null = null;

  /** A start under way: callers share it (the model menu, picking the agent, a message). */
  private starting: Promise<void> | null = null;

  private start(): Promise<void> {
    if (this.client && this.acpSession) return Promise.resolve();
    if (!this.starting) {
      const p = this.startNow().finally(() => {
        if (this.starting === p) this.starting = null;
      });
      this.starting = p;
    }
    return this.starting;
  }

  private async startNow(): Promise<void> {
    if (this.client && this.acpSession) return;
    // No folder open: the chat's own folder in app data (D208), where its file requests stay.
    const folder = this.services.workspace.root.peek();
    // A risky folder (Downloads, home, Desktop, temp, a drive root; D213): the user says so before the agent
    // starts there and reads the instruction files it finds (AGENTS.md, CLAUDE.md). D251: every
    // folder of the workspace (it may read any of them).
    const folders = folder ? this.services.workspace.folderPaths() : [];
    for (const each of folders.length ? folders : folder ? [folder] : []) {
      const risk = this.services.trust.risky.riskOf(each);
      if (
        risk &&
        !(await askRiskyAccess(
          this.services,
          this.session.id,
          (req) => this.session.ask(req),
          risk,
          [this.config.command, ...(this.config.args ?? [])].join(" "),
          this.config.name,
        ))
      )
        throw new Error(
          `${this.config.name} wasn't started: ${each} is a risky folder (files from the web can hold instructions for agents). Open a project folder instead, or allow it when asked.`,
        );
    }
    const root = folder ?? (await scratchIpc.dir(chatFolderOwner(this.session.id)));
    if (!folder) setChatFolder(this.session.id, root);
    this.root = root;
    this.scratch = !folder;
    this.stderr = [];
    // This start's process: the exit of one stopped earlier may still arrive.
    const run = {};
    this.run = run;
    this.process = await this.spawn(root, run);
    this.client = new AcpClient(this.process.transport, this.requests.host());
    // npx / uvx fetch the agent's package before it starts: a new version (Claude Code's adapter
    // is large) took over two minutes once, with only "initialize timed out" to show for it (D401).
    const fetcher = packageRunner(this.config.command);
    let slowNotice: string | undefined;
    // The line is about the wait: once the agent answered (or failed, which has its own message)
    // it would read as if the download were still going, under the agent's own work.
    const endSlow = (): void => {
      clearTimeout(slow);
      if (!slowNotice) return;
      const at = this.session.items.findIndex((item) => item.id === slowNotice);
      slowNotice = undefined;
      if (at < 0) return;
      this.session.items.splice(at, 1);
      this.bump();
    };
    const slow = fetcher
      ? setTimeout(() => {
          // Only while a message waits on it (D407): a start for the model menu (prepare) in an
          // idle chat would leave the line in the saved chat.
          if (this.session.status.peek() === "idle") return;
          slowNotice = newId("n");
          this.session.items.push({
            type: "notice",
            id: slowNotice,
            text: `Still starting ${this.config.name}: ${fetcher} is downloading it (a new version can take a few minutes the first time).`,
            tone: "info",
          });
          this.bump();
        }, 15000)
      : undefined;
    try {
      await this.client
        .initialize(product.nameLong, fetcher ? 600000 : 120000, {
          suggestions: this.services.settings.peek<boolean>(SUGGEST_SETTING) !== false,
        })
        .finally(endSlow);
      // After a restart: pick up the agent's own session when it can (D200).
      const saved = this.session.acpResume;
      let resumed = false;
      // Its cost so far: unknown for a loaded session until it says (usage_update), else none.
      this.lastCost = null;
      this.costBase = null;
      if (
        saved &&
        saved.agent === this.config.name &&
        samePath(saved.root, root) &&
        this.client.canLoadSession
      ) {
        // One of the agent's own sessions opened as a new chat (D562): its replay is the chat.
        const showReplay = this.session.acpImport && this.session.items.length === 0;
        this.session.acpImport = false;
        this.loading = !showReplay;
        this.replaying = showReplay;
        try {
          await this.client.loadSession(saved.id, root, await this.ideServers());
          this.acpSession = saved.id;
          resumed = true;
        } catch (err) {
          // Gone (the agent forgot it, or wants a sign-in first): a new session, with a recap.
          // Not for a session opened to be read: there is nothing to go on with.
          if (showReplay) throw err;
        } finally {
          this.loading = false;
          if (this.replaying) this.endReplay();
        }
      }
      if (!this.acpSession)
        try {
          this.acpSession = await this.client.newSession(root, await this.ideServers());
        } catch (err) {
          const method = this.client.authMethods[0];
          if (!method) throw err;
          await this.client.authenticate(method.id);
          this.acpSession = await this.client.newSession(root, await this.ideServers());
        }
      this.session.acpResume = { agent: this.config.name, id: this.acpSession, root };
      // A new session of the agent's has none of the old one's places to rewind to.
      if (!resumed) {
        this.extras.cursors.clear();
        this.session.acpCursors = {};
      }
      this.resumed = resumed;
      if (!resumed) this.costBase = 0;
      this.historyMissing = !resumed && this.session.items.some((i) => i.type === "user");
      this.settings.publish(await this.settings.withLaunchModels(this.client.settings, root));
      await this.settings.applyRemembered();
      this.readQuota();
    } catch (err) {
      const tail = this.stderr.slice(-4).join("\n");
      await this.stop();
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(
        `${this.config.name} didn't start: ${message}${tail ? `\n${tail}` : ""}\n${this.launchLine()}`,
      );
    }
  }

  /** The command line a start that failed names, with what the agent needs. */
  private launchLine(): string {
    return `(${this.config.command} ${(this.config.args ?? []).join(" ")}${this.config.description ? ` — ${this.config.description}` : ""})`;
  }

  /**
   * Starts the agent's program. One that can't be started (not installed, not on PATH) is said
   * as the agent's start failing, with its command line: the host's own words for it are a
   * language server's.
   */
  private async spawn(root: string, run: object): Promise<StdioProcess> {
    try {
      return await startStdioProcess(
        `acp:${this.session.id}`,
        {
          command: this.config.command,
          args: [
            ...expandArgs(this.config.args, root),
            ...(this.config.modelFlag && this.settings.remembered().model
              ? [this.config.modelFlag, this.settings.remembered().model as string]
              : []),
          ],
          cwd: root,
          env: launchEnv(this.config),
          framing: "ndjson",
        },
        {
          stderr: (line) => {
            this.stderr.push(line);
            if (this.stderr.length > 40) this.stderr.shift();
          },
          exit: () => {
            if (this.run !== run) return;
            // What ran inside it went with it: left as running, their rows never ended.
            this.subagents.settle("stopped", true);
            this.background.stopAll();
            this.links.settle(true);
            this.quotaReader?.dispose();
            this.quotaReader = undefined;
            this.client?.dispose();
            this.client = undefined;
            this.acpSession = undefined;
          },
        },
      );
    } catch (err) {
      const message = (err instanceof Error ? err.message : String(err)).replace(
        /^language server error: /,
        "",
      );
      throw new Error(`${this.config.name} didn't start: ${message}\n${this.launchLine()}`);
    }
  }

  /** The replay is over: what it wrote is a finished conversation. */
  private endReplay(): void {
    this.replaying = false;
    this.replayUser = undefined;
    // The replayed launches are over: none of them is a later subagent's.
    this.links = new ChildLinks();
    for (const item of this.session.items) {
      if (item.type === "assistant") item.streaming = false;
      else if (item.type === "tool" && item.status === "running") item.status = "done";
    }
    this.assistant = undefined;
    this.lastTool = undefined;
    this.bump();
  }

  /**
   * The agent's plan usage (D482), when it reports any: read once it runs and after each turn
   * (it also pushes changes), and on demand by the Usage page while it runs. Never waited for.
   */
  private readQuota(): void {
    const client = this.client;
    if (!client?.reportsQuota) return;
    this.quotaReader ??= registerQuotaReader(this.config.name, () => client.quotaStatus());
    void client
      .quotaStatus()
      .then((snapshot) => {
        if (snapshot) noteQuota(this.services, this.config.name, snapshot);
      })
      .catch(() => {});
  }

  /** A message as the agent takes it: its context first, its text, its images when it can. */
  private blocks(
    text: string,
    context: readonly string[],
    images: readonly string[],
  ): ContentBlock[] {
    const blocks: ContentBlock[] = [
      ...context.map((c) => ({ type: "text" as const, text: c })),
      { type: "text", text },
    ];
    if (images.length && this.client?.promptCapabilities.image)
      for (const data of images) blocks.push({ type: "image", mimeType: "image/png", data });
    else if (images.length)
      blocks.push({
        type: "text",
        text: `(${images.length} image(s) attached; ${this.config.name} can't take images.)`,
      });
    return blocks;
  }

  /**
   * Whether a message can join the turn that is running (D591): the agent says it takes one,
   * and its prompt is out. Not while it starts, nor between turns.
   */
  get canSteer(): boolean {
    return this.inTurn && !!this.acpSession && this.client?.canSteer === true;
  }

  /**
   * Hands the running turn a message; the agent reads it at its next step. True once it has
   * it. False when it couldn't take it (no turn any more, or it failed): nothing was used up,
   * and the message goes as the next one instead.
   */
  async steer(
    text: string,
    extra: { context?: readonly string[]; images?: readonly string[] } = {},
  ): Promise<boolean> {
    const client = this.client;
    const session = this.acpSession;
    if (!client || !session || !this.canSteer) return false;
    const outcome = await client.steer(
      session,
      this.blocks(text, extra.context ?? [], extra.images ?? []),
    );
    return outcome === "injected";
  }

  /**
   * Sends a message: its text, the context that goes with it (attached files and pastes, as
   * text, which every agent takes) and images when the agent takes them (D160).
   */
  async prompt(
    text: string,
    extra: {
      context?: readonly string[];
      images?: readonly string[];
      /** The chat so far, sent when the agent started without it (a restart, no session/load). */
      history?: string;
      /** The model of this turn's agent (D288); unset: the one remembered for the agent. */
      model?: string | undefined;
    } = {},
  ): Promise<void> {
    await this.start();
    // Stop pressed while it was starting (npx, a first run can take seconds): nothing is sent
    // (D244; cancel() had no session to cancel yet).
    if (this.session.cancelled) throw new Error("Stopped.");
    if (!this.client || !this.acpSession) throw new Error(`${this.config.name} isn't running.`);
    this.assistant = undefined;
    this.lastTool = undefined;
    const recap =
      this.historyMissing && extra.history?.trim()
        ? [`Earlier in this conversation (you were restarted):\n${extra.history.trim()}`]
        : [];
    this.historyMissing = false;
    const blocks = this.blocks(text, [...recap, ...(extra.context ?? [])], extra.images ?? []);
    // The mode first: one that can't be made to ask ends the turn here, before anything starts.
    await this.settings.syncMode();
    await this.syncModel(extra.model).catch(() => {});
    if (this.session.cancelled) throw new Error("Stopped.");
    // The folder before the turn, to find the files the agent writes itself (D208). A private
    // folder holds nothing of the user's: nothing to review there.
    // Work of its own that was still going: settled first, so its changes aren't this turn's.
    clearTimeout(this.quietTimer);
    await this.endBetween();
    this.changes.acpWrites.clear();
    this.changes.stepPaths.clear();
    this.changes.stepWindows.clear();
    this.terminalSteps.clear();
    this.changes.turnStartedAt = Date.now();
    const watch =
      this.scratch || !this.root
        ? null
        : new TurnWatch(this.services, this.root, (p) => this.changes.writtenThroughAcp(p));
    const earlier = new Set(this.tools.values());
    await watch?.start();
    this.watch = watch;
    // Review edits or the command setting changed mid-turn: the agent's mode follows at once.
    const resync = () => void this.settings.syncMode().catch(() => {});
    const settingsSub = this.services.settings.model.onDidChange((keys) => {
      if (keys.includes("agent.runCommands")) resync();
    });
    let firstRun = true;
    const autoApplySub = effect(() => {
      this.session.autoApply.value;
      if (!firstRun) resync();
      firstRun = false;
      return undefined;
    });
    let stop = "failed";
    let failure: { error: unknown } | null = null;
    this.inTurn = true;
    clearTimeout(this.quietTimer);
    // The place the agent announces as it takes this prompt is this message's (D562).
    const asked = this.session.items.findLast((it) => it.type === "user");
    this.extras.cursors.sent(asked?.type === "user" ? asked.id : null);
    try {
      stop = await this.client.prompt(this.acpSession, blocks);
      this.recordTurn();
      this.readQuota();
    } catch (error) {
      // Settled below like any turn's end: its steps were left "running" for good before.
      failure = { error };
    } finally {
      this.inTurn = false;
      this.extras.cursors.turnEnded();
      this.extras.settle();
      settingsSub.dispose();
      autoApplySub.dispose();
      this.watch = null;
      this.reviews.endTurn();
      if (watch) {
        this.session.gathering.value = true;
        try {
          await this.changes.collectChanges(watch, earlier).catch(() => {});
        } finally {
          this.session.gathering.value = false;
        }
      }
      watch?.dispose();
    }
    const last = this.assistant as Extract<Item, { type: "assistant" }> | undefined;
    if (last) last.streaming = false;
    // Its process ended under the turn (a crash, or Stop ending one that didn't answer).
    const gone = failure !== null && !this.client;
    const cut = stop === "cancelled" || failure !== null;
    for (const item of this.tools.values())
      if (item.status === "running") item.status = cut ? "error" : "done";
    this.subagents.settle(
      stop === "cancelled" || gone ? "stopped" : failure ? "failed" : "done",
      stop === "cancelled" || gone,
    );
    this.links.settle(stop === "cancelled" || gone);
    if (failure) {
      this.bump();
      if (!gone || this.session.cancelled) throw failure.error;
      const tail = this.stderr.slice(-4).join("\n");
      throw new Error(
        `${this.config.name} stopped running before it finished its answer.${tail ? `\n${tail}` : ""}`,
      );
    }
    if (stop === "max_tokens" || stop === "refusal" || stop === "max_turn_requests")
      this.session.items.push({
        type: "notice",
        id: newId("n"),
        text: `${this.config.name} stopped: ${stop.replace(/_/g, " ")}.`,
        tone: "info",
      });
    this.bump();
  }

  /**
   * Makes the agent's own session forget everything from a place on (D562): what editing or
   * retrying a message needs, without starting the agent over. Files are the IDE's checkpoints'
   * to put back. False when it can't (the caller starts it over with a recap, as before).
   */
  async rewindTo(cursorId: string): Promise<boolean> {
    try {
      await this.start();
    } catch {
      return false;
    }
    // Started without its old session: there is nothing to rewind in a new one.
    const mine = this.session.acpResume;
    if (!this.client || !this.acpSession || mine?.id !== this.acpSession) return false;
    if (this.historyMissing) return false;
    clearTimeout(this.quietTimer);
    await this.endBetween();
    if (!(await this.client.rewind(this.acpSession, cursorId))) return false;
    // What it was doing is over with the turns it forgot.
    this.assistant = undefined;
    this.lastTool = undefined;
    this.subagents.settle("stopped", true);
    this.extras.cursors.keep(
      new Set(this.session.items.flatMap((it) => (it.type === "user" ? [it.id] : []))),
    );
    this.session.acpCursors = this.extras.cursors.toJSON();
    return true;
  }

  /**
   * A copy of the agent's own session for a fork of the chat (D562): up to the message before
   * `beforeMessage` (one of the user's), or all of it. Null when the agent can't, or has no
   * place for that message: the fork then starts the agent with a recap, as before.
   */
  async forkAt(
    beforeMessage: string | null,
  ): Promise<{ agent: string; id: string; root: string } | null> {
    if (!this.client || !this.acpSession || !this.root || this.inTurn || this.between) return null;
    const cursor = beforeMessage ? this.extras.cursors.get(beforeMessage) : null;
    if (beforeMessage && !cursor) return null;
    const id = await this.client.forkSession(this.acpSession, this.root, cursor);
    return id ? { agent: this.config.name, id, root: this.root } : null;
  }

  /** The agent's saved sessions for this folder, newest first (D562); [] when it lists none. */
  async savedSessions(): Promise<import("../../core/acp/sessionUpdates").AgentSessionInfo[]> {
    await this.start();
    if (!this.client) return [];
    return this.client.listSessions(this.scratch ? null : this.root || null);
  }

  /** Starts the agent without a message, so its models are known before the first one (D193). */
  async prepare(): Promise<void> {
    await this.start();
  }

  /** The model for the turn about to run (D288): `AgentSettings.syncModel`. */
  syncModel(id?: string): Promise<void> {
    return this.settings.syncModel(id);
  }

  /** Picks the agent's model (or reasoning level); remembered for its next sessions. */
  setSetting(category: AcpSetting["category"], value: string, remember = true): Promise<void> {
    return this.settings.setSetting(category, value, remember);
  }

  /** Started over with another launch model: the agent's own memory of the chat is gone. */
  lostContext = false;

  cancel(): void {
    if (this.client && this.acpSession) this.client.cancel(this.acpSession);
    for (const id of this.terminals.keys()) void execIpc.cancel(id).catch(() => {});
  }

  /** Whether this chat's agent got the IDE's tools (D211), for ide://agent/session. */
  ideTools: "on" | "off" | "unsupported" = "off";

  /**
   * The IDE's own MCP server for the agent's session (D211): terminals, editors, diagnostics, git
   * and every agent-visible command, the tools the built-in agent has. Only for agents that take
   * HTTP MCP servers; calls run under the permission policy (writes ask). Off with
   * `agent.externalAgents.ideTools: false`.
   */
  private async ideServers(): Promise<AcpMcpServer[]> {
    ideToolsTransport.delete(this.session.id);
    if (this.services.settings.peek<boolean>("agent.externalAgents.ideTools") === false) {
      this.ideTools = "off";
      return [];
    }
    if (!this.client) {
      this.ideTools = "unsupported";
      return [];
    }
    // An agent that takes only stdio MCP servers (every ACP agent does) gets the IDE's own
    // executable as a proxy to the same server (D223).
    const http = this.client.mcpHttp;
    const proxy = http ? null : await mcpIpc.stdioProxy().catch(() => null);
    if (!http && !proxy) {
      this.ideTools = "unsupported";
      return [];
    }
    // Its calls are this chat's (D419): questions show here, under this chat's access mode.
    const lent = await mcpAgentAccess.acquire(`acp:${this.session.id}`, {
      agent: this.config.name,
      session: this.session.id,
    });
    if (!lent) {
      this.ideTools = "off";
      return [];
    }
    this.ideTools = "on";
    ideToolsTransport.set(this.session.id, http ? "http" : "stdio");
    return [ideMcpServer(lent, product.nameShort, proxy)];
  }

  async stop(): Promise<void> {
    mcpAgentAccess.release(`acp:${this.session.id}`);
    this.ideTools = "off";
    ideToolsTransport.delete(this.session.id);
    this.subagents.settle("stopped", true);
    this.background.stopAll();
    this.quotaReader?.dispose();
    this.quotaReader = undefined;
    this.client?.dispose();
    this.client = undefined;
    this.acpSession = undefined;
    // The agent's terminals (a dev server it started) would run on for up to an hour.
    for (const id of this.terminals.keys()) void execIpc.cancel(id).catch(() => {});
    this.terminals.clear();
    await this.process?.stop();
    this.process = undefined;
  }
}

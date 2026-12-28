// A minimal Agent Client Protocol client (agentclientprotocol.com, v1) over a JSON-RPC connection:
// the IDE is the client, an external agent (Claude Code, Gemini CLI, Codex…) runs as a subprocess.
// The host supplies what the agent may ask for: permission prompts, file reads/writes (the IDE's
// changeset) and terminals. DOM-free; tested with an in-memory agent.

import { RpcConnection, type Transport } from "../lsp/jsonrpc";
import { ASYNC_TASK_STOP, ASYNC_TASKS_META } from "./backgroundCommands";
import { DIALECT_META, DIALECT_NOTIFICATIONS, dialectUpdates } from "./dialects";
import { type AgentTurnUsage, type ModelTurnUsage, promptModelUsage, promptUsage } from "./display";
import { type AcpModes, parseModes } from "./modes";
import {
  type AgentSessionInfo,
  parseSessionAbilities,
  parseSessionList,
  type SessionAbilities,
  sessionCapabilities,
} from "./sessionUpdates";

/** An MCP server handed to the agent with its session (ACP `McpServer`: stdio, or HTTP when the
 * agent advertises `mcpCapabilities.http`). */
export type AcpMcpServer =
  | { name: string; command: string; args: string[]; env: { name: string; value: string }[] }
  | { type: "http"; name: string; url: string; headers: { name: string; value: string }[] };

export const ACP_PROTOCOL_VERSION = 1;

/** The request that hands a running turn a message (D591). */
export const STEERING_METHOD = "_session/steering";
/**
 * How long a steer may take to be answered. The agent answers once it has the message, not
 * once it has read it; one that never answers must not hold the message for good.
 */
const STEER_TIMEOUT_MS = 30_000;

export type SteerOutcome = "injected" | "idle" | "failed";

function steeringSupported(meta: unknown): boolean {
  const steering = (meta as { steering?: unknown } | null | undefined)?.steering;
  return (steering as { supported?: unknown } | null | undefined)?.supported === true;
}

/**
 * What the agent said of a steer. "startedNewTurn" is not asked for and would be a turn no
 * prompt of ours owns: it still has the message, so it counts as taken.
 */
export function steerOutcome(outcome: unknown): SteerOutcome {
  if (outcome === "injected" || outcome === "startedNewTurn") return "injected";
  if (outcome === "promptRequired") return "idle";
  return "failed";
}

export type ContentBlock =
  | { type: "text"; text: string }
  | { type: "resource_link"; uri: string; name: string }
  | { type: string; [key: string]: unknown };

export type ToolCallContent =
  | { type: "content"; content: ContentBlock }
  | { type: "diff"; path: string; oldText?: string | null; newText: string }
  | { type: "terminal"; terminalId: string };

export interface ToolCallFields {
  toolCallId: string;
  title?: string;
  kind?: string;
  status?: "pending" | "in_progress" | "completed" | "failed";
  content?: ToolCallContent[];
  locations?: { path: string; line?: number | null }[];
  rawInput?: unknown;
  rawOutput?: unknown;
}

export type SessionUpdate =
  | {
      sessionUpdate: "agent_message_chunk" | "agent_thought_chunk" | "user_message_chunk";
      content: ContentBlock;
    }
  | ({ sessionUpdate: "tool_call" | "tool_call_update" } & ToolCallFields)
  | { sessionUpdate: "plan"; entries: { content: string; priority?: string; status?: string }[] }
  | { sessionUpdate: string; [key: string]: unknown };

export interface PermissionOption {
  optionId: string;
  name: string;
  kind: "allow_once" | "allow_always" | "reject_once" | "reject_always";
}

export interface AcpHost {
  update(sessionId: string, update: SessionUpdate): void;
  /** The agent's plan usage changed (`quota/status_update`, a draft of the protocol; quota.ts). */
  quota?(snapshot: unknown): void;
  requestPermission(params: {
    sessionId: string;
    toolCall: ToolCallFields;
    options: PermissionOption[];
  }): Promise<{ outcome: "selected"; optionId: string } | { outcome: "cancelled" }>;
  readTextFile(params: {
    sessionId: string;
    path: string;
    line?: number | null;
    limit?: number | null;
  }): Promise<string>;
  writeTextFile(params: { sessionId: string; path: string; content: string }): Promise<void>;
  createTerminal(params: {
    sessionId: string;
    command: string;
    args?: string[];
    cwd?: string | null;
    env?: { name: string; value: string }[];
    outputByteLimit?: number | null;
  }): Promise<string>;
  terminalOutput(id: string): {
    output: string;
    truncated: boolean;
    exitStatus: { exitCode: number | null; signal: string | null } | null;
  };
  waitForTerminalExit(id: string): Promise<{ exitCode: number | null; signal: string | null }>;
  killTerminal(id: string): void;
  releaseTerminal(id: string): void;
}

/** One value of an agent's setting (a model, a reasoning level). */
export interface AcpChoice {
  id: string;
  name: string;
  description?: string;
  /** The group it is listed under (ACP option groups, e.g. a provider). */
  group?: string;
}

/**
 * A setting the agent offers for its session (D193): its model or its reasoning level. ACP's
 * session config options (`configOptions`, changed with `session/set_config_option`), or the older
 * `models` list (`session/set_model`), for agents that only have that (`configId` null).
 */
export interface AcpSetting {
  configId: string | null;
  name: string;
  category: "model" | "thought_level";
  current: string | null;
  options: AcpChoice[];
}

/** A choice's label: its name without "(recommended)" (the menu marks nothing that way). */
function choiceName(name: unknown, id: string): string {
  const text = typeof name === "string" && name.trim() ? name : id;
  return text.replace(/\s*\((recommended|default)\)\s*$/i, "").trim() || id;
}

/** The model and reasoning settings in a `session/new` (or `set_config_option`) answer. */
export function parseSettings(r: unknown): AcpSetting[] {
  const out: AcpSetting[] = [];
  const o = (r ?? {}) as { configOptions?: unknown; models?: unknown };
  if (Array.isArray(o.configOptions))
    for (const raw of o.configOptions) {
      const c = raw as {
        id?: unknown;
        name?: unknown;
        category?: unknown;
        type?: unknown;
        currentValue?: unknown;
        options?: unknown;
      };
      if (c?.type !== "select" || typeof c.id !== "string" || !Array.isArray(c.options)) continue;
      if (c.category !== "model" && c.category !== "thought_level") continue;
      const options: AcpChoice[] = [];
      const value = (v: unknown, group?: string) => {
        const x = v as { value?: unknown; name?: unknown; description?: unknown };
        if (typeof x?.value !== "string") return;
        options.push({
          id: x.value,
          name: choiceName(x.name, x.value),
          ...(typeof x.description === "string" && x.description && { description: x.description }),
          ...(group && { group }),
        });
      };
      for (const entry of c.options) {
        const g = entry as { group?: unknown; name?: unknown; options?: unknown };
        if (Array.isArray(g?.options))
          for (const v of g.options) value(v, typeof g.name === "string" ? g.name : undefined);
        else value(entry);
      }
      if (!options.length) continue;
      out.push({
        configId: c.id,
        name: typeof c.name === "string" && c.name ? c.name : c.category,
        category: c.category,
        current: typeof c.currentValue === "string" ? c.currentValue : null,
        options,
      });
    }
  // The older, unstable `models` field: used only when no config option names the model.
  const m = o.models as { availableModels?: unknown; currentModelId?: unknown } | undefined;
  if (!out.some((s) => s.category === "model") && Array.isArray(m?.availableModels)) {
    const options = m.availableModels.flatMap((raw) => {
      const x = raw as { modelId?: unknown; name?: unknown; description?: unknown };
      if (typeof x?.modelId !== "string") return [];
      return [
        {
          id: x.modelId,
          name: choiceName(x.name, x.modelId),
          ...(typeof x.description === "string" && x.description && { description: x.description }),
        },
      ];
    });
    if (options.length)
      out.unshift({
        configId: null,
        name: "Model",
        category: "model",
        current: typeof m.currentModelId === "string" ? m.currentModelId : null,
        options,
      });
  }
  return out;
}

/** A slash command the agent offers (`available_commands_update`, D200). */
export interface AcpCommand {
  name: string;
  description: string;
  /** What to type after it, when it takes input. */
  hint?: string;
}

/** The commands in an `available_commands_update` (names without the slash). */
export function parseAvailableCommands(update: unknown): AcpCommand[] {
  const list = (update as { availableCommands?: unknown })?.availableCommands;
  if (!Array.isArray(list)) return [];
  const out: AcpCommand[] = [];
  for (const raw of list) {
    const c = raw as { name?: unknown; description?: unknown; input?: { hint?: unknown } | null };
    const name = typeof c?.name === "string" ? c.name.replace(/^\//, "").trim() : "";
    if (!name || /\s/.test(name) || out.some((x) => x.name === name)) continue;
    out.push({
      name,
      description: typeof c.description === "string" ? c.description : "",
      ...(typeof c.input?.hint === "string" && c.input.hint && { hint: c.input.hint }),
    });
  }
  return out;
}

export interface AuthMethod {
  id: string;
  name: string;
  description?: string;
}

export class AcpClient {
  readonly connection: RpcConnection;
  authMethods: AuthMethod[] = [];
  agentName = "";

  constructor(transport: Transport, host: AcpHost) {
    const c = new RpcConnection(transport);
    this.connection = c;
    c.onNotification("session/update", (p) => {
      const { sessionId, update } = p as { sessionId: string; update: SessionUpdate };
      if (update && typeof update === "object") host.update(sessionId, update);
    });
    c.onNotification("quota/status_update", (p) => host.quota?.(p));
    // What two agents send beside the protocol's own updates (D574), as updates.
    for (const method of DIALECT_NOTIFICATIONS)
      c.onNotification(method, (p) => {
        if (method === "opencode/session/child_update") this.reportsChildren = true;
        const told = dialectUpdates(method, p);
        for (const update of told?.updates ?? [])
          host.update(told?.sessionId ?? "", update as SessionUpdate);
      });
    c.onRequest("session/request_permission", (p) =>
      host
        .requestPermission(p as Parameters<AcpHost["requestPermission"]>[0])
        .then((outcome) => ({ outcome })),
    );
    c.onRequest("fs/read_text_file", async (p) => ({
      content: await host.readTextFile(p as Parameters<AcpHost["readTextFile"]>[0]),
    }));
    c.onRequest("fs/write_text_file", async (p) => {
      await host.writeTextFile(p as Parameters<AcpHost["writeTextFile"]>[0]);
      return {};
    });
    c.onRequest("terminal/create", async (p) => ({
      terminalId: await host.createTerminal(p as Parameters<AcpHost["createTerminal"]>[0]),
    }));
    c.onRequest("terminal/output", (p) =>
      host.terminalOutput((p as { terminalId: string }).terminalId),
    );
    c.onRequest("terminal/wait_for_exit", (p) =>
      host.waitForTerminalExit((p as { terminalId: string }).terminalId),
    );
    c.onRequest("terminal/kill", (p) => {
      host.killTerminal((p as { terminalId: string }).terminalId);
      return {};
    });
    c.onRequest("terminal/release", (p) => {
      host.releaseTerminal((p as { terminalId: string }).terminalId);
      return {};
    });
  }

  /**
   * The agent tells of its subagents in notifications of their own, their end too (OpenCode,
   * D574): one started to run on is over when the agent says so, not when it pauses.
   */
  reportsChildren = false;

  /** What the agent takes in a prompt besides text (images, embedded files). */
  promptCapabilities: { image?: boolean; embeddedContext?: boolean } = {};
  /** The agent can pick up an earlier session (`session/load`, D200). */
  canLoadSession = false;
  /** The agent takes HTTP MCP servers in session/new (`mcpCapabilities.http`, D211). */
  mcpHttp = false;
  /** The agent reports its plan usage (`agentCapabilities.quota`, a draft of the protocol). */
  reportsQuota = false;

  /** What the agent can do with its sessions (fork, list, resume, rename; D562). */
  sessions: SessionAbilities = {
    fork: false,
    list: false,
    resume: false,
    title: false,
    close: false,
  };

  /**
   * `timeoutMs`: longer for an agent a package runner fetches first (npx, D401). `suggestions`:
   * the agent may predict the user's next prompt (a model request a turn; a setting, D562).
   */
  async initialize(
    clientName: string,
    timeoutMs = 120000,
    options: { suggestions?: boolean } = {},
  ): Promise<void> {
    const r = await this.connection.request<{
      protocolVersion?: number;
      authMethods?: AuthMethod[];
      agentInfo?: { name?: string; title?: string };
      agentCapabilities?: {
        promptCapabilities?: { image?: boolean; embeddedContext?: boolean };
        loadSession?: boolean;
        mcpCapabilities?: { http?: boolean; sse?: boolean };
        quota?: unknown;
        _meta?: unknown;
      };
      _meta?: unknown;
    }>(
      "initialize",
      {
        protocolVersion: ACP_PROTOCOL_VERSION,
        clientCapabilities: {
          fs: { readTextFile: true, writeTextFile: true },
          terminal: true,
          // Several plans by id (`plan_update`), and the session updates of sessionUpdates.ts
          // (D562). An agent that knows none of these ignores them.
          plan: {},
          session: sessionCapabilities({ suggestions: options.suggestions === true }),
          // An agent that reports its own background tasks does to a client that says so (D525);
          // a subagent's own words come with its steps (D562).
          // And what OpenCode and Copilot send only when asked (D574, dialects.ts).
          _meta: { ...ASYNC_TASKS_META, "subagent-transcript": true, ...DIALECT_META },
        },
        clientInfo: { name: clientName, version: "1" },
      },
      { timeoutMs },
    );
    this.authMethods = r?.authMethods ?? [];
    this.promptCapabilities = r?.agentCapabilities?.promptCapabilities ?? {};
    this.canLoadSession = r?.agentCapabilities?.loadSession === true;
    this.mcpHttp = r?.agentCapabilities?.mcpCapabilities?.http === true;
    const quota = r?.agentCapabilities?.quota;
    this.reportsQuota = typeof quota === "object" && quota !== null;
    this.agentName = r?.agentInfo?.title ?? r?.agentInfo?.name ?? "";
    this.sessions = parseSessionAbilities(r?.agentCapabilities);
    this.canSteer = steeringSupported(r?._meta) || steeringSupported(r?.agentCapabilities?._meta);
  }

  /**
   * Whether the agent takes a message into a turn that is running (`_session/steering`, D591:
   * what Claude Code's and Codex's adapters ship ahead of the standard; `_meta.steering` of its
   * `initialize` answer says so).
   */
  canSteer = false;

  /**
   * Hands the agent a message while its turn runs. "injected": it joined the turn, and the
   * agent reads it at its next step. "idle": no turn could take it and nothing was used up
   * (asked for with `idleBehavior`, so the agent never starts a turn of its own here: the
   * client's own `session/prompt` owns a turn's end, its usage and its errors). "failed": it
   * could not be handed over; the message is still the caller's to send.
   */
  async steer(sessionId: string, prompt: ContentBlock[]): Promise<SteerOutcome> {
    if (!this.canSteer) return "failed";
    try {
      const r = await this.connection.request<{ outcome?: unknown } | null>(
        STEERING_METHOD,
        { sessionId, prompt, _meta: { steering: { idleBehavior: "promptRequired" } } },
        { timeoutMs: STEER_TIMEOUT_MS },
      );
      return steerOutcome(r?.outcome);
    } catch {
      return "failed";
    }
  }

  /**
   * Makes the agent forget everything from a cursor on (`session/rewind`, D562). False when it
   * can't (no such request, an old cursor, a place before its last compaction).
   */
  async rewind(sessionId: string, cursorId: string): Promise<boolean> {
    try {
      const r = await this.connection.request<{ rewound?: boolean } | null>(
        "session/rewind",
        { sessionId, cursorId },
        { timeoutMs: 60000 },
      );
      return r?.rewound !== false;
    } catch {
      return false;
    }
  }

  /**
   * A copy of a session that goes its own way (`session/fork`), from a cursor when given. The
   * new session's id; it is open on this connection, so it is closed again when the agent can.
   */
  async forkSession(
    sessionId: string,
    cwd: string,
    cursorId: string | null,
    mcpServers: AcpMcpServer[] = [],
  ): Promise<string | null> {
    if (!this.sessions.fork) return null;
    try {
      const r = await this.connection.request<{ sessionId?: string }>(
        "session/fork",
        { sessionId, cwd, mcpServers, ...(cursorId && { cursorId }) },
        { timeoutMs: 120000 },
      );
      const id =
        typeof r?.sessionId === "string" && r.sessionId && r.sessionId !== sessionId
          ? r.sessionId
          : null;
      // Waited for: a close that came after the fork was opened again would close that.
      if (id && this.sessions.close)
        await this.connection
          .request("session/close", { sessionId: id }, { timeoutMs: 20000 })
          .catch(() => {});
      return id;
    } catch {
      return null;
    }
  }

  /** The agent's saved sessions (`session/list`), newest pages first; at most `pages` pages. */
  async listSessions(cwd: string | null, pages = 3): Promise<AgentSessionInfo[]> {
    if (!this.sessions.list) return [];
    const out: AgentSessionInfo[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < pages; page++) {
      let r: unknown;
      try {
        r = await this.connection.request(
          "session/list",
          { ...(cwd && { cwd }), ...(cursor && { cursor }) },
          { timeoutMs: 30000 },
        );
      } catch (err) {
        // A later page failing leaves the ones already read.
        if (page === 0) throw err;
        break;
      }
      const { sessions, next } = parseSessionList(r);
      for (const s of sessions) if (!out.some((x) => x.id === s.id)) out.push(s);
      if (!next || !sessions.length) break;
      cursor = next;
    }
    return out;
  }

  /** Names a session of the agent's (`session/set_title`). */
  async setSessionTitle(sessionId: string, title: string): Promise<boolean> {
    if (!this.sessions.title) return false;
    try {
      await this.connection.request(
        "session/set_title",
        { sessionId, title },
        { timeoutMs: 20000 },
      );
      return true;
    } catch {
      return false;
    }
  }

  /** The agent's plan usage now (`quota/status`); null when it doesn't report any. */
  async quotaStatus(): Promise<unknown> {
    if (!this.reportsQuota) return null;
    return this.connection.request("quota/status", {}, { timeoutMs: 20000 });
  }

  /**
   * Stops one background task the agent reported (D525). False when the agent says it didn't,
   * or doesn't know the request.
   */
  async stopAsyncTask(sessionId: string, asyncTaskId: string): Promise<boolean> {
    try {
      const r = await this.connection.request<{ stopped?: boolean }>(
        ASYNC_TASK_STOP,
        { sessionId, asyncTaskId },
        { timeoutMs: 20000 },
      );
      return r?.stopped === true;
    } catch {
      return false;
    }
  }

  authenticate(methodId: string): Promise<unknown> {
    return this.connection.request("authenticate", { methodId }, { timeoutMs: 600000 });
  }

  async newSession(cwd: string, mcpServers: AcpMcpServer[] = []): Promise<string> {
    const r = await this.connection.request<{ sessionId: string }>(
      "session/new",
      { cwd, mcpServers },
      { timeoutMs: 120000 },
    );
    if (!r?.sessionId) throw new Error("The agent didn't start a session.");
    this.settings = parseSettings(r);
    this.modes = parseModes(r);
    return r.sessionId;
  }

  /**
   * Picks up an earlier session after a restart (D200): the agent replays the conversation as
   * session/update notifications before it answers (the host decides what to do with them).
   */
  async loadSession(
    sessionId: string,
    cwd: string,
    mcpServers: Parameters<AcpClient["newSession"]>[1] = [],
  ): Promise<void> {
    const r = await this.connection.request<unknown>(
      "session/load",
      { sessionId, cwd, mcpServers },
      { timeoutMs: 120000 },
    );
    this.settings = parseSettings(r);
    this.modes = parseModes(r);
  }

  /** The session's modes (D227), as the agent last reported them; null when it has none. */
  modes: AcpModes | null = null;

  /** Switches the session's mode (`session/set_mode`). */
  async setMode(sessionId: string, modeId: string): Promise<void> {
    await this.connection.request("session/set_mode", { sessionId, modeId });
    if (this.modes) this.modes = { ...this.modes, current: modeId };
  }

  /** The session's model and reasoning settings, as the agent last reported them (D193). */
  settings: AcpSetting[] = [];

  /** Changes a setting; the agent's answer (all settings) replaces `settings`. */
  async setSetting(sessionId: string, setting: AcpSetting, value: string): Promise<AcpSetting[]> {
    if (setting.configId === null) {
      await this.connection.request("session/set_model", { sessionId, modelId: value });
      this.settings = this.settings.map((s) => (s === setting ? { ...s, current: value } : s));
    } else {
      const r = await this.connection.request("session/set_config_option", {
        sessionId,
        configId: setting.configId,
        value,
      });
      const next = parseSettings(r);
      // An agent that answers without the list: only this value changed.
      this.settings = next.length
        ? this.mergeLegacy(next)
        : this.settings.map((s) =>
            s.configId === setting.configId ? { ...s, current: value } : s,
          );
    }
    return this.settings;
  }

  /** `config_option_update`: the agent changed its settings itself. */
  updateSettings(configOptions: unknown): AcpSetting[] {
    this.settings = this.mergeLegacy(parseSettings({ configOptions }));
    return this.settings;
  }

  /** Config options don't carry the older model list: keep it when they name no model. */
  private mergeLegacy(next: AcpSetting[]): AcpSetting[] {
    const legacy = this.settings.find((s) => s.configId === null);
    return legacy && !next.some((s) => s.category === "model") ? [legacy, ...next] : next;
  }

  /** The tokens the last turn used, when the agent said (D208: `usage` in its answer). */
  lastUsage: AgentTurnUsage | null = null;
  /** The last turn's tokens by model (`_meta.quota.model_usage`, D223), when the agent said. */
  lastModelUsage: ModelTurnUsage[] = [];

  /** Resolves with the stop reason when the agent's turn ends. */
  async prompt(sessionId: string, prompt: ContentBlock[]): Promise<string> {
    this.lastUsage = null;
    this.lastModelUsage = [];
    const r = await this.connection.request<{ stopReason?: string }>("session/prompt", {
      sessionId,
      prompt,
    });
    this.lastUsage = promptUsage(r);
    this.lastModelUsage = promptModelUsage(r);
    return r?.stopReason ?? "end_turn";
  }

  cancel(sessionId: string): void {
    this.connection.notify("session/cancel", { sessionId });
  }

  dispose(): void {
    this.connection.dispose();
  }
}

// The chat's details panel (D231, after Claude Code's desktop app): what the panel shows, gathered
// from the session (environment, context window, changes, background work, plan) for the view
// (view/details.ts) and for `ide://agent/details`; `agent.toggleDetails`; the folded cards and
// "hidden" kept in the global state. The layout math and the context split are in
// core/agent/chatDetails.ts (DOM-free, tested).

import { type UsedConnector, usedConnectors } from "../../core/acp/display";
import {
  AUTO_COMPACT_CHOICES,
  autoCompactPercent,
  autoCompactTokens,
  type ContextBreakdown,
  chatChanges,
  contextBreakdown,
  conversationSizes,
  DETAILS_CARDS,
  type DetailsCard,
  type DetailsLayout,
  detailsSetting,
  moveCard,
  parseTokenCount,
  promptPartsOf,
  type SizedItem,
  sanitizeChatChoices,
  sanitizeFolded,
  sanitizeOrder,
  toolSizes,
  untilAutoCompact,
  withChatChoice,
} from "../../core/agent/chatDetails";
import { findCustomMode } from "../../core/agent/chatModes";
import type { HelperState } from "../../core/agent/isolatedHelpers";
import { describeRepeat } from "../../core/agent/schedules";
import { type Disposable, type DisposableStore, toDisposable } from "../../core/lifecycle/index";
import { basename, samePath } from "../../core/paths/index";
import { product } from "../../core/product";
import { type ReadonlySignal, signal, untracked } from "../../core/reactive/index";
import { s } from "../../core/schema/index";
import { sizeLabel } from "../../core/storage/report";
import type { WorkbenchServices } from "../../workbench/services";
import { locationLabel } from "../../workbench/workspace";
import { storageWarning } from "../storage/status";
import { backgroundProcesses } from "./backgroundProcesses";
import { backgroundTaskSource } from "./backgroundTasks";
import { agentOwnModel, chatModelKey } from "./chatAgentModel";
import { isThisWorkspace } from "./chatWorkspace";
import { customModes } from "./customModes";
import { memberMode } from "./groupChat";
import type { IsolatedHelpers } from "./isolatedHelpers";
import { modelLabel } from "./menus";
import { outputStyleLabel } from "./outputStyles";
import type { ProviderRegistry } from "./providers";
import { type PrWatchInfo, prWatches, prWatchOf } from "./prWatches";
import { conversationRoom } from "./roomState";
import { rulesFor } from "./rules";
import { scheduledMessages, schedulesOf } from "./schedules";
import type { AgentSession } from "./session";
import type { SessionManager } from "./sessions";
import { contextLengthFor } from "./sessionUsage";

/** What the panel shows for one chat (also `ide://agent/details`). */
export interface ChatDetailsData {
  environment: {
    /** Where the agent runs. */
    where: string;
    folder: { name: string; path: string; open: boolean } | null;
    /** The workspace's other folders (D251), which the agent reads and edits too; this window's chat only. */
    folders: { name: string; path: string }[];
    branch: string | null;
    model: string;
    /** One of the user's agents the chat is with (D230), or null for the main agent. */
    agent: {
      name: string;
      label: string;
      role?: string;
      icon?: string;
      path?: string;
      /** The model it answers with (null: the default), for its face (D270). */
      model: string | null;
    } | null;
    mode: { id: string; label: string };
    /** The output style in use (D356); "" for Default. */
    outputStyle: string;
    /**
     * What the IDE keeps on this computer, once that is past `storage.warnAtGb` (D499): the
     * card's last row says so, with Manage. Null below it.
     */
    storage: { bytes: number; label: string } | null;
  };
  context:
    | (ContextBreakdown & {
        rules: { name: string; tokens: number }[];
        /** Each built-in tool the requests carry, largest first (D409). */
        builtIn: { name: string; tokens: number }[];
        /** Tools the requests name only, loaded with tool_search (D319): not in the window. */
        deferred: { builtIn: number; mcp: number; builtInTokens: number; mcpTokens: number };
        /** Tokens of messages left before the IDE's agent summarizes by itself (D409). */
        autoCompactIn: number | null;
        /** agent.autoCompactAt's choices as tokens of messages for this chat's window. */
        autoCompactChoices: { percent: number; tokens: number }[];
        /** The chat is with an external agent: it compacts its own context (/compact). */
        external: boolean;
      })
    | null;
  changes: { files: number; added: number; removed: number; review: number };
  background: {
    running: {
      kind: "subagent" | "command";
      id: string;
      label: string;
      detail?: string;
      startedAt: number;
      /** A command started by the monitor tool (D322): `label` is what it watches. */
      monitor?: true;
      /** Up at an address (a dev server, D367): a server icon, not a spinner. */
      serving?: true;
      /** Only its agent can stop it (D524). */
      noStop?: true;
    }[];
    finished: number;
    /** The pull request the chat watches (D323), where it stands. */
    pullRequest: PrWatchInfo | null;
    /** Helpers working in git worktrees of their own (D231, isolatedHelpers.ts), newest last. */
    helpers: {
      id: string;
      agent: string;
      label: string;
      role?: string;
      icon?: string;
      state: HelperState;
      startedAt: number;
      finishedAt?: number;
      files?: number;
      added?: number;
      removed?: number;
    }[];
    /** Scheduled messages to this chat or made by its agent (D253), soonest first. */
    scheduled: { id: string; label: string; repeat: string; next: number }[];
  };
  plan: { done: number; total: number; current: string | null };
  /**
   * Connectors of an external agent's own that this chat has used (D484): the IDE can't list
   * what such an agent has, only see the tools it runs.
   */
  agentConnectors: UsedConnector[];
}

/** An MCP server on the Connectors card. */
export interface Connector {
  name: string;
  /** "not started" until the agent's first message starts the servers. */
  state: "starting" | "running" | "failed" | "waiting" | "not started";
  tools: number;
  error?: string;
  /** The file or place it is set up in ("user mcp.json", ".vscode/mcp.json", "settings"…). */
  source?: string;
  /** Whose it is: this project's files, the team's list, or the user's own in the IDE. */
  where?: "project" | "team" | "ide";
}

/** A details panel on screen, for agent.toggleDetails and the state. */
export interface DetailsControl {
  /** Shows or hides it (flips without `show`); returns whether it shows now. */
  toggle(show?: boolean): boolean;
  layout(): DetailsLayout;
  shown(): boolean;
  /** Its tab is on screen. */
  onScreen(): boolean;
}

/** What the view needs from the extension (index.ts passes it to AgentView). */
export interface DetailsHost {
  /** Reactive: reads the session's signals, so an effect re-runs when they change. */
  data(
    session: AgentSession,
    extra: { branch: string | null; limit: number | null },
  ): ChatDetailsData;
  /** The chat's model's context window when no request has said yet. */
  contextLimit(session: AgentSession): Promise<number | null>;
  /**
   * What the chat's model allows for the context length: whether it's a local model (its own
   * setting) and the model's own window. Null for an external agent, which manages its context.
   */
  contextChoice(session: AgentSession): Promise<{ local: boolean; max: number | null } | null>;
  /** The open folder's git branch (null outside a repository). */
  branch(): Promise<string | null>;
  /** A command is registered (an extension may be off). */
  has(command: string): boolean;
  /**
   * A chat's folded cards (reactive). Each chat keeps its own; one that hasn't folded or
   * unfolded anything yet starts from what was last chosen before chats had their own.
   */
  foldedOf(session: string): ReadonlySet<DetailsCard>;
  setFolded(session: string, card: DetailsCard, folded: boolean): void;
  /** The cards' order, dragged by their headers (D409), for every chat. */
  readonly order: ReadonlySignal<readonly DetailsCard[]>;
  setOrder(order: readonly DetailsCard[]): void;
  /** The user hid the panel beside this chat (it stays a button); reactive, each chat its own. */
  hiddenOf(session: string): boolean;
  setHidden(session: string, hidden: boolean): void;
  attach(session: string, control: DetailsControl): Disposable;
  /**
   * The agent's MCP servers for the Connectors card (registered after this, core.ts): the list
   * as configured, with how each is doing. `watch` reads what changes when one starts or fails.
   */
  useConnectors(source: { list(): Promise<Connector[]>; watch(): void } | null): void;
  connectors(): Promise<Connector[]>;
  watchConnectors(): void;
  /** The worktree helpers (registered after this, index.ts). */
  useHelpers(helpers: IsolatedHelpers | null): void;
  /** Reads the helpers' list (an effect that calls it re-runs when a helper changes). */
  watchHelpers(): void;
  /** Reads the workspace's folders (an effect that calls it re-runs when one is added or removed). */
  watchFolders(): void;
  /** Read in an effect: the model list and whether it is still loading (the model row). */
  watchModels(): void;
}

const MODE_LABELS: Record<string, string> = { agent: "Agent", plan: "Plan", ask: "Ask" };
/** A finished background subagent's notice (sessionSubagents.ts). */
const FINISHED_NOTICE = /^Subagent .+ (finished|was stopped)\.$/;

export function registerChatDetails(
  sub: DisposableStore,
  services: WorkbenchServices,
  sessions: SessionManager,
  providers: ProviderRegistry,
): DetailsHost {
  const { dispatcher, persistence, settings, state, workspace } = services;
  const saved = persistence.globalState().agentDetails;
  // What every chat starts from: the choice made before chats had their own. Not changed any
  // more, so folding or hiding one chat's panel leaves the others alone.
  const startFolded: ReadonlySet<DetailsCard> = new Set(sanitizeFolded(saved?.folded));
  const startHidden = saved?.hidden === true;
  const chats = signal(sanitizeChatChoices(saved?.chats));
  const order = signal<readonly DetailsCard[]>(sanitizeOrder(saved?.order));
  const foldedSets = new Map<readonly DetailsCard[], ReadonlySet<DetailsCard>>();
  /** A chat's folded cards; the same set until it changes (effects compare by identity). */
  const foldedOf = (session: string): ReadonlySet<DetailsCard> => {
    const own = chats.value[session]?.folded;
    if (!own) return startFolded;
    let set = foldedSets.get(own);
    if (!set) {
      // Only the sets of the choices in use are kept.
      if (foldedSets.size > 400) foldedSets.clear();
      set = new Set(own);
      foldedSets.set(own, set);
    }
    return set;
  };
  const hiddenOf = (session: string): boolean => chats.value[session]?.hidden ?? startHidden;
  const save = () =>
    void persistence.saveGlobal({
      agentDetails: {
        folded: [...startFolded],
        ...(startHidden && { hidden: true }),
        order: [...order.peek()],
        chats: chats.peek(),
      },
    });
  const controls = new Map<string, Set<DetailsControl>>();
  /** When each background subagent was first seen running (per chat, by id): its elapsed time. */
  const firstSeen = new WeakMap<AgentSession, Map<string, number>>();
  const helperSource = signal<IsolatedHelpers | null>(null);
  const connectorSource = signal<{ list(): Promise<Connector[]>; watch(): void } | null>(null);

  const branch = async (): Promise<string | null> => {
    try {
      const git = (await state.get("ide://git/status", { budget: 2000 })).value as {
        branch?: { head: string | null };
      } | null;
      return git?.branch ? (git.branch.head ?? "(detached)") : null;
    } catch {
      return null;
    }
  };

  const contextLimit = async (session: AgentSession): Promise<number | null> => {
    const key = session.model.peek() ?? providers.defaultModel()?.key;
    const choice = key ? providers.find(key) : undefined;
    if (!choice) return null;
    const details = await providers.detailsFor(choice).catch(() => null);
    return details ? contextLengthFor(session, choice, details) : null;
  };

  const contextChoice: DetailsHost["contextChoice"] = async (session) => {
    if ((chatModelKey(session, true) ?? "").startsWith("acp/")) return null;
    const key = session.model.peek() ?? providers.defaultModel()?.key;
    const choice = key ? providers.find(key) : undefined;
    if (!choice) return null;
    const details = await providers.detailsFor(choice).catch(() => null);
    return {
      local: choice.provider.kind === "ollama" && !choice.info.remote,
      max: details?.contextLength ?? null,
    };
  };

  const data: DetailsHost["data"] = (session, extra) => {
    session.version.value;
    session.status.value;
    const root = session.folder.value;
    const open = workspace.root.value;
    workspace.file.value;
    // A group chat (D232): the member that answered last, not the chat's own Agent mode.
    const speaker = session.members.value.length ? session.lastSpeaker() : null;
    const mode = speaker ? memberMode(speaker) : session.chatMode.value;
    const custom = findCustomMode(customModes.value, mode);
    const agent = custom?.agent
      ? {
          name: custom.name,
          label: custom.agent.label,
          ...(custom.agent.role && { role: custom.agent.role }),
          ...(custom.agent.icon && { icon: custom.agent.icon }),
          ...(custom.agent.path && { path: custom.agent.path }),
          model: speaker ? agentOwnModel(custom.name, true) : chatModelKey(session, true),
        }
      : null;
    // This window's (D251: its folder, or its multi-root workspace's file).
    const isOpen = !!root && !!open && isThisWorkspace(services, root);
    // Context: the split is estimated from what the next request carries.
    const usage = session.usage.value;
    const promptText = session.frozenSystem;
    // The tools of the mode shown (the last speaker's in a group chat, D233); during a turn its own.
    const split = session.splitTools(session.turnMode !== null ? undefined : mode);
    const tools = toolSizes(split.tools.map((t) => t.spec));
    const deferredSizes = toolSizes(split.deferred.map((t) => t.spec));
    const sizes = conversationSizes(session.items as readonly SizedItem[]);
    // Nothing sent yet and nothing typed: no context to speak of.
    const external = (chatModelKey(session, true) ?? "").startsWith("acp/");
    const breakdown = contextBreakdown(
      external
        ? {
            system: null,
            parts: null,
            tools: 0,
            mcp: [],
            conversation: sizes.conversation,
            attachments: sizes.attachments,
            agentsOwn: true,
          }
        : {
            system: promptText?.length ?? null,
            parts: promptText ? promptPartsOf(promptText) : null,
            tools: tools.tools,
            mcp: tools.mcp,
            conversation: sizes.conversation,
            attachments: sizes.attachments,
          },
      usage,
      extra.limit,
    );
    const messages = (breakdown?.rows ?? [])
      .filter((r) => r.key === "conversation" || r.key === "attachments")
      .reduce((n, r) => n + r.tokens, 0);
    const room = conversationRoom(session.id);
    const cap = room ? (settings.peek<number>("agent.channels.contextTokens") ?? 32_000) : null;
    const context =
      breakdown && (usage || session.items.length)
        ? {
            ...breakdown,
            builtIn: (external ? [] : split.tools)
              .filter((t) => !t.mcp)
              .map((t) => ({
                name: t.spec.name,
                tokens: Math.round(JSON.stringify(t.spec).length / 4),
              }))
              .sort((a, b) => b.tokens - a.tokens),
            deferred: {
              // An external agent has none of the IDE's tools in its requests (D489).
              builtIn: external ? 0 : split.deferred.filter((t) => !t.mcp).length,
              mcp: external ? 0 : split.deferred.filter((t) => t.mcp).length,
              builtInTokens: Math.round(deferredSizes.tools / 4),
              mcpTokens: Math.round(deferredSizes.mcp.reduce((n, x) => n + x.chars, 0) / 4),
            },
            autoCompactIn:
              external || settings.peek<boolean>("agent.autoCompact") === false
                ? null
                : untilAutoCompact(
                    messages,
                    breakdown.limit,
                    cap,
                    autoCompactPercent(settings.peek<number>("agent.autoCompactAt")),
                  ),
            // What each choice of agent.autoCompactAt means for this chat, in tokens of messages.
            autoCompactChoices: AUTO_COMPACT_CHOICES.map((percent) => ({
              percent,
              tokens: autoCompactTokens(breakdown.limit, cap, percent),
            })),
            external,
            rules:
              promptText && !external
                ? rulesFor(services)
                    .peek()
                    .filter((r) => r.activation === "always" && r.text.trim())
                    .map((r) => ({
                      name: basename(r.path),
                      tokens: Math.round(Math.min(r.text.length, 8000) / 4),
                    }))
                : [],
          }
        : null;
    const files = session.changeset.files.value;
    const changes = chatChanges(
      session.items,
      (path, turn) => session.changeset.appliedStat(path, turn),
      files.map((f) => ({ path: f.path, ...session.changeset.stat(f) })),
    );
    // Background work: subagents (D195) and commands (D201).
    session.backgroundCount.value;
    backgroundProcesses.version.value;
    const now = Date.now();
    const running: ChatDetailsData["background"]["running"] = [];
    let seen = firstSeen.get(session);
    if (!seen) {
      seen = new Map();
      firstSeen.set(session, seen);
    }
    for (const id of [...seen.keys()]) if (!session.background.has(id)) seen.delete(id);
    for (const [id, b] of session.background) {
      // `started` when the run records it; else when this window first saw it.
      const started = (b as { started?: number }).started ?? seen.get(id) ?? now;
      seen.set(id, started);
      running.push({ kind: "subagent", id, label: b.name, startedAt: started });
    }
    const processes = backgroundProcesses.list(session.id);
    for (const p of processes)
      if (p.status === "running")
        running.push({
          kind: "command",
          id: p.id,
          label: p.monitor ? p.monitor.description : p.command,
          ...(p.monitor
            ? { detail: p.command, monitor: true as const }
            : p.urls[0] && { detail: p.urls[0], serving: true as const }),
          ...(p.stoppable === false && { noStop: true as const }),
          startedAt: p.startedAt,
        });
    // A watched pull request (D323): read so the panel follows it.
    prWatches.value;
    const pullRequest = prWatchOf(session.id);
    // The same list the Background tasks view shows (D590), so the two never disagree: it
    // leaves out what was cleared and counts external agents' subagents, which a count of
    // the chat's notices missed.
    const taskSource = backgroundTaskSource.value;
    const finished = taskSource
      ? taskSource.tasks(session.id).filter((t) => t.status !== "running").length
      : processes.filter((p) => p.status !== "running").length +
        session.items.filter((i) => i.type === "notice" && FINISHED_NOTICE.test(i.text)).length;
    // Helpers in worktrees (D231): the chat's last few, at work or finished.
    const helpers = (helperSource.value?.list.value ?? [])
      .filter((x) => x.parent === session.id)
      .slice(-6)
      .map((x) => ({
        id: x.id,
        agent: x.agent,
        label: x.label,
        ...(x.role && { role: x.role }),
        ...(x.icon && { icon: x.icon }),
        state: x.state,
        startedAt: x.startedAt,
        ...(x.finishedAt !== undefined && { finishedAt: x.finishedAt }),
        ...(x.files !== undefined && { files: x.files }),
        ...(x.added !== undefined && { added: x.added }),
        ...(x.removed !== undefined && { removed: x.removed }),
      }));
    // Scheduled messages (D253): read so the panel follows them.
    scheduledMessages.value;
    const scheduled = schedulesOf(session.id)
      .sort((a, b) => a.next - b.next)
      .map((x) => ({ id: x.id, label: x.label, repeat: describeRepeat(x.repeat), next: x.next }));
    const steps = session.plan.value;
    const storageFull = storageWarning(services);
    return {
      environment: {
        where: "This computer",
        folder: root ? { name: locationLabel(root), path: root, open: isOpen } : null,
        folders: isOpen
          ? workspace.folders.value
              // Not the first one: the row above is it (also for a chat kept with its
              // workspace file, D251, whose `root` is that file).
              .filter((f) => !samePath(f.path, open ?? ""))
              .map((f) => ({ name: f.name, path: f.path }))
          : [],
        branch: isOpen ? extra.branch : null,
        model: modelLabel(providers, session),
        agent,
        mode: {
          id: mode,
          label: custom ? (custom.agent?.label ?? custom.name) : (MODE_LABELS[mode] ?? mode),
        },
        outputStyle: outputStyleLabel(settings.get<string>("agent.outputStyle")),
        storage:
          storageFull === null ? null : { bytes: storageFull, label: sizeLabel(storageFull) },
      },
      context,
      changes,
      background: { running, finished, pullRequest, helpers, scheduled },
      plan: {
        done: steps.filter((p) => p.status === "done").length,
        total: steps.length,
        current: steps.find((p) => p.status === "in_progress")?.text ?? null,
      },
      agentConnectors: usedConnectors(session.items, [product.nameShort, "ide"]),
    };
  };

  /** The control for a chat: the one on screen first. */
  const controlFor = (id: string): DetailsControl | undefined => {
    const list = [...(controls.get(id) ?? [])];
    return list.find((c) => c.onScreen()) ?? list[0];
  };

  sub.add(
    dispatcher.register({
      id: "agent.toggleDetails",
      title: "Toggle chat details",
      category: "Agent",
      description:
        "Shows or hides a chat's details panel (D231): where it runs (folder, branch, model, agent, mode), how full its context window is and with what, its file changes, its background subagents and commands. Wide chat tabs show it beside the conversation (agent.detailsPanel), narrow ones as a sheet over the right edge. Without `show` it flips. Returns whether it shows.",
      input: s.object({
        session: s.string().describe("Session id (default: the active session)").optional(),
        show: s.boolean().describe("true shows it, false hides it").optional(),
      }),
      effects: [],
      run: ({ session, show }) => {
        const id = session ?? sessions.active.peek();
        const control = id ? controlFor(id) : undefined;
        if (!id || !control) throw new Error("That chat isn't open in a tab.");
        const shown = control.toggle(show);
        return { session: id, shown, layout: control.layout() };
      },
    }),
  );

  sub.add(
    dispatcher.register({
      id: "agent.setContextLength",
      title: "Set context length…",
      category: "Agent",
      description:
        'Sets how much context the IDE\'s agent uses, in tokens: agent.cloudContextLength for hosted models, or agent.contextLength for local ones with `local` (the Context card\'s Context length row, D482). A model never gets more than its own window. Without `tokens` it asks for the number ("300000", "300k" and "1.5m" are all read).',
      input: s.object({
        tokens: s.integer().describe("The length in tokens").optional(),
        local: s.boolean().describe("true: the length for local models").optional(),
      }),
      effects: ["write"],
      agent: "hidden",
      run: async ({ tokens, local }) => {
        const key = local ? "agent.contextLength" : "agent.cloudContextLength";
        const [min, max] = local ? [2048, 1_048_576] : [8192, 2_000_000];
        const check = (n: number | null): string | undefined =>
          n === null
            ? "Type a number of tokens, such as 300000 or 300k."
            : n < min || n > max
              ? `Between ${min.toLocaleString()} and ${max.toLocaleString()} tokens.`
              : undefined;
        let value = tokens ?? null;
        if (value === null) {
          const typed = await services.quickInput.prompt({
            prompt: local ? "Context length for local models (tokens)" : "Context length (tokens)",
            value: String(settings.peek<number>(key) ?? ""),
            validate: (v) => check(parseTokenCount(v)),
          });
          if (typed === undefined || typed === null) return { changed: false };
          value = parseTokenCount(typed);
        }
        const problem = check(value);
        if (problem || value === null) throw new Error(problem ?? "Not a number of tokens.");
        await dispatcher.execute("settings.set", { key, value });
        return { changed: true, key, tokens: value };
      },
    }),
  );

  sub.add(
    dispatcher.register({
      id: "agent.moveDetailsCard",
      title: "Move a chat details card",
      category: "Agent",
      description:
        "Moves one of the chat details panel's cards (environment, context, changes, background, plan) before another, or to the end without `before` (D409: what dragging a card's header does). The order holds for every chat.",
      input: s.object({
        card: s.enum(DETAILS_CARDS),
        before: s
          .enum(DETAILS_CARDS)
          .describe("The card it goes before (none: the end)")
          .optional(),
      }),
      effects: [],
      agent: "hidden",
      run: ({ card, before }) => {
        const next = moveCard(order.peek(), card, before ?? null);
        order.value = next;
        save();
        return { order: next };
      },
    }),
  );

  sub.add(
    state.register("ide://agent/details", {
      description:
        "The details panel of a chat (`?session=<id>`, default the active one, D231): where it shows (side, sheet, off) and whether it's open; environment (folder, branch, model, agent, mode), connectors (the agent's MCP servers and how each is doing), agentConnectors (an external agent's own MCP servers this chat has used, with how many of their tools), context window (used, limit, per part: messages, attachments, system prompt, rules and memory, skills, built-in and MCP tools — the split estimated), changes, background work, plan.",
      get: async (params) => {
        const id = (params as { session?: string }).session ?? sessions.active.peek();
        const session = id ? sessions.find(id) : undefined;
        if (!session) return null;
        const control = controlFor(session.id);
        const [b, limit] = await Promise.all([branch(), contextLimit(session)]);
        return {
          session: session.id,
          setting: detailsSetting(settings.peek("agent.detailsPanel")),
          layout: control?.layout() ?? null,
          shown: control?.shown() ?? false,
          folded: [...untracked(() => foldedOf(session.id))],
          order: [...order.peek()],
          connectors:
            (await connectorSource
              .peek()
              ?.list()
              .catch(() => [])) ?? [],
          ...data(session, { branch: b, limit }),
        };
      },
    }),
  );

  return {
    data,
    contextLimit,
    contextChoice,
    branch,
    has: (command) => dispatcher.has(command),
    foldedOf,
    setFolded: (session, card, value) => {
      const next = new Set(untracked(() => foldedOf(session)));
      if (value) next.add(card);
      else next.delete(card);
      chats.value = withChatChoice(chats.peek(), session, { folded: [...next] });
      save();
    },
    order,
    setOrder: (value) => {
      order.value = sanitizeOrder(value);
      save();
    },
    hiddenOf,
    setHidden: (session, value) => {
      if (untracked(() => hiddenOf(session)) === value) return;
      chats.value = withChatChoice(chats.peek(), session, { hidden: value });
      save();
    },
    watchHelpers: () => {
      helperSource.value?.list.value;
    },
    watchFolders: () => {
      workspace.folders.value;
    },
    watchModels: () => {
      providers.models.value;
      providers.statuses.value;
    },
    useHelpers: (helpers) => {
      helperSource.value = helpers;
    },
    useConnectors: (source) => {
      connectorSource.value = source;
    },
    connectors: async () =>
      (await connectorSource
        .peek()
        ?.list()
        .catch(() => [])) ?? [],
    watchConnectors: () => {
      connectorSource.value?.watch();
    },
    attach: (session, control) => {
      let set = controls.get(session);
      if (!set) {
        set = new Set();
        controls.set(session, set);
      }
      set.add(control);
      return toDisposable(() => {
        set.delete(control);
        if (!set.size) controls.delete(session);
      });
    },
  };
}

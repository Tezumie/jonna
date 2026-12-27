// The chat's details panel (D231, after Claude Code's desktop app): small cards beside the
// conversation — Environment (folder, branch, model, agent, mode), Context (how full the window
// is and with what), Changes, Background work, Plan — each folding from its header (remembered
// by each chat for itself). A wide chat tab shows it on the right (agent.detailsPanel); a narrow one keeps
// it behind the header's button as a sheet over the right edge (Esc or a click outside closes).
// Every button runs a command; data comes from chatDetails.ts (also ide://agent/details).

import {
  AUTO_COMPACT_DEFAULT,
  autoCompactPercent,
  CONNECTORS_SHOWN,
  type ContextKey,
  contextLengthChoices,
  type DetailsCard,
  type DetailsLayout,
  detailsLayout,
  detailsSetting,
  formatElapsed,
  formatTokens,
} from "../../../core/agent/chatDetails";
import { agentFace as faceOf } from "../../../core/agent/faces";
import type { HelperState } from "../../../core/agent/isolatedHelpers";
import { describeNext } from "../../../core/agent/schedules";
import { h, morph, on } from "../../../core/dom/index";
import { type Disposable, DisposableStore } from "../../../core/lifecycle/index";
import { effect, type ReadonlySignal, untracked } from "../../../core/reactive/index";
import { agentFace } from "../../../ui/AgentFace";
import { type IconName, icon } from "../../../ui/Icon";
import { type MenuAnchor, type MenuItem, showContextMenu, showMenu } from "../../../ui/Menu";
import { setTooltip } from "../../../ui/Tooltip";
import { backgroundProcesses } from "../backgroundProcesses";
import { backgroundTaskSource } from "../backgroundTasks";
import { agentOwnModel } from "../chatAgentModel";
import type { ChatDetailsData, Connector, DetailsHost } from "../chatDetails";
import { customModes } from "../customModes";
import { prWatches } from "../prWatches";
import { scheduledMessages } from "../schedules";
import type { AgentSession } from "../session";
import { backgroundTaskMenu } from "./backgroundTaskMenu";
import { pullRequestRow } from "./detailsPullRequest";

export interface ChatDetailsDeps {
  session: AgentSession;
  host: DetailsHost;
  run(command: string, input?: unknown): void;
  /** A setting's value (reactive read). */
  setting(key: string): unknown;
  /** The folder open now (the branch is the open folder's). */
  openFolder: ReadonlySignal<string | null>;
  /** Whether a chat stored with `stored` is this window's (D251: first folder or workspace file). */
  isThisWorkspace(stored: string | null | undefined): boolean;
  showModelMenu(anchor: HTMLElement): void;
  /** The panel was shown, hidden or moved (side / sheet / off): the tab's button follows. */
  placed?(): void;
}

/** A helper's state in words (core/agent/isolatedHelpers.ts). */
const HELPER_STATES: Record<HelperState, string> = {
  starting: "setting up",
  working: "working",
  waiting: "waiting for you",
  stopping: "stopping",
  done: "done",
  error: "error",
  stopped: "stopped",
};
const HELPER_DONE: ReadonlySet<HelperState> = new Set(["done", "error", "stopped"]);

/** A card's content: its fold summary and body. */
interface CardContent {
  card: DetailsCard;
  /** Shown in the header while it's folded. */
  summary: string;
  body: HTMLElement[];
}

/** Re-render at most this often while the chat streams. */
const RENDER_MS = 250;
/** The branch is read again this often while the panel shows. */
const BRANCH_MS = 20_000;

const TITLES: Record<DetailsCard, string> = {
  environment: "Environment",
  connectors: "Connectors",
  context: "Context",
  changes: "Changes",
  background: "Background",
  plan: "Plan",
};

export class ChatDetails implements Disposable {
  /** The panel (beside the chat, or the sheet). */
  readonly element: HTMLElement;
  private readonly store = new DisposableStore();
  private readonly body: HTMLElement;
  private view: HTMLElement | null = null;
  private width = 0;
  private sheetOpen = false;
  private branch: string | null = null;
  private limit: number | null = null;
  /** The agent's MCP servers (the Connectors card), read when they change. */
  private connectors: Connector[] = [];
  /** What the model allows for the context length (null: not known, or an external agent). */
  private choice: { local: boolean; max: number | null } | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private tick: ReturnType<typeof setTimeout> | undefined;
  private dirty = true;
  /** Folds inside cards (MCP servers, rules): this panel only. */
  private readonly open = new Set<string>();
  private menu: Disposable | null = null;

  constructor(private readonly deps: ChatDetailsDeps) {
    const { session, host } = deps;
    this.body = h("div", { class: "agent-details-cards" });
    this.element = h(
      "aside",
      {
        class: "agent-details",
        "aria-label": "Chat details",
        tabindex: "-1",
        hidden: true,
      },
      this.body,
    );
    this.store.add(on(this.element, "click", (e) => this.onClick(e)));
    this.store.add(on(this.element, "contextmenu", (e) => this.onContextMenu(e)));
    this.store.add(on(this.element, "pointerdown", (e) => this.startDrag(e)));
    this.store.add(
      on(this.element, "keydown", (e) => {
        if (e.key === "Escape" && this.layout() !== "side" && this.sheetOpen) {
          e.stopPropagation();
          this.toggle(false);
          // Back to the button that opened it (beside the chat's tabs, D426), else the chat.
          const group = this.view?.closest(".dock-group");
          const opener = group?.querySelector<HTMLElement>(
            ".dock-view-actions button[aria-label='Chat details']",
          );
          (opener ?? this.view?.querySelector<HTMLElement>("textarea"))?.focus();
        }
      }),
    );
    this.store.add(
      host.attach(session.id, {
        toggle: (show) => this.toggle(show),
        layout: () => this.layout(),
        shown: () => this.visible(),
        onScreen: () => !!this.view?.offsetParent,
      }),
    );
    // What the panel shows: re-rendered (throttled) when any of it changes.
    this.store.add(
      effect(() => {
        session.version.value;
        session.status.value;
        session.usage.value;
        session.chatMode.value;
        session.model.value;
        session.folder.value;
        session.changeset.files.value;
        session.plan.value;
        session.backgroundCount.value;
        session.pullRequest.value;
        backgroundProcesses.version.value;
        scheduledMessages.value;
        prWatches.value;
        customModes.value;
        host.watchHelpers();
        host.watchFolders();
        // The model row said "Loading models…" for good when the list arrived with no model
        // in it (nothing else changed, so nothing redrew).
        host.watchModels();
        deps.openFolder.value;
        deps.setting("agent.autoCompact");
        deps.setting("agent.autoCompactAt");
        this.invalidate();
        return undefined;
      }),
    );
    // Folding a card redraws at once from what was worked out last (D233: it waited for the
    // throttle and worked out the context sizes again, which lagged in long chats).
    this.store.add(
      effect(() => {
        host.foldedOf(session.id);
        host.order.value;
        untracked(() => {
          if (this.lastData && this.visible() && !this.dirty) this.render(false);
          else this.invalidate();
        });
        return undefined;
      }),
    );
    // Where it shows.
    this.store.add(
      effect(() => {
        deps.setting("agent.detailsPanel");
        host.hiddenOf(session.id);
        this.place();
        return undefined;
      }),
    );
    // The window's size: the model's context (before a request says), then on each model change.
    this.store.add(
      effect(() => {
        session.model.value;
        // The lengths asked for (the card's Context length row changes them).
        deps.setting("agent.cloudContextLength");
        deps.setting("agent.contextLength");
        const asked = session.model.peek();
        void Promise.all([host.contextLimit(session), host.contextChoice(session)]).then(
          ([limit, choice]) => {
            if (this.store.isDisposed || session.model.peek() !== asked) return;
            this.limit = limit;
            this.choice = choice;
            this.invalidate();
          },
        );
        return undefined;
      }),
    );
    // The connectors: when a server starts or fails, a turn ends (they start with the first
    // message) or the settings change (one was added or turned off).
    this.store.add(
      effect(() => {
        host.watchConnectors();
        session.status.value;
        deps.setting("agent.mcpServers");
        void host.connectors().then((list) => {
          if (this.store.isDisposed) return;
          if (JSON.stringify(list) === JSON.stringify(this.connectors)) return;
          this.connectors = list;
          this.invalidate();
        });
        return undefined;
      }),
    );
    // The branch: when the turn ends (a commit, a checkout) and now and then while it shows.
    this.store.add(
      effect(() => {
        if (session.status.value === "idle") untracked(() => this.readBranch());
        deps.openFolder.value;
        return undefined;
      }),
    );
    const every = setInterval(() => {
      if (this.visible()) this.readBranch();
    }, BRANCH_MS);
    this.store.add({ dispose: () => clearInterval(every) });
    // A sheet closes on a click outside it (menus it opened don't count).
    this.store.add(
      on(document, "pointerdown", (e) => {
        if (!this.sheetOpen || this.layout() === "side") return;
        const t = e.target as Element | null;
        if (!t || this.element.contains(t)) return;
        // Its button beside the tabs (D426): the click toggles it, this mustn't close it first.
        if (t.closest(".dock-view-actions")) return;
        if (t.closest(".menu, .model-picker, [role='menu']")) return;
        this.toggle(false);
      }),
    );
  }

  /** Puts the panel in `view` (the chat tab's element): its width decides where it shows. */
  attachTo(view: HTMLElement): void {
    this.view = view;
    const resize = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? view.clientWidth;
      if (Math.abs(w - this.width) < 1) return;
      this.width = w;
      this.place();
    });
    resize.observe(view);
    this.store.add({ dispose: () => resize.disconnect() });
    this.width = view.clientWidth;
    this.place();
  }

  layout(): DetailsLayout {
    return detailsLayout(
      this.width,
      detailsSetting(untracked(() => this.deps.setting("agent.detailsPanel"))),
    );
  }

  /** What the tab's button last showed (offered:shown), so the dock is told only of changes. */
  private placedState = "";

  /**
   * Whether its button (beside the chat's tabs) shows at all: "never" hides it too (D231); the
   * command still opens the sheet, and the button is there while it's open.
   */
  offered(): boolean {
    return this.layout() !== "off" || this.sheetOpen;
  }

  visible(): boolean {
    const layout = this.layout();
    const { host, session } = this.deps;
    return layout === "side" ? !untracked(() => host.hiddenOf(session.id)) : this.sheetOpen;
  }

  /** Shows or hides it (flips without `show`); returns whether it shows. */
  toggle(show?: boolean): boolean {
    const next = show ?? !this.visible();
    if (this.layout() === "side") {
      this.sheetOpen = false;
      this.deps.host.setHidden(this.deps.session.id, !next);
    } else this.sheetOpen = next;
    this.place();
    if (next && this.layout() !== "side")
      requestAnimationFrame(() => this.element.focus({ preventScroll: true }));
    return this.visible();
  }

  /** Side, sheet or nothing, from the width, the setting and what the user chose. */
  private place(): void {
    if (!this.view) return;
    const layout = this.layout();
    if (layout === "side" && this.sheetOpen) this.sheetOpen = false;
    const shown = this.visible();
    this.element.hidden = !shown;
    this.element.dataset.layout = layout === "side" ? "side" : "sheet";
    this.view.classList.toggle("has-details", shown && layout === "side");
    // Only when the tab's button would look different: place() runs on every step of a resize,
    // and telling the dock each time redrew it mid-drag (the chat only followed on release).
    const state = `${this.offered()}:${shown}`;
    if (state !== this.placedState) {
      this.placedState = state;
      this.deps.placed?.();
    }
    if (shown) {
      if (this.dirty) this.render();
      if (this.branch === null) this.readBranch();
    }
  }

  private readBranching = false;
  private readBranch(): void {
    if (this.readBranching) return;
    this.readBranching = true;
    void this.deps.host
      .branch()
      .then((b) => {
        if (this.store.isDisposed || b === this.branch) return;
        this.branch = b;
        this.invalidate();
      })
      .finally(() => {
        this.readBranching = false;
      });
  }

  private invalidate(): void {
    this.dirty = true;
    if (!this.visible() || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (this.visible()) this.render();
    }, RENDER_MS);
  }

  /** What the cards showed last: folding redraws from it. */
  private lastData: ReturnType<DetailsHost["data"]> | null = null;

  private render(fresh = true): void {
    const { session, host } = this.deps;
    const data =
      !fresh && this.lastData
        ? this.lastData
        : untracked(() => host.data(session, { branch: this.branch, limit: this.limit }));
    if (fresh || !this.lastData) {
      this.dirty = false;
      clearTimeout(this.tick);
    }
    this.lastData = data;
    const folded = untracked(() => host.foldedOf(session.id));
    // Only cards with something real in them.
    const cards: CardContent[] = [];
    cards.push(this.environment(data));
    if (this.connectors.length || data.agentConnectors.length)
      cards.push(this.connectorsCard(data.agentConnectors, data.context?.external === true));
    if (data.context) cards.push(this.context(data.context));
    if (data.changes.files) cards.push(this.changes(data));
    const bg = data.background;
    if (
      bg.running.length ||
      bg.finished ||
      bg.helpers.length ||
      bg.scheduled.length ||
      bg.pullRequest
    )
      cards.push(this.background(data));
    if (data.plan.total) cards.push(this.plan());
    // In the order the user dragged them to (D409).
    const order = host.order.peek();
    cards.sort((a, b) => order.indexOf(a.card) - order.indexOf(b.card));
    const next = h(
      "div",
      { class: "agent-details-cards" },
      ...cards.map((c) => {
        const isFolded = folded.has(c.card);
        return h(
          "section",
          {
            class: { "agent-details-card": true, "is-folded": isFolded },
            "data-key": c.card,
            "data-card": c.card,
          },
          h(
            "button",
            {
              class: "agent-details-card-head",
              type: "button",
              "data-action": "fold",
              "data-card": c.card,
              "aria-expanded": String(!isFolded),
            },
            h("span", { class: "agent-details-card-title" }, TITLES[c.card]),
            h("span", { class: "agent-details-card-summary" }, isFolded ? c.summary : ""),
            icon(isFolded ? "chevron-right" : "chevron-down"),
            // Drag to reorder the cards (D409), shown on the header's hover.
            h(
              "span",
              {
                class: "agent-details-grip",
                "data-grip": c.card,
                "aria-hidden": "true",
                title: "Drag to move",
              },
              icon("grip-vertical"),
            ),
          ),
          isFolded ? null : h("div", { class: "agent-details-card-body" }, ...c.body),
        );
      }),
    );
    morph(this.body, next);
    // Elapsed times move on while something runs.
    if (bg.running.length || bg.helpers.some((x) => !HELPER_DONE.has(x.state))) {
      clearTimeout(this.tick);
      this.tick = setTimeout(() => this.invalidate(), 1000);
    }
  }

  // ---- cards ---------------------------------------------------------------------------------

  private environment(d: ChatDetailsData) {
    const env = d.environment;
    const body: HTMLElement[] = [row("monitor-smartphone", env.where)];
    if (env.folder) {
      const r = row(
        "folder",
        h(
          "span",
          { class: "agent-details-text" },
          env.folder.name,
          h("span", { class: "agent-details-muted" }, ` · ${env.folder.path}`),
        ),
        null,
        { action: "folder" },
      );
      r.dataset.path = env.folder.path;
      setTooltip(
        r,
        env.folder.open
          ? `${env.folder.path} · Reveal in explorer · Right-click for more`
          : `${env.folder.path} · Reveal in file manager · Right-click for more`,
      );
      body.push(r);
    } else {
      // Nothing open: the row is still there, and opens one. With a folder open (a chat
      // started before it was), it says so without offering to replace the window's folder.
      const windowHasFolder = !!this.deps.openFolder.peek();
      const r = row("folder", "No folder", null, windowHasFolder ? null : { action: "openFolder" });
      if (windowHasFolder) setTooltip(r, "This chat was started with no folder open");
      else setTooltip(r, "No folder open · Open one", "workspace.openFolder");
      body.push(r);
      // With nothing open the chat works in a folder of its own (D474): shown, so what the
      // agent made there can be found.
      if (!windowHasFolder) {
        const own = row("folder-open", "This chat's files", null, { action: "chatFolder" });
        setTooltip(
          own,
          "The chat's own folder: files, screenshots and downloads its agent makes while no folder is open · Show in file manager",
        );
        body.push(own);
      }
    }
    // The workspace's other folders (D251): the agent reads and edits them too.
    for (const f of env.folders) {
      const r = row(
        "folder",
        h(
          "span",
          { class: "agent-details-text" },
          f.name,
          h("span", { class: "agent-details-muted" }, ` · ${f.path}`),
        ),
        null,
        { action: "folder" },
      );
      r.dataset.path = f.path;
      r.dataset.extra = "";
      setTooltip(r, `${f.path} · Also in the workspace · Right-click for more`);
      body.push(r);
    }
    if (env.branch) {
      // Switches branch (D409), as the status bar's branch does: the open folder's only.
      const switchable = !!env.folder?.open && this.deps.host.has("git.checkout");
      const r = row("git-branch", env.branch, null, switchable ? { action: "branch" } : null);
      setTooltip(r, switchable ? `Branch ${env.branch} · Switch` : `Branch ${env.branch}`);
      body.push(r);
    }
    const model = row("cpu", env.model, null, { action: "model" });
    setTooltip(model, `Model: ${env.model} · Change`, "agent.selectModel");
    body.push(model);
    if (env.agent) {
      const a = env.agent;
      const r = row(
        agentFace(faceOf(a.icon, a.name, a.model), { size: 16 }),
        h(
          "span",
          { class: "agent-details-text" },
          a.label,
          a.role ? h("span", { class: "agent-details-muted" }, ` · ${a.role}`) : null,
        ),
        null,
        { action: "agent", name: a.name },
      );
      setTooltip(r, `${a.label}${a.role ? ` · ${a.role}` : ""} · Edit agent`, "agent.editAgent");
      body.push(r);
    } else {
      const r = row(modeIcon(env.mode.id), `${env.mode.label} mode`, null, { action: "mode" });
      setTooltip(r, "Mode · Change", "agent.setChatMode");
      body.push(r);
    }
    // A style other than Default (D356): which, and a way to change it.
    if (env.outputStyle) {
      const r = row("palette", `${env.outputStyle} style`, null, { action: "outputStyle" });
      setTooltip(r, "Output style · Change", "agent.setOutputStyle");
      body.push(r);
    }
    // What the agent is told and what it remembers (D553): each opens its page.
    const instructions = row("scroll-text", "Instructions", null, { action: "instructions" });
    setTooltip(
      instructions,
      "What the agent is told in every chat: the project's, and your own · Open",
      "agent.showInstructions",
    );
    const memory = row("brain", "Memory", null, { action: "memory" });
    setTooltip(memory, "The notes the agent keeps between chats · Open", "agent.showMemory");
    body.push(instructions, memory);
    // The IDE's own files take a lot of this computer (D499): said last, with a way to manage it.
    if (env.storage) {
      const r = row("archive", "Storage getting full", `${env.storage.label} · Manage`, {
        action: "storage",
      });
      r.classList.add("is-storage");
      setTooltip(r, "Space the IDE uses on this computer · Manage", "storage.show");
      body.push(r);
    }
    return { card: "environment" as const, summary: env.folder?.name ?? env.model, body };
  }

  /** The agent's MCP servers: the first few, the rest behind "Show more"; a row opens its actions. */
  private connectorsCard(agentOwn: ChatDetailsData["agentConnectors"], external: boolean) {
    // The agent's own first (an external agent's Suno or GitHub, seen when it uses them), then
    // the IDE's servers.
    const all: (Connector & { agentOwn?: boolean })[] = [
      ...agentOwn.map((c) => ({ ...c, state: "running" as const, agentOwn: true })),
      ...this.connectors,
    ];
    const open = this.open.has("connectors");
    const shown = open ? all : all.slice(0, CONNECTORS_SHOWN);
    const body: HTMLElement[] = shown.map((c) => {
      if (c.agentOwn) {
        const r = row(
          h("span", { class: "agent-details-badge", "aria-hidden": "true" }, c.name.charAt(0)),
          c.name,
          "Agent's",
          { action: "connector", name: c.name },
        );
        r.dataset.own = "";
        setTooltip(
          r,
          `${c.name} · the agent's own connector, used in this chat (${c.tools} tool${c.tools === 1 ? "" : "s"}). It is set up in the agent, not here.`,
        );
        return r;
      }
      const trouble =
        c.state === "failed" ? "Failed" : c.state === "waiting" ? "Needs input" : null;
      const r = row(
        h("span", { class: "agent-details-badge", "aria-hidden": "true" }, c.name.charAt(0)),
        c.name,
        trouble,
        { action: "connector", name: c.name },
      );
      if (c.state === "starting") r.classList.add("is-starting");
      if (trouble) r.classList.add("is-trouble");
      setTooltip(
        r,
        `${c.name} · ${
          c.state === "running"
            ? `${c.tools} tool${c.tools === 1 ? "" : "s"}`
            : c.state === "failed"
              ? (c.error ?? "didn't start")
              : c.state === "starting"
                ? "starting"
                : c.state === "waiting"
                  ? "waiting for you"
                  : "starts when the agent next needs it"
        }${
          // An external agent has its own connectors; the IDE's reach it as IDE commands (D489).
          external ? " · this chat's agent uses it through the IDE's tools" : ""
        } · ${connectorWhere(c)} · Click for reconnect, disconnect and more`,
      );
      return r;
    });
    if (all.length > CONNECTORS_SHOWN) {
      const more = h(
        "button",
        {
          class: "agent-details-row is-plain agent-details-muted agent-details-all",
          type: "button",
          "data-action": "sub",
          "data-fold": "connectors",
          "aria-expanded": String(open),
        },
        open ? "Show less" : "Show more",
      );
      body.push(more);
    }
    const running = all.filter((c) => c.state === "running").length;
    return {
      card: "connectors" as const,
      summary: running ? `${running} of ${all.length} running` : String(all.length),
      body,
    };
  }

  private context(c: NonNullable<ChatDetailsData["context"]>) {
    const about = c.estimated ? "about " : "";
    const head = h(
      "div",
      { class: "agent-details-context-head" },
      h("span", null, `${c.percent}% used`),
      h(
        "span",
        { class: "agent-details-num" },
        `${c.estimated ? "~" : ""}${formatTokens(c.used)} / ${formatTokens(c.limit)}`,
      ),
    );
    setTooltip(
      head,
      `${c.estimated ? "About " : ""}${c.used.toLocaleString()} of ${c.limit.toLocaleString()} tokens${c.estimated ? " (estimated: no request has been counted yet)" : ", as the provider counted the last request"}. The split by part is estimated from each part's size.`,
    );
    const bar = h(
      "div",
      {
        class: "agent-details-bar",
        role: "img",
        "aria-label": `${c.percent}% of the context used`,
      },
      ...c.rows
        .filter((r) => r.percent > 0)
        .map((r) =>
          h("span", {
            class: `agent-details-seg is-${r.key}`,
            style: { width: `${Math.min(100, r.percent)}%` },
          }),
        ),
    );
    const rows: HTMLElement[] = [];
    for (const r of c.rows) {
      const fold =
        r.key === "mcp" && c.mcpServers.length
          ? { id: "mcp", count: c.mcpServers.length }
          : r.key === "rules" && c.rules.length
            ? { id: "rules", count: c.rules.length }
            : r.key === "tools" && c.builtIn.length
              ? { id: "tools", count: c.builtIn.length }
              : null;
      const line = tokenRow(
        r.key,
        fold ? `${r.label} (${fold.count})` : r.label,
        r.tokens,
        r.percent,
        fold ? { open: this.open.has(fold.id), id: fold.id } : null,
      );
      setTooltip(
        line,
        `${r.hint ?? r.label}: ${about}${r.tokens.toLocaleString()} tokens (${r.percent}% of the window)`,
      );
      rows.push(line);
      if (fold && this.open.has(fold.id)) {
        const subs =
          fold.id === "mcp"
            ? c.mcpServers.map((s) => ({
                label: `${s.server} · ${s.tools} tool${s.tools === 1 ? "" : "s"}`,
                tokens: s.tokens,
              }))
            : fold.id === "tools"
              ? (() => {
                  // Scaled like the row (the provider's count when it gave one): they add up.
                  const sum = c.builtIn.reduce((n, x) => n + x.tokens, 0);
                  const k = sum > 0 ? r.tokens / sum : 1;
                  return c.builtIn.map((x) => ({
                    label: x.name,
                    tokens: Math.round(x.tokens * k),
                  }));
                })()
              : c.rules.map((x) => ({ label: x.name, tokens: x.tokens }));
        for (const s of subs)
          rows.push(
            h(
              "div",
              { class: "agent-details-row is-sub" },
              h("span", { class: "agent-details-label" }, s.label),
              h("span", { class: "agent-details-num" }, formatTokens(s.tokens)),
              h("span", { class: "agent-details-num agent-details-pct" }, ""),
            ),
          );
      }
    }
    const free = tokenRow(
      "free",
      "Free space",
      c.free,
      Math.round((c.free / c.limit) * 1000) / 10,
      null,
    );
    rows.push(free);
    // Tools the requests only name (D319): loaded when the agent asks, not in the window yet.
    const deferred = c.deferred;
    for (const [n, tokens, label] of [
      [deferred.mcp, deferred.mcpTokens, "MCP tools (deferred)"],
      [deferred.builtIn, deferred.builtInTokens, "Built-in tools (deferred)"],
    ] as const) {
      if (!n) continue;
      const line = h(
        "div",
        { class: "agent-details-row is-token is-deferred" },
        h("span", { class: "agent-details-swatch is-deferred" }),
        h("span", { class: "agent-details-label" }, `${label} (${n})`),
        h("span", { class: "agent-details-num" }, formatTokens(tokens)),
        h("span", { class: "agent-details-num agent-details-pct" }, "—"),
      );
      setTooltip(
        line,
        `${n} tool${n === 1 ? "" : "s"} the agent loads by name when it needs them (tool_search): about ${tokens.toLocaleString()} tokens, not in the window until then`,
      );
      rows.push(line);
    }
    // The two settings that decide how much the window holds, changed here (as Claude Code's
    // "Auto-compact at"): the IDE's own agent only, an external one manages its context.
    const settings: HTMLElement[] = [];
    if (this.choice && !c.external) {
      // What's in effect: the setting, capped at the model's own window.
      const asked = this.lengthSetting(this.choice.local);
      const inEffect = this.limit !== null && this.limit > 0 ? this.limit : asked;
      const length = row("ruler", "Context length", formatTokens(inEffect), {
        action: "contextLength",
      });
      setTooltip(
        length,
        `${
          this.choice.local
            ? "Context to ask of local models (more uses more memory)"
            : "Most context to use with hosted models (less costs less per request)"
        }${inEffect < asked ? ` · Set to ${formatTokens(asked)}, this model takes ${formatTokens(inEffect)}` : ""} · Change`,
      );
      const at = this.autoCompactAt();
      const tokens = c.autoCompactChoices.find((x) => x.percent === at)?.tokens;
      const auto = row(
        "fold-vertical",
        "Auto-compact at",
        at === null ? "Off" : tokens !== undefined ? formatTokens(tokens) : `${at}%`,
        { action: "autoCompact" },
      );
      setTooltip(
        auto,
        at === null
          ? "Off: when the context fills up, the oldest messages are left out instead of summarized · Change"
          : "The older part of the chat is summarized once its messages pass this many tokens · Change",
      );
      settings.push(h("div", { class: "agent-details-rows agent-details-settings" }, length, auto));
    }
    // When the IDE's agent summarizes by itself, and a way to do it now (D409, as Claude Code's
    // Compact session); an external agent gets its own /compact.
    const extra: HTMLElement[] = [];
    if (this.deps.session.items.length) {
      const compact = h(
        "button",
        {
          class: "button button-secondary button-sm agent-details-compact",
          type: "button",
          "data-action": "compact",
          ...(c.external && { "data-external": "true" }),
          ...(this.deps.session.status.peek() !== "idle" && { disabled: "" }),
        },
        "Compact session",
      );
      setTooltip(
        compact,
        c.external
          ? "Ask the agent to compact its context (/compact)"
          : "Replace the conversation so far by a summary, to free up context",
        c.external ? undefined : "agent.compact",
      );
      const note =
        c.autoCompactIn === null
          ? null
          : h(
              "span",
              { class: "agent-details-muted" },
              `${formatTokens(c.autoCompactIn)} until auto-compact`,
            );
      extra.push(h("div", { class: "agent-details-compact-row" }, note, compact));
    }
    return {
      card: "context" as const,
      summary: `${c.percent}%`,
      body: [head, bar, ...settings, h("div", { class: "agent-details-rows" }, ...rows), ...extra],
    };
  }

  private changes(d: ChatDetailsData) {
    const c = d.changes;
    const s = this.deps.session;
    const line = h(
      "div",
      { class: "agent-details-row is-plain" },
      h(
        "span",
        { class: "agent-details-label" },
        h("span", { class: "is-added" }, `+${c.added}`),
        " ",
        h("span", { class: "is-removed" }, `−${c.removed}`),
        h(
          "span",
          { class: "agent-details-muted" },
          ` · ${c.files} file${c.files === 1 ? "" : "s"}`,
        ),
      ),
      c.review
        ? h("span", { class: "agent-details-num agent-details-muted" }, `${c.review} to review`)
        : null,
    );
    const actions: HTMLElement[] = [];
    if (c.review) {
      actions.push(
        link("Review", "agent.review", "Review this chat's edits"),
        link("Keep all", "agent.acceptAll", "Keep every edit waiting for review"),
        link("Undo all", "agent.rejectAll", "Put back what the files were before these edits"),
      );
    }
    const pr = s.pullRequest.peek();
    if (pr?.url) {
      const b = h(
        "button",
        { class: "agent-details-link", type: "button", "data-action": "url", "data-url": pr.url },
        pr.number ? `Pull request #${pr.number}` : "Pull request",
      );
      setTooltip(b, pr.title || pr.url);
      actions.push(b);
    } else if (
      d.environment.branch &&
      this.deps.host.has("agent.createPullRequest") &&
      this.deps.host.has("github.createPullRequest")
    ) {
      // A button on the changes' line, as in Claude Code's panel (D409).
      const create = h(
        "button",
        {
          class: "button button-secondary button-sm agent-details-compact",
          type: "button",
          "data-action": "run",
          "data-command": "agent.createPullRequest",
          ...(s.status.peek() !== "idle" && { disabled: "" }),
        },
        "Create PR",
      );
      setTooltip(
        create,
        "Ask the agent to commit this work on a branch and open a pull request",
        "agent.createPullRequest",
      );
      line.append(create);
    }
    return {
      card: "changes" as const,
      summary: `+${c.added} −${c.removed}`,
      body: [
        line,
        ...(actions.length ? [h("div", { class: "agent-details-actions" }, ...actions)] : []),
      ],
    };
  }

  private background(d: ChatDetailsData) {
    const now = Date.now();
    const rows = d.background.running.map((b) => {
      const custom =
        b.kind === "subagent"
          ? customModes.peek().find((m) => m.name === b.label && m.agent)
          : undefined;
      const lead =
        b.kind === "subagent"
          ? agentFace(faceOf(custom?.agent?.icon, b.label, custom?.model), {
              size: 16,
              state: "working",
            })
          : b.monitor
            ? icon("radio-tower")
            : b.serving
              ? icon("server")
              : h("span", { class: "agent-spinner" });
      const stop = b.noStop
        ? null
        : h(
            "button",
            {
              class: "icon-button agent-details-stop",
              type: "button",
              "data-action": "run",
              "data-command": b.kind === "subagent" ? "agent.stopSubagents" : "agent.killProcess",
              "data-id": b.id,
              "aria-label": `Stop ${b.label}`,
            },
            icon("square"),
          );
      if (stop)
        setTooltip(
          stop,
          "Stop",
          b.kind === "subagent" ? "agent.stopSubagents" : "agent.killProcess",
        );
      // A follow-up to a subagent while it works (D245).
      const message =
        b.kind === "subagent"
          ? h(
              "button",
              {
                class: "icon-button agent-details-stop",
                type: "button",
                "data-action": "run",
                "data-command": "agent.messageSubagent",
                "data-id": b.id,
                "aria-label": `Message ${b.label}`,
              },
              icon("messages-square"),
            )
          : null;
      if (message) setTooltip(message, "Send a follow-up", "agent.messageSubagent");
      const label = h(
        b.kind === "command" ? "button" : "span",
        {
          class: { "agent-details-label": true, "is-code": b.kind === "command" },
          ...(b.kind === "command" && {
            type: "button",
            "data-action": "run",
            "data-command": "agent.showProcessOutput",
            "data-id": b.id,
          }),
        },
        custom?.agent?.label ?? b.label,
      );
      if (b.kind === "command")
        setTooltip(
          label,
          `${b.monitor ? "Monitor: " : ""}${b.label}${b.detail ? `\n${b.detail}` : ""}\nShow what it printed`,
        );
      return h(
        "div",
        { class: "agent-details-row is-task", "data-key": `${b.kind}:${b.id}` },
        h("span", { class: "agent-details-lead" }, lead),
        label,
        h(
          "span",
          { class: "agent-details-num agent-details-muted" },
          formatElapsed(now - b.startedAt),
        ),
        message,
        stop,
      );
    });
    // Everything, finished ones too, in the Background tasks view (D326).
    const finished = h(
      "button",
      {
        class: "agent-details-row is-plain agent-details-muted agent-details-all",
        type: "button",
        "data-action": "run",
        "data-command": "agent.showBackgroundTasks",
      },
      d.background.finished
        ? `${d.background.finished} finished · show all`
        : "Show background tasks",
    );
    const helpers = d.background.helpers.map((x) => this.helperRow(x, now));
    const scheduled = d.background.scheduled.map((x) => this.scheduleRow(x, now));
    const running =
      d.background.running.length +
      d.background.helpers.filter((x) => !HELPER_DONE.has(x.state)).length;
    const pr = d.background.pullRequest ? pullRequestRow(d.background.pullRequest) : null;
    const summary = running
      ? `${running} running`
      : d.background.finished
        ? `${d.background.finished} finished`
        : d.background.scheduled.length || !d.background.pullRequest
          ? `${d.background.scheduled.length} scheduled`
          : `watching #${d.background.pullRequest.number}`;
    return {
      card: "background" as const,
      summary,
      body: [
        ...(pr ? [pr] : []),
        ...helpers,
        ...rows,
        ...scheduled,
        ...(finished ? [finished] : []),
      ],
    };
  }

  /** A scheduled message (D253): clock, label, when it runs next; Run now and Cancel. */
  private scheduleRow(x: ChatDetailsData["background"]["scheduled"][number], now: number) {
    const button = (command: string, glyph: "play" | "x", label: string) => {
      const b = h(
        "button",
        {
          class: "icon-button agent-details-stop",
          type: "button",
          "data-action": "run",
          "data-command": command,
          "data-id": x.id,
          "aria-label": `${label}: ${x.label}`,
        },
        icon(glyph),
      );
      setTooltip(b, label, command);
      return b;
    };
    const label = h("span", { class: "agent-details-label" }, x.label);
    setTooltip(
      label,
      `${x.label}
${x.repeat} · next ${describeNext(x.next, now)}`,
    );
    return h(
      "div",
      { class: "agent-details-row is-task", "data-key": `schedule:${x.id}` },
      h("span", { class: "agent-details-lead" }, icon("clock")),
      label,
      h("span", { class: "agent-details-num agent-details-muted" }, describeNext(x.next, now)),
      button("agent.runScheduleNow", "play", "Run now"),
      button("agent.cancelSchedule", "x", "Cancel"),
    );
  }

  /**
   * A helper in its own worktree (D231): face, label, state and time, its +/− when known; Stop
   * while it works, Review and Merge once it's done.
   */
  private helperRow(x: ChatDetailsData["background"]["helpers"][number], now: number): HTMLElement {
    const done = HELPER_DONE.has(x.state);
    const lead = agentFace(faceOf(x.icon, x.agent, agentOwnModel(x.agent)), {
      size: 16,
      label: x.label,
      state:
        x.state === "error"
          ? "failed"
          : x.state === "waiting"
            ? "waiting"
            : done
              ? "idle"
              : "working",
    });
    const stat =
      x.added !== undefined || x.removed !== undefined
        ? h(
            "span",
            { class: "agent-details-num" },
            h("span", { class: "is-added" }, `+${x.added ?? 0}`),
            " ",
            h("span", { class: "is-removed" }, `−${x.removed ?? 0}`),
          )
        : null;
    const head = h(
      "div",
      { class: "agent-details-row is-task" },
      h("span", { class: "agent-details-lead" }, lead),
      h(
        "span",
        { class: "agent-details-label" },
        x.label,
        h("span", { class: "agent-details-muted" }, ` · ${HELPER_STATES[x.state]}`),
      ),
      stat,
      h(
        "span",
        { class: "agent-details-num agent-details-muted" },
        formatElapsed((x.finishedAt ?? now) - x.startedAt),
      ),
      done
        ? null
        : (() => {
            const stop = h(
              "button",
              {
                class: "icon-button agent-details-stop",
                type: "button",
                "data-action": "helper",
                "data-command": "agent.stopHelper",
                "data-id": x.id,
                "aria-label": `Stop ${x.label}`,
              },
              icon("square"),
            );
            setTooltip(stop, "Stop (its worktree and changes stay)", "agent.stopHelper");
            return stop;
          })(),
    );
    setTooltip(head, `${x.label}${x.role ? ` · ${x.role}` : ""} in its own worktree`);
    if (!done || (x.state === "stopped" && !x.files))
      return h("div", { "data-key": `helper:${x.id}` }, head);
    const action = (label: string, act: string, tip: string) => {
      const b = h(
        "button",
        {
          class: "agent-details-link",
          type: "button",
          "data-action": "helper",
          "data-command": "agent.helpers",
          "data-id": x.id,
          "data-act": act,
        },
        label,
      );
      setTooltip(b, tip, "agent.helpers");
      return b;
    };
    return h(
      "div",
      { "data-key": `helper:${x.id}` },
      head,
      h(
        "div",
        { class: "agent-details-actions is-row" },
        action("Review", "review", "Compare its changes with this folder"),
        action("Merge", "merge", "Merge its changes into this folder (asks first)"),
      ),
    );
  }

  private plan() {
    const steps = this.deps.session.plan.peek();
    const done = steps.filter((s) => s.status === "done").length;
    return {
      card: "plan" as const,
      summary: `${done}/${steps.length}`,
      body: [
        h(
          "ol",
          { class: "agent-details-steps" },
          ...steps.map((s) =>
            h(
              "li",
              { class: `is-${s.status}` },
              s.status === "done"
                ? icon("check")
                : s.status === "in_progress"
                  ? h("span", { class: "agent-spinner" })
                  : h("span", { class: "agent-details-dot" }),
              h("span", null, s.text),
            ),
          ),
        ),
      ],
    };
  }

  // ---- actions -------------------------------------------------------------------------------

  /** A grip was pressed: the click that follows it mustn't fold the card. */
  private suppressClick = false;
  private suppressUntil = 0;
  /** Ends a drag in progress (the panel closed or was disposed meanwhile). */
  private endDrag: (() => void) | null = null;

  /**
   * Drags a card by its header's grip (D409): the card goes before the one under the pointer, or
   * to the end below the last; agent.moveDetailsCard keeps the order for every chat.
   */
  private startDrag(e: PointerEvent): void {
    const grip = (e.target as Element).closest<HTMLElement>("[data-grip]");
    if (!grip || e.button !== 0 || !this.element.contains(grip)) return;
    e.preventDefault();
    e.stopPropagation();
    this.suppressClick = true;
    this.endDrag?.();
    const card = grip.dataset.grip as DetailsCard;
    const sections = () => [...this.body.querySelectorAll<HTMLElement>("section[data-card]")];
    const clear = () => {
      for (const s of sections()) s.classList.remove("is-drop-before", "is-dragging");
      this.body.classList.remove("is-drop-end");
    };
    sections()
      .find((s) => s.dataset.card === card)
      ?.classList.add("is-dragging");
    let before: DetailsCard | null | undefined;
    const move = (ev: PointerEvent) => {
      clear();
      sections()
        .find((s) => s.dataset.card === card)
        ?.classList.add("is-dragging");
      const over = sections().find((s) => {
        const r = s.getBoundingClientRect();
        return ev.clientY < r.top + r.height / 2;
      });
      before = (over?.dataset.card as DetailsCard | undefined) ?? null;
      if (over) over.classList.add("is-drop-before");
      else this.body.classList.add("is-drop-end");
    };
    const finish = (commit: boolean) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      clear();
      this.endDrag = null;
      // The click that ends the press comes right after: ignored, then clicks count again.
      this.suppressClick = false;
      this.suppressUntil = performance.now() + 100;
      if (commit && before !== undefined && before !== card)
        this.deps.run("agent.moveDetailsCard", { card, ...(before && { before }) });
    };
    const up = () => finish(true);
    const cancel = () => finish(false);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    this.endDrag = () => finish(false);
  }

  private onClick(e: MouseEvent): void {
    if (this.suppressClick || performance.now() < this.suppressUntil) {
      e.preventDefault();
      return;
    }
    const el = (e.target as Element).closest<HTMLElement>("[data-action]");
    if (!el || !this.element.contains(el) || el.hasAttribute("disabled")) return;
    const { session, host, run } = this.deps;
    const a = el.dataset.action;
    if (a === "fold") {
      const card = el.dataset.card as DetailsCard;
      host.setFolded(session.id, card, !untracked(() => host.foldedOf(session.id)).has(card));
    } else if (a === "sub") {
      const id = el.dataset.fold ?? "";
      if (this.open.has(id)) this.open.delete(id);
      else this.open.add(id);
      this.render(false);
    } else if (a === "run") {
      const command = el.dataset.command ?? "";
      run(command, {
        // Process and schedule commands take only their id; the rest act on this chat.
        ...(!/Process|Schedule/.test(command) && { session: session.id }),
        ...(el.dataset.id && { id: el.dataset.id }),
        ...(el.dataset.off && { off: true }),
      });
    } else if (a === "helper") {
      const id = el.dataset.id ?? "";
      if (el.dataset.command === "agent.stopHelper") run("agent.stopHelper", { helper: id });
      else run("agent.helpers", { helper: id, action: el.dataset.act });
    } else if (a === "url") run("agent.openLink", { url: el.dataset.url });
    else if (a === "openFolder") run("workspace.openFolder", {});
    else if (a === "chatFolder") run("agent.chatFolder", { session: session.id, reveal: true });
    else if (a === "folder") this.revealFolder(el.dataset.extra !== undefined, el.dataset.path);
    else if (a === "model") this.deps.showModelMenu(el);
    else if (a === "agent") run("agent.editAgent", { name: el.dataset.name });
    else if (a === "connector") this.connectorMenu(el, el);
    else if (a === "mode") this.showModes(el);
    else if (a === "outputStyle") run("agent.setOutputStyle", {});
    else if (a === "storage") run("storage.show", {});
    else if (a === "instructions") run("agent.showInstructions", {});
    else if (a === "memory") run("agent.showMemory", {});
    else if (a === "branch") run("git.checkout", {});
    else if (a === "contextLength") this.showLengths(el);
    else if (a === "autoCompact") this.showAutoCompact(el);
    else if (a === "compact") {
      // An external agent compacts its own context: its /compact (D409).
      if (el.dataset.external) run("agent.send", { session: session.id, message: "/compact" });
      else run("agent.compact", { session: session.id });
    }
  }

  /** Shows a folder row's folder: an added one (`extra`) by its path, else the chat's own. */
  private revealFolder(extra: boolean, path: string | undefined): void {
    const { session, run } = this.deps;
    if (extra) {
      if (path) run("explorer.reveal", { path });
      return;
    }
    const folder = session.folder.peek();
    if (!folder) return;
    // The open folder shows in the explorer; another one (the chat moved on) in the system's.
    const open = this.deps.openFolder.peek();
    // This window's chat may be stored with its workspace file (D251), which the explorer
    // doesn't list: its first folder is revealed instead.
    if (open && this.deps.isThisWorkspace(folder)) run("explorer.reveal", { path: open });
    else run("explorer.revealInOs", { path: folder });
  }

  /** A folder row's menu (right-click): where it is, another folder, one more beside it. */
  /** A background row's menu (D526), the Background tasks view's. True when it opened. */
  private taskMenu(e: MouseEvent): boolean {
    const row = (e.target as Element).closest<HTMLElement>(".agent-details-row.is-task");
    const id = row?.dataset.key?.replace(/^(subagent|command):/, "");
    if (!row || !id || !this.element.contains(row)) return false;
    const session = this.deps.session.id;
    const tasks = backgroundTaskSource.peek()?.tasks(session) ?? [];
    const task = tasks.find((t) => t.id === id);
    if (!task) return false;
    const finished = tasks.filter((t) => t.status !== "running").length;
    const items = backgroundTaskMenu(task, session, finished, (c, i) => this.deps.run(c, i));
    if (!items.length) return false;
    e.preventDefault();
    showContextMenu(e.clientX, e.clientY, items);
    return true;
  }

  /**
   * A connector row's menu (a click, or a right-click at the pointer): what it is doing, whose
   * it is (this project's, the team's, the user's own in the IDE, or the agent's own), then
   * reconnect, disconnect and the rest. Each item is the MCP page's command.
   */
  private connectorMenu(el: HTMLElement, anchor: MenuAnchor): void {
    const name = el.dataset.name ?? "";
    const { run } = this.deps;
    const own = el.dataset.own !== undefined;
    const c = own
      ? this.lastData?.agentConnectors.find((x) => x.name === name)
      : this.connectors.find((x) => x.name === name);
    if (!c) return;
    const tools = `${c.tools} tool${c.tools === 1 ? "" : "s"}`;
    const items: MenuItem[] = [];
    if (own) {
      items.push(
        { label: `Connected · ${tools}`, icon: "check", disabled: true, heading: name },
        { label: "The agent's own: set up in the agent, not in the IDE", disabled: true },
      );
    } else {
      const s = c as Connector;
      const state =
        s.state === "running"
          ? `Connected · ${tools}`
          : s.state === "failed"
            ? `Failed${s.error ? `: ${s.error.slice(0, 80)}` : ""}`
            : s.state === "starting"
              ? "Connecting…"
              : s.state === "waiting"
                ? "Waiting for you"
                : "Not connected yet: starts when the agent needs it";
      const started = s.state !== "not started";
      items.push(
        {
          label: state,
          icon: s.state === "running" ? "check" : s.state === "failed" ? "triangle-alert" : "plug",
          disabled: true,
          heading: name,
        },
        { label: connectorWhere(s), disabled: true },
        {
          label: started ? "Reconnect" : "Connect",
          icon: "refresh-cw",
          separatorBefore: true,
          run: () => run("agent.mcpServers", { restart: name }),
        },
        {
          label: "Disconnect",
          icon: "ban",
          tooltip: "Turns it off for the agent; turn it on again in Customize, MCP servers",
          run: () => run("agent.setMcpServerEnabled", { server: name, enabled: false }),
        },
        {
          label: "Configure…",
          icon: "settings",
          separatorBefore: true,
          run: () => run("agent.configureMcpServer", { server: name }),
        },
        {
          label: "Sign in, sampling, remove…",
          icon: "ellipsis",
          run: () => run("agent.mcpServerActions", { server: name }),
        },
        { label: "All MCP servers", icon: "server", run: () => run("agent.showMcpPage") },
      );
    }
    this.menu?.dispose();
    this.menu =
      "x" in anchor ? showContextMenu(anchor.x, anchor.y, items) : showMenu(anchor, items, name);
  }

  private onContextMenu(e: MouseEvent): void {
    if (this.taskMenu(e)) return;
    const connector = (e.target as Element).closest<HTMLElement>("[data-action='connector']");
    if (connector && this.element.contains(connector)) {
      e.preventDefault();
      this.connectorMenu(connector, { x: e.clientX, y: e.clientY });
      return;
    }
    const el = (e.target as Element).closest<HTMLElement>(
      "[data-action='folder'], [data-action='openFolder']",
    );
    if (el?.dataset.action === "openFolder" && this.deps.openFolder.peek()) return;
    if (!el || !this.element.contains(el)) return;
    e.preventDefault();
    const { run, host } = this.deps;
    const path = el.dataset.path;
    const extra = el.dataset.extra !== undefined;
    // In this window's workspace: the explorer lists it, and folders can join it.
    const first = this.deps.openFolder.peek();
    const open = !!path && !!first && this.deps.isThisWorkspace(path);
    // A chat stored with its workspace file (D251): a terminal starts in the first folder.
    const cwd = open && !extra ? first : path;
    const items: MenuItem[] = [];
    if (path) {
      if (open || extra)
        items.push({
          label: "Reveal in explorer",
          icon: "folder",
          // Not a click on the row: it may have been redrawn while the menu was open.
          run: () => this.revealFolder(extra, path),
        });
      items.push(
        {
          label: "Reveal in file manager",
          icon: "folder-open",
          run: () => run("explorer.revealInOs", { path }),
        },
        {
          label: "Copy path",
          icon: "copy",
          separatorBefore: true,
          run: () => run("explorer.copyPath", { path }),
        },
      );
      // A folder to start in: not a workspace file (another window's chat kept with one).
      if (host.has("terminal.create") && cwd && !/\.code-workspace$/i.test(cwd))
        items.push({
          label: "Open in terminal",
          icon: "terminal",
          run: () => run("terminal.create", { cwd }),
        });
    }
    items.push({
      // "Change" only for this window's folder: another chat's folder isn't what it replaces.
      label: open || extra ? "Change folder…" : "Open folder…",
      icon: "folder-open",
      separatorBefore: !!path,
      run: () => run("workspace.openFolder", {}),
    });
    // Beside the open one (a multi-root workspace): the agent works in every folder of it.
    if (!path || open || extra)
      items.push({
        label: "Add folder…",
        icon: "folder-plus",
        run: () => run("workspace.addFolder", {}),
      });
    if (extra)
      items.push({
        label: "Remove from workspace",
        icon: "x",
        separatorBefore: true,
        run: () => run("workspace.removeFolder", { path }),
      });
    this.menu?.dispose();
    this.menu = showContextMenu(e.clientX, e.clientY, items);
  }

  /** The context length in use for local or hosted models (the setting, else its default). */
  private lengthSetting(local: boolean): number {
    const value = untracked(() =>
      this.deps.setting(local ? "agent.contextLength" : "agent.cloudContextLength"),
    );
    return typeof value === "number" && value > 0 ? value : local ? 16_384 : 200_000;
  }

  private showLengths(anchor: HTMLElement): void {
    const choice = this.choice;
    if (!choice) return;
    const current = this.lengthSetting(choice.local);
    const key = choice.local ? "agent.contextLength" : "agent.cloudContextLength";
    this.menu?.dispose();
    this.menu = showMenu(
      anchor,
      [
        ...contextLengthChoices(choice.local, choice.max, current).map(
          (n): MenuItem => ({
            label: n === choice.max ? `${formatTokens(n)} (the model's window)` : formatTokens(n),
            checked: n === current,
            run: () => this.deps.run("settings.set", { key, value: n }),
          }),
        ),
        {
          label: "Custom…",
          separatorBefore: true,
          run: () => this.deps.run("agent.setContextLength", { local: choice.local }),
        },
      ],
      "Context length",
    );
  }

  /** agent.autoCompactAt as a percent, or null when automatic summaries are off. */
  private autoCompactAt(): number | null {
    return untracked(() =>
      this.deps.setting("agent.autoCompact") === false
        ? null
        : autoCompactPercent(this.deps.setting("agent.autoCompactAt")),
    );
  }

  /** When the chat is summarized by itself: a size in tokens of messages (sooner … later), or never. */
  private showAutoCompact(anchor: HTMLElement): void {
    const at = this.autoCompactAt();
    const choices = this.lastData?.context?.autoCompactChoices ?? [];
    const { run } = this.deps;
    const items: MenuItem[] = choices.map((x, i) => ({
      label: `${formatTokens(x.tokens)}${
        x.percent === AUTO_COMPACT_DEFAULT
          ? " (default)"
          : i === 0
            ? " (sooner)"
            : i === choices.length - 1
              ? " (later)"
              : ""
      }`,
      checked: at === x.percent,
      run: () => {
        run("settings.set", { key: "agent.autoCompactAt", value: x.percent });
        if (at === null) run("settings.set", { key: "agent.autoCompact", value: true });
      },
    }));
    items.push({
      label: "Off",
      checked: at === null,
      separatorBefore: true,
      run: () => run("settings.set", { key: "agent.autoCompact", value: false }),
    });
    this.menu?.dispose();
    this.menu = showMenu(anchor, items, "Auto-compact at");
  }

  private showModes(anchor: HTMLElement): void {
    const { session, run } = this.deps;
    // How the chat works, whichever agent it's with (D249); agents are picked in the composer.
    const current = session.work();
    const item = (mode: string, label: string, glyph: IconName): MenuItem => ({
      label,
      icon: glyph,
      checked: current === mode,
      run: () => run("agent.setChatMode", { session: session.id, mode }),
    });
    this.menu?.dispose();
    this.menu = showMenu(
      anchor,
      [
        item("agent", "Agent", "agent"),
        item("plan", "Plan", "list-tree"),
        item("ask", "Ask", "message-circle-question"),
      ],
      "Mode",
    );
  }

  dispose(): void {
    this.endDrag?.();
    clearTimeout(this.timer);
    clearTimeout(this.tick);
    this.menu?.dispose();
    this.store.dispose();
  }
}

function modeIcon(mode: string): IconName {
  return mode === "plan"
    ? "list-tree"
    : mode === "ask"
      ? "message-circle-question"
      : mode === "agent"
        ? "agent"
        : "sparkles";
}

/** A row: a leading icon (or element), the text, an optional value on the right. */
/** Whose a connector is and where it is set up, as a line of its menu and tooltip. */
function connectorWhere(c: Connector): string {
  const file = c.source ? ` (${c.source})` : "";
  if (c.where === "project") return `This project's${file}`;
  if (c.where === "team") return `Your team's${file}`;
  return `Yours, in the IDE${file}`;
}

function row(
  lead: IconName | HTMLElement,
  text: string | HTMLElement,
  value: string | null = null,
  action: { action: string; name?: string } | null = null,
): HTMLElement {
  return h(
    action ? "button" : "div",
    {
      class: { "agent-details-row": true, "is-action": !!action },
      ...(action && { type: "button", "data-action": action.action }),
      ...(action?.name && { "data-name": action.name }),
    },
    h("span", { class: "agent-details-lead" }, typeof lead === "string" ? icon(lead) : lead),
    typeof text === "string" ? h("span", { class: "agent-details-label" }, text) : text,
    value === null ? null : h("span", { class: "agent-details-num" }, value),
  );
}

/** A context row: color square, label (a fold when it has parts), tokens, percent. */
function tokenRow(
  key: ContextKey | "free",
  label: string,
  tokens: number,
  percent: number,
  fold: { id: string; open: boolean } | null,
): HTMLElement {
  return h(
    fold ? "button" : "div",
    {
      class: { "agent-details-row": true, "is-token": true, "is-action": !!fold },
      ...(fold && {
        type: "button",
        "data-action": "sub",
        "data-fold": fold.id,
        "aria-expanded": String(fold.open),
      }),
    },
    h("span", { class: `agent-details-swatch is-${key}` }),
    h(
      "span",
      { class: "agent-details-label" },
      label,
      fold ? icon(fold.open ? "chevron-down" : "chevron-right") : null,
    ),
    h("span", { class: "agent-details-num" }, formatTokens(tokens)),
    h("span", { class: "agent-details-num agent-details-pct" }, `${percent}%`),
  );
}

/** A quiet text button that runs `command` for the chat. */
function link(label: string, command: string, tooltip: string): HTMLElement {
  const b = h(
    "button",
    { class: "agent-details-link", type: "button", "data-action": "run", "data-command": command },
    label,
  );
  setTooltip(b, tooltip, command);
  return b;
}

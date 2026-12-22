// The Customize page (D205, dock view `agent.customize`; laid out as Settings is since D516):
// one tab for everything that shapes the agent. On the left, a search field and the sections
// grouped by what they are for (models, agents, what it knows, what it can do, what it may
// do); on the right the open section's own page (its DockViewDescriptor, not a tab type of its
// own). Overview comes first: what needs the user, then each group at a glance. Every way in
// (agent.showSetup, agent.showAgentConfig, agent.showRules, agent.showAutoApprove,
// agent.showMcpPage, agent.showDocs, agent.customize) opens this tab at its section.
import type { Json } from "../../core/dock/index";
import { h, on } from "../../core/dom/index";
import { Emitter } from "../../core/events/index";
import { type Disposable, DisposableStore, toDisposable } from "../../core/lifecycle/index";
import { effect, signal } from "../../core/reactive/index";
import { s } from "../../core/schema/index";
import { type IconName, icon } from "../../ui/Icon";
import { setTooltip } from "../../ui/Tooltip";
import type {
  DockView,
  DockViewContext,
  DockViewDescriptor,
  TabAction,
} from "../../workbench/dock/views";
import type { WorkbenchServices } from "../../workbench/services";

export const CUSTOMIZE_VIEW = "agent.customize";
/** The first page: not a registered section, the shell draws it. */
export const OVERVIEW = "overview";

/** What a section is for: the navigation's groups, in this order. */
export type CustomizeGroup = "models" | "agents" | "knows" | "can" | "may";

const GROUPS: readonly { id: CustomizeGroup; label: string; icon: IconName }[] = [
  { id: "models", label: "Models", icon: "plug" },
  { id: "agents", label: "Agents", icon: "bot" },
  { id: "knows", label: "What it knows", icon: "book-open" },
  { id: "can", label: "What it can do", icon: "zap" },
  { id: "may", label: "What it may do", icon: "shield" },
];

/** One thing a section holds (a rule, a server, a skill): counted, searched, and flagged. */
export interface CustomizeItem {
  label: string;
  detail?: string;
  /** What the user has to do for it to work ("Sign in"): listed under Needs you. */
  needs?: string;
}

export interface CustomizeSection {
  id: string;
  /** Its name in the navigation. */
  label: string;
  /** The page's heading (default: the label). */
  title?: string;
  icon: IconName;
  /** What it holds: the line under the heading, searched by the box. */
  detail: string;
  /** More words the search box finds it by (provider names, "subagents"…). */
  keywords?: string;
  order: number;
  group: CustomizeGroup;
  /** The page itself; only `create` is used. */
  page: Pick<DockViewDescriptor, "create">;
  /** What it holds now, for the count, the search and Needs you. */
  items?: () => Promise<CustomizeItem[]>;
  /**
   * Its page lists things by where they live (its groups carry data-group or data-scope:
   * project / workspace, user, team): the shell shows All, This project and You over it.
   */
  scopes?: boolean;
  /** One line for the overview in place of the count ("Chats use …"). */
  summary?: () => string;
}

/** The sections, in order; extensions of the agent add theirs (registerCustomize). */
const sections = signal<CustomizeSection[]>([]);
let live: CustomizeView | null = null;

/** Adds a section (removed when the returned disposable is). */
export function addCustomizeSection(section: CustomizeSection): Disposable {
  sections.value = [...sections.peek().filter((x) => x.id !== section.id), section].sort(
    (a, b) => a.order - b.order,
  );
  return toDisposable(() => {
    sections.value = sections.peek().filter((x) => x !== section);
  });
}

/** The sections in their order (D409: the Chats view's right-click on Customize lists them). */
export function customizeSections(): readonly Pick<CustomizeSection, "id" | "label" | "icon">[] {
  return sections.peek();
}

/** Opens the Customize tab at `section` (the overview without). */
export function openCustomize(services: WorkbenchServices, section?: string): { tabId: string } {
  if (section && section !== OVERVIEW && !sections.peek().some((x) => x.id === section))
    throw new Error(
      `No Customize section "${section}" (${[OVERVIEW, ...sections.peek().map((x) => x.id)].join(
        ", ",
      )}).`,
    );
  live?.show(section ?? null);
  const tabId = services.dock.openView(CUSTOMIZE_VIEW, section ? { section } : null, "main", true);
  return { tabId };
}

const stateSection = (state: Json | null): string | null =>
  state && typeof state === "object" && !Array.isArray(state) && typeof state.section === "string"
    ? state.section
    : null;

const matches = (q: string, ...texts: (string | undefined)[]): boolean =>
  texts.some((t) => t?.toLowerCase().includes(q));

/** "3 rules", "2 MCP servers": a name in capitals (MCP) stays as it is written. */
const plural = (n: number, label: string): string =>
  `${n} ${label.replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase())}`;

class CustomizeView implements DockView {
  private shownPage = "";
  readonly element: HTMLElement;
  private readonly store = new DisposableStore();
  /** The navigation's and the overview's listeners, renewed with each draw. */
  private readonly drawn = this.store.add(new DisposableStore());
  private readonly changed = new Emitter<void>();
  readonly onDidChange = this.changed.event;
  private readonly query = signal("");
  private readonly current = signal<string>(OVERVIEW);
  /** What each section holds, as last read (id → items). */
  private readonly found = signal<ReadonlyMap<string, CustomizeItem[]>>(new Map());
  private readonly nav: HTMLElement;
  private readonly head: HTMLElement;
  /** The overview and the search results. */
  private readonly own: HTMLElement;
  private readonly body: HTMLElement;
  private readonly scroller: HTMLElement;
  /** All / This project / You, over a page that lists by where things live. */
  private readonly filter: HTMLElement;
  private readonly scope = signal<"all" | "project" | "user">("all");
  private readonly searches: HTMLInputElement[] = [];
  private child: { id: string; view: DockView; store: DisposableStore } | null = null;
  private visible = false;
  private reading = 0;

  constructor(
    state: Json | null,
    private readonly ctx: DockViewContext,
    private readonly services: WorkbenchServices,
  ) {
    const searchBox = (where: string) => {
      const input = h("input", {
        class: "input settings-search-input",
        type: "search",
        placeholder: "Search Customize",
        "aria-label": "Search Customize",
        spellcheck: "false",
      }) as HTMLInputElement;
      this.searches.push(input);
      this.store.add(
        on(input, "input", () => {
          for (const other of this.searches) if (other !== input) other.value = input.value;
          this.query.value = input.value;
        }),
      );
      this.store.add(
        on(input, "keydown", (e) => {
          if (e.key === "Escape" && input.value) {
            e.stopPropagation();
            this.clearSearch();
          }
          if (e.key !== "Enter") return;
          const first = this.hits()[0];
          if (first) this.show(first.section.id);
        }),
      );
      return h("div", { class: `settings-search ${where}` }, icon("search"), input);
    };
    this.nav = h("div", { class: "settings-nav-items" });
    this.head = h("header", { class: "customize-head" });
    this.own = h("div", { class: "customize-own ai-setup" });
    this.body = h("div", { class: "customize-body" });
    this.filter = h("div", {
      class: "segmented customize-filter",
      role: "radiogroup",
      "aria-label": "Show",
    });
    for (const [id, label] of [
      ["all", "All"],
      ["project", "This project"],
      ["user", "You"],
    ] as const) {
      const b = h(
        "button",
        { class: "segment", type: "button", role: "radio", "data-show": id },
        label,
      );
      this.store.add(
        on(b, "click", () => {
          this.scope.value = id;
        }),
      );
      this.filter.append(b);
    }
    this.store.add(
      effect(() => {
        const scope = this.scope.value;
        this.body.dataset.show = scope;
        for (const b of this.filter.children) {
          const picked = (b as HTMLElement).dataset.show === scope;
          b.classList.toggle("is-selected", picked);
          b.setAttribute("aria-checked", String(picked));
        }
        return undefined;
      }),
    );
    this.scroller = h(
      "div",
      { class: "customize-scroll" },
      this.head,
      this.filter,
      this.own,
      this.body,
    );
    this.element = h(
      "div",
      { class: "customize", tabindex: "-1" },
      h(
        "div",
        { class: "settings-layout customize-layout" },
        h(
          "nav",
          { class: "settings-nav customize-nav", "aria-label": "Customize sections" },
          searchBox("is-nav"),
          this.nav,
        ),
        h("div", { class: "customize-main" }, searchBox("is-header"), this.scroller),
      ),
    );
    this.store.add(this.changed);
    this.current.value = stateSection(state) ?? OVERVIEW;
    this.store.add(
      effect(() => {
        const current = this.current.value;
        this.draw(sections.value, this.query.value.trim().toLowerCase(), current);
        this.found.value;
        // Another page starts at its top, not where the last one was left.
        if (current !== this.shownPage) {
          this.shownPage = current;
          this.scroller.scrollTop = 0;
        }
        return undefined;
      }),
    );
    // A section that arrives later (or goes) shows up without reopening.
    this.store.add(
      effect(() => {
        sections.value;
        queueMicrotask(() => void this.read());
        return undefined;
      }),
    );
    // Settings hold much of what the sections list (what is off, the model, the patterns).
    this.store.add(
      effect(() => {
        services.settings.version.value;
        if (this.visible) queueMicrotask(() => void this.read());
        return undefined;
      }),
    );
    live = this;
  }

  /** Asks every section what it holds; a slower, older answer never replaces a newer one. */
  private async read(): Promise<void> {
    if (this.store.isDisposed) return;
    const turn = ++this.reading;
    const out = new Map<string, CustomizeItem[]>();
    await Promise.all(
      sections.peek().map(async (x) => {
        if (!x.items) return;
        const items = await x.items().catch(() => null);
        if (items) out.set(x.id, items);
      }),
    );
    if (turn === this.reading && !this.store.isDisposed) this.found.value = out;
  }

  /** The sections and items the search finds, sections first. */
  private hits(): { section: CustomizeSection; item?: CustomizeItem }[] {
    const q = this.query.peek().trim().toLowerCase();
    if (!q) return [];
    const out: { section: CustomizeSection; item?: CustomizeItem }[] = [];
    const list = sections.peek();
    for (const x of list)
      if (matches(q, x.label, x.title, x.detail, x.keywords, x.id)) out.push({ section: x });
    for (const x of list)
      for (const item of this.found.peek().get(x.id) ?? [])
        if (matches(q, item.label, item.detail)) out.push({ section: x, item });
    return out;
  }

  private clearSearch(): void {
    for (const input of this.searches) input.value = "";
    this.query.value = "";
  }

  private draw(list: CustomizeSection[], q: string, current: string): void {
    this.drawn.clear();
    const st = this.drawn;
    const found = this.found.peek();
    const active = q ? null : current;
    const item = (
      id: string,
      label: string,
      glyph: IconName,
      detail: string,
      trailing: (HTMLElement | null)[] = [],
    ) => {
      const selected = id === active;
      const el = h(
        "button",
        {
          class: { "settings-nav-item": true, "is-selected": selected },
          type: "button",
          "aria-label": label,
          "data-section": id,
          ...(selected && { "aria-current": "page" }),
        },
        icon(glyph),
        h("span", { class: "settings-nav-label" }, label),
        ...trailing,
      );
      setTooltip(el, detail, undefined, { placement: "right" });
      st.add(on(el, "click", () => this.show(id)));
      return el;
    };
    const rows: HTMLElement[] = [
      item(OVERVIEW, "Overview", "layout-dashboard", "What needs you, and everything at a glance"),
    ];
    for (const group of GROUPS) {
      const mine = list.filter((x) => x.group === group.id);
      if (!mine.length) continue;
      rows.push(
        h("div", { class: "settings-nav-separator", role: "separator" }),
        h("div", { class: "customize-nav-group" }, group.label),
      );
      for (const x of mine) {
        const items = found.get(x.id);
        const needs = items?.some((i) => i.needs);
        rows.push(
          item(x.id, x.label, x.icon, x.detail, [
            needs
              ? h("span", { class: "customize-nav-dot", role: "img", "aria-label": "Needs you" })
              : null,
            items && x.items
              ? h("span", { class: "customize-nav-count" }, String(items.length))
              : null,
          ]),
        );
      }
    }
    // The agent's other settings (modes, tools, voice…) are on the Settings page (D270).
    const settingsLink = h(
      "button",
      {
        class: "settings-nav-item is-link",
        type: "button",
        "aria-label": "Agent settings",
        "data-command": "settings.open",
      },
      icon("settings"),
      h("span", { class: "settings-nav-label" }, "Agent settings"),
      h("span", { class: "settings-nav-arrow" }, icon("arrow-up-right")),
    );
    setTooltip(settingsLink, "The agent's other settings: modes, tools, voice…", undefined, {
      placement: "right",
    });
    st.add(
      on(settingsLink, "click", () => {
        void this.services.dispatcher
          .execute("settings.open", { category: "Agent" })
          .catch(() => {});
      }),
    );
    rows.push(h("div", { class: "settings-nav-separator", role: "separator" }), settingsLink);
    this.nav.replaceChildren(...rows);

    const section = list.find((x) => x.id === current);
    if (q) {
      this.setHead(`Results for “${this.query.peek().trim()}”`, null);
      this.own.replaceChildren(...this.results(st));
    } else if (!section) {
      this.setHead("Customize", "Everything that shapes how the agent works, by what it is for.");
      this.own.replaceChildren(...this.overview(st, list));
    } else {
      this.setHead(section.title ?? section.label, section.detail);
      this.own.replaceChildren();
    }
    const showOwn = !!q || !section;
    this.filter.hidden = showOwn || !section?.scopes;
    if (this.filter.hidden) this.scope.value = "all";
    this.own.hidden = !showOwn;
    this.body.hidden = showOwn;
    if (section && this.child?.id !== section.id) queueMicrotask(() => this.mount(section.id));
    if (!section) queueMicrotask(() => this.unmount());
  }

  private setHead(title: string, lead: string | null): void {
    this.head.replaceChildren(
      h("h1", { class: "ai-title" }, title),
      ...(lead ? [h("p", { class: "ai-lead" }, lead)] : []),
    );
  }

  private row(
    st: DisposableStore,
    o: { glyph: IconName; name: string; badge?: string; detail?: string; go: string; end?: Node },
    attrs: Record<string, string> = {},
  ): HTMLElement {
    const el = h(
      "button",
      { ...attrs, class: "mcp-row page-row customize-row", type: "button" },
      h("span", { class: "mcp-row-icon" }, icon(o.glyph)),
      h(
        "span",
        { class: "mcp-row-main" },
        h(
          "span",
          { class: "mcp-row-title" },
          h("span", { class: "mcp-row-name" }, o.name),
          o.badge ? h("span", { class: "ai-tag" }, o.badge) : null,
        ),
        o.detail ? h("span", { class: "mcp-row-detail" }, o.detail) : null,
      ),
      o.end ?? h("span", { class: "customize-row-go" }, icon("chevron-right")),
    );
    st.add(
      on(el, "click", () => {
        this.clearSearch();
        this.show(o.go);
      }),
    );
    return el;
  }

  private group(title: string, count: number | null, rows: HTMLElement[]): HTMLElement {
    return h(
      "section",
      { class: "mcp-group" },
      h(
        "div",
        { class: "page-group-head" },
        h(
          "h2",
          { class: "mcp-group-title" },
          count === null ? title : `${title} `,
          count === null ? null : h("span", { class: "mcp-group-count" }, String(count)),
        ),
      ),
      h("div", { class: "mcp-list" }, ...rows),
    );
  }

  private overview(st: DisposableStore, list: CustomizeSection[]): HTMLElement[] {
    const found = this.found.peek();
    const needs = list.flatMap((x) =>
      (found.get(x.id) ?? []).filter((i) => i.needs).map((i) => ({ section: x, item: i })),
    );
    const glance = GROUPS.flatMap((group) => {
      const mine = list.filter((x) => x.group === group.id);
      const first = mine[0];
      if (!first) return [];
      const parts = mine.map(
        (x) =>
          x.summary?.() ?? (found.has(x.id) ? plural(found.get(x.id)?.length ?? 0, x.label) : ""),
      );
      return [
        this.row(
          st,
          {
            glyph: group.icon,
            name: mine.length === 1 ? first.label : group.label,
            detail: parts.filter(Boolean).join(" · ") || first.detail,
            go: first.id,
          },
          { "data-group": group.id },
        ),
      ];
    });
    return [
      needs.length
        ? this.group(
            "Needs you",
            needs.length,
            needs.map(({ section, item }) =>
              this.row(
                st,
                {
                  glyph: section.icon,
                  name: item.label,
                  badge: section.label,
                  ...(item.detail && { detail: item.detail }),
                  go: section.id,
                  end: h("span", { class: "button button-secondary button-sm" }, item.needs ?? ""),
                },
                { "data-needs": section.id },
              ),
            ),
          )
        : null,
      this.group("At a glance", null, glance),
    ].filter((x): x is HTMLElement => !!x);
  }

  private results(st: DisposableStore): HTMLElement[] {
    const hits = this.hits();
    if (!hits.length)
      return [h("p", { class: "ai-lead agent-page-empty customize-none" }, "Nothing matches.")];
    return [
      h(
        "div",
        { class: "mcp-list" },
        ...hits.map(({ section, item }) =>
          this.row(
            st,
            item
              ? {
                  glyph: section.icon,
                  name: item.label,
                  badge: section.label,
                  ...(item.detail && { detail: item.detail }),
                  go: section.id,
                }
              : {
                  glyph: section.icon,
                  name: section.label,
                  detail: section.detail,
                  go: section.id,
                },
            { "data-hit": section.id },
          ),
        ),
      ),
    ];
  }

  /** Switches to `id` (null: keep the current one). */
  show(id: string | null): void {
    if (id === null) return;
    this.current.value = id;
    this.ctx.updateState({ section: id });
    void this.read();
  }

  private mount(id: string): void {
    if (this.store.isDisposed || this.child?.id === id || this.current.peek() !== id) return;
    const section = sections.peek().find((x) => x.id === id);
    if (!section) return;
    this.unmount();
    const store = new DisposableStore();
    const ctx: DockViewContext = {
      tabId: this.ctx.tabId,
      updateState: () => {},
      close: () => this.ctx.close(),
      pin: () => this.ctx.pin(),
      flash: () => this.ctx.flash(),
    };
    const view = section.page.create(null, ctx);
    store.add(view);
    if (view.onDidChange) store.add(view.onDidChange(() => this.changed.fire()));
    this.child = { id, view, store };
    this.body.replaceChildren(view.element);
    this.body.dataset.section = id;
    if (this.visible) view.onShow?.();
    this.changed.fire();
  }

  private unmount(): void {
    if (!this.child) return;
    if (this.visible) this.child.view.onHide?.();
    this.child.store.dispose();
    this.child = null;
    this.body.replaceChildren();
    delete this.body.dataset.section;
  }

  update(state: Json): void {
    const id = stateSection(state);
    if (id) this.show(id);
  }

  title(): string {
    return "Customize";
  }

  actions(): TabAction[] {
    return this.child?.view.actions?.() ?? [];
  }

  onShow(): void {
    this.visible = true;
    this.child?.view.onShow?.();
    void this.read();
  }

  onHide(): void {
    this.visible = false;
    this.child?.view.onHide?.();
  }

  onResize(): void {
    this.child?.view.onResize?.();
  }

  onWindowChanged(win: Window): void {
    this.child?.view.onWindowChanged?.(win);
  }

  focus(): void {
    // Focusing the page inside must not scroll the heading away.
    const top = this.scroller.scrollTop;
    if (this.child?.view.focus) this.child.view.focus();
    else this.element.focus();
    this.scroller.scrollTop = top;
  }

  serialize(): Json {
    return { section: this.current.peek() };
  }

  dispose(): void {
    if (live === this) live = null;
    this.unmount();
    this.store.dispose();
  }
}

export function registerCustomize(sub: DisposableStore, services: WorkbenchServices): void {
  const { dispatcher, dock, state } = services;
  sub.add(
    dock.views.register({
      type: CUSTOMIZE_VIEW,
      title: () => "Customize",
      icon: () => "sliders-horizontal",
      singleton: true,
      defaultPlacement: "main",
      editorLike: true,
      create: (st, ctx) => new CustomizeView(st, ctx, services),
    }),
  );
  sub.add(
    state.register("ide://agent/customize", {
      description:
        "The Customize tab's sections, in the navigation's order (D516): id, label, group (models, agents, knows: what it knows, can: what it can do, may: what it may do) and what each holds. agent.customize { section } opens one.",
      get: () =>
        sections.peek().map((x) => ({
          id: x.id,
          label: x.label,
          group: x.group,
          detail: x.detail,
        })),
    }),
  );
  sub.add(
    dispatcher.register({
      id: "agent.customize",
      title: "Customize…",
      category: "Agent",
      description:
        "Opens the Customize tab: everything that shapes the agent, grouped by what it is for. `section` picks a page: overview (what needs the user, and each group at a glance; the default), models, agents, rules, memory, docs, skills, commands, mcp, plugins, hooks, autoApprove (permissions). ide://agent/customize lists them.",
      input: s.object({
        section: s
          .string()
          .describe(
            "overview, models, agents, rules, memory, docs, skills, commands, mcp, plugins, hooks or autoApprove",
          )
          .optional(),
      }),
      effects: [],
      agent: "hidden",
      run: ({ section }) => openCustomize(services, section),
    }),
  );
}

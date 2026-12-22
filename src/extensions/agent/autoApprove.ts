// Per-category auto-approve (D204): one setting, `agent.autoApprove`, for reads and edits (path
// globs), commands (prefixes or /regex/), the browser and web pages (domains) and MCP tools
// (server or server/tool), each pattern true (no question) or false (always ask, even with full
// access). The model is core/agent/autoApprove.ts. The decisions (the tool gate for reads and
// edits, the browser / web decision the permission handler uses, MCP's) are in
// approveDecisions.ts, which has no page. Here: the
// Auto-approve page (dock view `agent.autoApprove`), `agent.showAutoApprove`,
// `agent.setAutoApprove` and `ide://agent/autoApprove`. Commands use it in run_command (tools.ts).
import {
  APPROVE_CATEGORIES,
  type ApproveCategory,
  type ApproveRules,
  CATEGORY_INFO,
} from "../../core/agent/autoApprove";
import type { Json } from "../../core/dock/index";
import { h, on } from "../../core/dom/index";
import { DisposableStore } from "../../core/lifecycle/index";
import { isUserCaller } from "../../core/permissions/commandGuards";
import { effect } from "../../core/reactive/index";
import { s } from "../../core/schema/index";
import { type IconName, icon } from "../../ui/Icon";
import { setTooltip } from "../../ui/Tooltip";
import type { DockView } from "../../workbench/dock/views";
import type { WorkbenchServices } from "../../workbench/services";
import { approveRules, registerApproveGate } from "./approveDecisions";
import { addCustomizeSection, openCustomize } from "./customize";
import type { McpClients } from "./mcp";
import {
  addButton,
  cardRow,
  pageButton,
  pageGroup,
  pageHeader,
  pickRowAction,
  runCommand,
  selectInput,
  textInput,
  toggle,
} from "./view/pageKit";

export { browserDecision, browserUrl, saveAlways, webDecision } from "./approveDecisions";

/** How much the agent asks before a command (`agent.runCommands`), mildest first. */
export const RUN_MODES: readonly { id: "ask" | "auto" | "full"; label: string; detail: string }[] =
  [
    {
      id: "ask",
      label: "Ask first",
      detail: "Asks before each command, except the ones allowed below",
    },
    {
      id: "auto",
      label: "Run commands",
      detail: "Runs commands without asking, except risky ones",
    },
    { id: "full", label: "Full access", detail: "Never asks, so it can work while you are away" },
  ];

export function runMode(services: WorkbenchServices): "ask" | "auto" | "full" {
  const mode = services.settings.peek<string>("agent.runCommands");
  return mode === "auto" || mode === "full" ? mode : "ask";
}

/** Switches that hold even with full access, and the sandbox. */
const PROTECTIONS: readonly { setting: string; label: string; detail: string; icon: IconName }[] = [
  {
    setting: "agent.deleteProtection",
    label: "Ask before deleting files",
    detail: "Commands that delete (rm, del, git clean…) always ask",
    icon: "trash-2",
  },
  {
    setting: "agent.browserProtection",
    label: "Ask before acting in the browser",
    detail: "Clicking, typing and navigating always ask",
    icon: "globe",
  },
  {
    setting: "agent.mcpProtection",
    label: "Ask before every MCP tool",
    detail: "Each MCP tool call asks, read-only ones too",
    icon: "server",
  },
];

/** Each category's icon on its rows. */
const CATEGORY_ICONS: Record<ApproveCategory, IconName> = {
  reads: "file-text",
  edits: "pencil",
  commands: "square-terminal",
  browser: "globe",
  web: "search",
  mcp: "server",
};

/** Bumped by agent.setAutoApprove, so an open page redraws even before settings say so. */
class AutoApproveView implements DockView {
  readonly element: HTMLElement;
  private readonly store = new DisposableStore();
  private readonly render = this.store.add(new DisposableStore());
  private readonly body: HTMLElement;
  /** The category whose Add form is open. */
  private adding: ApproveCategory | null = null;

  constructor(private readonly services: WorkbenchServices) {
    this.body = h("div", { class: "ai-setup auto-approve-page" });
    this.element = h("div", { class: "ai-page", tabindex: "-1" }, this.body);
    this.store.add(
      effect(() => {
        services.settings.version.value;
        // A pattern being typed isn't wiped by a redraw. Only a field counts: the page itself
        // (focused when its tab opens) or a clicked button kept every change from showing.
        const active = this.element.ownerDocument.activeElement;
        if (!(this.element.contains(active) && active?.matches("input, textarea, select")))
          this.draw();
        return undefined;
      }),
    );
  }

  private run(command: string, input: unknown): Promise<unknown> {
    return runCommand(this.services, command, input);
  }

  private draw(): void {
    this.render.clear();
    const st = this.render;
    const rules = approveRules(this.services);
    const settings = this.services.settings;
    const sections = APPROVE_CATEGORIES.map((category) => {
      const info = CATEGORY_INFO[category];
      const glyph = CATEGORY_ICONS[category];
      const entries = Object.entries(rules[category] ?? {});
      const rows = entries.map(([pattern, allow]) => {
        const menu = (anchor?: HTMLElement) =>
          pickRowAction(
            this.services,
            pattern,
            [
              {
                id: "flip",
                label: allow ? "Ask instead" : "Allow instead",
                run: () => this.run("agent.setAutoApprove", { category, pattern, allow: !allow }),
              },
              {
                id: "remove",
                label: "Remove",
                run: () => this.run("agent.setAutoApprove", { category, pattern, allow: "remove" }),
              },
            ],
            anchor,
          );
        // A chip in its kind's card (D516): the pattern and what it does; a click opens its menu.
        const chip = h(
          "button",
          {
            class: "perm-chip",
            type: "button",
            "data-pattern": pattern,
            "data-category": category,
            "aria-label": `${pattern}: ${allow ? "allow" : "ask"}`,
          },
          h("code", null, pattern),
          h(
            "span",
            { class: { "perm-chip-answer": true, "is-allow": allow } },
            allow ? "Allow" : "Ask",
          ),
        );
        st.add(on(chip, "click", () => void menu(chip)));
        return chip;
      });
      // What the older lists say still counts: shown, not edited here.
      const legacy =
        category === "commands"
          ? [
              ...(settings.peek<string[]>("agent.allowedCommands") ?? []).map((p) => [p, "Allow"]),
              ...(settings.peek<string[]>("agent.deniedCommands") ?? []).map((p) => [p, "Ask"]),
            ]
          : [];
      const legacyRows = legacy.map(([p, what]) => {
        const chip = h(
          "span",
          { class: "perm-chip is-static", "data-legacy": p ?? "" },
          h("code", null, p ?? ""),
          h(
            "span",
            { class: { "perm-chip-answer": true, "is-allow": what === "Allow" } },
            what ?? "",
          ),
        );
        setTooltip(
          chip,
          `From ${what === "Allow" ? "agent.allowedCommands" : "agent.deniedCommands"}: edit it in Settings`,
        );
        return chip;
      });
      const open = this.adding === category;
      const pattern = textInput(`${info.title} pattern`, "", info.example);
      const mode = selectInput(
        `${info.title} answer`,
        [
          ["allow", "Allow"],
          ["ask", "Ask"],
        ],
        category === "reads" || category === "edits" ? "ask" : "allow",
      );
      const save = pageButton(
        st,
        "Add",
        "plus",
        () => {
          const p = pattern.value.trim();
          if (!p) return;
          this.adding = null;
          void this.run("agent.setAutoApprove", {
            category,
            pattern: p,
            allow: mode.value === "allow",
          });
        },
        "button button-primary button-sm",
      );
      const cancel = pageButton(st, "Cancel", null, () => {
        this.adding = null;
        this.draw();
      });
      const form = open
        ? h(
            "div",
            { class: "ai-form" },
            h("div", { class: "auto-approve-add", "data-category": category }, pattern, mode),
            h("div", { class: "ai-form-actions" }, save, cancel),
          )
        : null;
      const add = addButton(
        st,
        "Add",
        () => {
          this.adding = open ? null : category;
          this.draw();
          if (!open) this.body.querySelector<HTMLInputElement>(".auto-approve-add input")?.focus();
        },
        { "data-new": category, title: `Add a pattern for ${info.title.toLowerCase()}` },
      );
      const count = rows.length + legacyRows.length;
      return h(
        "div",
        { class: "perm-kind", "data-group": category },
        h(
          "div",
          { class: "perm-kind-head" },
          h("span", { class: "mcp-row-icon" }, icon(glyph)),
          h(
            "span",
            { class: "mcp-row-main" },
            h(
              "span",
              { class: "mcp-row-title" },
              h("span", { class: "mcp-row-name" }, info.title),
              count ? h("span", { class: "mcp-group-count" }, String(count)) : null,
            ),
            h("span", { class: "mcp-row-detail", title: info.lead }, info.lead),
          ),
          add,
        ),
        form,
        count ? h("div", { class: "perm-chips" }, ...rows, ...legacyRows) : null,
      );
    });
    // How much it asks (the composer's access menu sets the same setting), then the patterns
    // that override it, then what holds whatever the mode (D516: these were on three surfaces).
    const current = runMode(this.services);
    const modes = h(
      "div",
      { class: "ae-access page-modes", role: "radiogroup", "aria-label": "How much it asks" },
      ...RUN_MODES.map((m) => {
        const el = h(
          "button",
          {
            class: "ae-option",
            type: "button",
            role: "radio",
            "aria-checked": String(m.id === current),
            "data-run-mode": m.id,
          },
          h("span", { class: "ae-option-label" }, m.label),
          h("span", { class: "ae-option-detail" }, m.detail),
        );
        st.add(on(el, "click", () => void this.run("agent.setCommandMode", { mode: m.id })));
        return el;
      }),
    );
    const sandboxed = settings.peek<string>("agent.sandbox") === "auto";
    const set = (key: string, value: unknown) =>
      this.run("settings.set", { key, value, scope: "user" });
    const protections = [
      cardRow(st, {
        attrs: { "data-protection": "agent.sandbox" },
        glyph: icon("shield"),
        name: "Sandbox its commands",
        details: ["Writes only in the folder, your secrets hidden, where the system has a sandbox"],
        end: [
          toggle(st, "Sandbox its commands", sandboxed, (on) =>
            set("agent.sandbox", on ? "auto" : "off"),
          ),
        ],
      }),
      ...PROTECTIONS.map((p) =>
        cardRow(st, {
          attrs: { "data-protection": p.setting },
          glyph: icon(p.icon),
          name: p.label,
          details: [p.detail],
          end: [
            toggle(st, p.label, settings.peek<boolean>(p.setting) === true, (on) =>
              set(p.setting, on),
            ),
          ],
        }),
      ),
    ];
    this.body.replaceChildren(
      pageHeader("Permissions", null),
      pageGroup("How much it asks", null, [], [modes], { "data-group": "mode" }),
      pageGroup(
        "Exceptions",
        null,
        [],
        [
          h(
            "p",
            { class: "ai-section-lead page-part-lead" },
            "Patterns that are always allowed, or always ask, whatever the choice above. The most specific one wins.",
          ),
          h("div", { class: "mcp-list" }, ...sections),
        ],
        { "data-group": "exceptions" },
      ),
      pageGroup("Protections", null, [], [h("div", { class: "mcp-list" }, ...protections)], {
        "data-group": "protections",
      }),
    );
  }

  focus(): void {
    this.element.focus();
  }

  serialize(): Json {
    return null;
  }

  dispose(): void {
    this.store.dispose();
  }
}

export function registerAutoApprove(
  sub: DisposableStore,
  services: WorkbenchServices,
  clients: McpClients,
): void {
  const { dispatcher, state } = services;
  registerApproveGate(sub, services, clients);

  sub.add(
    addCustomizeSection({
      id: "autoApprove",
      label: "Permissions",
      icon: "shield",
      detail: "How much the agent asks before it acts, the exceptions, and the protections.",
      keywords: "auto-approve permissions allow ask patterns sandbox full access protection",
      order: 50,
      group: "may",
      summary: () => RUN_MODES.find((m) => m.id === runMode(services))?.label ?? "",
      page: { create: () => new AutoApproveView(services) },
    }),
  );

  sub.add(
    state.register("ide://agent/autoApprove", {
      description:
        "Per-category auto-approve (agent.autoApprove, D204): for reads, edits, commands, browser, web and mcp, each pattern and whether it's allowed (true) or always asks (false); plus the older agent.allowedCommands / agent.deniedCommands that still count.",
      get: () => ({
        rules: approveRules(services),
        allowedCommands: services.settings.peek<string[]>("agent.allowedCommands") ?? [],
        deniedCommands: services.settings.peek<string[]>("agent.deniedCommands") ?? [],
        runCommands: services.settings.peek<string>("agent.runCommands") ?? "ask",
      }),
    }),
  );

  sub.add(
    dispatcher.register({
      id: "agent.showAutoApprove",
      title: "Auto-approve…",
      category: "Agent",
      description:
        "Opens the Auto-approve page: what the agent may do without asking, by category (reads, edits, commands, browser, web, MCP), with patterns set to Allow or Ask.",
      input: s.empty(),
      effects: [],
      agent: "hidden",
      run: () => openCustomize(services, "autoApprove"),
    }),
  );

  sub.add(
    dispatcher.register({
      id: "agent.setAutoApprove",
      title: "Set an auto-approve pattern",
      category: "Agent",
      description:
        "Adds or changes one pattern of agent.autoApprove in the user settings: `category` reads / edits (path globs), commands (prefix, prefix*, /regex/), browser / web (domains, *.example.com), mcp (server or server/tool); `allow` true goes ahead without asking, false always asks; null removes the pattern. Only the user can change it (an agent can't widen its own permissions).",
      input: s.object({
        category: s.enum(APPROVE_CATEGORIES),
        pattern: s.string({ minLength: 1 }),
        allow: s.union(s.boolean(), s.enum(["remove"] as const)).optional(),
      }),
      effects: ["write"],
      agent: "hidden",
      palette: false,
      run: async ({ category, pattern, allow }, ctx) => {
        if (!isUserCaller(ctx.caller))
          throw new Error("Only you can change what the agent may do without asking.");
        const current = approveRules(services);
        const map = { ...(current[category] ?? {}) };
        const p = pattern.trim();
        if (allow === undefined || allow === "remove") delete map[p];
        else map[p] = allow;
        const next: ApproveRules = { ...current, [category]: map };
        if (!Object.keys(map).length) delete next[category];
        await services.settings.update("agent.autoApprove", next, "user");
        return { category, pattern: p, allow: allow === "remove" ? null : (allow ?? null) };
      },
    }),
  );
}

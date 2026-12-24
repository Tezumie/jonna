// Customize's Memory and Hooks pages (D516). Both had no page: memory was a folder shown in the
// explorer, hooks a JSON setting. Memory lists the notes the agent keeps (this project's and the
// user's own) with the switches that govern them; Hooks lists the commands that run on the
// agent's events as the setting has them, and opens the setting to change them.
import type { Json } from "../../core/dock/index";
import { h } from "../../core/dom/index";
import { DisposableStore } from "../../core/lifecycle/index";
import { joinPath } from "../../core/paths/index";
import { effect } from "../../core/reactive/index";
import { s } from "../../core/schema/index";
import { icon } from "../../ui/Icon";
import type { DockView } from "../../workbench/dock/views";
import type { WorkbenchServices } from "../../workbench/services";
import { addCustomizeSection, openCustomize } from "./customize";
import { memoryFor } from "./memory";
import {
  addButton,
  cardRow,
  emptyNote,
  pageGroup,
  pageHeader,
  runCommand,
  toggle,
} from "./view/pageKit";

interface Note {
  name: string;
  path: string;
  /** Its first line that says something. */
  about: string;
  scope: "project" | "user";
}

const firstLine = (text: string): string =>
  text
    .split("\n")
    .map((l) => l.replace(/^#+\s*/, "").trim())
    .find((l) => l && l !== "---" && !/^[a-z]+:\s/i.test(l)) ?? "";

/** The project's notes and the user's own. */
async function notes(services: WorkbenchServices): Promise<{ project: Note[]; user: Note[] }> {
  const memory = memoryFor(services);
  const project = memory.dir()
    ? (await memory.files().catch(() => [])).map((f) => ({
        name: f.name,
        path: memory.path(f.name),
        about: firstLine(f.text),
        scope: "project" as const,
      }))
    : [];
  const userDir = memory.userDir();
  const user = userDir
    ? (await memory.userFiles().catch(() => [])).map((f) => ({
        name: f.name,
        path: joinPath(userDir, f.name),
        about: firstLine(f.text),
        scope: "user" as const,
      }))
    : [];
  return { project, user };
}

const MEMORY_SWITCHES: readonly { setting: string; label: string; detail: string }[] = [
  {
    setting: "agent.memory.enabled",
    label: "Keep notes",
    detail: "The agent saves what it learns about the project and reads it in later chats",
  },
  {
    setting: "agent.memory.autoTidyUp",
    label: "Tidy up by itself",
    detail: "Now and then it proposes merges and removals for you to review",
  },
  {
    setting: "agent.memory.suggestTidyUp",
    label: "Suggest tidying up",
    detail: "After several chats, offers to tidy up",
  },
];

class MemoryView implements DockView {
  readonly element: HTMLElement;
  private readonly store = new DisposableStore();
  private readonly render = this.store.add(new DisposableStore());
  private readonly body: HTMLElement;
  private turn = 0;

  constructor(private readonly services: WorkbenchServices) {
    this.body = h("div", { class: "ai-setup memory-page" });
    this.element = h("div", { class: "ai-page", tabindex: "-1" }, this.body);
    this.store.add(
      effect(() => {
        services.settings.version.value;
        services.workspace.root.value;
        void this.load();
        return undefined;
      }),
    );
  }

  private run(command: string, input: unknown = {}): Promise<unknown> {
    return runCommand(this.services, command, input);
  }

  private async load(): Promise<void> {
    const turn = ++this.turn;
    const found = await notes(this.services);
    if (turn === this.turn && !this.store.isDisposed) this.draw(found);
  }

  private draw(found: { project: Note[]; user: Note[] }): void {
    this.render.clear();
    const st = this.render;
    const settings = this.services.settings;
    const row = (n: Note) =>
      cardRow(st, {
        attrs: { "data-note": n.name },
        glyph: icon("file-text"),
        name: n.name,
        details: [n.about],
        open: () => this.run("agent.showMemory", { note: n.name, scope: n.scope }),
      });
    const list = (rows: Note[], empty: string) =>
      rows.length ? h("div", { class: "mcp-list" }, ...rows.map(row)) : emptyNote(empty);
    const hasFolder = !!this.services.workspace.root.peek();
    this.body.replaceChildren(
      pageHeader("Memory", null),
      pageGroup(
        "This project",
        found.project.length,
        [
          found.project.length
            ? addButton(
                st,
                "Tidy up",
                () => this.run("agent.dream"),
                { "data-tidy": "" },
                "sparkles",
              )
            : null,
        ],
        [
          list(
            found.project,
            hasFolder
              ? "No notes yet. The agent saves them as it learns about the project."
              : "Open a folder to see its notes.",
          ),
        ],
        { "data-group": "project" },
      ),
      pageGroup(
        "Yours, in every project",
        found.user.length,
        [],
        [list(found.user, "No notes yet. The agent saves what holds for you everywhere here.")],
        { "data-group": "user" },
      ),
      pageGroup(
        "How it keeps them",
        null,
        [],
        [
          h(
            "div",
            { class: "mcp-list" },
            ...MEMORY_SWITCHES.map((m) =>
              cardRow(st, {
                attrs: { "data-setting": m.setting },
                glyph: icon("brain"),
                name: m.label,
                details: [m.detail],
                end: [
                  toggle(st, m.label, settings.peek<boolean>(m.setting) !== false, (on) =>
                    this.run("settings.set", { key: m.setting, value: on }),
                  ),
                ],
              }),
            ),
          ),
        ],
        { "data-group": "settings" },
      ),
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

interface HookRow {
  event: string;
  matcher: string;
  command: string;
}

/** `agent.hooks` as rows: one per command, with its event and matcher. */
export function hookRows(raw: unknown): HookRow[] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
  const out: HookRow[] = [];
  for (const [event, groups] of Object.entries(raw)) {
    if (!Array.isArray(groups)) continue;
    for (const group of groups) {
      if (!group || typeof group !== "object") continue;
      const { matcher, hooks } = group as { matcher?: unknown; hooks?: unknown };
      if (!Array.isArray(hooks)) continue;
      for (const hook of hooks) {
        const command = (hook as { command?: unknown } | null)?.command;
        if (typeof command !== "string" || !command.trim()) continue;
        out.push({ event, matcher: typeof matcher === "string" ? matcher : "", command });
      }
    }
  }
  return out;
}

/** An event's name as a sentence start ("PreToolUse" → "Before a tool"). */
const EVENT_LABELS: Record<string, string> = {
  PreToolUse: "Before a tool",
  PostToolUse: "After a tool",
  UserPromptSubmit: "When you send a message",
  Stop: "When the agent stops",
  SessionStart: "When a chat starts",
  SessionEnd: "When a chat ends",
  PreCompact: "Before compacting",
  Notification: "When the agent waits for you",
  SubagentStart: "When a subagent starts",
  SubagentStop: "When a subagent stops",
};

class HooksView implements DockView {
  readonly element: HTMLElement;
  private readonly store = new DisposableStore();
  private readonly render = this.store.add(new DisposableStore());
  private readonly body: HTMLElement;

  constructor(private readonly services: WorkbenchServices) {
    this.body = h("div", { class: "ai-setup hooks-page" });
    this.element = h("div", { class: "ai-page", tabindex: "-1" }, this.body);
    this.store.add(
      effect(() => {
        services.settings.version.value;
        this.draw();
        return undefined;
      }),
    );
  }

  private draw(): void {
    this.render.clear();
    const st = this.render;
    const edit = () =>
      runCommand(this.services, "settings.open", { query: "@id:agent.hooks" }).catch(() => {});
    const rows = hookRows(this.services.settings.peek<unknown>("agent.hooks"));
    this.body.replaceChildren(
      pageHeader("Hooks", null),
      pageGroup(
        "Yours",
        rows.length,
        [addButton(st, "Edit", edit, { "data-edit": "" }, "pencil")],
        [
          rows.length
            ? h(
                "div",
                { class: "mcp-list" },
                ...rows.map((r) =>
                  cardRow(st, {
                    attrs: { "data-hook": r.event },
                    glyph: icon("play"),
                    name: h("code", null, r.command),
                    label: r.command,
                    badges: [EVENT_LABELS[r.event] ?? r.event],
                    details: [r.matcher ? `Only for ${r.matcher}` : ""],
                    open: edit,
                  }),
                ),
              )
            : emptyNote(
                "No hooks yet. A hook runs a command of yours on the agent's events: format after an edit, block a read, tell you when it stops. Edit opens the setting, in Claude Code's hooks format.",
              ),
        ],
        { "data-group": "user" },
      ),
      h(
        "p",
        { class: "ai-section-lead" },
        "A trusted folder's .claude/settings.json hooks run too, once you approve them.",
      ),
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

export function registerMemoryAndHooksPages(
  sub: DisposableStore,
  services: WorkbenchServices,
): void {
  sub.add(
    addCustomizeSection({
      id: "memory",
      label: "Memory",
      icon: "brain",
      detail: "Notes the agent keeps between chats: about this project, and about you.",
      keywords: "memory notes remember tidy dream",
      order: 32,
      group: "knows",
      scopes: true,
      page: { create: () => new MemoryView(services) },
      items: async () => {
        const found = await notes(services);
        return [...found.project, ...found.user].map((n) => ({ label: n.name, detail: n.about }));
      },
    }),
  );
  sub.add(
    addCustomizeSection({
      id: "hooks",
      label: "Hooks",
      icon: "play",
      detail: "Commands of yours that run on the agent's events.",
      keywords: "hooks PreToolUse PostToolUse Stop SessionStart format block",
      order: 40,
      group: "can",
      page: { create: () => new HooksView(services) },
      items: async () =>
        hookRows(services.settings.peek<unknown>("agent.hooks")).map((r) => ({
          label: r.command,
          detail: EVENT_LABELS[r.event] ?? r.event,
        })),
    }),
  );
  const show = (id: string, section: string, title: string, description: string) =>
    sub.add(
      services.dispatcher.register({
        id,
        title,
        category: "Agent",
        description,
        input: s.empty(),
        effects: [],
        agent: "hidden",
        run: () => openCustomize(services, section),
      }),
    );
  show(
    "agent.showMemoryPage",
    "memory",
    "Memory…",
    "Opens Customize at Memory (D516): the notes the agent keeps about this project and about the user (click one to open it), Tidy up (agent.dream), and the switches for keeping notes and tidying up.",
  );
  show(
    "agent.showHooks",
    "hooks",
    "Hooks…",
    "Opens Customize at Hooks (D516): the commands that run on the agent's events (the agent.hooks setting), each with its event and matcher; Edit opens the setting.",
  );
}

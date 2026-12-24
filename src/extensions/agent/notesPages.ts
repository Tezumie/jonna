// The Memory and Instructions pages (D553), after the two dialogs of Claude Code's desktop app,
// as tabs (they open in the floating window): Memory lists the notes the agent keeps about the
// project and about the user, shows one rendered, and edits, adds or deletes it; Instructions
// edits what the agent is told in every chat, for everyone on the project (its AGENTS.md) or
// only the user (their own AGENTS.md). Buttons only run the commands registered here.

import { isMemoryFile, looksSecret, topicFile } from "../../core/agent/memory";
import { instructionsFile, noteAbout, noteTitle, savedAgo } from "../../core/agent/notesPages";
import type { Json } from "../../core/dock/index";
import { h, on } from "../../core/dom/index";
import { fsIpc } from "../../core/ipc/fs";
import { settingsIpc } from "../../core/ipc/system";
import { DisposableStore } from "../../core/lifecycle/index";
import { dirname, joinPath } from "../../core/paths/index";
import { effect, signal } from "../../core/reactive/index";
import { s } from "../../core/schema/index";
import { confirmAction } from "../../ui/Dialog";
import { renderMarkdown } from "../../ui/markdown/render";
import type { DockView } from "../../workbench/dock/views";
import type { WorkbenchServices } from "../../workbench/services";
import { memoryFor } from "./memory";
import type { RulesService } from "./rules";
import {
  addButton,
  emptyNote,
  field,
  linkButton,
  pageButton,
  runCommand,
  textArea,
  textInput,
} from "./view/pageKit";

export const MEMORY_VIEW = "agent.memory";
export const INSTRUCTIONS_VIEW = "agent.instructions";

const SCOPES = ["project", "user"] as const;
type Scope = (typeof SCOPES)[number];

/** The most a note or an instructions file may hold when saved from these pages. */
const MAX_TEXT = 200_000;

interface Note {
  scope: Scope;
  name: string;
  path: string;
  text: string;
  mtimeMs: number | null;
}

/** Bumped when a command here changed a note or the instructions: the open pages read again. */
const changed = signal(0);

const decode = (b: Uint8Array) => new TextDecoder().decode(b).replace(/^\uFEFF/, "");
const readText = (path: string): Promise<string | null> =>
  fsIpc.read(path).then(decode, () => null);

/** Every note, the project's first: each with the file it is in (a project may keep several folders). */
async function allNotes(services: WorkbenchServices): Promise<Note[]> {
  const memory = memoryFor(services);
  const out: Note[] = [];
  const add = async (scope: Scope, dir: string) => {
    for (const e of await fsIpc.listDir(dir).catch(() => [])) {
      if (e.kind !== "file" || !isMemoryFile(e.name)) continue;
      if (out.some((n) => n.scope === scope && n.name.toLowerCase() === e.name.toLowerCase()))
        continue;
      const text = await readText(e.path);
      if (text === null) continue;
      const stat = await fsIpc.stat(e.path).catch(() => null);
      out.push({ scope, name: e.name, path: e.path, text, mtimeMs: stat?.mtimeMs ?? null });
    }
  };
  for (const dir of memory.dirs()) await add("project", dir);
  const userDir = memory.userDir();
  if (userDir) await add("user", userDir);
  return out;
}

/** Where a scope's instructions are: the file, and whether it is there yet. */
async function instructionsAt(
  services: WorkbenchServices,
  scope: Scope,
): Promise<{ path: string; text: string | null } | null> {
  if (scope === "user") {
    const settings = services.settings.filePath("user");
    if (!settings) return null;
    const path = joinPath(dirname(settings), "AGENTS.md");
    return { path, text: await readText(path) };
  }
  const root = services.workspace.root.peek();
  if (!root) return null;
  const names = (await fsIpc.listDir(root).catch(() => []))
    .filter((e) => e.kind === "file")
    .map((e) => e.name);
  const path = joinPath(root, instructionsFile(names));
  return { path, text: await readText(path) };
}

const SCOPE_TITLES: Record<Scope, string> = {
  project: "This project",
  user: "Yours, in every project",
};

let liveMemory: MemoryView | null = null;
let liveInstructions: InstructionsView | null = null;

const stateOf = (state: Json | null): { scope?: Scope; note?: string } => {
  if (!state || typeof state !== "object" || Array.isArray(state)) return {};
  const scope = SCOPES.find((x) => x === state.scope);
  return {
    ...(scope && { scope }),
    ...(typeof state.note === "string" && { note: state.note }),
  };
};

class MemoryView implements DockView {
  readonly element: HTMLElement;
  private readonly store = new DisposableStore();
  private readonly drawn = this.store.add(new DisposableStore());
  private readonly list = h("nav", { class: "notes-list", "aria-label": "Notes" });
  private readonly detail = h("div", { class: "notes-detail" });
  private notes: Note[] = [];
  private picked: { scope: Scope; name: string } | null = null;
  /** Editing the picked note, or writing a new one in a scope. */
  private editing: { scope: Scope; name: string | null } | null = null;
  private turn = 0;

  constructor(
    state: Json | null,
    private readonly services: WorkbenchServices,
  ) {
    this.element = h(
      "div",
      { class: "ai-page notes-page", tabindex: "-1" },
      h("div", { class: "notes-columns" }, this.list, this.detail),
    );
    const from = stateOf(state);
    if (from.note) this.picked = { scope: from.scope ?? "project", name: from.note };
    liveMemory = this;
    this.store.add({
      dispose: () => {
        if (liveMemory === this) liveMemory = null;
      },
    });
    this.store.add(
      effect(() => {
        changed.value;
        services.settings.version.value;
        services.workspace.root.value;
        void this.load();
        return undefined;
      }),
    );
  }

  /** Shows a note (agent.showMemory { note }). */
  show(scope: Scope | undefined, note: string | undefined): void {
    if (!note) return;
    const found = this.notes.find((n) => n.name === note && (!scope || n.scope === scope));
    this.picked = { scope: found?.scope ?? scope ?? "project", name: note };
    this.editing = null;
    this.draw();
  }

  private run(command: string, input: unknown = {}): Promise<unknown> {
    return runCommand(this.services, command, input);
  }

  private async load(): Promise<void> {
    const turn = ++this.turn;
    const notes = await allNotes(this.services);
    if (turn !== this.turn || this.store.isDisposed) return;
    this.notes = notes;
    this.draw();
  }

  private current(): Note | null {
    const p = this.picked;
    const found = p ? this.notes.find((n) => n.scope === p.scope && n.name === p.name) : undefined;
    return found ?? this.notes[0] ?? null;
  }

  private draw(): void {
    this.drawn.clear();
    const st = this.drawn;
    const note = this.editing?.name === null ? null : this.current();
    const settings = this.services.settings;
    const hasFolder = !!this.services.workspace.root.peek();
    const group = (scope: Scope) => {
      const rows = this.notes.filter((n) => n.scope === scope);
      const canAdd = scope === "user" || hasFolder;
      return h(
        "section",
        { class: "notes-group", "data-group": scope },
        h(
          "div",
          { class: "page-group-head" },
          h(
            "h2",
            { class: "mcp-group-title" },
            `${SCOPE_TITLES[scope]} `,
            h("span", { class: "mcp-group-count" }, String(rows.length)),
          ),
          canAdd
            ? h(
                "div",
                { class: "page-group-actions" },
                addButton(
                  st,
                  "New",
                  () => {
                    this.editing = { scope, name: null };
                    this.draw();
                  },
                  { "data-new": scope },
                ),
              )
            : null,
        ),
        rows.length
          ? h(
              "div",
              { class: "notes-items" },
              ...rows.map((n) => {
                const b = h(
                  "button",
                  {
                    class: {
                      "notes-item": true,
                      "is-selected": !!note && note.scope === n.scope && note.name === n.name,
                    },
                    type: "button",
                    "data-note": n.name,
                  },
                  h("span", { class: "notes-item-title" }, noteTitle(n.name)),
                  h("span", { class: "notes-item-about" }, noteAbout(n.text)),
                );
                st.add(
                  on(b, "click", () => {
                    this.picked = { scope: n.scope, name: n.name };
                    this.editing = null;
                    this.draw();
                  }),
                );
                return b;
              }),
            )
          : emptyNote(
              scope === "project"
                ? hasFolder
                  ? "No notes yet. The agent saves them as it learns about the project."
                  : "Open a folder to see its notes."
                : "No notes yet. The agent saves what holds for you everywhere here.",
            ),
      );
    };
    const on_ = settings.peek<boolean>("agent.memory.enabled") !== false;
    this.list.replaceChildren(
      h("h1", { class: "ai-title notes-title" }, "Memory"),
      group("project"),
      group("user"),
      h(
        "p",
        { class: "notes-foot" },
        on_ ? "The agent keeps notes by itself. " : "The agent isn't keeping notes. ",
        linkButton(st, "Change in settings", () =>
          this.run("settings.open", { query: "agent.memory" }),
        ),
      ),
    );
    this.detail.replaceChildren(...(this.editing ? this.editor(st, note) : this.reader(st, note)));
  }

  private reader(st: DisposableStore, note: Note | null): HTMLElement[] {
    if (!note)
      return [
        emptyNote(
          "Nothing saved yet. Notes are what the agent learned and keeps between chats: you can add one yourself with New.",
        ),
      ];
    const body = h("div", { class: "notes-body md agent-prose" });
    try {
      renderMarkdown(body, note.text, {
        openLink: (href) => void this.run("agent.openLink", { url: href }),
        copy: (text) => void navigator.clipboard.writeText(text).catch(() => {}),
        headingShift: 1,
      });
    } catch {
      body.replaceChildren(h("pre", null, note.text));
    }
    const saved = savedAgo(note.mtimeMs);
    return [
      h(
        "header",
        { class: "notes-head" },
        h(
          "div",
          { class: "notes-head-text" },
          h("h2", { class: "notes-name" }, noteTitle(note.name)),
          h(
            "p",
            { class: "notes-path", title: note.path },
            `${SCOPE_TITLES[note.scope]} · ${note.name}${saved ? ` · Saved ${saved}` : ""}`,
          ),
        ),
        h(
          "div",
          { class: "notes-head-actions" },
          pageButton(st, "Edit", "pencil", () => {
            this.picked = { scope: note.scope, name: note.name };
            this.editing = { scope: note.scope, name: note.name };
            this.draw();
          }),
          pageButton(
            st,
            "Open file",
            "file-text",
            () => this.run("editor.openFile", { path: note.path }),
            "button button-ghost button-sm",
          ),
          pageButton(
            st,
            "Delete",
            "trash-2",
            () => this.run("agent.deleteMemoryNote", { scope: note.scope, name: note.name }),
            "button button-ghost button-sm",
          ),
        ),
      ),
      body,
    ];
  }

  private editor(st: DisposableStore, note: Note | null): HTMLElement[] {
    const editing = this.editing;
    if (!editing) return [];
    const title = textInput("Title", note ? noteTitle(note.name) : "", "What it is about");
    title.dataset.field = "title";
    const text = textArea("Note", note?.text ?? "", 14);
    text.dataset.field = "text";
    text.classList.add("notes-text");
    const cancel = () => {
      this.editing = null;
      this.draw();
    };
    const save = async () => {
      const result = (await this.run("agent.saveMemoryNote", {
        scope: editing.scope,
        ...(editing.name && { name: editing.name }),
        title: title.value,
        text: text.value,
      })) as { name?: string } | null;
      if (!result?.name) return;
      this.picked = { scope: editing.scope, name: result.name };
      this.editing = null;
      // The command bumped `changed`: the list is read again and drawn with this note picked.
    };
    queueMicrotask(() => (note ? text : title).focus());
    return [
      h(
        "header",
        { class: "notes-head" },
        h(
          "div",
          { class: "notes-head-text" },
          h("h2", { class: "notes-name" }, note ? "Edit note" : "New note"),
          h("p", { class: "notes-path" }, SCOPE_TITLES[editing.scope]),
        ),
      ),
      h(
        "div",
        { class: "ai-form notes-form" },
        field("Title", title),
        field("Note", text, "Markdown. Keys, tokens and passwords aren't saved."),
        h(
          "div",
          { class: "notes-form-actions" },
          pageButton(st, "Cancel", null, cancel, "button button-ghost button-sm"),
          pageButton(st, "Save", null, save, "button button-primary button-sm"),
        ),
      ),
    ];
  }

  focus(): void {
    this.element.focus();
  }

  serialize(): Json {
    const note = this.current();
    return note ? { scope: note.scope, note: note.name } : null;
  }

  dispose(): void {
    this.store.dispose();
  }
}

class InstructionsView implements DockView {
  readonly element: HTMLElement;
  private readonly store = new DisposableStore();
  private readonly drawn = this.store.add(new DisposableStore());
  private readonly body = h("div", { class: "ai-setup notes-instructions" });
  private scope: Scope;
  /** What was typed and not saved, per scope: switching sides doesn't lose it. */
  private readonly drafts = new Map<Scope, string>();
  private turn = 0;

  constructor(
    state: Json | null,
    private readonly services: WorkbenchServices,
  ) {
    this.element = h("div", { class: "ai-page", tabindex: "-1" }, this.body);
    this.scope = stateOf(state).scope ?? (services.workspace.root.peek() ? "project" : "user");
    liveInstructions = this;
    this.store.add({
      dispose: () => {
        if (liveInstructions === this) liveInstructions = null;
      },
    });
    this.store.add(
      effect(() => {
        changed.value;
        services.workspace.root.value;
        void this.load();
        return undefined;
      }),
    );
  }

  show(scope: Scope | undefined): void {
    if (!scope || scope === this.scope) return;
    this.scope = scope;
    void this.load();
  }

  private run(command: string, input: unknown = {}): Promise<unknown> {
    return runCommand(this.services, command, input);
  }

  private async load(): Promise<void> {
    const turn = ++this.turn;
    const scope = this.scope;
    const at = await instructionsAt(this.services, scope);
    if (turn !== this.turn || this.store.isDisposed) return;
    this.draw(scope, at);
  }

  private draw(scope: Scope, at: { path: string; text: string | null } | null): void {
    this.drawn.clear();
    const st = this.drawn;
    const tabs = h("div", {
      class: "segmented notes-scope",
      role: "radiogroup",
      "aria-label": "Who they are for",
    });
    for (const [id, label] of [
      ["project", "Everyone on this project"],
      ["user", "Only me"],
    ] as const) {
      const b = h(
        "button",
        {
          class: { segment: true, "is-selected": id === scope },
          type: "button",
          role: "radio",
          "aria-checked": String(id === scope),
          "data-scope": id,
        },
        label,
      );
      st.add(on(b, "click", () => this.show(id)));
      tabs.append(b);
    }
    const head = h(
      "header",
      { class: "ai-header" },
      h(
        "div",
        null,
        h("h1", { class: "ai-title" }, "Instructions"),
        h(
          "p",
          { class: "ai-lead" },
          "What the agent is told at the start of every chat: how the project is built, what to check, how you like things done.",
        ),
      ),
    );
    if (!at) {
      this.body.replaceChildren(
        head,
        tabs,
        emptyNote("Open a folder to write instructions for everyone who works on it."),
      );
      return;
    }
    const saved = at.text ?? "";
    const text = textArea("Instructions", this.drafts.get(scope) ?? saved, 18);
    text.dataset.field = "instructions";
    text.classList.add("notes-text");
    text.placeholder =
      scope === "project"
        ? "For example: how to build and test, the folders that matter, what never to touch."
        : "For example: how you like answers, the tools you use, what to always check.";
    const save = pageButton(
      st,
      "Save",
      null,
      async () => {
        const done = await this.run("agent.saveInstructions", { scope, text: text.value });
        if (done) this.drafts.delete(scope);
      },
      "button button-primary button-sm",
    );
    const mark = () => {
      const dirty = text.value !== saved;
      save.disabled = !dirty;
      if (dirty) this.drafts.set(scope, text.value);
      else this.drafts.delete(scope);
    };
    mark();
    st.add(on(text, "input", mark));
    this.body.replaceChildren(
      head,
      tabs,
      h(
        "p",
        { class: "notes-path", title: at.path },
        scope === "project"
          ? `${at.path}${at.text === null ? " (made when you save)" : ""} · kept with the project, so everyone's agent reads it`
          : `${at.path}${at.text === null ? " (made when you save)" : ""} · read in every project, by your agent only`,
      ),
      text,
      h(
        "div",
        { class: "notes-form-actions" },
        linkButton(st, "All rules files…", () => this.run("agent.showRules")),
        at.text !== null
          ? linkButton(st, "Open file", () => this.run("editor.openFile", { path: at.path }))
          : null,
        h("span", { class: "notes-spacer" }),
        save,
      ),
    );
  }

  focus(): void {
    this.element.focus();
  }

  serialize(): Json {
    return { scope: this.scope };
  }

  dispose(): void {
    this.store.dispose();
  }
}

export function registerNotesPages(
  sub: DisposableStore,
  services: WorkbenchServices,
  rules: RulesService,
): void {
  const { dispatcher, dock, state } = services;
  const memory = memoryFor(services);
  sub.add(
    dock.views.register({
      type: MEMORY_VIEW,
      title: () => "Memory",
      icon: () => "brain",
      singleton: true,
      defaultPlacement: "main",
      editorLike: true,
      create: (st) => new MemoryView(st, services),
    }),
  );
  sub.add(
    dock.views.register({
      type: INSTRUCTIONS_VIEW,
      title: () => "Instructions",
      icon: () => "scroll-text",
      singleton: true,
      defaultPlacement: "main",
      editorLike: true,
      create: (st) => new InstructionsView(st, services),
    }),
  );
  const scopeInput = s
    .enum(SCOPES)
    .describe("project: this folder's; user: yours, in every project");

  /** The folder a scope's notes are written in. */
  const dirOf = (scope: Scope): string => {
    const dir = scope === "user" ? memory.userDir() : memory.dir();
    if (!dir)
      throw new Error(scope === "user" ? "Your notes aren't available." : "Open a folder first.");
    return dir;
  };
  const find = async (scope: Scope, name: string): Promise<Note> => {
    const note = (await allNotes(services)).find((n) => n.scope === scope && n.name === name);
    if (!note) throw new Error(`No ${scope} note ${name} (ide://agent/notes lists them).`);
    return note;
  };
  const emit = (path: string, created: boolean) =>
    services.events.emit(
      created ? "files.didCreate" : "files.didChange",
      created ? { path, kind: "file" } : { path },
    );

  sub.add(
    dispatcher.register({
      id: "agent.showMemory",
      title: "Memory…",
      category: "Agent",
      description:
        "Opens the Memory page (D553): the notes the agent keeps between chats, this project's and the user's own, one shown rendered with Edit, Open file and Delete, and New to write one. `note` (a file name, with `scope`) picks the note shown. agent.saveMemoryNote and agent.deleteMemoryNote change them; ide://agent/notes lists them.",
      input: s.object({ note: s.string().optional(), scope: scopeInput.optional() }),
      effects: [],
      agent: "hidden",
      run: ({ note, scope }) => {
        liveMemory?.show(scope, note);
        const tabId = dock.openView(
          MEMORY_VIEW,
          note ? { note, ...(scope && { scope }) } : null,
          "main",
          true,
        );
        return { tabId };
      },
    }),
  );
  sub.add(
    dispatcher.register({
      id: "agent.saveMemoryNote",
      title: "Save a memory note",
      category: "Agent",
      description:
        "Writes one of the agent's memory notes (a Markdown file per topic): with `name` (the file, as ide://agent/notes gives it) it replaces that note's text, and a different `title` renames it; without `name` it adds a new note called `title`. Refused when the text looks like a secret.",
      input: s.object({
        scope: scopeInput,
        name: s.string().describe("The note's file name; leave out for a new note").optional(),
        title: s.string().describe("Its title (the file is named after it)").optional(),
        text: s.string(),
      }),
      effects: ["write"],
      agent: "hidden",
      palette: false,
      run: async ({ scope, name, title, text }) => {
        if (!text.trim()) throw new Error("The note is empty.");
        if (text.length > MAX_TEXT) throw new Error("The note is too long.");
        if (looksSecret(text))
          throw new Error("That looks like a secret (a key, token or password): not saved.");
        const before = name ? await find(scope, name) : null;
        // The same title as before keeps the file's name, whatever it was made from.
        const target =
          title?.trim() && (!before || title.trim() !== noteTitle(before.name))
            ? topicFile(title)
            : (before?.name ?? null);
        if (!target) throw new Error("Give the note a title.");
        if (!isMemoryFile(target)) throw new Error(`Not a note's file name: ${target}`);
        const path =
          before && target === before.name ? before.path : joinPath(dirOf(scope), target);
        if (!before || target !== before.name) {
          const taken = (await allNotes(services)).some(
            (n) => n.scope === scope && n.name.toLowerCase() === target.toLowerCase(),
          );
          if (taken) throw new Error(`There is already a note called ${noteTitle(target)}.`);
        }
        await fsIpc.write(path, new TextEncoder().encode(text.replace(/\r\n/g, "\n")), "user");
        emit(path, !before || path !== before.path);
        if (before && path !== before.path) {
          if (scope === "user") await settingsIpc.deleteUserFile(before.path);
          else await fsIpc.trash(before.path);
          services.events.emit("files.didDelete", { path: before.path });
        }
        changed.value++;
        return { scope, name: target, path };
      },
    }),
  );
  sub.add(
    dispatcher.register({
      id: "agent.deleteMemoryNote",
      title: "Delete a memory note",
      category: "Agent",
      description:
        "Deletes one of the agent's memory notes (asks first when a person runs it). A project's note goes to the IDE's trash and can be put back; the user's own is deleted.",
      input: s.object({ scope: scopeInput, name: s.string() }),
      effects: ["destructive"],
      agent: "hidden",
      palette: false,
      run: async ({ scope, name }, ctx) => {
        const note = await find(scope, name);
        if (
          ctx.caller.kind === "user" &&
          !(await confirmAction(
            `Delete the note "${noteTitle(note.name)}"?`,
            scope === "project"
              ? "The agent won't read it in later chats. It goes to the trash and can be put back."
              : "The agent won't read it in later chats. This can't be undone.",
            "Delete",
            true,
          ))
        )
          return { deleted: false };
        if (scope === "user") await settingsIpc.deleteUserFile(note.path);
        else await fsIpc.trash(note.path);
        services.events.emit("files.didDelete", { path: note.path });
        changed.value++;
        return { deleted: true };
      },
    }),
  );
  sub.add(
    dispatcher.register({
      id: "agent.showInstructions",
      title: "Instructions…",
      category: "Agent",
      description:
        "Opens the Instructions page (D553): what the agent is told in every chat, to read and edit. `scope` project: the open folder's AGENTS.md (or its CLAUDE.md when that is the one it has), for everyone who works on it; user: the user's own AGENTS.md, read in every project. agent.saveInstructions writes them; the Rules page (agent.showRules) lists every rules file.",
      input: s.object({ scope: scopeInput.optional() }),
      effects: [],
      agent: "hidden",
      run: ({ scope }) => {
        liveInstructions?.show(scope);
        return { tabId: dock.openView(INSTRUCTIONS_VIEW, scope ? { scope } : null, "main", true) };
      },
    }),
  );
  sub.add(
    dispatcher.register({
      id: "agent.saveInstructions",
      title: "Save the agent's instructions",
      category: "Agent",
      description:
        "Replaces the text of the instructions file the Instructions page edits: `scope` project writes the open folder's AGENTS.md (its CLAUDE.md when that is the one it has), user the user's own AGENTS.md. The file is made when it isn't there. The agent reads it from its next message on.",
      input: s.object({ scope: scopeInput, text: s.string() }),
      effects: ["write"],
      agent: "hidden",
      palette: false,
      run: async ({ scope, text }) => {
        if (text.length > MAX_TEXT) throw new Error("The instructions are too long.");
        const at = await instructionsAt(services, scope);
        if (!at)
          throw new Error(
            scope === "user" ? "Your instructions aren't available." : "Open a folder first.",
          );
        const body = text.replace(/\r\n/g, "\n");
        await fsIpc.write(
          at.path,
          new TextEncoder().encode(body && !body.endsWith("\n") ? `${body}\n` : body),
          "user",
        );
        emit(at.path, at.text === null);
        rules.invalidate();
        changed.value++;
        return { scope, path: at.path, chars: body.length };
      },
    }),
  );
  sub.add(
    state.register("ide://agent/notes", {
      description:
        "The agent's memory notes as the Memory page lists them (D553): each with its scope (project, user), file name, title, path, what it is about, its size and when it was saved; and the two instructions files (project, user) with whether each exists. agent.showMemory and agent.showInstructions open the pages.",
      get: async () => {
        const instructions = async (scope: Scope) => {
          const at = await instructionsAt(services, scope);
          return at
            ? { path: at.path, exists: at.text !== null, chars: at.text?.length ?? 0 }
            : null;
        };
        return {
          keepsNotes: memory.enabled(),
          notes: (await allNotes(services)).map((n) => ({
            scope: n.scope,
            name: n.name,
            title: noteTitle(n.name),
            path: n.path,
            about: noteAbout(n.text),
            chars: n.text.length,
            savedAt: n.mtimeMs,
          })),
          instructions: {
            project: await instructions("project"),
            user: await instructions("user"),
          },
        };
      },
    }),
  );
}

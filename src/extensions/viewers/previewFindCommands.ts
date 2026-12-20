// The Markdown preview's find commands (D210): markdown.find / findNext / findPrevious /
// closeFind, run by its find bar's buttons and keys (Ctrl/Cmd+F, Enter, Shift+Enter, F3, Escape
// while the preview has focus) and by agents; `ide://markdownPreview` reports the search.
import type { Disposable } from "../../core/lifecycle/index";
import { samePath } from "../../core/paths/index";
import { s } from "../../core/schema/index";
import { stateField } from "../../workbench/dock/views";
import type { WorkbenchServices } from "../../workbench/services";
import type { MarkdownFindBar } from "./previewFindBar";
import { type FindableView, isFindableView } from "./viewFind";

export function registerPreviewFind(
  services: WorkbenchServices,
  resolve: (path: string) => string,
): Disposable[] {
  const { dock, dispatcher } = services;
  const out: Disposable[] = [];

  /** The preview a command is for: of `path`, else the active tab when it's a preview. */
  /** A viewer with a find bar (the Markdown preview, a PDF, a table…) and that bar. */
  interface Findable {
    view: FindableView;
    find: MarkdownFindBar;
    file: string;
  }
  const liveFindable = (tabId: string | undefined): Findable | undefined => {
    const view = tabId ? dock.liveView(tabId) : undefined;
    const find = isFindableView(view) ? view.findBar() : undefined;
    return isFindableView(view) && find ? { view, find, file: view.file } : undefined;
  };
  /** The view a command is for: of `path`, else the active tab when it has a find bar. */
  const target = (path?: string): Findable => {
    const active = liveFindable(dock.activeTab()?.id);
    if (path) {
      const full = resolve(path);
      if (active && samePath(active.file, full)) return active;
      for (const tab of dock.tabs()) {
        const view = liveFindable(tab.id);
        // A file by its path; a page or a chat by the name it gives itself (`chat:<id>`).
        if (
          view &&
          (view.file === path || samePath(String(stateField(tab.viewState, "path") ?? ""), full))
        )
          return view;
      }
      throw new Error(`No preview of ${path} is open (viewer.openPreview opens one).`);
    }
    if (active) return active;
    throw new Error("The active tab has no find of its own (a preview or a viewer does).");
  };
  const pathInput = s
    .string()
    .describe("The previewed Markdown file (default: the active preview)")
    .optional();

  out.push(
    dispatcher.register({
      id: "markdown.find",
      title: "Find in preview",
      category: "Markdown",
      description:
        "Opens the Markdown preview's find bar (Ctrl/Cmd+F in the preview) and searches the rendered text; highlights every match, makes the first one from the reading position current and scrolls to it. Options left out keep their last value. Returns the match count, the current match (0-based) and its text.",
      input: s.object({
        path: pathInput,
        query: s.string().describe("Text (or pattern) to find").optional(),
        caseSensitive: s.boolean().optional(),
        wholeWord: s.boolean().optional(),
        regex: s.boolean().describe("`query` is a regular expression").optional(),
        focus: s.boolean().describe("Put the cursor in the find field (default true)").optional(),
      }),
      // The matches tell what the document says.
      effects: ["read"],
      agent: "discoverable",
      run: ({ path, focus, ...options }, ctx) => {
        const view = target(path);
        view.view.openFind({ ...options, focus: ctx.caller.kind === "user" && focus !== false });
        return view.find.info();
      },
    }),
  );
  for (const [id, title, direction] of [
    ["markdown.findNext", "Find next in preview", 1],
    ["markdown.findPrevious", "Find previous in preview", -1],
  ] as const)
    out.push(
      dispatcher.register({
        id,
        title,
        category: "Markdown",
        description: `Moves to the ${direction === 1 ? "next" : "previous"} match of the Markdown preview's find (wrapping around) and scrolls to it. Returns the match count, the current match and its text.`,
        input: s.object({ path: pathInput }),
        effects: ["read"],
        agent: "discoverable",
        run: ({ path }) => {
          const view = target(path);
          if (!view.find.isOpen) view.view.openFind({ focus: false });
          view.find.step(direction);
          return view.find.info();
        },
      }),
    );
  out.push(
    dispatcher.register({
      id: "markdown.closeFind",
      title: "Close find in preview",
      category: "Markdown",
      description: "Closes the Markdown preview's find bar and clears its highlights.",
      input: s.object({ path: pathInput }),
      effects: [],
      agent: "hidden",
      run: ({ path }) => {
        const view = target(path);
        view.view.closeFind();
        return { open: false };
      },
    }),
  );

  out.push(
    services.state.register("ide://markdownPreview", {
      description:
        "The active Markdown preview: its file and its find bar's search (open, query, options, match count, current match and its text).",
      get: () => {
        const view = liveFindable(dock.activeTab()?.id);
        if (!view) return { active: null };
        return { active: { path: view.file, find: { ...view.find.info() } } };
      },
    }),
  );
  return out;
}

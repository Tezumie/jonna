// Docs: documents the person and agents write together (blocks, comments, suggestions), each in
// a dock tab, kept with the workspace. Not finished: only builds with the dev features load it
// (main.ts), so a release has no tab, command or state of it. README.md has what is left.
import type { BuiltinExtension } from "../../core/extensions/index";
import type { DockViewDescriptor } from "../../workbench/dock/views";
import { stateField } from "../../workbench/dock/views";
import type { WorkbenchServices } from "../../workbench/services";
import { registerDocsCommands } from "./commands";
import manifest from "./extension.json";
import { DocsStore } from "./store";
import { DOC_VIEW, DocView } from "./view";

export const docsExtension: BuiltinExtension<WorkbenchServices> = {
  manifest,
  activate({ subscriptions: sub, services }) {
    const { dock, state, persistence, workspace } = services;
    const store = new DocsStore();
    const views = new Set<DocView>();

    sub.add(
      persistence.register("docs", {
        save: () => store.save(),
        restore: (data) => store.restore(data),
      }),
    );
    sub.add(workspace.onDidClose(() => store.restore([])));

    if (services.hasScreen) {
      const descriptor: DockViewDescriptor = {
        type: DOC_VIEW,
        title: (tabState) => store.get(String(stateField(tabState, "doc") ?? ""))?.title ?? "Doc",
        icon: () => "file-text",
        defaultPlacement: "main",
        editorLike: true,
        detachable: true,
        create: (tabState, ctx) => {
          const view = new DocView(services, store, tabState, ctx);
          views.add(view);
          const dispose = view.dispose.bind(view);
          view.dispose = () => {
            views.delete(view);
            dispose();
          };
          return view;
        },
      };
      sub.add(dock.views.register(descriptor));
    }

    registerDocsCommands(sub, services, store, views);

    sub.add(
      state.register("ide://docs", {
        description:
          "The docs kept with the open workspace (documents the person and agents write together): id, title, author, when each changed, its tabs with block counts, open comments and waiting suggestions, and which are open in a tab. docs.read gives a doc's text.",
        get: () => ({
          docs: store.docs.peek().map((d) => ({
            id: d.id,
            title: d.title,
            author: d.author,
            updated: new Date(d.updated).toISOString(),
            tabs: d.tabs.map((t) => ({ id: t.id, title: t.title, blocks: t.blocks.length })),
            openComments: d.comments.filter((c) => !c.resolved).length,
            suggestions: d.tabs.reduce(
              (n, t) => n + t.blocks.filter((b) => b.suggestion).length,
              0,
            ),
            open: [...views].some((v) => v.docId === d.id),
          })),
        }),
      }),
    );
  },
};

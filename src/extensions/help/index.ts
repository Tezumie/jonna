// Built-in Help (D133): the user guide in a Documentation tab (Help → Documentation), and the
// same pages for agents (`help.readDocs`), so "how do I…" questions get answers from the guide.
// D204: Report a problem, the session log, starting with extensions off, and What's new.
import type { BuiltinExtension } from "../../core/extensions/index";
import { product } from "../../core/product";
import { s } from "../../core/schema/index";
import type { WorkbenchServices } from "../../workbench/services";
import { workspaceFolderName } from "../../workbench/workspaceFolder";
import { AGENT_GUIDE_TOPICS, agentGuide } from "./agentGuide";
import { pageSections, searchDocs } from "./docsSearch";
import { DocsView, docsViewDescriptor } from "./docsView";
import { ErrorCapture } from "./errorCapture";
import manifest from "./extension.json";
import { registerOutput } from "./outputCommands";
import { docPages, findPage } from "./pages";
import { registerReleaseNotes } from "./releaseNotes";
import { registerReportCommands } from "./reportCommands";
import { registerSafeMode } from "./safeMode";

export const helpExtension: BuiltinExtension<WorkbenchServices> = {
  manifest,
  activate({ subscriptions: sub, services }) {
    const { dispatcher, dock } = services;
    // The session log's frontend side first, so later activation errors are in it (D204).
    const capture = sub.add(new ErrorCapture(services));
    capture.install(services.hasScreen ? window : null);
    registerReportCommands(sub, services, capture);
    // Output channels, log.level, the Output tab (D209).
    registerOutput(sub, services);
    registerSafeMode(sub, services);
    registerReleaseNotes(sub, services);
    sub.add(dock.views.register(docsViewDescriptor(services)));
    const pages = docPages(product.nameShort);
    /** The guide cut into sections, made when first searched. */
    let sections: ReturnType<typeof pageSections> | undefined;

    sub.add(
      dispatcher.register({
        id: "help.showDocs",
        title: "Documentation",
        category: "Help",
        description:
          "Opens the user guide in a tab, optionally on a page (e.g. 'quick-access', 'agent', 'git') or showing what a search of the guide finds (`query`: the places that hold every word; an empty query shows the page again).",
        input: s.object({
          page: s.string().describe("Page name or title").optional(),
          query: s.string().describe("Words to search the guide for").optional(),
        }),
        effects: [],
        agent: "discoverable",
        run: ({ page, query }) => {
          const target = page ? findPage(pages, page) : undefined;
          if (page && !target)
            throw new Error(`No page "${page}" (${pages.map((p) => p.title).join(", ")}).`);
          const tabId = dock.openView("docs", target ? { page: target.id } : null, "main", true);
          const ref = dock.findTab(tabId);
          const tab = ref?.group.tabs[ref.index];
          const view = tab ? dock.view(tab) : undefined;
          if (target && view instanceof DocsView) view.show(target.id);
          const found =
            query !== undefined && view instanceof DocsView ? view.search(query) : undefined;
          return {
            tabId,
            page: target?.id ?? null,
            ...(found !== undefined && { query: query?.trim() ?? "", results: found }),
          };
        },
      }),
    );
    sub.add(
      dispatcher.register({
        id: "help.readDocs",
        title: "Read the user guide",
        category: "Help",
        description:
          "The IDE's user guide for answering how-to questions: without input, the list of pages; with `page`, that page's Markdown; with `query`, the sections of the guide that hold every word of it (page, heading, the words around the match), best first.",
        input: s.object({
          page: s.string().describe("Page name or title").optional(),
          query: s.string().describe("Words to search the guide for").optional(),
        }),
        effects: ["read"],
        agent: "discoverable",
        palette: false,
        run: ({ page, query }) => {
          if (query !== undefined && !page) {
            sections ??= pages.flatMap(pageSections);
            return {
              query: query.trim(),
              results: searchDocs(sections, query, 20).map((hit) => ({
                page: hit.section.page,
                title: hit.section.pageTitle,
                heading: hit.section.heading,
                anchor: hit.section.anchor,
                text: hit.snippet.text,
              })),
            };
          }
          if (!page) return { pages: pages.map((p) => ({ id: p.id, title: p.title })) };
          const found = findPage(pages, page);
          if (!found) throw new Error(`No page "${page}".`);
          return { id: found.id, title: found.title, markdown: found.text };
        },
      }),
    );
    // What an external agent or MCP client isn't told by any prompt (D419): listed among its
    // tools ("core"), so it is seen even by clients that ignore the server's instructions.
    sub.add(
      dispatcher.register({
        id: "help.agentGuide",
        title: "Guide for agents",
        category: "Help",
        description:
          'Read this first when you work in this IDE as an agent: it is not VS Code. Without input: how to reach the IDE (commands, ide:// state), which commands drive the debugger, tests, terminals, browser and git, and where its documentation is. { "topic": "extensions" }: how to add a feature to the IDE itself — which extension format to choose, how to load, check, install and update one, and where its log is. { "topic": "voice" }: how to set up dictation and read aloud for the user — this computer\'s voices and models, a speech service, a server on their computer or a program of their own. { "topic": "agents" }: how to make, change or remove one of the user\'s agents (the ones under Your agents) and how they differ from subagents.',
        input: s.object({
          topic: s.enum(AGENT_GUIDE_TOPICS).describe("A part of the guide").optional(),
        }),
        effects: ["read"],
        agent: "core",
        palette: false,
        run: ({ topic }) => ({
          topics: AGENT_GUIDE_TOPICS,
          markdown: agentGuide(topic, { workspaceFolder: workspaceFolderName() }),
        }),
      }),
    );
  },
};

// Storage (D499): what the IDE keeps on this computer and clearing what is safe to clear. The
// Storage page, its commands, ide://storage, the size the chat's details warn at, and clearing
// idle worktrees' package and build folders by itself when the user turned that on.
import type { BuiltinExtension } from "../../core/extensions/index";
import { isDesktopShell } from "../../core/ipc/invoke";
import { storageIpc } from "../../core/ipc/storage";
import { openerIpc } from "../../core/ipc/system";
import { s } from "../../core/schema/index";
import { IDLE_DAYS, idleWorktrees, sizeLabel, warnBytes } from "../../core/storage/report";
import { confirmAction } from "../../ui/Dialog";
import type { DockViewDescriptor } from "../../workbench/dock/views";
import type { WorkbenchServices } from "../../workbench/services";
import manifest from "./extension.json";
import { measureStorage, storageMeasured, storageMeasuring } from "./status";
import { STORAGE_VIEW, StorageView } from "./view";

/** The first measure after the window opened, and how often after that. */
const FIRST_CHECK_MS = 90_000;
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;

export const storageExtension: BuiltinExtension<WorkbenchServices> = {
  manifest,
  activate({ subscriptions: sub, services }) {
    const { dispatcher, dock, settings, state, notifications } = services;
    const describe = () => {
      const measured = storageMeasured.peek();
      if (!measured) return { measured: false, measuring: storageMeasuring.peek() };
      const { summary, report, at } = measured;
      const warnAt = warnBytes(settings.peek<unknown>("storage.warnAtGb"));
      return {
        measured: true,
        measuring: storageMeasuring.peek(),
        checkedAt: at,
        folder: report.folder,
        total: summary.total,
        totalLabel: sizeLabel(summary.total),
        warnAt,
        gettingFull: warnAt > 0 && summary.total >= warnAt,
        chats: report.chats,
        groups: summary.groups.map((g) => ({
          id: g.id,
          title: g.title,
          bytes: g.bytes,
          details: g.details,
        })),
        worktrees: report.worktrees,
        idleWorktrees: idleWorktrees(report.worktrees, Date.now()).map((w) => w.folder),
        clearIdleWorktrees: settings.peek<unknown>("storage.clearIdleWorktrees") === true,
      };
    };

    if (services.hasScreen) {
      const descriptor: DockViewDescriptor = {
        type: STORAGE_VIEW,
        title: () => "Storage",
        icon: () => "archive",
        singleton: true,
        defaultPlacement: "main",
        editorLike: true,
        create: () => new StorageView(services),
      };
      sub.add(dock.views.register(descriptor));
    }

    sub.add(
      dispatcher.register({
        id: "storage.show",
        title: "Manage storage on this computer…",
        category: "Storage",
        description:
          "Opens the Storage page: the disk space the IDE uses on this computer by kind (chats, extensions and tools, file history and trash, app data with caches and logs), the package and build folders in agents' idle worktrees with a button to clear them, the switch that clears them automatically, and Clear cache and restart. The same numbers are at ide://storage.",
        input: s.empty(),
        effects: [],
        agent: "hidden",
        run: () => ({ tabId: dock.openView(STORAGE_VIEW, null, "main", true) }),
      }),
    );
    sub.add(
      dispatcher.register({
        id: "storage.refresh",
        title: "Check storage sizes",
        category: "Storage",
        description:
          "Measures the disk space the IDE uses on this computer now (its data folder by kind, the web view's cache and data, the package and build folders in agents' worktrees) and returns it as ide://storage has it. Nothing is changed. Takes a few seconds with many extensions.",
        input: s.empty(),
        effects: ["read"],
        agent: "discoverable",
        run: async () => {
          await measureStorage(services);
          return describe();
        },
      }),
    );
    sub.add(
      dispatcher.register({
        id: "storage.clearWorktreePackages",
        title: "Clear packages and build files in idle worktrees",
        category: "Storage",
        description: `Deletes the package and build folders (node_modules, a Rust target, Python virtual environments, tool caches) in agents' worktrees that nothing touched for ${IDLE_DAYS} days or more; with \`folders\`, in those worktrees whatever their age (they must be worktrees ide://storage lists). The worktrees and their work stay; the folders are deleted for good and a project's tools make them again. Asks first when run by the user. Returns the bytes freed.`,
        input: s.object({
          folders: s
            .array(s.string())
            .describe("Worktree folders to clear instead of the idle ones")
            .optional(),
        }),
        effects: ["destructive"],
        agent: "discoverable",
        run: async ({ folders }, ctx) => {
          const measured = await measureStorage(services);
          if (!measured) throw new Error("Storage is only measured in the desktop app.");
          const known = measured.report.worktrees.filter((w) => w.worktree && w.bytes > 0);
          const targets = folders
            ? known.filter((w) => folders.includes(w.folder))
            : idleWorktrees(known, Date.now());
          if (!targets.length) return { cleared: false, bytes: 0, folders: 0 };
          const bytes = targets.reduce((sum, w) => sum + w.bytes, 0);
          if (
            ctx.caller.kind === "user" &&
            !(await confirmAction(
              "Clear packages and build files?",
              `Deletes ${sizeLabel(bytes)} of installed packages and build output in ${targets.length === 1 ? "1 worktree" : `${targets.length} worktrees`}, including files saved in those folders by hand. The worktrees and their changes stay. This can't be undone.`,
              "Clear folders",
              true,
            ))
          )
            return { cleared: false, bytes: 0, folders: 0 };
          const done = await storageIpc.clearWorktrees(targets.map((w) => w.folder));
          await measureStorage(services);
          return { cleared: true, ...done };
        },
      }),
    );
    sub.add(
      dispatcher.register({
        id: "storage.clearCacheAndRestart",
        title: "Clear cache and restart…",
        category: "Storage",
        description:
          "Restarts the IDE and, before its window opens again, deletes the web view's caches (pages, code and graphics caches of the IDE's own window and its browser panes) and the logs of earlier sessions. Sign-ins, settings, chats and open tabs are kept; unsaved editors are restored as after any restart. Asks first when run by the user. In a test run nothing restarts.",
        input: s.empty(),
        effects: ["destructive"],
        agent: "hidden",
        run: async (_input, ctx) => {
          if (!isDesktopShell()) throw new Error("Only in the desktop app.");
          if (
            ctx.caller.kind === "user" &&
            !(await confirmAction(
              "Clear cache and restart?",
              "The IDE restarts and clears its web cache and old logs. Sign-ins, settings and chats are kept. Other windows of the IDE keep what they hold until they close.",
              "Clear and restart",
              false,
            ))
          )
            return { restarting: false, marked: false };
          const restarting = await storageIpc.clearCache(true);
          return { restarting, marked: true };
        },
      }),
    );
    sub.add(
      dispatcher.register({
        id: "storage.openFolder",
        title: "Open the storage folder",
        category: "Storage",
        description:
          "Shows the IDE's data folder (chats, extensions, history, logs) in the system's file manager.",
        input: s.empty(),
        effects: [],
        agent: "hidden",
        run: async () => {
          const measured = storageMeasured.peek() ?? (await measureStorage(services));
          if (!measured) throw new Error("Only in the desktop app.");
          await openerIpc.revealInOs(measured.report.folder);
          return { folder: measured.report.folder };
        },
      }),
    );
    sub.add(
      state.register("ide://storage", {
        description:
          "The disk space the IDE uses on this computer as last measured (storage.refresh measures now): total, by group (chats, extensions, files, app) with each group's parts, the data folder, saved chats, agents' worktrees with their package and build folders and when each was last touched, which are idle, the size the chat's details warn at (storage.warnAtGb) and whether that is reached.",
        get: describe,
      }),
    );

    if (!services.hasScreen || !isDesktopShell()) return;
    // Sizes in the background, so the chat's details can warn without the page being opened;
    // and the idle worktrees cleared when the user asked for that.
    const check = async () => {
      const measured = await measureStorage(services).catch(() => null);
      if (!measured || settings.peek<unknown>("storage.clearIdleWorktrees") !== true) return;
      const idle = idleWorktrees(measured.report.worktrees, Date.now());
      if (!idle.length) return;
      const done = await storageIpc.clearWorktrees(idle.map((w) => w.folder)).catch(() => null);
      if (!done?.folders) return;
      await measureStorage(services).catch(() => null);
      notifications.show(
        "info",
        `Cleared ${sizeLabel(done.bytes)} of packages and build files in ${idle.length === 1 ? "1 idle worktree" : `${idle.length} idle worktrees`}.`,
        { actions: [{ label: "Storage", run: () => void dispatcher.execute("storage.show") }] },
      );
    };
    const first = setTimeout(() => void check(), FIRST_CHECK_MS);
    const every = setInterval(() => void check(), CHECK_EVERY_MS);
    sub.add({
      dispose: () => {
        clearTimeout(first);
        clearInterval(every);
      },
    });
  },
};

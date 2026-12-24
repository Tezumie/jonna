// Tab settings → the dock (D279): VS Code's workbench.editor.decorations.*, tabActionLocation,
// tabActionCloseVisibility, pinnedTabsOnSeparateRow, limit.*, focusRecentEditorAfterClose, and
// our workbench.editor.tabPlacement. Also the `activeEditorIsPinned` context key (the Pin / Unpin
// key).

import { allTabs } from "../../core/dock/index";
import type { DisposableStore } from "../../core/lifecycle/index";
import { effect } from "../../core/reactive/index";
import {
  FLOATING_DEFAULTS_AT_FIRST,
  newFloatingDefaults,
} from "../../workbench/dock/floatingDefaults";
import { DEFAULT_TAB_OPTIONS, type TabOptions } from "../../workbench/dock/model";
import type { WorkbenchServices } from "../../workbench/services";

export function registerTabOptions(sub: DisposableStore, services: WorkbenchServices): void {
  const { context, dock, persistence, settings } = services;
  sub.add(
    effect(() => {
      const bool = (key: string, fallback: boolean) => {
        const v = settings.get<unknown>(key);
        return typeof v === "boolean" ? v : fallback;
      };
      const d = DEFAULT_TAB_OPTIONS;
      const placement = settings.get<unknown>("workbench.editor.tabPlacement");
      const value = settings.get<unknown>("workbench.editor.limit.value");
      const next: TabOptions = {
        decorationColors: bool("workbench.editor.decorations.colors", d.decorationColors),
        decorationBadges: bool("workbench.editor.decorations.badges", d.decorationBadges),
        actionLocation:
          settings.get<unknown>("workbench.editor.tabActionLocation") === "left" ? "left" : "right",
        closeButton: bool("workbench.editor.tabActionCloseVisibility", d.closeButton),
        pinnedOnSeparateRow: bool(
          "workbench.editor.pinnedTabsOnSeparateRow",
          d.pinnedOnSeparateRow,
        ),
        placement: placement === "left" || placement === "right" ? placement : "top",
        limit: {
          enabled: bool("workbench.editor.limit.enabled", d.limit.enabled),
          value: typeof value === "number" && value >= 1 ? Math.floor(value) : d.limit.value,
          perEditorGroup: bool("workbench.editor.limit.perEditorGroup", d.limit.perEditorGroup),
          excludeDirty: bool("workbench.editor.limit.excludeDirty", d.limit.excludeDirty),
        },
        focusRecentAfterClose: bool(
          "workbench.editor.focusRecentEditorAfterClose",
          d.focusRecentAfterClose,
        ),
      };
      const before = dock.tabOptions.peek();
      if (JSON.stringify(before) === JSON.stringify(next)) return undefined;
      dock.tabOptions.value = next;
      // A limit turned on or lowered applies now, as in VS Code.
      if (JSON.stringify(before.limit) !== JSON.stringify(next.limit)) dock.applyTabLimit();
      return undefined;
    }),
  );
  // A list the user saved gets the views added to the default since (D557), once: later it is
  // theirs again, and taking one out sticks.
  let merged = false;
  sub.add(
    effect(() => {
      if (merged || !settings.loaded.value) return undefined;
      merged = true;
      const key = "workbench.floatingWindow.views";
      const defaults = settings.registry.get(key)?.default;
      if (!Array.isArray(defaults)) return undefined;
      const names = defaults.filter((x): x is string => typeof x === "string");
      const seen =
        persistence.uiChoice("floatingDefaults")?.split(",") ?? FLOATING_DEFAULTS_AT_FIRST;
      if (names.every((n) => seen.includes(n))) return undefined;
      const saved = settings.model.inspect(key, "user");
      const add = newFloatingDefaults(names, seen, saved);
      if (add.length && Array.isArray(saved))
        void settings.update(key, [...saved, ...add], "user").catch(() => {});
      persistence.setUiChoice("floatingDefaults", names.join(","));
      return undefined;
    }),
  );
  // Which views open in the floating window by themselves (D483).
  sub.add(
    effect(() => {
      const list = settings.get<unknown>("workbench.floatingWindow.views");
      dock.floatingTypes.value = new Set(
        Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : [],
      );
      return undefined;
    }),
  );
  sub.add(
    effect(() => {
      const root = dock.root.value;
      context.set("floatingWindowOpen", dock.floatingGroup() !== undefined);
      const groupId = dock.focusedGroupId.value;
      const group = groupId ? dock.findGroup(groupId) : undefined;
      const active = allTabs(root).find((t) => t.id === group?.activeTabId);
      context.set("activeEditorIsPinned", active?.pinned === true);
      return undefined;
    }),
  );
}

// DockService: every operation on the dock tree (open, move, split, close, focus, maximize,
// hide/restore, reset, persist). All public operations are wrapped as `layout.*` commands by the
// workbench extension, so UI, keybindings and agents share one path. State and queries: model.ts.

import type {
  DockNode,
  GroupNode,
  Json,
  Placement,
  TabRef,
  TabTarget,
} from "../../core/dock/index";
import * as dock from "../../core/dock/index";
import { batch } from "../../core/reactive/index";
import {
  DockModel,
  HIDDEN_BELOW_SHARE,
  type OpenPlacement,
  type Region,
  STATE_VERSION,
} from "./model";

export type { OpenPlacement, Region, TabOptions } from "./model";

/** The bottom panel's share of the height when it opens (D189: a quarter, was 30%). */
export const BOTTOM_SHARE = 0.25;
/** A panel under a view beside the chat (the agent layout, D528): room to read a terminal. */
const PANEL_BESIDE_CHAT_SHARE = 0.4;

export class DockService extends DockModel {
  /**
   * Which side a first editor area opens on when none is on screen (workbench.defaultLayout:
   * core/layout/startLayout.ts `editorSideOf`; the app's start keeps it current).
   */
  editorSide: "left" | "right" = "left";

  /**
   * Hides a showing region, or restores it at its previous size. False if the region is empty,
   * or is all there is on screen (hiding it would leave the window blank).
   */
  toggleRegion(region: Region): boolean {
    const groups = this.regionGroups(region);
    if (groups.length === 0) return false;
    const showing = groups.some((g) => !g.hidden);
    if (
      showing &&
      !dock
        .allGroups(this.root.peek())
        .some((g) => !g.hidden && !g.floating && !groups.some((r) => r.id === g.id))
    )
      return false;
    this.setGroupsHidden(
      groups.map((g) => g.id),
      showing,
    );
    if (!showing) {
      const first = groups[0];
      if (first) this.focusGroup(first.id);
    }
    return true;
  }

  /** A group on screen that holds only bottom-panel views (the terminal, output…). */
  private shownPanelGroup(root: DockNode): GroupNode | undefined {
    const isPanel = (t: TabRef) => this.views.get(t.viewType)?.defaultPlacement === "bottom";
    return dock
      .allGroups(root)
      .find((g) => !g.hidden && !g.floating && g.tabs.length > 0 && g.tabs.every(isPanel));
  }

  // ---- Opening and moving -------------------------------------------------------------

  /** Opens a view (reusing an open singleton). Returns the tab id. */
  openView(
    viewType: string,
    state: Json = null,
    placement?: OpenPlacement,
    focus = true,
    /** `background`: added behind its group's active tab, not shown or focused (D269). */
    options: { preview?: boolean; background?: boolean } = {},
  ): string {
    const descriptor = this.views.get(viewType);
    if (!descriptor)
      throw new Error(`Unknown view type "${viewType}". Known: ${this.views.types().join(", ")}`);
    if (descriptor.singleton) {
      const existing = this.tabs(viewType)[0];
      if (existing) {
        // Opened from the floating window while it sits in the layout: shown there it would
        // come forward behind the window, unseen. It joins the window instead (D483).
        if (
          !options.background &&
          (placement === undefined || placement === "main") &&
          this.floatingGroup() &&
          this.floatingHasFocus() &&
          !this.findTab(existing.id)?.group.floating &&
          this.floatTab(existing.id)
        )
          return existing.id;
        if (!options.background) this.activateTab(existing.id, focus);
        return existing.id;
      }
    }
    const activate = !options.background;
    const tab: TabRef = {
      id: this.newId("t"),
      viewType,
      viewState: state,
      ...(options.preview ? { preview: true as const } : {}),
    };
    let target = placement ?? descriptor.defaultPlacement ?? "main";
    let root = this.root.peek();
    // The floating window (D483): a view type set to open there, and whatever opens in the
    // editor area from inside it (a page a floating page links to) while it has the keyboard.
    const floating = dock.floatingGroup(root);
    if (descriptor.floatable !== false && (placement === undefined || placement === "main")) {
      // "main" is what their commands ask for: the editor area, where the window stands in.
      if (this.floatingTypes.peek().has(viewType)) {
        // Unless the user moved such a page into the layout and is on it: what they open from
        // there (Customize's pages, the shortcuts from the settings) stays in the layout with it.
        const focused = this.focusedGroup();
        const active = focused?.tabs.find((t) => t.id === focused.activeTabId);
        const fromDocked =
          !!focused &&
          !focused.floating &&
          !!active &&
          this.floatingTypes.peek().has(active.viewType) &&
          !this.floatingHasFocus();
        target = fromDocked ? { groupId: focused.id } : "floating";
      } else if (floating && target === "main" && this.floatingHasFocus()) target = "floating";
    } else if (target === "floating" && descriptor.floatable === false) target = "main";
    // Beside the floating window's group is in it: it has no sides.
    if (typeof target === "object" && "split" in target && floating?.id === target.groupId)
      target = descriptor.floatable === false ? "main" : { groupId: target.groupId };
    // Its group as the place to open in (the focused group, to a file's command): only what can
    // float, and only while the user works there. A file clicked in the explorer with the
    // settings floating opens in the layout.
    else if (
      typeof target === "object" &&
      "groupId" in target &&
      floating?.id === target.groupId &&
      (descriptor.floatable === false || !this.floatingHasFocus())
    )
      target = "main";
    // A group fills the dock (maximized): what opens without a place of its own, or in the
    // editor area (a file from the explorer, D398), goes in it, so it shows rather than opening
    // out of sight (D233); what names another place (the bottom panel) goes there, and bringing
    // it forward restores the layout (activateTab).
    const maximized = this.maximizedGroupId();
    if (maximized && target !== "floating" && (placement === undefined || placement === "main"))
      target = { groupId: maximized };
    const noEditorArea =
      target === "main" &&
      descriptor.editorLike === true &&
      !dock.dockedTabs(root).some(this.isEditorLike);
    if (target === "floating") {
      root = dock.addFloatingTab(root, tab, this.newId("g"));
    } else if (noEditorArea && dock.hasShownTab(root)) {
      // No editor is open beside a chat or the terminal (D368, D473): the file gets an editor
      // area of its own, not a tab in their group. On the side the layout says: right of the
      // chat where the chat is the window (the agent layout), left of it otherwise.
      // Where the editors are the window and a panel (the terminal) took their place when the
      // last one closed: the file goes back above it, the panel a strip below again (D478).
      const panel = this.editorSide === "left" ? this.shownPanelGroup(root) : undefined;
      root = panel
        ? dock.splitGroup(root, panel.id, "top", this.newGroup(tab), 1 - BOTTOM_SHARE)
        : this.editorSide === "right"
          ? dock.splitRoot(root, "right", this.newGroup(tab), 0.5)
          : dock.splitRoot(root, "left", this.newGroup(tab), 0.6);
    } else if (typeof target === "string") {
      const group = dock.resolvePlacement(root, target, this.isEditorLike);
      if (group) root = dock.addTab(root, group.id, tab, undefined, activate);
      else root = this.createRegion(root, target, tab);
    } else if ("root" in target) {
      root = dock.splitRoot(
        root,
        target.root,
        this.newGroup(tab),
        this.fractionFor(viewType, target.root),
      );
    } else if ("split" in target) {
      root = dock.splitGroup(
        root,
        target.groupId,
        target.split,
        this.newGroup(tab),
        this.fractionFor(viewType, target.split),
      );
    } else {
      root = dock.addTab(root, target.groupId, tab, target.index, activate);
    }
    // A new preview replaces the group's previous preview tab (VS Code behavior).
    const groupId = this.groupOf(root, tab.id);
    const kind = (type: string) => this.views.get(type)?.previewKind ?? "";
    const stale = options.preview
      ? dock
          .findGroup(root, groupId)
          ?.tabs.filter(
            (t) =>
              t.preview &&
              t.id !== tab.id &&
              !this.isDirty(t) &&
              kind(t.viewType) === kind(viewType),
          )
      : [];
    if (!activate) {
      // Beside what's shown: the group keeps its tab and the focus stays where it is.
      this.set(root);
      return tab.id;
    }
    this.set(dock.setHidden(root, [groupId], false));
    this.activateTab(tab.id, focus);
    for (const old of stale ?? []) void this.closeTab(old.id, true);
    this.applyTabLimit(tab.id);
    return tab.id;
  }

  /**
   * Closes the least recently used editor tabs past workbench.editor.limit (D279), never
   * `keep` (the tab just opened), pinned tabs or tabs with unsaved changes.
   */
  applyTabLimit(keep: string | null = null): void {
    const { limit } = this.tabOptions.peek();
    if (!limit.enabled) return;
    const tabs = dock
      .allGroups(this.root.peek())
      .flatMap((g) =>
        g.tabs
          .filter((t) => this.isEditorLike(t) && t.viewType !== "welcome")
          .map((t) => ({ id: t.id, groupId: g.id, pinned: !!t.pinned, dirty: this.isDirty(t) })),
      );
    for (const id of dock.tabsOverLimit(tabs, this.mru, limit, keep)) void this.closeTab(id, true);
  }

  /** Pins a tab (VS Code's sticky tabs: kept first in its group) or unpins it (D279). */
  setTabPinned(tabId: string, pinned: boolean): void {
    if (!this.findTab(tabId)) throw new Error(`No tab ${tabId}`);
    this.set(dock.setTabPinned(this.root.peek(), tabId, pinned));
    this.decorations.value = this.decorations.peek() + 1;
  }

  /**
   * Shows another view in a tab's place (D237: the one channel tab and the one thread tab switch
   * what they show): the new tab opens where the old one is, and the old one closes. Returns the
   * new tab's id, or null when `tabId` isn't open.
   */
  replaceTab(
    tabId: string,
    viewType: string,
    state: Json,
    focus = true,
    options: { preview?: boolean } = {},
  ): string | null {
    const found = this.findTab(tabId);
    if (!found) return null;
    const id = this.openView(
      viewType,
      state,
      { groupId: found.group.id, index: found.index + 1 },
      focus,
      options,
    );
    void this.closeTab(tabId, true);
    return id;
  }

  /** Turns a preview tab into a normal one (double-click, edit, or `layout.pinTab`). */
  pinTab(tabId: string): void {
    const found = this.findTab(tabId);
    const tab = found?.group.tabs[found.index];
    if (!tab?.preview) return;
    const root = structuredClone(this.root.peek());
    const copy = dock.findTab(root, tabId);
    const ref = copy?.group.tabs[copy.index];
    if (ref) delete ref.preview;
    this.set(root);
    this.decorations.value = this.decorations.peek() + 1;
  }

  /** A drop beside the floating window's group goes into it: it has no sides to split. */
  private intoFloating(to: TabTarget): TabTarget {
    return "split" in to && this.findGroup(to.groupId)?.floating ? { groupId: to.groupId } : to;
  }

  /** Same operation as drag and drop. */
  moveTab(tabId: string, target: TabTarget): void {
    const to = this.intoFloating(target);
    const found = this.findTab(tabId);
    if (!found) throw new Error(`No tab ${tabId}`);
    const into = "groupId" in to ? this.findGroup(to.groupId) : undefined;
    const tab = found.group.tabs[found.index];
    if (into?.floating && tab && !this.canFloat(tab))
      throw new Error(`${this.title(tab)} can't be shown in the floating window.`);
    const side = "split" in to ? to.split : "root" in to ? to.root : undefined;
    const fraction = side
      ? this.fractionFor(found.group.tabs[found.index]?.viewType ?? "", side)
      : 0.5;
    const next = dock.moveTab(this.root.peek(), tabId, to, this.newId("g"), fraction);
    // The last tab on screen moved into the floating window: the dock doesn't go blank.
    this.set(this.ensureEditorRegion(next, found.group.id));
    this.activateTab(tabId, true);
  }

  /** Moves a whole group (dragging it by its tab strip); see dock.moveGroup. */
  moveGroup(groupId: string, target: TabTarget): void {
    const to = this.intoFloating(target);
    const group = this.findGroup(groupId);
    if (!group) throw new Error(`No group ${groupId}`);
    const into = "groupId" in to ? this.findGroup(to.groupId) : undefined;
    const stuck = into?.floating ? group.tabs.find((t) => !this.canFloat(t)) : undefined;
    if (stuck) throw new Error(`${this.title(stuck)} can't be shown in the floating window.`);
    const active = group.tabs.find((t) => t.id === group.activeTabId) ?? group.tabs[0];
    // Next to a group: half of it; at a dock edge: the view type's usual share.
    const fraction = "root" in to ? this.fractionFor(active?.viewType ?? "", to.root) : 0.5;
    this.set(this.ensureEditorRegion(dock.moveGroup(this.root.peek(), groupId, to, fraction)));
    if (active) this.activateTab(active.id, true);
  }

  activateTab(tabId: string, focus = true): void {
    let root = dock.setActiveTab(this.root.peek(), tabId);
    const groupId = this.groupOf(root, tabId);
    // A tab brought forward behind a maximized group: the layout comes back so it can be seen
    // (D233). Background activations (focus false) leave it.
    // The floating window is over the layout either way: a tab there leaves it as it is.
    const maximized = dock.allGroups(root).find((g) => g.maximized);
    const inFloating = dock.findGroup(root, groupId)?.floating === true;
    if (focus && maximized && maximized.id !== groupId && !inFloating)
      root = dock.setMaximized(root, null);
    // A tab brought forward in a hidden region (the chat panel toggled off): the region shows,
    // as VS Code reveals a hidden panel for what's opened in it. Background activations leave it.
    if (focus && groupId && dock.findGroup(root, groupId)?.hidden) {
      // Its region's groups all come back (two chats side by side, not just the one).
      const region = (["right", "bottom"] as const).find((r) =>
        dock.regionGroups(root, r, this.isEditorLike).some((g) => g.id === groupId),
      );
      const ids = region
        ? dock.regionGroups(root, region, this.isEditorLike).map((g) => g.id)
        : [groupId];
      root = dock.setHidden(root, ids, false);
    }
    batch(() => {
      this.set(root);
      this.focusedGroupId.value = groupId;
    });
    this.mru = [tabId, ...this.mru.filter((id) => id !== tabId)];
    if (focus) this.focusRequested.fire(tabId);
  }

  focusGroup(groupId: string, focusView = true): void {
    const group = dock.findGroup(this.root.peek(), groupId);
    if (!group) throw new Error(`No group ${groupId}`);
    if (group.activeTabId) this.activateTab(group.activeTabId, focusView);
    else this.focusedGroupId.value = groupId;
  }

  // ---- Closing -------------------------------------------------------------------------------

  /** Closes a tab (asking the view first unless `force`). False if the view refused. */
  async closeTab(tabId: string, force = false): Promise<boolean> {
    const found = this.findTab(tabId);
    if (!found) return true;
    const live = this.live.get(tabId);
    if (!force && live?.view.confirmClose && !(await live.view.confirmClose())) return false;
    const groupId = found.group.id;
    const wasFocused = this.focusedGroupId.peek() === groupId;
    // Move keyboard focus to the next tab only if it was inside the closed view; closing a
    // background tab (a replaced preview, the welcome tab) must not steal focus (e.g. from the
    // explorer after a single click).
    const active = typeof document === "undefined" ? null : document.activeElement;
    const hadFocus =
      !active ||
      active === document.body ||
      !!active.closest(".dock-strip") ||
      (!!live && live.view.element.contains(active));
    const closedTab = found.group.tabs[found.index];
    if (closedTab && this.isEditorLike(closedTab) && closedTab.viewType !== "welcome") {
      this.closedTabs.push({
        viewType: closedTab.viewType,
        viewState: closedTab.viewState,
        groupId,
      });
      if (this.closedTabs.length > 30) this.closedTabs.shift();
    }
    live?.store.dispose();
    // Groups keep the views they've shown (hidden); a closed one's element goes with it (D237: a
    // replaced thread tab left its view in the page, found by selectors and kept alive).
    live?.view.element.remove?.();
    this.live.delete(tabId);
    this.mru = this.mru.filter((id) => id !== tabId);
    // The last tab on screen: Welcome takes its place in the same group first (removing the tab
    // would drop the empty group, and the editor area with it). With another tab still showing
    // (a chat, the terminal) nothing takes its place: that tab gets the room (D368 for Welcome
    // itself, D473 for any last editor).
    const before = this.root.peek();
    const lastEditor =
      !found.group.floating &&
      this.isEditorLike(found.group.tabs[found.index] as TabRef) &&
      !dock.dockedTabs(before).some((t) => t.id !== tabId && this.isEditorLike(t)) &&
      !dock.hasShownTab(before, tabId);
    let root = lastEditor ? this.ensureEditorRegionIn(before, groupId, tabId) : before;
    const wasActive = found.group.activeTabId === tabId;
    root = dock.removeTab(root, tabId);
    // The group shows the tab used most recently, not its neighbor (VS Code's
    // workbench.editor.focusRecentEditorAfterClose, D279).
    const left = dock.findGroup(root, groupId);
    if (wasActive && left && this.tabOptions.peek().focusRecentAfterClose) {
      const recent = this.mru.find((id) => left.tabs.some((t) => t.id === id));
      if (recent) root = dock.setActiveTab(root, recent);
    }
    root = this.ensureEditorRegion(root, groupId);
    this.set(root);
    const stillThere = dock.findGroup(root, groupId);
    if (wasFocused || !dock.findGroup(root, this.focusedGroupId.peek() ?? "")) {
      const next = stillThere ?? dock.mainGroup(root, this.isEditorLike);
      if (next) this.focusGroup(next.id, hadFocus);
    }
    return true;
  }

  /** Reopens the most recently closed editor tab (its group if it's still there). */
  reopenClosedTab(): string | null {
    while (this.closedTabs.length) {
      const last = this.closedTabs.pop();
      if (!last || !this.views.get(last.viewType)) continue;
      const group = dock.findGroup(this.root.peek(), last.groupId);
      return this.openView(last.viewType, last.viewState, group ? { groupId: group.id } : "main");
    }
    return null;
  }

  async closeGroup(groupId: string): Promise<boolean> {
    const group = dock.findGroup(this.root.peek(), groupId);
    if (!group) return true;
    for (const tab of [...group.tabs]) {
      if (!(await this.closeTab(tab.id))) return false;
    }
    return true;
  }

  // ---- Groups ----------------------------------------------------------------------------------

  toggleMaximize(groupId?: string): void {
    const id = groupId ?? this.focusedGroupId.peek();
    if (!id) return;
    // The floating window's own maximize: it fills the dock's area, the layout stays as it is.
    if (this.findGroup(id)?.floating) {
      this.floatingMaximized.value = !this.floatingMaximized.peek();
      return;
    }
    const maximized = dock.allGroups(this.root.peek()).find((g) => g.maximized);
    this.set(dock.setMaximized(this.root.peek(), maximized?.id === id ? null : id));
  }

  maximizedGroupId(): string | null {
    // A hidden group's maximize isn't drawn (render.ts): files don't go into it (D407).
    return (
      dock.allGroups(this.root.peek()).find((g) => g.maximized && !g.hidden && !g.floating)?.id ??
      null
    );
  }

  // ---- The floating window (D483) ---------------------------------------------------------

  /**
   * Moves a tab into the floating window (opening it), or with `copy` opens the same content
   * there and leaves the tab where it is. Returns the id of the tab in the window, or null for
   * a view that can't float or can't be copied.
   */
  floatTab(tabId: string, copy = false): string | null {
    const found = this.findTab(tabId);
    const tab = found?.group.tabs[found.index];
    if (!found || !tab || !this.canFloat(tab)) return null;
    if (copy) {
      const live = this.live.get(tabId)?.view.serialize() ?? tab.viewState;
      const state = this.descriptor(tab)?.duplicate?.(live);
      if (state === null || state === undefined) return null;
      return this.openView(tab.viewType, state, "floating");
    }
    if (found.group.floating) {
      this.activateTab(tabId, true);
      return tabId;
    }
    let root = dock.removeTab(this.root.peek(), tabId);
    root = dock.addFloatingTab(root, structuredClone(tab), this.newId("g"));
    this.set(this.ensureEditorRegion(root, found.group.id));
    this.activateTab(tabId, true);
    return tabId;
  }

  /**
   * Moves the floating window's tabs back into the layout (one tab, or all of them): into the
   * main group, the moved tab in front. False when nothing floats.
   */
  dockFloating(tabId?: string): boolean {
    const group = this.floatingGroup();
    if (!group || (tabId && !group.tabs.some((t) => t.id === tabId))) return false;
    const root = this.root.peek();
    const main = dock.mainGroup(root, this.isEditorLike);
    if (!main) {
      // Nothing is laid out (hidden regions only): the window's group becomes the layout's.
      const next = structuredClone(root);
      const g = dock.findGroup(next, group.id);
      if (g) delete g.floating;
      this.set(next);
      this.focusGroup(group.id);
      return true;
    }
    if (tabId) this.moveTab(tabId, { groupId: main.id });
    else this.moveGroup(group.id, { groupId: main.id });
    if (!this.floatingGroup()) this.floatingMaximized.value = false;
    return true;
  }

  /** Closes the floating window: each of its tabs, asking where one has unsaved changes. */
  async closeFloating(): Promise<boolean> {
    const group = this.floatingGroup();
    if (!group) return true;
    const closed = await this.closeGroup(group.id);
    if (closed) this.floatingMaximized.value = false;
    return closed;
  }

  setGroupsHidden(ids: readonly string[], hidden: boolean): void {
    // The floating window isn't a region: it is closed or moved back, never hidden.
    const floating = this.floatingGroup()?.id;
    const groupIds = ids.filter((id) => id !== floating);
    let root = dock.setHidden(this.root.peek(), groupIds, hidden);
    // Never hide everything: keep the main region visible.
    if (!dock.isVisible(root)) root = dock.setHidden(root, groupIds, false);
    if (hidden && groupIds.includes(this.focusedGroupId.peek() ?? "")) {
      const main = dock.mainGroup(root, this.isEditorLike);
      this.set(root);
      if (main) this.focusGroup(main.id);
      return;
    }
    this.set(root);
  }

  resizeGroup(groupId: string, fraction: number): void {
    this.set(dock.resizeGroup(this.root.peek(), groupId, fraction));
  }

  setSplitSizes(path: readonly number[], sizes: readonly number[]): void {
    this.set(dock.setSplitSizes(this.root.peek(), path, sizes));
  }

  equalize(path?: readonly number[]): void {
    this.set(dock.equalize(this.root.peek(), path));
  }

  /** Back to the default arrangement, keeping every open tab (editors main, terminals bottom, agent right). */
  reset(): void {
    const tabs = this.tabs();
    const pick = (pred: (t: TabRef) => boolean) => tabs.filter(pred);
    const bottom = pick((t) => !this.isEditorLike(t) && t.viewType !== "agent");
    const right = pick((t) => t.viewType === "agent");
    const main = pick((t) => this.isEditorLike(t));
    this.set(this.arrangement(main, bottom, right));
    this.focusGroup("main");
  }

  /** Replaces everything with the default arrangement holding fresh tabs of the given view types. */
  resetToDefault(main: string[], bottom: string[], right: string[], rightShare = 0.3): void {
    this.closeAllLive();
    const make = (types: string[]) =>
      types
        .filter((t) => this.views.get(t))
        .map((viewType): TabRef => ({ id: this.newId("t"), viewType, viewState: null }));
    this.set(this.arrangement(make(main), make(bottom), make(right), rightShare));
    this.focusGroup(dock.mainGroup(this.root.peek(), this.isEditorLike)?.id ?? "main", false);
  }

  /** The default tree (docs/dock.md §3) holding the given tabs. */
  arrangement(main: TabRef[], bottom: TabRef[], right: TabRef[], rightShare = 0.3): DockNode {
    const group = (id: string, tabs: TabRef[]): GroupNode => ({
      kind: "group",
      id,
      tabs,
      activeTabId: tabs[0]?.id ?? null,
    });
    const column: DockNode = {
      kind: "split",
      direction: "column",
      sizes: [1 - BOTTOM_SHARE, BOTTOM_SHARE],
      children: [group("main", main), group("bottom", bottom)],
    };
    const tree: DockNode = {
      kind: "split",
      direction: "row",
      sizes: [1 - rightShare, rightShare],
      children: [column, group("right", right)],
    };
    return this.ensureEditorRegion(dock.normalize(tree) ?? group("main", []), "main");
  }

  // ---- Persistence -------------------------------------------------------------------------------

  serialize(): Json {
    // One copy, the views' states written into it (D379: a copy per open tab grew with tabs²).
    let root = structuredClone(this.root.peek());
    const transient: string[] = [];
    for (const [tabId, live] of this.live) {
      // Transient tabs (generated read-only text, test views) are not restored.
      if (live.view.persist?.() === false) {
        transient.push(tabId);
        continue;
      }
      const found = dock.findTab(root, tabId);
      const tab = found?.group.tabs[found.index];
      if (tab) tab.viewState = live.view.serialize();
    }
    for (const tabId of transient) root = dock.removeTab(root, tabId);
    // The floating window doesn't come back after a restart (D483): a page that opens there
    // by itself (settings, the guide) is left out, and anything moved there is a tab of the
    // main group again.
    const floating = dock.floatingGroup(root);
    if (floating) {
      for (const tab of floating.tabs)
        if (this.floatingTypes.peek().has(tab.viewType)) root = dock.removeTab(root, tab.id);
      const left = dock.floatingGroup(root);
      const main = dock.mainGroup(root, this.isEditorLike);
      if (left && main) {
        const active = main.activeTabId;
        root = dock.moveGroup(root, left.id, { groupId: main.id });
        if (active) root = dock.setActiveTab(root, active);
      } else if (left) delete left.floating;
    }
    root = this.ensureEditorRegion(root);
    return {
      version: STATE_VERSION,
      root: dock.serialize(root),
      focusedGroupId: this.focusedGroupId.peek(),
    };
  }

  /** Replaces the tree from persisted state. Unknown view types are dropped. Returns success. */
  restore(data: unknown): boolean {
    const d = data as { version?: unknown; root?: unknown; focusedGroupId?: unknown } | null;
    if (!d || d.version !== STATE_VERSION) return false;
    let root = dock.deserialize(d.root);
    if (!root) return false;
    for (const tab of dock.allTabs(root))
      if (!this.views.get(tab.viewType)) root = dock.removeTab(root, tab.id);
    this.closeAllLive();
    for (const id of [
      ...dock.allGroups(root).map((g) => g.id),
      ...dock.allTabs(root).map((t) => t.id),
    ]) {
      const n = Number(/^[gt](\d+)$/.exec(id)?.[1] ?? 0);
      this.counter = Math.max(this.counter, n);
    }
    root = this.ensureEditorRegion(root);
    this.set(root);
    const focused =
      typeof d.focusedGroupId === "string" && dock.findGroup(root, d.focusedGroupId)
        ? d.focusedGroupId
        : null;
    const target = focused ?? dock.mainGroup(root, this.isEditorLike)?.id;
    if (target) this.focusGroup(target, false);
    return true;
  }

  /** Creates the region a placement hint names when it doesn't exist yet. */
  private createRegion(root: DockNode, placement: Placement, tab: TabRef): DockNode {
    const main = dock.mainGroup(root, this.isEditorLike);
    if (placement === "right") return dock.splitRoot(root, "right", this.newGroup(tab), 0.3);
    // Where the chat is the window (the agent layout), a panel doesn't take the chat's height
    // (D528): it goes right of the chat, under what is already there.
    if (placement === "bottom" && this.editorSide === "right") {
      const beside = dock.groupBesideChat(root, (t) => t.viewType === "agent");
      return beside
        ? dock.splitGroup(root, beside.id, "bottom", this.newGroup(tab), PANEL_BESIDE_CHAT_SHARE)
        : dock.splitRoot(root, "right", this.newGroup(tab), 0.5);
    }
    if (placement === "bottom" && main)
      return dock.splitGroup(root, main.id, "bottom", this.newGroup(tab), BOTTOM_SHARE);
    if (main) return dock.addTab(root, main.id, tab);
    // No group on screen. A root that still holds hidden groups (a terminal toggled away) is
    // never replaced: their views would be disposed and their shells killed without a word.
    if (dock.allTabs(root).length > 0)
      return dock.splitRoot(root, "top", this.newGroup(tab), HIDDEN_BELOW_SHARE);
    return { kind: "group", id: "main", tabs: [tab], activeTabId: tab.id };
  }
}

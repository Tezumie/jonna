// DockService with fake views (no DOM): lifecycle, welcome fallback, persistence, regions.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Json } from "../../core/dock/index";
import { DockService } from "./service";
import { type DockView, DockViewRegistry } from "./views";

interface FakeView extends DockView {
  disposed: boolean;
  state: Json;
}

function setup(options: { dirtyAsk?: () => Promise<boolean> } = {}) {
  const created: FakeView[] = [];
  const views = new DockViewRegistry();
  const make = (type: string, extra: object = {}) =>
    views.register({
      type,
      title: () => type,
      icon: () => "file",
      ...extra,
      create: (state) => {
        const view: FakeView = {
          element: {} as HTMLElement,
          disposed: false,
          state,
          serialize: () => view.state,
          ...(type === "editor" && options.dirtyAsk && { confirmClose: options.dirtyAsk }),
          dispose: () => {
            view.disposed = true;
          },
        };
        created.push(view);
        return view;
      },
    });
  make("editor", { editorLike: true, defaultPlacement: "main", duplicate: (s: Json) => s });
  make("welcome", { editorLike: true, singleton: true });
  make("terminal", { defaultPlacement: "bottom" });
  make("agent", { singleton: true, defaultPlacement: "right" });
  make("room", { defaultPlacement: "right", previewKind: "room" });
  make("thread", { defaultPlacement: "right", previewKind: "thread" });
  const dock = new DockService(views);
  dock.resetToDefault(["welcome"], ["terminal"], ["agent"]);
  return { dock, created };
}

const types = (dock: DockService) => dock.tabs().map((t) => t.viewType);

test("default arrangement; views are created lazily and kept across moves", () => {
  const { dock, created } = setup();
  assert.deepEqual(types(dock).sort(), ["agent", "terminal", "welcome"]);
  assert.equal(created.length, 0);
  const terminal = dock.tabs("terminal")[0];
  assert.ok(terminal);
  const view = dock.view(terminal);
  dock.moveTab(terminal.id, { groupId: "main" });
  assert.equal(dock.view(terminal), view, "moving a tab must not recreate its view");
  assert.equal(created.length, 1);
  assert.equal(dock.findGroup("bottom"), undefined, "the emptied group collapses");
});

test("singletons are reused; placement hints create missing regions", () => {
  const { dock } = setup();
  const agent = dock.openView("agent");
  assert.equal(dock.tabs("agent").length, 1);
  assert.equal(dock.tabs("agent")[0]?.id, agent);
  void dock.closeTab(agent);
  const again = dock.openView("agent", null, "right");
  assert.equal(dock.regionGroups("right")[0]?.tabs[0]?.id, again);
});

test("the last editor closing beside a chat leaves it the room; alone, Welcome shows (D473)", async () => {
  const { dock, created } = setup();
  const editor = dock.openView("editor", { path: "/a.ts" }, "main");
  for (const w of dock.tabs("welcome")) await dock.closeTab(w.id, true);
  assert.deepEqual(
    types(dock).filter((t) => t !== "terminal" && t !== "agent"),
    ["editor"],
  );
  const ref = dock.tabs("editor")[0];
  assert.ok(ref);
  dock.view(ref);
  assert.equal(await dock.closeTab(editor), true);
  assert.equal(created[0]?.disposed, true);
  // The chat and the terminal are still on screen: nothing takes the file's place.
  assert.deepEqual(dock.tabs("welcome").length, 0);
  // The last tab of all: Welcome.
  const alone = dock.openView("editor", { path: "/b.ts" });
  for (const t of [...dock.tabs("terminal"), ...dock.tabs("agent")])
    await dock.closeTab(t.id, true);
  assert.equal(await dock.closeTab(alone), true);
  assert.deepEqual(dock.tabs("welcome").length, 1);
});

test("with the terminal where the editors were, the next file opens above it (D478)", async () => {
  const { dock } = setup();
  dock.resetToDefault([], ["terminal"], ["agent"]);
  const file = dock.openView("editor", { path: "/a.ts" });
  await dock.closeTab(file, true);
  for (const t of dock.tabs("welcome")) await dock.closeTab(t.id, true);
  const terminal = dock.findTab(dock.tabs("terminal")[0]?.id ?? "")?.group.id;
  const again = dock.findTab(dock.openView("editor", { path: "/b.ts" }))?.group.id;
  // A column: the file, then the terminal; the chat still beside both.
  const column = dock.root.peek();
  const first = column.kind === "split" ? column.children[0] : undefined;
  assert.equal(first?.kind, "split");
  assert.deepEqual(
    first?.kind === "split"
      ? [first.direction, ...first.children.map((c) => (c.kind === "group" ? c.id : ""))]
      : [],
    ["column", again, terminal],
  );
});

test("a first editor area opens on the side the layout says; the agent toggle follows the chat (D473)", async () => {
  const { dock } = setup();
  dock.resetToDefault([], [], ["agent"]);
  dock.editorSide = "right";
  const chat = dock.findTab(dock.tabs("agent")[0]?.id ?? "")?.group.id;
  assert.ok(chat);
  // The chat alone is not a region to hide: the window would go blank.
  assert.equal(dock.toggleRegion("right"), false);
  const editor = dock.openView("editor", { path: "/a.ts" });
  const root = dock.root.peek();
  assert.equal(root.kind, "split");
  const order =
    root.kind === "split" ? root.children.map((c) => (c.kind === "group" ? c.id : "")) : [];
  assert.deepEqual(order, [chat, dock.findTab(editor)?.group.id]);
  // Left of the editors, the chat is still what the agent toggle hides and brings back.
  assert.deepEqual(
    dock.regionGroups("right").map((g) => g.id),
    [chat],
  );
  assert.equal(dock.toggleRegion("right"), true);
  assert.equal(dock.findGroup(chat)?.hidden, true);
  assert.equal(dock.toggleRegion("right"), true);
  assert.notEqual(dock.findGroup(chat)?.hidden, true);
  // The file closed: the chat fills the window again, no Welcome.
  await dock.closeTab(editor, true);
  assert.equal(dock.tabs("welcome").length, 0);
  assert.equal(dock.root.peek().kind, "group");
});

test("a terminal beside the chat is the panel region, and so the terminal toggle finds it (D588)", () => {
  const { dock } = setup();
  dock.resetToDefault([], [], ["agent"]);
  dock.editorSide = "right";
  const chat = dock.findTab(dock.tabs("agent")[0]?.id ?? "")?.group.id;
  const terminal = dock.openView("terminal", null, "bottom");
  const panel = dock.findTab(terminal)?.group.id;
  assert.ok(chat && panel && chat !== panel);
  // Right of the chat, not at the dock's bottom: still what the terminal toggle hides.
  assert.deepEqual(
    dock.regionGroups("bottom").map((g) => g.id),
    [panel],
  );
  assert.deepEqual(
    dock.regionGroups("right").map((g) => g.id),
    [chat],
  );
  // A side view joining the terminal's group leaves it the panel's.
  dock.openView("room", null, { groupId: panel });
  assert.deepEqual(
    dock.regionGroups("bottom").map((g) => g.id),
    [panel],
  );
  assert.equal(dock.toggleRegion("bottom"), true);
  assert.equal(dock.findGroup(panel)?.hidden, true);
  assert.notEqual(dock.findGroup(chat)?.hidden, true);
  assert.equal(dock.toggleRegion("bottom"), true);
  assert.notEqual(dock.findGroup(panel)?.hidden, true);
  // A terminal in the chat's own group stays the chat's.
  const { dock: other } = setup();
  other.resetToDefault([], [], ["agent"]);
  const group = other.findTab(other.tabs("agent")[0]?.id ?? "")?.group.id;
  assert.ok(group);
  other.openView("terminal", null, { groupId: group });
  assert.deepEqual(other.regionGroups("bottom"), []);
});

test("Welcome closes beside a chat; the next file gets an editor area of its own (D368)", async () => {
  const { dock } = setup();
  for (const w of dock.tabs("welcome")) await dock.closeTab(w.id, true);
  assert.equal(dock.tabs("welcome").length, 0);
  const agentGroup = dock.findTab(dock.tabs("agent")[0]?.id ?? "")?.group.id;
  const terminalGroup = dock.findTab(dock.tabs("terminal")[0]?.id ?? "")?.group.id;
  const editor = dock.openView("editor", { path: "/a.ts" });
  const group = dock.findTab(editor)?.group;
  assert.ok(group);
  assert.notEqual(group.id, agentGroup);
  assert.notEqual(group.id, terminalGroup);
  assert.deepEqual(
    group.tabs.map((t) => t.viewType),
    ["editor"],
  );
  // With nothing else on screen, Welcome still fills the dock.
  for (const t of [...dock.tabs("terminal"), ...dock.tabs("agent"), ...dock.tabs("editor")])
    await dock.closeTab(t.id, true);
  assert.equal(dock.tabs("welcome").length, 1);
});

test("the last tab on screen closing beside a hidden group: Welcome shows, the hidden views live", async () => {
  const { dock, created } = setup();
  const terminal = dock.tabs("terminal")[0];
  assert.ok(terminal);
  const shell = dock.view(terminal) as FakeView;
  assert.equal(dock.toggleRegion("bottom"), true);
  assert.equal(dock.findGroup("bottom")?.hidden, true);
  for (const w of dock.tabs("welcome")) await dock.closeTab(w.id, true);
  for (const a of dock.tabs("agent")) await dock.closeTab(a.id, true);
  // Not blank: Welcome in a group of its own, the hidden terminal still in the tree.
  const welcome = dock.tabs("welcome")[0];
  assert.ok(welcome);
  assert.notEqual(dock.findTab(welcome.id)?.group.hidden, true);
  assert.equal(dock.findGroup("bottom")?.hidden, true);
  // A file opened now joins that group; the terminal's view is never disposed.
  const editor = dock.openView("editor", { path: "/a.ts" });
  assert.notEqual(dock.findTab(editor)?.group.id, "bottom");
  assert.ok(dock.findTab(terminal.id));
  assert.equal(shell.disposed, false);
  assert.equal(created.includes(shell), true);
  // Shown again, the terminal is still the bottom region.
  assert.equal(dock.toggleRegion("bottom"), true);
  assert.equal(dock.regionGroups("bottom")[0]?.id, "bottom");
});

test("a view can veto closing (unsaved changes)", async () => {
  const { dock } = setup({ dirtyAsk: async () => false });
  const editor = dock.openView("editor", { path: "/a.ts" });
  const ref = dock.tabs("editor")[0];
  assert.ok(ref);
  dock.view(ref);
  assert.equal(await dock.closeTab(editor), false);
  assert.ok(dock.findTab(editor));
  assert.equal(await dock.closeTab(editor, true), true);
});

test("serialize keeps live view state; restore round-trips and drops unknown views", () => {
  const { dock } = setup();
  const id = dock.openView("editor", { path: "/a.ts" });
  const ref = dock.findTab(id)?.group.tabs.find((t) => t.id === id);
  assert.ok(ref);
  const view = dock.view(ref) as FakeView;
  view.state = { path: "/renamed.ts" };
  const saved = JSON.parse(JSON.stringify(dock.serialize()));
  const { dock: other } = setup();
  assert.equal(other.restore(saved), true);
  assert.deepEqual(other.tabs("editor")[0]?.viewState, { path: "/renamed.ts" });
  const unknown = {
    ...saved,
    root: {
      kind: "group",
      id: "x",
      tabs: [{ id: "t1", viewType: "nope", viewState: null }],
      activeTabId: "t1",
    },
  };
  assert.equal(other.restore(unknown), true);
  assert.deepEqual(types(other), ["welcome"], "unknown view types are dropped; welcome fills main");
  assert.equal(other.restore({ version: 99 }), false);
});

test("regions hide and restore at the same size; never hide everything", () => {
  const { dock } = setup();
  dock.setSplitSizes([0], [0.6, 0.4]);
  assert.equal(dock.toggleRegion("bottom"), true);
  assert.equal(dock.findGroup("bottom")?.hidden, true);
  assert.equal(dock.toggleRegion("bottom"), true);
  assert.notEqual(dock.findGroup("bottom")?.hidden, true);
  const column = dock.root.peek().kind === "split" ? dock.root.peek() : null;
  assert.deepEqual(
    column?.kind === "split" && column.children[0]?.kind === "split"
      ? column.children[0].sizes
      : null,
    [0.6, 0.4],
  );
  dock.setGroupsHidden(["main", "bottom", "right"], true);
  assert.ok(dock.tabs().length > 0 && dock.findGroup("main")?.hidden !== true);
});

test("split duplicates via the descriptor; maximize toggles", () => {
  const { dock } = setup();
  const id = dock.openView("editor", { path: "/a.ts" });
  const dup = dock.openView("editor", { path: "/a.ts" }, { groupId: "main", split: "right" });
  assert.notEqual(dock.findTab(id)?.group.id, dock.findTab(dup)?.group.id);
  dock.toggleMaximize(dock.findTab(dup)?.group.id);
  assert.equal(dock.maximizedGroupId(), dock.findTab(dup)?.group.id);
  dock.toggleMaximize(dock.findTab(dup)?.group.id);
  assert.equal(dock.maximizedGroupId(), null);
});

test("a maximized group takes what opens; showing a tab behind it restores the layout", () => {
  const { dock } = setup();
  const agentGroup = dock.findTab(dock.tabs("agent")[0]?.id ?? "")?.group.id;
  dock.toggleMaximize(agentGroup);
  // An editor (default placement main) opens in the maximized group, still maximized.
  const editor = dock.openView("editor", { path: "/a.ts" });
  assert.equal(dock.findTab(editor)?.group.id, agentGroup);
  assert.equal(dock.maximizedGroupId(), agentGroup);
  // A tab in another group comes forward: the layout is restored.
  const terminal = dock.tabs("terminal")[0];
  assert.ok(terminal);
  dock.activateTab(terminal.id);
  assert.equal(dock.maximizedGroupId(), null);
});

test("a file opened in the editor area while a group is maximized goes in that group (D398)", () => {
  const { dock } = setup();
  const agentGroup = dock.findTab(dock.tabs("agent")[0]?.id ?? "")?.group.id;
  dock.toggleMaximize(agentGroup);
  // As the explorer's single click: placement "main", the focus kept where it is.
  const editor = dock.openView("editor", { path: "/b.ts" }, "main", false);
  assert.equal(dock.findTab(editor)?.group.id, agentGroup);
  assert.equal(dock.maximizedGroupId(), agentGroup);
  // A named region still goes to its place.
  const panel = dock.openView("terminal", null, "bottom", true);
  assert.notEqual(dock.findTab(panel)?.group.id, agentGroup);
  assert.equal(dock.maximizedGroupId(), null);
});

test("preview tabs are replaced by the next preview and survive once pinned", () => {
  const { dock } = setup();
  const a = dock.openView("editor", { path: "/a.ts" }, "main", true, { preview: true });
  const b = dock.openView("editor", { path: "/b.ts" }, "main", true, { preview: true });
  assert.equal(dock.findTab(a), undefined, "the first preview was replaced");
  dock.pinTab(b);
  const c = dock.openView("editor", { path: "/c.ts" }, "main", true, { preview: true });
  assert.ok(dock.findTab(b) && dock.findTab(c));
  const saved = JSON.parse(JSON.stringify(dock.serialize()));
  const { dock: other } = setup();
  other.restore(saved);
  assert.equal(
    other
      .tabs("editor")
      .find((t) => t.viewState && (t.viewState as { path: string }).path === "/c.ts")?.preview,
    true,
  );
});

test("a preview replaces only previews of its own kind (D244: a channel and its thread)", () => {
  const { dock } = setup();
  const room = dock.openView("room", { room: "general" }, "right", true, { preview: true });
  const group = dock.findTab(room)?.group.id ?? "";
  const thread = dock.openView("thread", { session: "s1" }, { groupId: group }, true, {
    preview: true,
  });
  assert.ok(dock.findTab(room), "the channel stays");
  assert.ok(dock.findTab(thread));
  const next = dock.openView("thread", { session: "s2" }, { groupId: group }, true, {
    preview: true,
  });
  assert.equal(dock.findTab(thread), undefined, "a thread replaces the thread");
  assert.ok(dock.findTab(room) && dock.findTab(next));
});

test("a tab opened in the background stays behind its group's active tab (D269)", () => {
  const { dock } = setup();
  const agent = dock.tabs("agent")[0]?.id;
  const room = dock.openView("room", null, undefined, false, { background: true });
  const group = dock.regionGroups("right")[0];
  assert.deepEqual(
    group?.tabs.map((t) => t.id),
    [agent, room],
  );
  assert.equal(group?.activeTabId, agent);
  // Opened again normally: it comes forward.
  dock.openView("room", null, { groupId: group?.id ?? "" });
  assert.notEqual(dock.regionGroups("right")[0]?.activeTabId, agent);
});

test("a view whose tab left the tree some other way is disposed after the change (D379)", async () => {
  const { dock, created } = setup();
  const welcome = dock.tabs("welcome")[0];
  assert.ok(welcome);
  // A layout restored without that tab (a folder opened); a render in between made its view
  // again for the old tree.
  const saved = JSON.parse(JSON.stringify(dock.serialize()));
  dock.openView("editor", { path: "/a.ts" }, "main");
  assert.equal(dock.restore(saved), true);
  const stale = { ...welcome, id: "t999" };
  dock.view(stale);
  const view = created[created.length - 1];
  assert.equal(view?.disposed, false);
  await Promise.resolve();
  dock.openView("terminal");
  await Promise.resolve();
  assert.equal(view?.disposed, true, "its tab isn't in the tree: the view goes");
  // Views of tabs that are there stay.
  const live = dock.tabs("terminal")[0];
  assert.ok(live);
  const kept = dock.view(live);
  dock.openView("editor", { path: "/b.ts" }, "main");
  await Promise.resolve();
  assert.equal((kept as FakeView | undefined)?.disposed, false);
});

// ---- The floating window (D483) ----

test("floating window: a type set to open there does; the layout under it is untouched", () => {
  const { dock } = setup();
  dock.views.register({
    type: "settings",
    title: () => "Settings",
    icon: () => "file",
    singleton: true,
    editorLike: true,
    create: () => ({ element: {} as HTMLElement, serialize: () => null, dispose: () => {} }),
  });
  dock.floatingTypes.value = new Set(["settings"]);
  const before = JSON.stringify(dock.root.peek());
  const id = dock.openView("settings");
  const floating = dock.floatingGroup();
  assert.equal(floating?.tabs[0]?.id, id);
  assert.equal(dock.focusedGroupId.peek(), floating?.id);
  // Opened again: the same tab, still there.
  assert.equal(dock.openView("settings"), id);
  assert.equal(dock.floatingGroup()?.tabs.length, 1);
  // An explicit place wins over the setting.
  void dock.closeTab(id);
  assert.equal(dock.floatingGroup(), undefined);
  assert.equal(JSON.stringify(dock.root.peek()), before);
});

test("floating window: move a tab in, copy one in, and back into the layout", () => {
  const { dock } = setup();
  const a = dock.openView("editor", { path: "a" }, "main");
  const b = dock.openView("editor", { path: "b" }, "main");
  assert.equal(dock.floatTab(a), a);
  const floating = dock.floatingGroup();
  assert.deepEqual(
    floating?.tabs.map((t) => t.id),
    [a],
  );
  // A copy: a second tab with the same content, the original stays.
  const copy = dock.floatTab(b, true);
  assert.ok(copy && copy !== b);
  assert.equal(dock.floatingGroup()?.tabs.length, 2);
  assert.ok(dock.findTab(b) && !dock.findTab(b)?.group.floating);
  // A view that can't be shown twice isn't copied.
  const terminal = dock.tabs("terminal")[0];
  assert.equal(terminal ? dock.floatTab(terminal.id, true) : "x", null);
  // One tab back, then the rest: the window closes.
  assert.equal(dock.dockFloating(a), true);
  assert.equal(dock.findTab(a)?.group.floating, undefined);
  assert.equal(dock.floatingGroup()?.tabs.length, 1);
  assert.equal(dock.dockFloating(), true);
  assert.equal(dock.floatingGroup(), undefined);
  assert.equal(dock.dockFloating(), false);
});

test("floating window: the last tab moved there leaves the welcome page, not a blank dock", () => {
  const { dock } = setup();
  const welcome = dock.tabs("welcome")[0];
  assert.ok(welcome);
  const a = dock.openView("editor", { path: "a" }, "main");
  void dock.closeTab(welcome.id);
  // With a chat or the terminal still on screen nothing is added (D368); with nothing left, it is.
  for (const t of [...dock.tabs("terminal"), ...dock.tabs("agent")]) void dock.closeTab(t.id);
  dock.floatTab(a);
  assert.equal(dock.tabs("welcome").length, 1);
  assert.equal(dock.findTab(dock.tabs("welcome")[0]?.id ?? "")?.group.floating, undefined);
});

test("floating window: maximize is its own; a view that can't float stays out; not restored", () => {
  const { dock } = setup();
  dock.views.register({
    type: "page",
    title: () => "Page",
    icon: () => "file",
    floatable: false,
    create: () => ({ element: {} as HTMLElement, serialize: () => null, dispose: () => {} }),
  });
  const a = dock.openView("editor", { path: "a" }, "main");
  dock.floatTab(a);
  const floating = dock.floatingGroup();
  assert.ok(floating);
  dock.toggleMaximize(floating.id);
  assert.equal(dock.floatingMaximized.peek(), true);
  assert.equal(dock.maximizedGroupId(), null);
  const page = dock.openView("page", null, "floating");
  assert.equal(dock.findTab(page)?.group.floating, undefined);
  assert.equal(dock.floatTab(page), null);
  assert.throws(() => dock.moveTab(page, { groupId: floating.id }));
  // A drop on its side lands in it.
  const b = dock.openView("editor", { path: "b" }, "main");
  dock.moveTab(b, { groupId: floating.id, split: "right" });
  assert.equal(dock.floatingGroup()?.tabs.length, 2);
  // Saved: nothing floats after a restart, the tabs are in the layout.
  const saved = dock.serialize() as unknown as { root: unknown };
  assert.equal(JSON.stringify(saved).includes('"floating"'), false);
  assert.equal(JSON.stringify(saved).includes('"path":"a"'), true);
});

test("floating window: a page opened from one moved into the layout stays in the layout", () => {
  const { dock } = setup();
  for (const type of ["settings", "keybindings"])
    dock.views.register({
      type,
      title: () => type,
      icon: () => "file",
      singleton: true,
      editorLike: true,
      create: () => ({ element: {} as HTMLElement, serialize: () => null, dispose: () => {} }),
    });
  dock.floatingTypes.value = new Set(["settings", "keybindings"]);
  const settings = dock.openView("settings", null, "main");
  assert.equal(dock.findTab(settings)?.group.floating, true);
  dock.dockFloating();
  // The settings are a tab now, and in front: the shortcuts open beside them.
  const keys = dock.openView("keybindings", null, "main");
  assert.equal(dock.findTab(keys)?.group.id, dock.findTab(settings)?.group.id);
  assert.equal(dock.floatingGroup(), undefined);
  // From a file, they float again.
  void dock.closeTab(keys);
  dock.openView("editor", { path: "a" }, "main");
  const again = dock.openView("keybindings", null, "main");
  assert.equal(dock.findTab(again)?.group.floating, true);
});

test("floating window: a page open in the layout joins the window when opened from it", () => {
  const { dock } = setup();
  dock.views.register({
    type: "settings",
    title: () => "Settings",
    icon: () => "file",
    singleton: true,
    editorLike: true,
    create: () => ({ element: {} as HTMLElement, serialize: () => null, dispose: () => {} }),
  });
  const agent = dock.tabs("agent")[0];
  assert.ok(agent);
  const a = dock.openView("editor", { path: "a" }, "main");
  dock.floatTab(a);
  // Opened from elsewhere: it is only brought forward where it is.
  dock.openView("agent");
  assert.equal(dock.findTab(agent.id)?.group.floating, undefined);
  // Opened while the user works in the window: it moves in.
  dock.floatingHasFocus = () => true;
  assert.equal(dock.openView("agent"), agent.id);
  assert.equal(dock.findTab(agent.id)?.group.floating, true);
  assert.equal(dock.floatingGroup()?.activeTabId, agent.id);
});

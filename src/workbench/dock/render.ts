// Renders the dock tree. Structure (splits, which groups, hidden/maximized) is rebuilt only when
// it changes; otherwise only sizes and group contents update, so focused editors are never
// re-parented by an unrelated change. Splitters follow DESIGN.md §10 and docs/dock.md §5.

import type { DockNode } from "../../core/dock/index";
import * as dock from "../../core/dock/index";
import { h, on } from "../../core/dom/index";
import { type Disposable, DisposableStore, toDisposable } from "../../core/lifecycle/index";
import { effect } from "../../core/reactive/index";
import { FloatingWindow } from "./floating";
import { type GroupDeps, GroupElement } from "./group";
import { dragPair } from "./keepRightWidth";
import { moveInto } from "./moveInto";
import type { DockService } from "./service";

const MIN_WIDTH = 160;
const MIN_HEIGHT = 80;

/** Where a group's element goes in a tree being built: the dock itself, or a split's cell. */
interface GroupPlace {
  parent: HTMLElement;
  element: HTMLElement;
}

export class DockRenderer implements Disposable {
  readonly element: HTMLElement;
  private readonly store = new DisposableStore();
  private readonly groups = new Map<string, GroupElement>();
  private readonly structure = this.store.add(new DisposableStore());
  /** Cells by split path + child index, for size updates without a rebuild. */
  private cells = new Map<string, HTMLElement>();
  private structureKey = "";
  /** The floating window's frame (D483); its group is one of `groups`. */
  readonly floating: FloatingWindow;

  constructor(
    host: HTMLElement,
    private readonly dock: DockService,
    private readonly deps: Omit<GroupDeps, "dock">,
  ) {
    this.element = h("div", { class: "dock", "aria-label": "Editor and panel area" });
    host.appendChild(this.element);
    this.store.add(toDisposable(() => this.element.remove()));
    this.floating = this.store.add(new FloatingWindow(this.element));
    dock.floatingHasFocus = () => this.floating.inUse();
    this.store.add(
      toDisposable(() => {
        dock.floatingHasFocus = () => false;
      }),
    );
    this.store.add(
      effect(() => {
        const root = dock.root.value;
        const focused = dock.focusedGroupId.value;
        dock.floatingMaximized.value;
        dock.decorations.value;
        dock.detached.value;
        dock.tabOptions.value;
        this.deps.decorations?.revision.value;
        this.render(root, focused);
        return undefined;
      }),
    );
    this.store.add(
      dock.onDidRequestFlash((tabId) => {
        const el = this.element.querySelector<HTMLElement>(
          `.dock-tab[data-tab-id="${CSS.escape(tabId)}"]`,
        );
        if (!el) return;
        el.classList.remove("is-bell");
        void el.offsetWidth;
        el.classList.add("is-bell");
      }),
    );
    this.store.add(
      dock.onDidRequestFocus((tabId) => {
        requestAnimationFrame(() => dock.liveView(tabId)?.focus?.());
      }),
    );
  }

  group(id: string): GroupElement | undefined {
    return this.groups.get(id);
  }

  allGroupElements(): GroupElement[] {
    return [...this.groups.values()].filter((g) => g.element.isConnected);
  }

  private render(root: DockNode, focused: string | null): void {
    const maximized = dock.allGroups(root).find((g) => g.maximized && !g.hidden && !g.floating);
    const key = JSON.stringify(this.shape(maximized ?? root));
    const rebuilt = key !== this.structureKey;
    if (rebuilt) {
      this.structureKey = key;
      this.structure.clear();
      this.cells = new Map();
      // The new splits go in beside the old ones, then each group is moved into its cell
      // without leaving the page (moveInto): built apart and swapped in, every group left the
      // document for a moment, and a browser tab's page loaded again each time (opening
      // Settings in the floating window was enough: its group is a new node of the tree).
      const old = Array.from(this.element.children);
      const places: GroupPlace[] = [];
      this.build(maximized ?? root, [], this.element, places);
      const placed = new Set<Element>();
      for (const { parent, element } of places) {
        moveInto(parent, element);
        placed.add(element);
      }
      // What is left of the old tree (its splits, and the groups no longer shown in them). A
      // group placed again is where it belongs now: not removed.
      for (const child of old) if (!placed.has(child)) child.remove();
    } else {
      this.applySizes(maximized ?? root, []);
      // A divider being dragged shows sizes the tree doesn't have yet (they're committed on
      // release): a redraw for anything else (a tab's title, a view's buttons) keeps them,
      // where it used to put the old sizes back until the next move (D426).
      this.dragPreview?.();
    }
    const live = new Set<string>();
    const floating = dock.floatingGroup(root);
    if (floating) {
      // Drawn in its own frame over the window, whatever the layout under it shows.
      live.add(floating.id);
      const group = this.groupElement(floating.id);
      const filled = this.dock.floatingMaximized.peek();
      this.floating.show(group.element, filled);
      group.update(floating, floating.id === focused, filled);
    } else this.floating.hide();
    for (const node of dock.allGroups(root)) {
      if (node.floating || node.hidden || (maximized && node !== maximized)) continue;
      live.add(node.id);
      const group = this.groupElement(node.id);
      group.update(node, node.id === focused, node === maximized);
      if (rebuilt) group.restoreScroll();
    }
    for (const [id, group] of this.groups) {
      if (!dock.findGroup(root, id)) {
        group.dispose();
        this.groups.delete(id);
      } else if (!live.has(id)) {
        group.element.remove();
      }
    }
  }

  /** Structural fingerprint: directions, child order, group ids (not sizes, tabs or focus). */
  private shape(node: DockNode): unknown {
    if (node.kind === "group") return node.hidden || node.floating ? null : node.id;
    return [node.direction, node.children.map((c) => this.shape(c))];
  }

  private groupElement(id: string): GroupElement {
    let group = this.groups.get(id);
    if (!group) {
      const node = dock.findGroup(this.dock.root.peek(), id);
      if (!node) throw new Error(`No group ${id}`);
      group = new GroupElement(node, { ...this.deps, dock: this.dock });
      this.groups.set(id, group);
    }
    return group;
  }

  /**
   * Builds `node` into `parent`. Groups aren't put in yet: where each goes is added to `places`,
   * for the caller to move them once the new splits are in the page (see render).
   */
  private build(node: DockNode, path: number[], parent: HTMLElement, places: GroupPlace[]): void {
    if (node.kind === "group") {
      places.push({ parent, element: this.groupElement(node.id).element });
      return;
    }
    const split = h("div", { class: `dock-split is-${node.direction}` });
    const visible = node.children.map((c, i) => ({ c, i })).filter(({ c }) => dock.isVisible(c));
    visible.forEach(({ c, i }, n) => {
      if (n > 0)
        split.appendChild(
          this.sash(
            node.direction,
            path,
            visible.map((v) => v.i),
            n,
          ),
        );
      const cell = h("div", { class: "dock-cell" });
      this.build(c, [...path, i], cell, places);
      this.cells.set(`${path.join(".")}/${i}`, cell);
      split.appendChild(cell);
    });
    this.applySizes(node, path);
    parent.appendChild(split);
  }

  /** Re-applies the sizes of the divider being dragged, if one is (see render). */
  private dragPreview: (() => void) | null = null;

  private applySizes(node: DockNode, path: number[]): void {
    if (node.kind === "group") return;
    const total =
      node.children.reduce(
        (sum, c, i) => sum + (dock.isVisible(c) ? (node.sizes[i] ?? 0) : 0),
        0,
      ) || 1;
    node.children.forEach((child, i) => {
      const cell = this.cells.get(`${path.join(".")}/${i}`);
      if (cell) cell.style.flex = `${(node.sizes[i] ?? 0) / total} 1 0`;
      this.applySizes(child, [...path, i]);
    });
  }

  /** Splitter between visible children `n-1` and `n` (indices into the split's children). */
  private sash(
    direction: "row" | "column",
    path: number[],
    visibleIndices: number[],
    n: number,
  ): HTMLElement {
    const sash = h("div", {
      class: `dock-sash is-${direction}`,
      role: "separator",
      "aria-orientation": direction === "row" ? "vertical" : "horizontal",
    });
    const horizontal = direction === "row";
    this.structure.add(
      on(sash, "pointerdown", (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        sash.setPointerCapture(e.pointerId);
        sash.classList.add("is-active");
        document.body.classList.add(horizontal ? "is-resizing-vertical" : "is-resizing-horizontal");
        const cells = visibleIndices.map(
          (i) => this.cells.get(`${path.join(".")}/${i}`) as HTMLElement,
        );
        const sizes = cells.map((c) =>
          horizontal ? c.getBoundingClientRect().width : c.getBoundingClientRect().height,
        );
        const min = horizontal ? MIN_WIDTH : MIN_HEIGHT;
        const start = horizontal ? e.clientX : e.clientY;
        const a = n - 1;
        let current = [...sizes];
        // Live preview by flex only; the tree is committed on release (no re-render per move).
        const preview = () => {
          const sum = current.reduce((x, y) => x + y, 0);
          cells.forEach((c, i) => {
            c.style.flex = `${(current[i] ?? 0) / sum} 1 0`;
          });
        };
        const move = (ev: PointerEvent) => {
          const delta = (horizontal ? ev.clientX : ev.clientY) - start;
          current = [...sizes];
          [current[a], current[n]] = dragPair(sizes[a] ?? 0, sizes[n] ?? 0, delta, min);
          preview();
        };
        this.dragPreview = preview;
        // In the structure's store: a rebuild mid-drag (a tab closing on its own, an agent opening
        // one) removes this sash, and its pointerup never comes; the body's resize class (every
        // element click-through) must not stay on. The old path no longer applies then: no commit.
        const drag = this.structure.add(
          toDisposable(() => {
            sash.removeEventListener("pointermove", move);
            sash.removeEventListener("pointerup", end);
            sash.removeEventListener("pointercancel", end);
            sash.classList.remove("is-active");
            document.body.classList.remove("is-resizing-vertical", "is-resizing-horizontal");
            if (this.dragPreview === preview) this.dragPreview = null;
          }),
        );
        const end = () => {
          this.structure.delete(drag);
          this.commitSizes(path, visibleIndices, current);
        };
        sash.addEventListener("pointermove", move);
        sash.addEventListener("pointerup", end);
        sash.addEventListener("pointercancel", end);
      }),
    );
    this.structure.add(on(sash, "dblclick", () => this.deps.run("layout.equalize", { path })));
    return sash;
  }

  /** Converts visible pixel sizes back to fractions (hidden children keep theirs). */
  private commitSizes(path: number[], visibleIndices: number[], px: number[]): void {
    const node = dock.nodeAt(this.dock.root.peek(), path);
    if (node?.kind !== "split") return;
    const visibleShare = visibleIndices.reduce((sum, i) => sum + (node.sizes[i] ?? 0), 0);
    const pxTotal = px.reduce((a, b) => a + b, 0) || 1;
    const sizes = [...node.sizes];
    visibleIndices.forEach((childIndex, k) => {
      sizes[childIndex] = ((px[k] ?? 0) / pxTotal) * visibleShare;
    });
    this.deps.run("layout.setSplitSizes", { path, sizes });
  }

  dispose(): void {
    for (const group of this.groups.values()) group.dispose();
    this.groups.clear();
    this.store.dispose();
  }
}

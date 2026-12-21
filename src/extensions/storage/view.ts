// The Storage page (D499): what the IDE keeps on this computer, as one bar and a row per group
// with its parts, the package and build folders of idle worktrees with Clear folders and the
// switch that clears them by itself, Clear cache and restart, Open folder and Refresh. Every
// button runs a command.

import { relativeAge } from "../../core/agent/rooms";
import { h, on } from "../../core/dom/index";
import { DisposableStore } from "../../core/lifecycle/index";
import { effect } from "../../core/reactive/index";
import {
  IDLE_DAYS,
  idleWorktrees,
  type StorageGroup,
  shares,
  sizeLabel,
} from "../../core/storage/report";
import { icon } from "../../ui/Icon";
import { keepTimesCurrent, timeAttrs } from "../../ui/relativeTimes";
import type { DockView } from "../../workbench/dock/views";
import type { WorkbenchServices } from "../../workbench/services";
import { storageMeasured, storageMeasuring } from "./status";

export const STORAGE_VIEW = "storage";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export class StorageView implements DockView {
  readonly element: HTMLElement;
  private readonly store = new DisposableStore();
  private readonly render = this.store.add(new DisposableStore());
  private readonly body: HTMLElement;
  /** The groups whose details are open (kept while the page redraws). */
  private readonly open = new Set<string>();

  constructor(private readonly services: WorkbenchServices) {
    this.body = h("div", { class: "ai-setup storage-page" });
    this.element = h("div", { class: "ai-page", tabindex: "-1" }, this.body);
    this.store.add(keepTimesCurrent(this.element, relativeAge));
    this.store.add(
      effect(() => {
        storageMeasured.value;
        storageMeasuring.value;
        services.settings.get<unknown>("storage.clearIdleWorktrees");
        this.draw();
        return undefined;
      }),
    );
    // Sizes as they are now, each time the page opens.
    this.run("storage.refresh");
  }

  private run(command: string, input: unknown = {}): void {
    void this.services.dispatcher.execute(command, input).catch((err: unknown) => {
      this.services.notifications.show("error", err instanceof Error ? err.message : String(err));
    });
  }

  private button(label: string, command: string, glyph?: "folder" | "refresh-cw"): HTMLElement {
    const el = h(
      "button",
      { class: "button button-secondary button-sm", type: "button", "data-command": command },
      glyph ? icon(glyph) : null,
      label,
    );
    this.render.add(on(el, "click", () => this.run(command)));
    return el;
  }

  private row(
    title: string,
    note: string | HTMLElement,
    side: HTMLElement | string | null,
    ...more: (HTMLElement | null)[]
  ): HTMLElement {
    return h(
      "section",
      { class: "storage-row" },
      h(
        "div",
        { class: "storage-row-head" },
        h(
          "div",
          { class: "storage-row-text" },
          h("h2", { class: "storage-row-title" }, title),
          h("p", { class: "storage-row-note" }, note),
        ),
        typeof side === "string" ? h("span", { class: "storage-size" }, side) : side,
      ),
      ...more,
    );
  }

  private group(group: StorageGroup, index: number, note: string): HTMLElement {
    const details = h(
      "details",
      { class: "storage-details", "data-group": group.id },
      h("summary", null, icon("chevron-right"), "Details"),
      h(
        "div",
        { class: `storage-bar storage-bar-thin storage-color-${index + 1}` },
        h("span", { class: "storage-bar-part", style: { width: "100%" } }),
      ),
      h(
        "ul",
        { class: "storage-legend" },
        ...(group.details.length
          ? group.details.map((d) =>
              h(
                "li",
                { class: `storage-color-${index + 1}` },
                h("span", { class: "storage-dot" }),
                d.label,
                h("span", { class: "storage-legend-size" }, sizeLabel(d.bytes)),
              ),
            )
          : [h("li", null, "Nothing here yet.")]),
      ),
    );
    details.open = this.open.has(group.id);
    this.render.add(
      on(details, "toggle", () => {
        if (details.open) this.open.add(group.id);
        else this.open.delete(group.id);
      }),
    );
    return this.row(group.title, note, sizeLabel(group.bytes), details);
  }

  private draw(): void {
    this.render.clear();
    const measured = storageMeasured.peek();
    const busy = storageMeasuring.peek();
    const head = h(
      "header",
      { class: "ai-header" },
      h(
        "div",
        null,
        h("h1", { class: "ai-title" }, "Storage"),
        h(
          "p",
          { class: "ai-lead" },
          "Space the IDE uses on this computer. Your projects aren't included.",
        ),
      ),
    );
    const foot = h(
      "div",
      { class: "storage-foot" },
      this.button("Open folder", "storage.openFolder", "folder"),
      this.button(busy ? "Checking…" : "Refresh", "storage.refresh", "refresh-cw"),
    );
    if (!measured) {
      this.body.replaceChildren(
        head,
        h("p", { class: "storage-row-note" }, busy ? "Checking sizes…" : "Nothing measured yet."),
        foot,
      );
      return;
    }
    const { summary, report, at } = measured;
    const widths = shares(summary.groups.map((g) => g.bytes));
    const total = this.row(
      "Disk space used",
      h("span", null, "Checked ", h("span", timeAttrs(at), relativeAge(at)), "."),
      h("span", { class: "storage-size storage-total" }, sizeLabel(summary.total)),
      h(
        "div",
        { class: "storage-bar", role: "img", "aria-label": "Disk space by kind" },
        ...summary.groups.map((_group, i) =>
          h("span", {
            class: `storage-bar-part storage-color-${i + 1}`,
            style: { width: `${widths[i] ?? 0}%` },
          }),
        ),
      ),
      h(
        "ul",
        { class: "storage-legend" },
        ...summary.groups.map((g, i) =>
          h(
            "li",
            { class: `storage-color-${i + 1}` },
            h("span", { class: "storage-dot" }),
            g.title,
            h("span", { class: "storage-legend-size" }, sizeLabel(g.bytes)),
          ),
        ),
      ),
    );
    const notes: Record<string, string> = {
      chats: `${plural(report.chats, "chat", "chats")}.`,
      extensions: "Extensions, external agents and the models and tools they download.",
      files: "Earlier versions of files you saved, and what you deleted from the Explorer.",
      app: "Web cache, browser panes, window layouts and logs.",
    };
    const idle = idleWorktrees(report.worktrees, Date.now());
    const idleBytes = idle.reduce((sum, w) => sum + w.bytes, 0);
    const known = report.worktrees.filter((w) => w.worktree);
    const clear = this.button("Clear folders", "storage.clearWorktreePackages");
    if (!idle.length) clear.setAttribute("disabled", "");
    const auto = h("input", {
      type: "checkbox",
      class: "agent-page-switch",
      "aria-label": "Clear packages and build files automatically",
    });
    auto.checked = this.services.settings.peek<unknown>("storage.clearIdleWorktrees") === true;
    this.render.add(
      on(auto, "change", () =>
        this.run("settings.set", {
          key: "storage.clearIdleWorktrees",
          value: auto.checked,
          scope: "user",
        }),
      ),
    );
    const groupRows = summary.groups.map((g, i) => {
      const row = this.group(g, i, notes[g.id] ?? "");
      if (g.id === "app") {
        const cache = this.button("Clear cache and restart…", "storage.clearCacheAndRestart");
        row.append(h("div", { class: "storage-row-action" }, cache));
      }
      return row;
    });
    const worktrees = [
      this.row(
        "Packages and build files in idle worktrees",
        idle.length
          ? `${sizeLabel(idleBytes)} in ${plural(idle.length, "worktree", "worktrees")} idle ${IDLE_DAYS}+ days.`
          : known.length
            ? `Nothing to clear right now in worktrees idle ${IDLE_DAYS}+ days.`
            : "No agent worktrees from this folder.",
        clear,
      ),
      this.row(
        "Clear packages and build files automatically",
        `For agents' worktrees idle ${IDLE_DAYS}+ days. Installed packages and build output (node_modules, target, virtual environments, caches) are deleted for good, including files saved there by hand; a project's own tools make them again. You're told what was cleared.`,
        auto,
      ),
    ];
    // Chats, then the worktrees (the agent's too), then the rest: the reference's order.
    this.body.replaceChildren(
      head,
      total,
      ...groupRows.slice(0, 1),
      ...worktrees,
      ...groupRows.slice(1),
      foot,
    );
  }

  focus(): void {
    this.element.focus();
  }

  serialize(): null {
    return null;
  }

  dispose(): void {
    this.store.dispose();
  }
}

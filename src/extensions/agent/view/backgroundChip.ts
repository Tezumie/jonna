// The chip under the conversation (D326, Claude Code's "12 background commands completed, 1
// failed, 3 running"): an icon, two lines (what they are; how they stand), a chevron. Shown
// while the chat has background tasks (running, or finished and not cleared); a click opens the
// Background tasks view (agent.showBackgroundTasks). It replaces the strip of background
// commands that sat above the message box (D201, D286): the view lists them, with their output.

import { chipLines, chipLook } from "../../../core/agent/backgroundTasks";
import { h, on } from "../../../core/dom/index";
import { type Disposable, DisposableStore } from "../../../core/lifecycle/index";
import { effect } from "../../../core/reactive/index";
import { icon } from "../../../ui/Icon";
import { setTooltip } from "../../../ui/Tooltip";
import { backgroundTaskSource } from "../backgroundTasks";

export class BackgroundChip implements Disposable {
  readonly element: HTMLElement;
  /** There is something to show (the conversation puts the chip in its column). */
  visible = false;
  /** Something is still working: the chip stays under the conversation's end (D504). */
  running = false;
  private readonly store = new DisposableStore();
  private readonly title = h("span", { class: "agent-bgchip-title" });
  private readonly detail = h("span", { class: "agent-bgchip-detail" });
  private readonly status = h("span", { class: "agent-bgchip-icon" });

  constructor(
    session: string,
    run: (command: string, input?: unknown) => void,
    /** Visibility changed: the conversation redraws. */
    changed: () => void,
  ) {
    const open = h(
      "button",
      { class: "agent-bgchip", type: "button", "data-session": session },
      this.status,
      h("span", { class: "agent-bgchip-text" }, this.title, this.detail),
      h("span", { class: "agent-bgchip-chevron" }, icon("chevron-right")),
    );
    setTooltip(open, "Background tasks", "agent.showBackgroundTasks");
    this.store.add(on(open, "click", () => run("agent.showBackgroundTasks", { session })));
    // Once nothing runs, the card can be put away (D504): the finished runs are cleared, as
    // the view's own Clear does.
    const dismiss = h(
      "button",
      { class: "icon-button agent-bgchip-dismiss", type: "button", "aria-label": "Dismiss" },
      icon("x"),
    );
    setTooltip(dismiss, "Dismiss", "agent.clearBackgroundTasks");
    this.store.add(on(dismiss, "click", () => run("agent.clearBackgroundTasks", { session })));
    this.element = h("div", { class: "agent-bgchip-row" }, open, dismiss);
    let shownIcon: ReturnType<typeof chipLook> | null = null;
    this.store.add(
      effect(() => {
        const tasks = backgroundTaskSource.value?.tasks(session) ?? [];
        const lines = chipLines(tasks);
        const running = tasks.some((t) => t.status === "running");
        // A spinner only while something works; servers that are up show a server (D367), a
        // terminal tab with something running a terminal (D559).
        const look = chipLook(tasks);
        this.title.textContent = lines?.title ?? "";
        this.detail.textContent = lines?.detail ?? "";
        open.classList.toggle("is-running", running);
        open.classList.toggle(
          "has-failed",
          tasks.some((t) => t.status === "failed"),
        );
        dismiss.hidden = running;
        if (shownIcon !== look) {
          shownIcon = look;
          this.status.replaceChildren(
            look === "working"
              ? h("span", { class: "agent-spinner" })
              : icon(
                  look === "serving"
                    ? "server"
                    : look === "terminal"
                      ? "square-terminal"
                      : "list-checks",
                ),
          );
        }
        if (this.visible !== !!lines || this.running !== running) {
          this.visible = !!lines;
          this.running = running;
          changed();
        }
        return undefined;
      }),
    );
  }

  dispose(): void {
    this.store.dispose();
  }
}

// A chat that needs the user while the window is in the background (D254): it asks a question or
// an approval, or its turn ended (finished, or stopped by an error). The taskbar button flashes
// (the Dock icon bounces, Linux marks the window urgent) and a notification with Show waits in
// the window, unless the chat is on screen there: coming back, the person sees the reply or the
// question itself (D462). A group round's members taking turns count as one turn (QUIET_MS).
// Off with agent.notifyWhenAway. The only notice of its kind: one turn, one notification.

import type { Item } from "../../core/agent/conversation";
import { type Disposable, DisposableStore } from "../../core/lifecycle/index";
import { effect, untracked } from "../../core/reactive/index";
import type { WorkbenchServices } from "../../workbench/services";
import { agentHost } from "./agentHost";
import type { AgentSession } from "./session";

/**
 * Chats another part speaks for: a worktree helper's chat, whose own notices (with Review
 * changes and Merge) say when it waits or is done (isolatedHelpers.ts). The taskbar flashes for
 * them; a second notification beside the helper's isn't shown (D463).
 */
export const spokenFor = new Set<string>();

/** A turn that ends and stays ended this long is over (the next member doesn't take over). */
const QUIET_MS = 1500;

/** The chat's latest turn sent a notification of its own (the notify tool, D282). */
function notifiedInLatestTurn(items: readonly Item[]): boolean {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (!it || (it.type === "user" && !it.auto)) return false;
    if (it.type === "tool" && it.name === "notify" && it.summary === "sent") return true;
  }
  return false;
}

export function watchAttention(services: WorkbenchServices, session: AgentSession): Disposable {
  const store = new DisposableStore();
  let previous = session.status.peek();
  let timer: ReturnType<typeof setTimeout> | undefined;
  store.add({ dispose: () => clearTimeout(timer) });

  const tell = (kind: "info" | "success" | "error", text: string) => {
    // Who is watching comes from the agent's host (the window's document; nobody, with none).
    const presence = agentHost(services).presence;
    if (!presence.away() || services.settings.peek<boolean>("agent.notifyWhenAway") === false)
      return;
    presence.requestAttention();
    const show = () =>
      void services.dispatcher
        .execute("agent.openSession", { session: session.id })
        .catch(() => {});
    // The system's own notification (D490): somebody in another program sees no taskbar flash
    // worth the name. Also when the chat is on screen here, since the window isn't in front.
    if (services.settings.peek<boolean>("agent.systemNotifications") !== false)
      presence.notify(session.title.peek() || "Agent", text, show);
    if (presence.showing(session.id) || spokenFor.has(session.id)) return;
    services.notifications.show(kind, text, {
      title: session.title.peek(),
      actions: [{ label: "Show", run: show }],
    });
  };

  store.add(
    effect(() => {
      const status = session.status.value;
      untracked(() => {
        const before = previous;
        previous = status;
        clearTimeout(timer);
        if (status === "waiting" && before !== "waiting") {
          const message = session.questions.peek().length
            ? "The agent has a question for you."
            : "The agent needs your approval to go on.";
          tell("info", message);
          // Notification hooks (D371), away or not, as Claude Code's.
          void session
            .runHook("Notification", { message, notificationType: "permission_prompt" })
            .catch(() => {});
        } else if (status === "idle" && before === "running") {
          timer = setTimeout(() => {
            if (session.status.peek() !== "idle") return;
            // The agent sent its own notice this turn (the notify tool): that was the one.
            if (notifiedInLatestTurn(session.items)) return;
            const error = session.error.peek();
            tell(
              error ? "error" : "success",
              error ? `The agent stopped: ${error}` : "The agent finished.",
            );
          }, QUIET_MS);
        }
      });
      return undefined;
    }),
  );
  return store;
}

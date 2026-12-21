// The right-click menu of a message in the chat (D514): the text menu every reading surface
// has (a link's entries, Copy, Paste, Select all), with what can be done with this message in
// the middle: copy it, attach it to the next message, pin it as a chapter, fork from it.

import type { Item } from "../../../core/agent/conversation";
import type { MenuItem } from "../../../ui/Menu";
import { showContextMenu } from "../../../ui/Menu";
import { textMenuItems } from "../../../workbench/browserDefaults";
import type { AgentSession } from "../session";

export interface MessageMenuHost {
  session: AgentSession;
  run(command: string, input?: unknown): void;
  copy(text: string): void;
}

/** A message that has a menu of its own: what the user or the agent wrote, with its text. */
export function menuMessage(
  item: Item | undefined,
): Extract<Item, { type: "user" | "assistant" }> | null {
  if (!item || (item.type !== "user" && item.type !== "assistant")) return null;
  // The harness's own notes (a failed check sent back, a schedule firing) aren't messages.
  if (item.type === "user" && item.auto) return null;
  return item.text.trim() ? item : null;
}

export function showMessageMenu(
  e: MouseEvent,
  el: HTMLElement,
  item: Extract<Item, { type: "user" | "assistant" }>,
  host: MessageMenuHost,
): void {
  const target = e.target instanceof Element ? e.target : el;
  const text = textMenuItems(el.ownerDocument.defaultView ?? window, target);
  const session = host.session;
  const pinned = session.pins.some((p) => p.item === item.id);
  // As it reads on screen (no Markdown marks), and as it was written.
  const shown = (el.querySelector<HTMLElement>(".md, .agent-user-text") ?? el).innerText.trim();
  const mine: MenuItem[] = [
    {
      label: "Copy message",
      icon: "copy",
      separatorBefore: true,
      run: () => host.copy(shown || item.text),
    },
    {
      label: "Copy message as Markdown",
      icon: "file-code",
      run: () => host.copy(item.text),
    },
    {
      label: "Attach message as context",
      icon: "paperclip",
      separatorBefore: true,
      tooltip: "Adds this message to your next one as an attachment",
      run: () => host.run("agent.attachMessage", { session: session.id, item: item.id }),
    },
    {
      label: pinned ? "Unpin chapter" : "Pin as chapter",
      icon: "bookmark",
      tooltip: "Lists this message under Chapters, beside the chat's tab",
      run: () =>
        host.run("agent.pinChapter", { session: session.id, item: item.id, pinned: !pinned }),
    },
  ];
  // A side question's messages aren't the chat's own: nothing to fork from.
  if (!(item.type === "user" && item.sideTask))
    mine.push({
      label: "Fork from here",
      icon: "chat-fork",
      separatorBefore: true,
      tooltip: "Starts a new chat from this point. This one stays as is.",
      run: () => host.run("agent.forkSession", { session: session.id, item: item.id }),
    });
  e.preventDefault();
  showContextMenu(e.clientX, e.clientY, [...text.link, ...text.copy, ...mine, ...text.rest]);
}

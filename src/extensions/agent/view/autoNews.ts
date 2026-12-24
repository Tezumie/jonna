// Automatic messages that bring news into a chat (D322–D325): a monitor's events, a watched pull
// request's change, another chat's message or its "idle now" note. A monitor's and a pull
// request's are a quiet line (the whole message in its tooltip, as a scheduled message's is); a
// message from another chat shows its text too (the user sees what the other agent asked), with
// the sender chat's name opening it.

import { readChatMessage } from "../../../core/agent/chatMessages";
import type { Item } from "../../../core/agent/conversation";
import { readReport } from "../../../core/agent/startedChats";
import { h, on } from "../../../core/dom/index";
import { icon } from "../../../ui/Icon";
import { showContextMenu } from "../../../ui/Menu";
import { renderMarkdown } from "../../../ui/markdown/render";
import { setTooltip } from "../../../ui/Tooltip";

const firstLine = (text: string) => text.split("\n")[0] ?? "";

/** Opens a chat on a click; a right-click offers where: here, to the side, in a new tab (D555). */
export function opensChat(
  el: HTMLElement,
  session: string,
  run: (command: string, input?: unknown) => void,
): void {
  on(el, "click", () => run("agent.openThread", { session }));
  on(el, "contextmenu", (e) => {
    const m = e as MouseEvent;
    m.preventDefault();
    m.stopPropagation();
    showContextMenu(m.clientX, m.clientY, [
      {
        label: "Open chat",
        icon: "message-square",
        run: () => run("agent.openThread", { session }),
      },
      {
        label: "Open to the side",
        icon: "columns-2",
        run: () => run("agent.openThread", { session, side: true }),
      },
      {
        label: "Open in new tab",
        icon: "plus",
        run: () => run("agent.openThread", { session, newTab: true }),
      },
    ]);
  });
}

export function renderAutoNews(
  item: Extract<Item, { type: "user" }>,
  kind: "monitor" | "pr" | "chat",
  run: (command: string, input?: unknown) => void,
): HTMLElement {
  if (kind === "chat") {
    // A started chat's report (D550): who reports, opening that chat, and what it said.
    const report = readReport(item.text);
    if (report) {
      const from = h("button", { class: "agent-news-link", type: "button" }, report.title);
      setTooltip(from, "Open that chat · Right-click for to the side or a new tab");
      opensChat(from, report.id, run);
      // What it said is an answer: drawn as one (its tables and lists), not as its source.
      const body = h("div", { class: "agent-news-body md agent-prose" });
      try {
        renderMarkdown(body, report.body, {
          openLink: (href) => run("agent.openLink", { url: href }),
          copy: (text) => void navigator.clipboard.writeText(text).catch(() => {}),
        });
      } catch {
        body.textContent = report.body;
      }
      return h(
        "div",
        { class: "agent-msg agent-news is-chat is-report", "data-key": item.id },
        h(
          "div",
          { class: "agent-auto is-news" },
          icon("messages-square"),
          h("span", null, "Report from chat "),
          from,
        ),
        body,
      );
    }
    const message = readChatMessage(item.text);
    if (message?.window !== undefined) {
      // D359: a chat in another window works there; it isn't opened here too.
      return h(
        "div",
        { class: "agent-msg agent-news is-chat", "data-key": item.id },
        h(
          "div",
          { class: "agent-auto is-news" },
          icon("messages-square"),
          h("span", null, `Message from chat ${message.title} (window ${message.window})`),
        ),
        h("div", { class: "agent-news-body" }, message.body),
      );
    }
    if (message) {
      const from = h("button", { class: "agent-news-link", type: "button" }, message.title);
      setTooltip(from, "Open that chat · Right-click for to the side or a new tab");
      opensChat(from, message.id, run);
      return h(
        "div",
        { class: "agent-msg agent-news is-chat", "data-key": item.id },
        h(
          "div",
          { class: "agent-auto is-news" },
          icon("messages-square"),
          h("span", null, "Message from chat "),
          from,
        ),
        h("div", { class: "agent-news-body" }, message.body),
      );
    }
  }
  const row = h(
    "div",
    { class: "agent-msg agent-auto is-news", "data-key": item.id },
    icon(
      kind === "monitor" ? "radio-tower" : kind === "pr" ? "git-pull-request" : "messages-square",
    ),
    h("span", { class: "agent-news-line" }, firstLine(item.text)),
  );
  setTooltip(row, item.text.slice(0, 1200));
  return row;
}

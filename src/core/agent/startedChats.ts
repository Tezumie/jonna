// Chats an agent starts (D550, after Claude Code's start_session and its notes back): start_chat
// opens a new chat that works on a brief at once; each time that chat finishes work its starter
// gave it, a report goes back to the starter, which carries on with it. The starter can list the
// chats it started (list_chats marks them), send one more work (message_chat), read what one said
// (read_chat) and stop one (stop_chat). Nothing new is saved for the link: the starter's own
// conversation holds it (the calls that started chats keep the new chat's id), and the started
// chat's first message names its starter. This is the DOM-free part: what a call may say, the
// texts, reading them back for the view, and the rules. Tested.

import type { Item } from "./conversation";

export const START_TITLE_MAX = 60;
export const START_BRIEF_MAX = 8000;
/** Chats started by one chat that may be working at the same time. */
export const MAX_STARTED_WORKING = 4;
/** Chats one chat may start in START_WINDOW_MS (a runaway can't fill the list). */
export const MAX_STARTS = 8;
export const START_WINDOW_MS = 10 * 60_000;
/** Lines and characters of the started chat's answer a report carries. */
const REPORT_LINES = 60;
const REPORT_CHARS = 4000;
/** What read_chat returns at most. */
export const READ_MESSAGES_DEFAULT = 6;
export const READ_MESSAGES_MAX = 30;
const READ_MESSAGE_CHARS = 3000;

export interface StartChat {
  title: string;
  brief: string;
  /** "fork": this conversation so far goes along as context. */
  context: "fresh" | "fork";
  /** Who works in the new chat: one of the user's agents, an external agent, "agent"; unset: the starter's. */
  agent?: string;
  /** The new chat works in a git worktree of its own. */
  worktree: boolean;
}

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** The call's arguments checked. */
export function parseStartChat(args: unknown): { start: StartChat } | { error: string } {
  const a = (args && typeof args === "object" ? args : {}) as Record<string, unknown>;
  const title = text(a.title);
  const brief = text(a.brief);
  if (!title) return { error: "Give the chat a title (a few words)." };
  if (title.length > START_TITLE_MAX)
    return { error: `The title is ${title.length} characters: keep it under ${START_TITLE_MAX}.` };
  if (!brief)
    return {
      error:
        "Give brief: the task for the new chat's agent, written to stand alone (the goal, the files or area, what done looks like).",
    };
  if (brief.length > START_BRIEF_MAX)
    return {
      error: `brief is ${brief.length} characters: keep it under ${START_BRIEF_MAX}.`,
    };
  const context = text(a.context);
  if (context && context !== "fresh" && context !== "fork")
    return { error: 'context is "fresh" (default) or "fork".' };
  const agent = text(a.agent);
  return {
    start: {
      title,
      brief,
      context: context === "fork" ? "fork" : "fresh",
      ...(agent && { agent }),
      worktree: a.worktree === true,
    },
  };
}

/** The most of a background task's work that goes along when it becomes a chat. */
export const HANDOVER_WORK_MAX = 6000;

/**
 * The brief of a chat that takes over a subagent's task (D556): what the subagent was asked,
 * what it did so far (`work`, a transcript, its end kept when it is long), and whether it
 * was stopped for this or had finished.
 */
export function taskHandover(
  task: { title: string; brief: string; agent: string },
  work: string,
  wasRunning: boolean,
): string {
  const done = work.trim();
  const kept = done.length > HANDOVER_WORK_MAX ? `…\n${done.slice(-HANDOVER_WORK_MAX)}` : done;
  return [
    wasRunning
      ? `Carry on this task. A subagent (${task.agent}) was doing it in the background and was stopped so that it goes on here, in a chat the user can follow and steer.`
      : `Carry on from this task, which a subagent (${task.agent}) finished in the background. The user moved it here to follow up on it in a chat of its own.`,
    `The task it was given:\n${task.brief.trim() || task.title}`,
    kept ? `What it did so far:\n${kept}` : "It had not done anything yet.",
    wasRunning
      ? "Check what is really there before you build on it, then finish the task."
      : "Say in a line or two where it stands, then wait for what the user wants next.",
  ].join("\n\n");
}

/** Marks a started chat's first message (what `starterOf` looks for). */
const STARTED_MARK = "(Sent by that chat's agent, which started this chat for the task above.";

/**
 * The new chat's first message. It opens as a message between chats does (chatMessages.ts), so
 * the chat shows it as one from its starter, with that chat's name opening it.
 */
export function startedChatMessage(
  from: { id: string; title: string },
  brief: string,
  worktree?: { branch: string; folder: string },
): string {
  return [
    `Message from chat "${from.title}" (${from.id})`,
    "",
    brief.trim(),
    "",
    `${STARTED_MARK} The user can see it here. Your own permissions apply as usual.${
      worktree
        ? ` You work in a git worktree of your own: branch ${worktree.branch}, folder ${worktree.folder}. Commit your work there; don't merge it.`
        : ""
    } When you finish, or can't go on, end with a short report: what you did, what is not done or not checked, and where the result is (the files, the branch). That chat's agent gets your last answer and carries on from it; to tell it something before then, message_chat it.)`,
  ].join("\n");
}

/** The chat that started this one (from its first message), or null. */
export function starterOf(items: readonly Item[]): { id: string; title: string } | null {
  const first = items.find((it) => it.type === "user");
  if (first?.type !== "user" || !first.text.includes(STARTED_MARK)) return null;
  const m = /^Message from chat "(.*)" \(([^)\s]+)\)\n/.exec(first.text);
  return m ? { title: m[1] ?? "", id: m[2] ?? "" } : null;
}

/** The context a forked start carries: the starter's conversation, as a transcript. */
export function startedChatContext(
  from: { id: string; title: string },
  transcript: string,
): string {
  return `Conversation of chat "${from.title}" (${from.id}) up to when it started this chat, for background. That chat goes on with its own work; yours is the task in the message.\n<conversation>\n${transcript}\n</conversation>`;
}

/** What start_chat returns. */
export function startChatResult(
  chat: { id: string; title: string; agent: string },
  worktree?: { branch: string },
): string {
  return `Started chat "${chat.title}" (${chat.id}) with ${chat.agent}${worktree ? `, in its own worktree (branch ${worktree.branch})` : ""}: it is working on the brief now. Its report comes to you here as a message when it finishes; don't wait for it or poll it, carry on with what doesn't depend on it, or end your turn. message_chat sends it more, read_chat reads what it said, stop_chat stops it. Tell the user in a line what you started.`;
}

const ID = /^[\w-]+$/;

/**
 * The chats this conversation started, oldest first: start_chat's calls, a task handed off
 * (hand_off_task) and a proposed task the user started (propose_task), each keeping the new
 * chat's id in its `detail`.
 */
export function startedChats(items: readonly Item[]): string[] {
  const out: string[] = [];
  for (const it of items) {
    if (it.type !== "tool" || it.status !== "done" || !it.detail || !ID.test(it.detail)) continue;
    if (it.name !== "start_chat" && it.name !== "hand_off_task" && it.name !== "propose_task")
      continue;
    if (!out.includes(it.detail)) out.push(it.detail);
  }
  return out;
}

/** A start_chat call's new chat (its `detail`), or null while it runs or when it failed. */
export function startedChatOf(item: Item): string | null {
  if (item.type !== "tool" || item.name !== "start_chat" || item.status !== "done") return null;
  return item.detail && ID.test(item.detail) ? item.detail : null;
}

/** The report in the starter's chat when a chat it started finished its work. */
export function reportText(
  chat: { id: string; title: string },
  lastAnswer: string,
  waiting = false,
): string {
  const all = lastAnswer.trim();
  const lines = all.split("\n").slice(0, REPORT_LINES).join("\n");
  const short = lines.length > REPORT_CHARS ? `${lines.slice(0, REPORT_CHARS)}…` : lines;
  const more = short.length < all.length;
  return [
    `Report from chat "${chat.title}" (${chat.id})`,
    "",
    short || "It ended its turn without an answer in words.",
    "",
    `(${waiting ? "It is waiting for the user to answer it. " : ""}${more ? "Cut short: read_chat has the rest. " : ""}Its own report, not checked by anyone: look at the result before telling the user it is done. Carry on with what this unblocks; with nothing left to do, tell the user in a line or two.)`,
  ].join("\n");
}

/** The reporting chat and its report, from that text (the view's card). */
export function readReport(text: string): { title: string; id: string; body: string } | null {
  const m = /^Report from chat "(.*)" \(([^)\s]+)\)\n\n([\s\S]*?)\n\n\((?:[\s\S]*)\)$/.exec(text);
  return m ? { title: m[1] ?? "", id: m[2] ?? "", body: (m[3] ?? "").trim() } : null;
}

/** How many messages read_chat returns for `asked`. */
export function readCount(asked: unknown): number {
  const n = typeof asked === "number" && Number.isFinite(asked) ? Math.floor(asked) : 0;
  return n > 0 ? Math.min(n, READ_MESSAGES_MAX) : READ_MESSAGES_DEFAULT;
}

/**
 * A chat's newest messages as text, oldest first: what was said to it and what it answered, no
 * tool output (its steps are counted). Each message is cut at a length.
 */
export function chatTail(items: readonly Item[], count: number): string {
  const said: { who: string; text: string; steps: number }[] = [];
  let steps = 0;
  for (const it of items) {
    if (it.type === "tool") steps++;
    else if (it.type === "user" || it.type === "assistant") {
      const body = it.text.trim();
      if (!body) continue;
      said.push({
        who: it.type === "assistant" ? "Agent" : it.auto ? "Message (automatic)" : "User",
        text: body.length > READ_MESSAGE_CHARS ? `${body.slice(0, READ_MESSAGE_CHARS)}…` : body,
        steps,
      });
      steps = 0;
    }
  }
  const shown = said.slice(-count);
  const before = said.length - shown.length;
  return [
    ...(before ? [`(${before} earlier message${before === 1 ? "" : "s"} not shown)`] : []),
    ...shown.map((m) => `${m.who}${m.steps ? ` (after ${m.steps} steps)` : ""}:\n${m.text}`),
  ].join("\n\n");
}

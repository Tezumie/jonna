// The prompt the user is likely to send next, for the IDE's own agent (D563; external agents
// send theirs, D562). After a turn one short request shows the model the last few messages and
// asks for the user's next one; the answer becomes the message box's hint (the right arrow takes it). Here:
// what is asked (`suggestionRequest`) and what is kept of the answer (`cleanSuggestion`).
// DOM-free and tested; the request itself is extensions/agent/promptSuggestion.ts.

import { transcript } from "./compact";
import type { Item } from "./conversation";

/** How many of the newest messages (the user's and the agent's) the request shows. */
export const SUGGESTION_MESSAGES = 6;
/** The most characters of conversation the request carries. */
export const SUGGESTION_CHARS = 4000;
/** One message's share of it: a long answer mustn't push the others out. */
const MESSAGE_CHARS = 1500;
/** A longer answer isn't a prompt someone would type next. */
export const SUGGESTION_MAX = 200;

export const SUGGESTION_SYSTEM = [
  "You predict what the user of a coding assistant will type next.",
  "You are shown the end of their conversation. Reply with the one message the user would most naturally send now: a short instruction or question in the user's own voice, 2 to 12 words, in the language the user writes in.",
  "Reply with that message only: no quotes, no explanation, no answer to the conversation, nothing about yourself.",
  "When nothing obvious follows (the work is done, or the assistant asked something only the user can answer), reply with the single word NONE.",
].join("\n");

/**
 * The request after a turn: the newest messages as text and what is asked about them. Null when
 * there is nothing to go on (no message of the user's, or no answer after it).
 */
export function suggestionRequest(
  items: readonly Item[],
): { system: string; prompt: string } | null {
  // What was said: tool calls, notices and the IDE's own messages (reports, checks) are left out.
  const said = items.filter(
    (it) =>
      (it.type === "user" && !it.auto && !!it.text.trim()) ||
      (it.type === "assistant" && !!it.text.trim()),
  );
  const last = said.at(-1);
  if (last?.type !== "assistant" || !said.some((it) => it.type === "user")) return null;
  const recent = said.slice(-SUGGESTION_MESSAGES).map((it) =>
    (it.type === "user" || it.type === "assistant") && it.text.length > MESSAGE_CHARS
      ? // The end of a long message says where things stand.
        { ...it, text: `…${it.text.slice(-MESSAGE_CHARS)}` }
      : it,
  );
  return {
    system: SUGGESTION_SYSTEM,
    prompt: [
      "<conversation>",
      transcript(recent, SUGGESTION_CHARS),
      "</conversation>",
      "",
      "The user's next message (or NONE):",
    ].join("\n"),
  };
}

/** A pair of quotes (or backticks) around the whole answer. */
const QUOTED = /^(["'`“”‘’«»])([\s\S]*)(["'`“”‘’«»])$/;

/**
 * The hint from the model's answer, or null: nothing, NONE (or the like), more than one line,
 * or too long to be something a person types next.
 */
export function cleanSuggestion(raw: string): string | null {
  const text = raw
    .replace(/<think>[\s\S]*?<\/think>/g, "")
    // A reply cut off inside its thinking has no answer.
    .replace(/<think>[\s\S]*$/, "")
    .trim();
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  // An explanation, a list or an answer to the conversation: not a prompt.
  if (lines.length !== 1) return null;
  let line = (lines[0] ?? "").replace(/^(?:[-*•]\s+|(?:user|next(?: message)?)\s*:\s*)/i, "");
  for (let quoted = QUOTED.exec(line); quoted; quoted = QUOTED.exec(line))
    line = (quoted[2] ?? "").trim();
  line = line.replace(/\s+/g, " ").trim();
  if (!line || line.length > SUGGESTION_MAX) return null;
  if (/^(?:none|n\/a|nothing|null|\(none\))[.!]?$/i.test(line)) return null;
  return line;
}

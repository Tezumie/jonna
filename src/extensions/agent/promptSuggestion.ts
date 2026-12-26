// The suggested next prompt for the IDE's own agent (D563): what an external agent that can
// sends by itself (D562), the IDE asks its own model for. After a turn that ended with an answer,
// one short request to the model that answered (the last few messages in, a line out, as naming
// a chat is: chatTitle.ts) predicts what the user types next; it becomes `session.suggestion`,
// the message box's hint that the right arrow takes. Only with agent.promptSuggestions.enabled (on by default, D575).
//
// Nothing waits on it and nothing shows while it runs: the chat stays idle, no item is added, a
// failure is silent. An answer is kept only if the chat is still exactly as it was asked about;
// the next turn (or the session going away) ends the request.
//
// To take this out: delete this file and its three calls (sessionTurn.ts: `clearSuggestion` in
// `sendNow`, `suggestNext` at the end of the turn; session.ts: `cancelSuggestion` in `dispose`).

import { budgetState } from "../../core/agent/prices";
import { cleanSuggestion, suggestionRequest } from "../../core/agent/promptSuggestion";
import { unsentText } from "../../core/agent/unsentText";
import { aiIpc, type ChatRequest } from "../../core/ipc/agent";
import { SUGGEST_SETTING } from "./acpSessionUpdates";
import { agentHost } from "./agentHost";
import { newId } from "./ids";
import type { ModelChoice } from "./providers";
import type { AgentSession } from "./session";
import { contextLengthFor, requestOptions } from "./sessionUsage";
import { costOf, priceOf } from "./usage";
import { recordUsage } from "./usageLog";

/** A model that doesn't answer a one-line request in this long isn't waited for. */
const TIMEOUT_MS = 30_000;

/** The request under way for a session: the newest one only. */
const pending = new WeakMap<AgentSession, { requestId: string }>();

const enabled = (session: AgentSession): boolean =>
  session.services.settings.peek<boolean>(SUGGEST_SETTING) !== false;

/** Ends the request under way, if any; its answer is dropped. */
export function cancelSuggestion(session: AgentSession): void {
  const running = pending.get(session);
  if (!running) return;
  pending.delete(session);
  void aiIpc.cancel(running.requestId).catch(() => {});
}

/** A turn starts: the hint belonged to the chat as it was, and so did a request for one. */
export function clearSuggestion(session: AgentSession): void {
  cancelSuggestion(session);
  if (session.suggestion.peek() !== null) session.suggestion.value = null;
}

/** The chat rests on an answer of the agent's, with nothing asked of the user and nothing next. */
function settled(session: AgentSession): boolean {
  const last = session.items.at(-1);
  return (
    !session.disposed &&
    !session.deleted &&
    session.status.peek() === "idle" &&
    !session.cancelled &&
    !session.error.peek() &&
    session.endedBy === null &&
    // The turn's last word is its answer: not a notice (an error, a limit, "Paused after…", a
    // plan waiting for Build, the budget) and not a step left unanswered.
    last?.type === "assistant" &&
    !!last.text.trim() &&
    !session.permissions.peek().length &&
    !session.questions.peek().length &&
    !session.queued.peek().length &&
    !session.reports.length &&
    !session.folderRequest.peek()
  );
}

/**
 * Asks `choice` (the model that just answered) for the user's likely next message and shows it
 * as the box's hint. Call it once the turn is saved; it returns at once.
 */
export function suggestNext(session: AgentSession, choice: ModelChoice): void {
  if (!enabled(session)) return;
  cancelSuggestion(session);
  const host = agentHost(session.services);
  if (
    !settled(session) ||
    // Nobody reads a hint there: a run without a window or with nobody at it, a helper in its
    // worktree (D232). A group chat's next message is often another agent's (D231).
    !host.screen ||
    host.permissions ||
    session.toolLimit ||
    session.members.peek().length ||
    session.groupChain ||
    // Past its budget the chat makes no request of its own accord (agent.budget.perChat).
    budgetState(session.cost.peek(), session.chatBudget()) === "over" ||
    // Something is typed already: the hint wouldn't show.
    unsentText.peek(session.id).trim()
  )
    return;
  const request = suggestionRequest(session.items);
  if (!request) return;
  const mine = { requestId: newId("g") };
  pending.set(session, mine);
  // What the answer is about: the chat as it is now.
  const turn = session.turn;
  const count = session.items.length;
  const lastId = session.items.at(-1)?.id;
  const fresh = (): boolean =>
    pending.get(session) === mine &&
    enabled(session) &&
    session.turn === turn &&
    session.items.length === count &&
    session.items.at(-1)?.id === lastId &&
    settled(session) &&
    !session.draft.peek() &&
    !unsentText.peek(session.id).trim();
  let text = "";
  const timer = setTimeout(() => void aiIpc.cancel(mine.requestId).catch(() => {}), TIMEOUT_MS);
  void localOptions(session, choice)
    .then((local) =>
      // Ended while the options were read: nothing is sent.
      pending.get(session) !== mine
        ? undefined
        : aiIpc.chat(
            mine.requestId,
            {
              provider: choice.provider,
              model: choice.model,
              ...local,
              messages: [
                { role: "system", content: request.system },
                { role: "user", content: request.prompt },
              ],
              think: false,
              noCache: true,
              temperature: 0.2,
              maxTokens: 48,
            },
            (event) => {
              if (event.kind === "text") text += event.text;
              else if (event.kind === "done") counted(session, choice, event);
            },
          ),
    )
    .then(() => {
      if (!fresh()) return;
      const suggestion = cleanSuggestion(text);
      if (!suggestion) return;
      session.suggestion.value = suggestion;
      session.bump();
    })
    // No hint, then: the model was busy, gone or stopped.
    .catch(() => {})
    .finally(() => {
      clearTimeout(timer);
      if (pending.get(session) === mine) pending.delete(session);
    });
}

/**
 * A local model is asked with the turn's own context size and keep-alive: another size would make
 * Ollama load the model again, before this request and before the next turn.
 */
async function localOptions(
  session: AgentSession,
  choice: ModelChoice,
): Promise<Pick<ChatRequest, "contextLength" | "keepAlive">> {
  if (choice.provider.kind !== "ollama") return {};
  const details = await session.providers.detailsFor(choice);
  return {
    contextLength: contextLengthFor(session, choice, details),
    keepAlive: requestOptions(session, choice, details).keepAlive,
  };
}

/** The request in the usage log (as "Prompt suggestions") and in the chat's cost, for its budget. */
function counted(
  session: AgentSession,
  choice: ModelChoice,
  event: Parameters<typeof recordUsage>[1]["event"],
): void {
  const price = priceOf(session.services, session.providers, choice.key);
  recordUsage(session.services, {
    source: "suggestion",
    session: session.id,
    choice,
    event,
    price,
  });
  const spent =
    typeof event.cost === "number"
      ? event.cost
      : costOf(
          {
            requests: 1,
            input: event.inputTokens ?? 0,
            cacheRead: event.cacheReadTokens ?? 0,
            cacheWrite: event.cacheWriteTokens ?? 0,
            output: event.outputTokens ?? 0,
          },
          price,
        );
  // The context meter and the turn's cost stay the turn's own: only the chat's total grows.
  if (spent && !session.deleted)
    session.cost.value = Math.round(((session.cost.peek() ?? 0) + spent) * 10_000) / 10_000;
}

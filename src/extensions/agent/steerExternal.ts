// Steering an external agent (D591): a message handed to its turn while the turn runs, as the
// IDE's own agent takes one at its next step (D151). Only an agent that says it takes one
// (`_session/steering`: Claude Code's and Codex's adapters) gets it; for any other, and whenever
// the hand-over doesn't succeed, the message waits for the turn's end as before (session.ts
// `sendHeld`, sessionSubagents.ts `flushReports`). Both of those wait while a hand-over is out,
// so a message is never sent twice.
import type { Item } from "../../core/agent/conversation";
import type { AgentSession } from "./session";
import type { QueuedMessage } from "./sessionTypes";

/**
 * Whether a message sent now can join the external agent's running turn. Not in a group chat:
 * who answers a message there is the round's business (D243).
 */
export function canSteerExternal(session: AgentSession): boolean {
  return (
    session.external?.canSteer === true && !session.cancelled && session.members.peek().length === 0
  );
}

/** Hands one message over; the session counts it as out until the agent has answered. */
async function handOver(
  session: AgentSession,
  text: string,
  context: readonly string[],
  images: readonly string[],
): Promise<boolean> {
  const external = session.external;
  if (!external) return false;
  session.steersOut++;
  try {
    return await external.steer(text, { context, images });
  } catch {
    return false;
  } finally {
    session.steersOut--;
  }
}

/**
 * A message the user sent while the agent works: into its turn. Taken: it leaves the waiting
 * ones and stands in the conversation where it arrived. Not taken: it stays waiting, and goes
 * as the next message when the turn ends (at once, if it already has).
 */
export async function steerQueued(session: AgentSession, message: QueuedMessage): Promise<void> {
  message.steering = true;
  session.bump();
  const taken = await handOver(session, message.text, message.context, message.images ?? []);
  delete message.steering;
  const waiting = session.queued.peek().includes(message);
  if (taken) {
    if (waiting) session.queued.value = session.queued.peek().filter((m) => m !== message);
    session.items.push({
      type: "user",
      id: message.id,
      text: message.text,
      at: Date.now(),
      steer: true,
      turn: session.turn,
      ...(message.context.length && { context: message.context }),
      ...(message.images?.length && { images: message.images }),
      ...(message.attachments?.length && { attachments: message.attachments }),
    });
    session.bump();
    return;
  }
  session.bump();
  // The turn ended while it was out: nothing else will send it.
  if (waiting) session.sendHeldSoon();
}

/**
 * A message the agent gets without the user typing it (a background agent's report, a command
 * that ended): into the running turn. True once the agent has it and it stands in the
 * conversation; false leaves it in `session.reports` for the turn's end.
 */
export async function steerReport(session: AgentSession, item: Item): Promise<boolean> {
  if (item.type !== "user" || !canSteerExternal(session)) return false;
  const taken = await handOver(session, item.text, item.context ?? [], []);
  if (!taken) return false;
  // Taken by a turn of its own in the meantime (it can't be: that waits for the hand-over).
  if (!session.reports.includes(item)) return true;
  session.reports = session.reports.filter((r) => r !== item);
  session.items.push({ ...item, at: Date.now(), turn: session.turn });
  session.bump();
  return true;
}

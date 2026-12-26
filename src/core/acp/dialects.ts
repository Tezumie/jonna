// What some agents send beside ACP's own session updates, to a client that asks (D574). Each
// was read from the agent itself (OpenCode 2.2.5, Copilot CLI 1.0.129):
// - OpenCode, told `opencode/child-session-updates`, sends a subagent's updates and its state
//   as `opencode/session/child_update`, and goes on doing so after the turn that started it.
// - Copilot, told which of its events to send, sends `github.com/copilot/sessionEvent`: which
//   step launched which subagent, a detached command's end, its context being summarized.
// `dialectUpdates` turns both into session updates the chat already reads, plus three of our
// own kinds (`DialectUpdate`). DOM-free, tested.

const record = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const text = (v: unknown): string => (typeof v === "string" ? v : "");
/** An id, which an agent may send as a number ("0" and 0 name the same shell). */
const idText = (v: unknown): string =>
  typeof v === "number" && Number.isFinite(v) ? String(v) : text(v);

/** What the client says it takes, under `clientCapabilities._meta`. */
export const DIALECT_META = {
  "opencode/child-session-updates": true,
  "github.com/copilot": {
    events: [
      "subagent.started",
      "subagent.completed",
      "subagent.failed",
      "system.notification",
      "session.compaction_start",
      "session.compaction_complete",
    ],
  },
} as const;

export const DIALECT_NOTIFICATIONS = [
  "opencode/session/child_update",
  "github.com/copilot/sessionEvent",
] as const;

export type ChildEnd = "done" | "failed" | "stopped";

/** Our own kinds, beside the protocol's. `child` is a subagent's key (`childMarkOf`). */
export type DialectUpdate =
  | { sessionUpdate: "child_link"; child: string; toolCallId: string }
  | { sessionUpdate: "child_ended"; child: string; status: ChildEnd }
  | { sessionUpdate: "background_ended"; id: string; status: ChildEnd };

/** One of the three above, or null for every other update. */
export function dialectUpdate(update: unknown): DialectUpdate | null {
  const u = record(update);
  const kind = u?.sessionUpdate;
  const status = u?.status;
  const end = status === "done" || status === "failed" || status === "stopped" ? status : null;
  if (kind === "child_link" && text(u?.child) && text(u?.toolCallId))
    return { sessionUpdate: kind, child: text(u?.child), toolCallId: text(u?.toolCallId) };
  if (kind === "child_ended" && text(u?.child) && end)
    return { sessionUpdate: kind, child: text(u?.child), status: end };
  if (kind === "background_ended" && text(u?.id) && end)
    return { sessionUpdate: kind, id: text(u?.id), status: end };
  return null;
}

function openCodeChild(p: Record<string, unknown>): unknown[] {
  const id = text(p.childSessionId);
  if (!id) return [];
  const child = `opencode:${id}`;
  if (p.type === "status") {
    const status: ChildEnd | null =
      p.status === "completed"
        ? "done"
        : p.status === "failed"
          ? "failed"
          : p.status === "interrupted"
            ? "stopped"
            : null;
    return status ? [{ sessionUpdate: "child_ended", child, status }] : [];
  }
  const update = record(p.update);
  if (p.type !== "update" || !update) return [];
  // Marked as the child's, should the update not say so itself.
  const meta = record(update._meta) ?? {};
  const mark = record(meta["opencode/child-session"]) ?? { id, title: text(p.title) };
  return [{ ...update, _meta: { ...meta, "opencode/child-session": mark } }];
}

function copilotEvent(p: Record<string, unknown>): unknown[] {
  const data = record(p.data) ?? {};
  const agentId = text(p.agentId);
  const child = agentId ? `copilot:${agentId}` : "";
  switch (p.type) {
    case "subagent.started":
      return child && text(data.toolCallId)
        ? [{ sessionUpdate: "child_link", child, toolCallId: text(data.toolCallId) }]
        : [];
    case "subagent.completed":
      return child ? [{ sessionUpdate: "child_ended", child, status: "done" }] : [];
    case "subagent.failed":
      return child ? [{ sessionUpdate: "child_ended", child, status: "failed" }] : [];
    case "system.notification": {
      const kind = record(data.kind);
      return kind?.type === "shell_detached_completed" && idText(kind.shellId)
        ? [{ sessionUpdate: "background_ended", id: idText(kind.shellId), status: "done" }]
        : [];
    }
    case "session.compaction_start":
    case "session.compaction_complete": {
      const compactionId = text(data.compactionAttemptId);
      if (!compactionId) return [];
      if (p.type === "session.compaction_start")
        return [{ sessionUpdate: "compaction_update", compactionId, status: "in_progress" }];
      const failed = data.success === false;
      return [
        {
          sessionUpdate: "compaction_update",
          compactionId,
          status: failed ? "failed" : "completed",
          ...(text(data.summaryContent) && { summary: text(data.summaryContent) }),
        },
      ];
    }
    default:
      return [];
  }
}

/** One of `DIALECT_NOTIFICATIONS` as session updates for the chat it belongs to. */
export function dialectUpdates(
  method: string,
  params: unknown,
): { sessionId: string; updates: unknown[] } | null {
  const p = record(params);
  if (!p) return null;
  if (method === "opencode/session/child_update") {
    const sessionId = text(p.rootSessionId) || text(p.parentSessionId);
    return sessionId ? { sessionId, updates: openCodeChild(p) } : null;
  }
  if (method === "github.com/copilot/sessionEvent") {
    const sessionId = text(p.sessionId);
    return sessionId ? { sessionId, updates: copilotEvent(p) } : null;
  }
  return null;
}

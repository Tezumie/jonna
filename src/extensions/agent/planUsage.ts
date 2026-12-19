// External agents' plan usage (D482): the 5-hour and weekly windows of a subscription, as the
// agent itself reports them. Two sources: the protocol's draft `quota/status` (Claude Code's
// adapter; core/acp/quota.ts), read through each running agent and pushed by it as it changes,
// and the limits in a `/status` answer (Codex, D233). The IDE never reads an agent's login: it
// shows what the agent sends. The last snapshot of each agent is kept with the global state, so
// the Usage page has something to show before a chat starts the agent again (with its time).

import { parseQuota, type QuotaPool } from "../../core/acp/quota";
import { type Disposable, toDisposable } from "../../core/lifecycle/index";
import { signal } from "../../core/reactive/index";
import type { WorkbenchServices } from "../../workbench/services";

export interface AgentPlanUsage {
  /** The agent's name (Claude Code, Codex). */
  agent: string;
  /** When it was read. */
  at: number;
  pools: QuotaPool[];
  /** "agent": reported through the protocol; "status": read from its /status answer. */
  source: "agent" | "status";
}

/** Each agent's last snapshot, by its name. */
export const planUsage = signal<Readonly<Record<string, AgentPlanUsage>>>({});

/** A snapshot kept on disk is at most this long as JSON (an agent decides how much it sends). */
const MAX_SAVED_CHARS = 20_000;
/** What was reported by the protocol, as the agent sent it: parsed again when loaded. */
const raw = new Map<string, { at: number; snapshot: unknown }>();
let loaded = false;

/** Reads the snapshots kept from earlier runs (once). */
export function loadPlanUsage(services: WorkbenchServices): void {
  if (loaded) return;
  loaded = true;
  const saved = services.persistence.globalState().planUsage;
  if (!saved || typeof saved !== "object") return;
  const next: Record<string, AgentPlanUsage> = { ...planUsage.peek() };
  for (const [agent, value] of Object.entries(saved).slice(0, 16)) {
    const v = value as { at?: unknown; snapshot?: unknown } | null;
    if (!v || typeof v.at !== "number" || next[agent]) continue;
    const pools = parseQuota(v.snapshot);
    if (!pools.length) continue;
    raw.set(agent, { at: v.at, snapshot: v.snapshot });
    next[agent] = { agent, at: v.at, pools, source: "agent" };
  }
  planUsage.value = next;
}

function save(services: WorkbenchServices): void {
  void services.persistence.saveGlobal({ planUsage: Object.fromEntries(raw) });
}

/** A snapshot an agent sent (`quota/status`, `quota/status_update`). */
export function noteQuota(services: WorkbenchServices, agent: string, snapshot: unknown): void {
  loadPlanUsage(services);
  const pools = parseQuota(snapshot);
  const at = Date.now();
  // An empty list means the agent has no data (yet): what was read before stays, with its time.
  if (!pools.length) return;
  planUsage.value = { ...planUsage.peek(), [agent]: { agent, at, pools, source: "agent" } };
  let size = MAX_SAVED_CHARS + 1;
  try {
    size = JSON.stringify(snapshot).length;
  } catch {
    // Not serializable: shown, not kept.
  }
  if (size <= MAX_SAVED_CHARS) {
    raw.set(agent, { at, snapshot });
    save(services);
  }
}

/** Limits read from an agent's `/status` answer (not kept: /status again after a restart). */
export function noteStatusLimits(agent: string, pools: QuotaPool[]): void {
  if (!pools.length) return;
  // What the protocol reports is more exact: a /status text doesn't replace it.
  if (planUsage.peek()[agent]?.source === "agent") return;
  planUsage.value = {
    ...planUsage.peek(),
    [agent]: { agent, at: Date.now(), pools, source: "status" },
  };
}

/** Running agents that answer `quota/status`, by name. */
const readers = new Map<string, Set<() => Promise<unknown>>>();

/** A running agent that reports its plan usage; disposed when it stops. */
export function registerQuotaReader(agent: string, read: () => Promise<unknown>): Disposable {
  let set = readers.get(agent);
  if (!set) {
    set = new Set();
    readers.set(agent, set);
  }
  set.add(read);
  return toDisposable(() => {
    set.delete(read);
    if (!set.size) readers.delete(agent);
  });
}

/** Asks each running agent for its plan usage now; returns the names that answered. */
export async function refreshPlanUsage(services: WorkbenchServices): Promise<string[]> {
  loadPlanUsage(services);
  const answered: string[] = [];
  await Promise.all(
    [...readers].map(async ([agent, set]) => {
      // One running copy is enough: they share the account.
      const read = [...set][0];
      if (!read) return;
      try {
        const snapshot = await read();
        if (snapshot) {
          noteQuota(services, agent, snapshot);
          answered.push(agent);
        }
      } catch {
        // The agent is busy or gone: the last snapshot stays.
      }
    }),
  );
  return answered;
}

/** Whether an agent that reports plan usage is running now. */
export function hasQuotaReaders(): boolean {
  return readers.size > 0;
}

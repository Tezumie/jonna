// An external agent's plan usage, as the agent itself reports it: the Agent Client Protocol's
// draft `quota/status` request and `quota/status_update` notification (an agent that has them
// says so with `agentCapabilities.quota`). A snapshot is a list of pools (a plan's allowance, a
// model's weekly allowance, extra usage), each with meters (a 5-hour window, a weekly one, a
// spend cap). The agent's own login reads the numbers; the IDE sees only what the agent sends.
// Everything is optional in the draft, so every field is checked here. DOM-free and tested.

import type { PlanLimit } from "./planLimits";

export interface QuotaMeter {
  id: string;
  label: string;
  /** 0…100 and above when the provider reports usage over the limit; null: not reported. */
  usedPercent: number | null;
  used: number | null;
  limit: number | null;
  remaining: number | null;
  /** A currency code (USD) or a lowercase unit (tokens, requests, credits). */
  unit: string | null;
  /** The window's length in ms (from an ISO 8601 duration), when the agent said. */
  windowMs: number | null;
  /** When the window resets (ms since the epoch). */
  resetsAt: number | null;
  /** When it resets in the agent's own words (a `/status` text), when there's no time. */
  resetsText?: string;
  status: "ok" | "warning" | "exceeded" | null;
}

export interface QuotaPool {
  id: string;
  label: string;
  description: string | null;
  /** The provider's own usage page. */
  url: string | null;
  state: "available" | "exhausted" | "unavailable" | null;
  meters: QuotaMeter[];
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const text = (v: unknown, max = 200): string | null =>
  typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;

/** An ISO 8601 duration ("PT5H", "P7D", "P1M", "P1DT12H") in ms; null when it isn't one. */
export function durationMs(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const m =
    /^P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(
      value.trim(),
    );
  if (!m || value.trim() === "P") return null;
  const [y, mo, w, d, h, mi, s] = m.slice(1).map((x) => Number(x ?? 0));
  const day = 86_400_000;
  const ms =
    (y ?? 0) * 365 * day +
    (mo ?? 0) * 30 * day +
    (w ?? 0) * 7 * day +
    (d ?? 0) * day +
    (h ?? 0) * 3_600_000 +
    (mi ?? 0) * 60_000 +
    (s ?? 0) * 1000;
  return ms > 0 ? ms : null;
}

/** The pools of a `quota/status` answer or a `quota/status_update` (unknown shapes dropped). */
export function parseQuota(raw: unknown): QuotaPool[] {
  const pools = (raw as { pools?: unknown } | null)?.pools;
  if (!Array.isArray(pools)) return [];
  const out: QuotaPool[] = [];
  for (const p of pools.slice(0, 24)) {
    if (!p || typeof p !== "object") continue;
    const pool = p as Record<string, unknown>;
    const id = text(pool.poolId);
    if (!id || out.some((x) => x.id === id)) continue;
    const meters: QuotaMeter[] = [];
    for (const m of Array.isArray(pool.meters) ? pool.meters.slice(0, 12) : []) {
      if (!m || typeof m !== "object") continue;
      const meter = m as Record<string, unknown>;
      const meterId = text(meter.meterId);
      if (!meterId || meters.some((x) => x.id === meterId)) continue;
      const resets = typeof meter.resetsAt === "string" ? Date.parse(meter.resetsAt) : Number.NaN;
      const status = meter.status;
      meters.push({
        id: meterId,
        label: text(meter.label) ?? meterId,
        usedPercent: num(meter.usedPercent),
        used: num(meter.used),
        limit: num(meter.limit),
        remaining: num(meter.remaining),
        unit: text(meter.unit, 16),
        windowMs: durationMs(meter.window),
        resetsAt: Number.isFinite(resets) ? resets : null,
        status: status === "ok" || status === "warning" || status === "exceeded" ? status : null,
      });
    }
    const state = pool.state;
    const url = text(pool.url, 500);
    out.push({
      id,
      label: text(pool.label) ?? id,
      description: text(pool.description, 400),
      url: url && /^https:\/\//i.test(url) ? url : null,
      // The draft: a state the client doesn't know is "unavailable".
      state:
        state === undefined || state === null
          ? null
          : state === "available" || state === "exhausted"
            ? state
            : "unavailable",
      meters,
    });
  }
  return out;
}

/** Limits read from an agent's `/status` text (Codex, planLimits.ts) as one pool. */
export function poolsFromPlanLimits(limits: readonly PlanLimit[]): QuotaPool[] {
  if (!limits.length) return [];
  return [
    {
      id: "plan",
      label: "Plan usage",
      description: null,
      url: null,
      state: null,
      meters: limits.map((l) => ({
        id: l.label.toLowerCase(),
        label: /limit$/i.test(l.label) ? l.label : `${l.label} limit`,
        usedPercent: l.usedPercent,
        used: null,
        limit: null,
        remaining: null,
        unit: null,
        windowMs: /^5h$/i.test(l.label)
          ? 5 * 3_600_000
          : /^weekly$/i.test(l.label)
            ? 7 * 86_400_000
            : null,
        resetsAt: null,
        ...(l.resets && { resetsText: l.resets }),
        status: null,
      })),
    },
  ];
}

/** How full a meter is, 0…1 (from the percent, else used / limit, else what's left); null: unknown. */
export function meterFraction(m: QuotaMeter): number | null {
  if (m.usedPercent !== null) return Math.max(0, m.usedPercent / 100);
  if (m.limit !== null && m.limit > 0) {
    if (m.used !== null) return Math.max(0, m.used / m.limit);
    if (m.remaining !== null) return Math.max(0, 1 - m.remaining / m.limit);
  }
  return null;
}

/**
 * How far into its window a meter is, 0…1: with the fill beside it, whether the use is ahead of
 * the clock. Null without both the window's length and its reset time, or once it has reset.
 */
export function windowElapsed(m: QuotaMeter, now: number): number | null {
  if (m.windowMs === null || m.resetsAt === null || m.resetsAt <= now) return null;
  const elapsed = 1 - (m.resetsAt - now) / m.windowMs;
  return elapsed >= 0 && elapsed <= 1 ? elapsed : null;
}

/** "59 min of 5 hr", "day 1 of 7": where the window stands now. */
export function windowProgress(m: QuotaMeter, now: number): string | null {
  const elapsed = windowElapsed(m, now);
  if (elapsed === null || m.windowMs === null) return null;
  const day = 86_400_000;
  if (m.windowMs >= 2 * day) {
    const days = Math.round(m.windowMs / day);
    return `day ${Math.min(days, Math.floor(elapsed * days) + 1)} of ${days}`;
  }
  const span = (ms: number) => {
    const min = Math.round(ms / 60_000);
    if (min < 60) return `${min} min`;
    const h = ms / 3_600_000;
    return `${Number(h.toFixed(1))} hr`;
  };
  return `${span(elapsed * m.windowMs)} of ${span(m.windowMs)}`;
}

/** "Resets at 10:00 AM" within a day, "Resets Dec 25, 5:00 PM" later, or the agent's own words. */
export function resetWords(m: QuotaMeter, now: number, locale?: string): string | null {
  if (m.resetsAt === null) return m.resetsText ? `Resets ${m.resetsText}` : null;
  if (m.resetsAt <= now) return null;
  const at = new Date(m.resetsAt);
  const time = at.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
  if (m.resetsAt - now < 86_400_000) return `Resets at ${time}`;
  return `Resets ${at.toLocaleDateString(locale, { month: "short", day: "numeric" })}, ${time}`;
}

/** A meter's amounts in words ("$12.50 of $50", "1,200 of 5,000 requests"), when it has any. */
export function meterAmounts(m: QuotaMeter): string | null {
  const unit = m.unit;
  const currency = unit && /^[A-Z]{3}$/.test(unit) ? unit : null;
  const fmt = (n: number): string => {
    if (currency) {
      try {
        return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(n);
      } catch {
        return `${n} ${currency}`;
      }
    }
    return n.toLocaleString();
  };
  const tail = unit && !currency ? ` ${unit}` : "";
  if (m.used !== null && m.limit !== null) return `${fmt(m.used)} of ${fmt(m.limit)}${tail}`;
  if (m.remaining !== null && m.limit !== null)
    return `${fmt(m.remaining)} of ${fmt(m.limit)}${tail} left`;
  if (m.remaining !== null) return `${fmt(m.remaining)}${tail} left`;
  if (m.used !== null) return `${fmt(m.used)}${tail} used`;
  return null;
}

// When a usage limit lifts, read from what the provider or the agent said (D491): "Your limit
// will reset at 3pm", "resets 3:05 AM", "try again in 2 hours 13 minutes", "retry after 120
// seconds", a date and time, or seconds since 1970 after "reset". A chat stopped by a limit can
// then offer to go on by itself at that time. DOM-free.

import { parseWhen } from "./schedules";

/** No limit this app talks to lasts longer; a later time is a misread number. */
const FARTHEST = 8 * 24 * 60 * 60 * 1000;

function at(text: string, now: number): number | null {
  const when = parseWhen(text, now);
  return "at" in when && when.at > now && when.at - now <= FARTHEST ? when.at : null;
}

/**
 * What a notice about `message` gets when it is a usage limit with a time: the button that goes
 * on at that time, and the time. Nothing otherwise.
 */
export function resetOffer(
  message: string,
  now: number,
): { actions: ["whenReset"]; resetAt: number } | null {
  if (!/\b429\b|rate.?limit|usage limit|quota|limit reached|hit your limit|exceeded/i.test(message))
    return null;
  const resetAt = limitResetAt(message, now);
  return resetAt ? { actions: ["whenReset"], resetAt } : null;
}

/** The time (ms) the limit in `message` lifts, when it says; null when it doesn't. */
export function limitResetAt(message: string, now: number): number | null {
  const text = message.replace(/\s+/g, " ");
  // Seconds or milliseconds since 1970, as some APIs put it ("resets_at": 1797750000).
  const epoch = /reset\w*["']?\s*[:=]?\s*["']?(\d{10}|\d{13})\b/i.exec(text)?.[1];
  if (epoch) {
    const ms = epoch.length === 10 ? Number(epoch) * 1000 : Number(epoch);
    if (ms > now && ms - now <= FARTHEST) return ms;
  }
  // A date and time with an offset or Z.
  const iso = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})/.exec(
    text,
  )?.[0];
  if (iso) {
    const ms = Date.parse(iso);
    if (Number.isFinite(ms) && ms > now && ms - now <= FARTHEST) return ms;
  }
  // "in 2 hours 13 minutes", "after 120 seconds", "in 45m", "2h 13m".
  const span =
    /(?:try again|retry|resets?|reset|available(?: again)?|wait)\s*(?:in|after|for)?\s*((?:\d+(?:\.\d+)?\s*(?:d|days?|h|hrs?|hours?|m|mins?|minutes?|s|secs?|seconds?)\b[\s,]*(?:and\s*)?)+)/i.exec(
      text,
    )?.[1];
  if (span) {
    let ms = 0;
    for (const part of span.matchAll(/(\d+(?:\.\d+)?)\s*([a-z]+)/gi)) {
      const n = Number(part[1]);
      const unit = (part[2] ?? "").toLowerCase();
      ms +=
        n *
        (unit.startsWith("d")
          ? 86_400_000
          : unit.startsWith("h")
            ? 3_600_000
            : unit.startsWith("m")
              ? 60_000
              : 1000);
    }
    if (ms > 0 && ms <= FARTHEST) return now + Math.ceil(ms);
  }
  // A clock time: "reset at 3pm", "resets 3:05 AM", "try again at 15:30" (the next such time
  // here; a time zone named after it is the user's own in what these agents print).
  const clock =
    /(?:resets?|reset|try again|retry|available(?: again)?)\s*(?:at|by|around)?\s*(\d{1,2}(?::\d{2})?\s*(?:am|pm)|\d{1,2}:\d{2})/i.exec(
      text,
    )?.[1];
  if (clock) return at(`at ${clock.replace(/\s+/g, "")}`, now);
  return null;
}

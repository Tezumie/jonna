// What was typed in a chat's message box and not sent (D544). It stays with its chat while the
// window is open: go to another chat and back, and it is still there. A new chat that was left
// before its first message has no entry in the Chats list to come back to, so its text waits
// for the next new chat instead (the newest first; several can wait, one for each that was
// left).
//
// It is also kept for the next start (D558): `toJSON` is what is written, `parseUnsent` reads
// it back (whatever the file holds), `load` takes it, and `mergeUnsent` writes one window's
// changes into what the other windows stored. Text only: attachments aren't kept.

/** How many chats' texts are kept (the oldest goes first). */
const MAX_CHATS = 200;
/** How many texts of new chats that were left wait for a new chat. */
const MAX_WAITING = 5;
/** The longest text written for one chat (a longer one is saved cut to this). */
export const MAX_SAVED_TEXT = 20_000;
/** The most characters written for all chats together (the oldest texts go first). */
export const MAX_SAVED_TOTAL = 200_000;
/** The longest chat id read back. */
const MAX_ID = 200;

/** The unsent texts as written to disk. */
export interface SavedUnsent {
  /** Each chat's text, the oldest first. `fresh`: a new chat's (nothing sent in it yet). */
  chats: { id: string; text: string; fresh?: true }[];
  /** Texts of new chats that were left, the oldest first. */
  waiting: string[];
}

export class UnsentText {
  private readonly byChat = new Map<string, string>();
  /** The chats in `byChat` with nothing sent in them yet. */
  private readonly fresh = new Set<string>();
  /**
   * New chats' texts read from the last run that no box took yet. A new chat that comes back
   * under its own id takes its own; one with another id may take the newest of these, as it
   * takes a text that waits.
   */
  private readonly lastRun = new Set<string>();
  private readonly waiting: string[] = [];
  /** Called after each change (to save it); not by `load`. */
  onChange: (() => void) | null = null;

  /** The box of chat `id` now holds `text`. `started`: it has messages (it is in the list). */
  typed(id: string, text: string, started = true): void {
    this.set(id, text, started);
    this.onChange?.();
  }

  private set(id: string, text: string, started: boolean): void {
    this.byChat.delete(id);
    this.fresh.delete(id);
    this.lastRun.delete(id);
    if (!text.trim()) return;
    this.byChat.set(id, text);
    if (!started) this.fresh.add(id);
    if (this.byChat.size > MAX_CHATS) {
      const oldest = this.byChat.keys().next().value;
      if (oldest !== undefined) this.drop(oldest);
    }
  }

  private drop(id: string): void {
    this.byChat.delete(id);
    this.fresh.delete(id);
    this.lastRun.delete(id);
  }

  /** Chat `id`'s box went away holding `text`. `started`: it has messages (it is in the list). */
  left(id: string, text: string, started: boolean): void {
    this.set(id, text, started);
    if (!started && text.trim()) {
      this.drop(id);
      this.waiting.push(text);
      if (this.waiting.length > MAX_WAITING) this.waiting.shift();
    }
    this.onChange?.();
  }

  /** What chat `id`'s box starts with: its own text, or for a new chat one that waits. */
  restore(id: string, started: boolean): string {
    const own = this.byChat.get(id);
    if (own !== undefined) {
      // Its own from the last run: no other new chat takes it now.
      this.lastRun.delete(id);
      return own;
    }
    if (started) return "";
    let text = this.waiting.pop() ?? "";
    if (!text) {
      // A new chat of the last run that didn't come back under its id: its text, the newest first.
      const from = [...this.lastRun].pop();
      if (from !== undefined) {
        text = this.byChat.get(from) ?? "";
        this.drop(from);
      }
    }
    if (!text) return "";
    this.byChat.set(id, text);
    this.fresh.add(id);
    this.onChange?.();
    return text;
  }

  /** Chat `id`'s text was sent. */
  sent(id: string): void {
    if (!this.byChat.has(id)) return;
    this.drop(id);
    this.onChange?.();
  }

  /** Chat `id` was deleted: nothing of it is kept. */
  forget(id: string): void {
    this.sent(id);
  }

  /** Chat `id`'s text as last heard of (its own only), or "". */
  peek(id: string): string {
    return this.byChat.get(id) ?? "";
  }

  /** What is written to disk: within the limits, the oldest texts dropped first. */
  toJSON(): SavedUnsent {
    return capped({
      chats: [...this.byChat].map(([id, text]) => ({
        id,
        text,
        ...(this.fresh.has(id) && { fresh: true as const }),
      })),
      waiting: [...this.waiting],
    });
  }

  /** Takes what the last run wrote, in place of everything held now. */
  load(saved: SavedUnsent): void {
    this.byChat.clear();
    this.fresh.clear();
    this.lastRun.clear();
    this.waiting.length = 0;
    const { chats, waiting } = capped(saved);
    for (const chat of chats) {
      this.byChat.set(chat.id, chat.text);
      if (chat.fresh) {
        this.fresh.add(chat.id);
        this.lastRun.add(chat.id);
      }
    }
    this.waiting.push(...waiting);
  }
}

/** `saved` within the limits: each text cut, the oldest chats dropped (by count, then by size). */
function capped(saved: SavedUnsent): SavedUnsent {
  const waiting = saved.waiting.slice(-MAX_WAITING).map((text) => text.slice(0, MAX_SAVED_TEXT));
  const chats = saved.chats
    .slice(-MAX_CHATS)
    .map((chat) => ({ ...chat, text: chat.text.slice(0, MAX_SAVED_TEXT) }));
  let total = waiting.reduce((sum, text) => sum + text.length, 0);
  // From the newest back: what no longer fits, and everything older, goes.
  let from = chats.length;
  while (from > 0) {
    const size = chats[from - 1]?.text.length ?? 0;
    if (total + size > MAX_SAVED_TOTAL) break;
    total += size;
    from--;
  }
  return { chats: chats.slice(from), waiting };
}

/** What a file holds as unsent texts: only well-formed entries, within the limits. */
export function parseUnsent(raw: unknown): SavedUnsent {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { chats: [], waiting: [] };
  const data = raw as { chats?: unknown; waiting?: unknown };
  // By id: of two entries for one chat the later one counts, in the later one's place.
  const byId = new Map<string, { id: string; text: string; fresh?: true }>();
  for (const entry of Array.isArray(data.chats) ? data.chats : []) {
    if (!entry || typeof entry !== "object") continue;
    const { id, text, fresh } = entry as { id?: unknown; text?: unknown; fresh?: unknown };
    if (typeof id !== "string" || !id || id.length > MAX_ID) continue;
    if (typeof text !== "string" || !text.trim()) continue;
    byId.delete(id);
    byId.set(id, { id, text, ...(fresh === true && { fresh: true as const }) });
  }
  const waiting = (Array.isArray(data.waiting) ? data.waiting : []).filter(
    (text): text is string => typeof text === "string" && !!text.trim(),
  );
  return capped({ chats: [...byId.values()], waiting });
}

/**
 * What to write when several windows share the file: `stored` (what the file holds now) with
 * only this window's changes (`before`: its texts when it last read or wrote them, `now`: its
 * texts at present). A chat it changed moves to the newest place, one it emptied or sent goes,
 * and the other windows' chats stay as they are. The waiting texts are this window's when it
 * changed them.
 */
export function mergeUnsent(stored: unknown, before: SavedUnsent, now: SavedUnsent): SavedUnsent {
  const file = parseUnsent(stored);
  const chats = new Map(file.chats.map((chat) => [chat.id, chat]));
  const was = new Map(before.chats.map((chat) => [chat.id, chat]));
  const present = new Set(now.chats.map((chat) => chat.id));
  for (const id of was.keys()) if (!present.has(id)) chats.delete(id);
  for (const chat of now.chats) {
    const old = was.get(chat.id);
    if (old && old.text === chat.text && old.fresh === chat.fresh) continue;
    chats.delete(chat.id);
    chats.set(chat.id, chat);
  }
  const waitingChanged = JSON.stringify(before.waiting) !== JSON.stringify(now.waiting);
  return capped({
    chats: [...chats.values()],
    waiting: waitingChanged ? now.waiting : file.waiting,
  });
}

/** The window's unsent texts. */
export const unsentText = new UnsentText();

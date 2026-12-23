// What was typed in a chat's message box and not sent (D544). It stays with its chat while the
// window is open: go to another chat and back, and it is still there. A new chat that was left
// before its first message has no entry in the Chats list to come back to, so its text waits
// for the next new chat instead (the newest first; several can wait, one for each that was
// left). Kept in memory only.

/** How many chats' texts are kept (the oldest goes first). */
const MAX_CHATS = 200;
/** How many texts of new chats that were left wait for a new chat. */
const MAX_WAITING = 5;

export class UnsentText {
  private readonly byChat = new Map<string, string>();
  private readonly waiting: string[] = [];

  /** The box of chat `id` now holds `text`. */
  typed(id: string, text: string): void {
    this.byChat.delete(id);
    if (!text.trim()) return;
    this.byChat.set(id, text);
    if (this.byChat.size > MAX_CHATS) {
      const oldest = this.byChat.keys().next().value;
      if (oldest !== undefined) this.byChat.delete(oldest);
    }
  }

  /** Chat `id`'s box went away holding `text`. `started`: it has messages (it is in the list). */
  left(id: string, text: string, started: boolean): void {
    this.typed(id, text);
    if (started || !text.trim()) return;
    this.byChat.delete(id);
    this.waiting.push(text);
    if (this.waiting.length > MAX_WAITING) this.waiting.shift();
  }

  /** What chat `id`'s box starts with: its own text, or for a new chat one that waits. */
  restore(id: string, started: boolean): string {
    const own = this.byChat.get(id);
    if (own !== undefined) return own;
    if (started) return "";
    const text = this.waiting.pop() ?? "";
    if (text) this.byChat.set(id, text);
    return text;
  }

  /** Chat `id`'s text was sent. */
  sent(id: string): void {
    this.byChat.delete(id);
  }
}

/** The window's unsent texts. */
export const unsentText = new UnsentText();

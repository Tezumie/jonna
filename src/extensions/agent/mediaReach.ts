// What a chat's files can be reached from changed (a folder was opened or closed, D487), told
// to whoever shows them. DOM-free: the chat's logic (uploads.ts) says so, the players in the view
// (view/mediaPlayers.ts) listen, and a run with no window has nobody listening.

/** A file the chat kept a copy of, with no copy here: attached on another computer, or removed. */
export const NOT_ON_THIS_COMPUTER =
  "This file isn't on this computer: a chat's attached files stay on the computer they were attached on.";

const listeners = new Set<() => void>();

/** `listener` hears each change, for as long as the page lives (the players' one registry). */
export function onMediaReachChanged(listener: () => void): void {
  listeners.add(listener);
}

export function mediaReachChanged(): void {
  for (const listener of listeners) listener();
}

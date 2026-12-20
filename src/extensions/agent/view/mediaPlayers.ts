// Players for the sound and video attached to a chat (D485): a song or a clip plays where it
// sits in the conversation, from the copy the chat keeps (so it still plays once the original
// moved) or from the project file. The player reads from disk a part at a time, as the media
// viewer does (D472), so the file's size doesn't matter.
import { imageMime, mediaKind } from "../../../core/agent/attachments";
import { h } from "../../../core/dom/index";
import { chatFilesIpc } from "../../../core/ipc/agent";
import { fsIpc } from "../../../core/ipc/fs";
import { viewersIpc } from "../../../core/ipc/viewers";

/** What a player needs of an attachment. */
export interface PlayableAttachment {
  name: string;
  /** The chat's own copy: `<id>/<name>`. */
  kept?: string;
  /** Where the file is (a project file, or where it was attached from). */
  path?: string;
}

/**
 * The address each file plays from, once known (null: it can't be played from here). Kept for
 * the run: a message drawn again gets the same address at once, so its player isn't restarted.
 */
const addresses = new Map<string, string | null>();

async function addressOf(chat: string, a: PlayableAttachment): Promise<string | null> {
  const own = a.kept ? await chatFilesIpc.path(chat, a.kept).catch(() => null) : null;
  const path = own ?? a.path;
  if (!path) return null;
  // A picture is read whole and shown from the page's memory (pictures aren't served by the
  // stream sound and video play from); kept for the run, like the addresses.
  const picture = imageMime(a.name);
  if (picture)
    return fsIpc.read(path).then(
      (bytes) => URL.createObjectURL(new Blob([bytes as BlobPart], { type: picture })),
      () => null,
    );
  // Not in reach (a file outside the folder after a restart, a build without the stream): none.
  return viewersIpc.mediaUrl(path).catch(() => null);
}

const keyOf = (chat: string, a: PlayableAttachment) => `${chat}|${a.kept ?? a.path}`;

/** The address a file is read from, when it's already known (null: none; undefined: not asked). */
export function knownAddress(chat: string, a: PlayableAttachment): string | null | undefined {
  return addresses.get(keyOf(chat, a));
}

/** Asks for a file's address and remembers it. */
export async function resolveAddress(chat: string, a: PlayableAttachment): Promise<string | null> {
  const key = keyOf(chat, a);
  const known = addresses.get(key);
  if (known !== undefined) return known;
  const url = await addressOf(chat, a);
  addresses.set(key, url);
  return url;
}

/** A player for one attachment, or null when it isn't sound or video (or can't be played). */
export function mediaPlayer(chat: string, a: PlayableAttachment): HTMLElement | null {
  const kind = mediaKind(a.name);
  if (!kind || (!a.kept && !a.path)) return null;
  const key = keyOf(chat, a);
  const known = addresses.get(key);
  if (known === null) return null;
  const player = h(kind, {
    class: "agent-media-player",
    controls: true,
    preload: "metadata",
    "aria-label": a.name,
    ...(known && { src: known }),
  }) as HTMLMediaElement;
  const note = h("div", { class: "agent-media-note", hidden: true });
  const el = h(
    "div",
    // Its own key: drawing the message again keeps this element, and what it is playing.
    { class: "agent-media", "data-key": `media:${key}`, "data-media": kind },
    h("div", { class: "agent-media-name" }, a.name.split(/[\\/]/).pop() ?? a.name),
    player,
    note,
  );
  player.addEventListener("error", () => {
    // No address yet isn't a failure of the file.
    if (!player.getAttribute("src")) return;
    note.textContent =
      "This file can't be played here (its format or codec isn't supported by the system's player).";
    note.hidden = false;
    player.hidden = true;
  });
  if (known === undefined)
    void resolveAddress(chat, a).then((url) => {
      if (url) player.setAttribute("src", url);
      else el.hidden = true;
    });
  return el;
}

/** The players of a message's attachments in one block, or null with none. */
export function mediaPlayers(
  chat: string,
  list: readonly PlayableAttachment[],
): HTMLElement | null {
  const players = list.map((a) => mediaPlayer(chat, a)).filter((p): p is HTMLElement => !!p);
  return players.length ? h("div", { class: "agent-media-list" }, ...players) : null;
}

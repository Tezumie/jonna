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

/** The players on the page, to ask again when what is in reach changes. */
const live = new Map<HTMLElement, { chat: string; file: PlayableAttachment }>();

const OUT_OF_REACH = "This file isn't in the folder that is open. Open its folder to play it here.";
/** A file the chat kept a copy of, with no copy here: attached on another computer, or removed. */
export const NOT_ON_THIS_COMPUTER =
  "This file isn't on this computer: a chat's attached files stay on the computer they were attached on.";
const NOT_PLAYABLE =
  "This file can't be played here (its format or codec isn't supported by the system's player).";

/** Shows a player's file, or why it can't play. */
function showAddress(el: HTMLElement, url: string | null): void {
  const player = el.querySelector<HTMLMediaElement>(".agent-media-player");
  const note = el.querySelector<HTMLElement>(".agent-media-note");
  if (!player || !note) return;
  if (url) {
    note.hidden = true;
    player.hidden = false;
    if (player.getAttribute("src") !== url) player.setAttribute("src", url);
    // The same address after a refusal: the element gave up on it, so it is asked again.
    else if (player.error) player.load();
  } else {
    player.removeAttribute("src");
    player.hidden = true;
    note.textContent = live.get(el)?.file.kept ? NOT_ON_THIS_COMPUTER : OUT_OF_REACH;
    note.hidden = false;
  }
}

/**
 * A folder was opened or closed (D487): a project file's address only works while its folder
 * is open, so what was learned is dropped and the players on the page ask again. A player kept
 * an address the stream now refused, or stayed without one after its folder was opened, until
 * the IDE was started again.
 */
export function mediaReachChanged(): void {
  for (const [key, url] of addresses) if (url?.startsWith("blob:") !== true) addresses.delete(key);
  for (const [el, { chat, file }] of live) {
    if (!el.isConnected) live.delete(el);
    else void resolveAddress(chat, file).then((url) => showAddress(el, url));
  }
}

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
    note.textContent = NOT_PLAYABLE;
    note.hidden = false;
    player.hidden = true;
  });
  // Elements that left the page are let go as new ones come.
  for (const old of live.keys()) if (!old.isConnected && old !== el) live.delete(old);
  live.set(el, { chat, file: a });
  if (known === null) showAddress(el, null);
  else if (known === undefined) void resolveAddress(chat, a).then((url) => showAddress(el, url));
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

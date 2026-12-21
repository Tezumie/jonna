// The order the user gave the Chats list by dragging (D513): the folders, and each folder's
// chats. Kept for every window and the next run; what it doesn't name stays in its usual place
// (the newest first, core/agent/listOrder.ts).

import { signal } from "../../core/reactive/index";
import type { WorkbenchServices } from "../../workbench/services";

export interface ChatOrder {
  /** Folder paths in list order ("" the chats without a folder). */
  folders: string[];
  /** A folder's chats in list order, by folder path. */
  chats: Record<string, string[]>;
}

const MAX_FOLDERS = 400;
const MAX_CHATS = 500;

export const chatOrder = signal<ChatOrder>({ folders: [], chats: {} });

let restored = false;
/** Reads what the last run kept (once). */
export function restoreChatOrder(services: WorkbenchServices): void {
  if (restored) return;
  restored = true;
  const saved = services.persistence.globalState().chatsOrder;
  if (saved) chatOrder.value = { folders: saved.folders ?? [], chats: saved.chats ?? {} };
}

/** A change to the order: the folders', one folder's chats, or everything back to usual. */
export interface ChatOrderChange {
  folders?: string[];
  folder?: string;
  chats?: string[];
  reset?: boolean;
}

export function setChatOrder(services: WorkbenchServices, change: ChatOrderChange): ChatOrder {
  const now = chatOrder.peek();
  let next: ChatOrder = change.reset
    ? { folders: [], chats: {} }
    : { folders: now.folders, chats: now.chats };
  if (change.folders) next = { ...next, folders: change.folders.slice(0, MAX_FOLDERS) };
  if (change.folder !== undefined && change.chats) {
    const chats = { ...next.chats, [change.folder]: change.chats.slice(0, MAX_CHATS) };
    if (!change.chats.length) delete chats[change.folder];
    // The folders arranged last are kept.
    next = { ...next, chats: Object.fromEntries(Object.entries(chats).slice(-MAX_FOLDERS)) };
  }
  chatOrder.value = next;
  void services.persistence.saveGlobal({ chatsOrder: next });
  return next;
}

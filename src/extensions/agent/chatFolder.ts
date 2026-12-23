// A chat's own folder (D474). A chat with no folder open still has somewhere to work: a folder of
// its own in app data (`agent/scratch/<chat id>`, D208, which external agents already ran in). The
// IDE's own agent reads, writes and runs commands there too, screenshots are saved there, and what
// is made there opens in an editor or a viewer. Made the first time the chat sends with no folder
// open; removed with the chat (Rust: agent::delete_session).

import { scratchIpc } from "../../core/ipc/agent";
import type { WorkbenchServices } from "../../workbench/services";
import { setChatFolder } from "./toolRoots";

/**
 * Chats that work in another chat's folder (D538): an agent doing a task for a chat makes its
 * files where that chat works, so nothing is made twice or copied across.
 */
const shared = new Map<string, string>();
export function shareChatFolder(session: string, owner: string): void {
  shared.set(session, chatFolderOwner(owner));
}
/** The chat whose folder `session` works in: its own unless it shares one. */
export const chatFolderOwner = (session: string): string => shared.get(session) ?? session;

/** Makes chat `session`'s own folder when no folder is open, and returns it (else null). */
export async function ensureChatFolder(
  services: WorkbenchServices,
  session: string,
): Promise<string | null> {
  if (services.workspace.root.peek()) return null;
  const folder = await scratchIpc.dir(chatFolderOwner(session));
  setChatFolder(session, folder);
  return folder;
}

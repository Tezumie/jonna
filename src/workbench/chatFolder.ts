// The folder of the chat a command was called from (D474), for commands outside the agent
// extension that save or open something while no folder is open (a screenshot, a file the agent
// made). The agent extension owns the folders: this asks it through its command.
import type { Caller } from "../core/dispatcher/index";
import type { WorkbenchServices } from "./services";

/** The calling chat's own folder while no folder is open; null for any other caller. */
export async function chatFolderFor(
  services: WorkbenchServices,
  caller: Caller,
): Promise<string | null> {
  if (services.workspace.root.peek()) return null;
  if (caller.kind !== "agent" && caller.kind !== "acp") return null;
  if (!services.dispatcher.has("agent.chatFolder")) return null;
  const result = (await services.dispatcher
    .execute("agent.chatFolder", { session: caller.session })
    .catch(() => null)) as { folder?: string | null } | null;
  return result?.folder ?? null;
}

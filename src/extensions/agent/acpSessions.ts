// An external agent's own saved sessions (D562): listed for the open folder, opened as a chat
// (the agent replays the conversation and goes on from it), renamed in the agent's own list, and
// archived here (hidden from the list: the agent keeps them). For an agent that lists its
// sessions (ACP `session/list`; Claude Code, Codex and others do).
//
// To take this out: delete this file and its `registerAgentSessions` call in `core.ts`, and
// `acpImport` / `replaying` in `session.ts` and `acp.ts`.

import { AcpClient, type AcpHost } from "../../core/acp/client";
import type { AgentSessionInfo } from "../../core/acp/sessionUpdates";
import { agentStoreIpc, scratchIpc } from "../../core/ipc/agent";
import { startStdioProcess } from "../../core/ipc/process";
import type { DisposableStore } from "../../core/lifecycle/index";
import { samePath } from "../../core/paths/index";
import { product } from "../../core/product";
import { s } from "../../core/schema/index";
import type { WorkbenchServices } from "../../workbench/services";
import { expandArgs } from "../lsp/servers";
import { type ExternalAgentConfig, externalAgents } from "./acpAgents";
import { newId } from "./ids";
import type { SessionManager } from "./sessions";

const refuse = () => {
  throw new Error("Not available while listing sessions.");
};

/** Starts the agent for one request about its sessions, and stops it. */
async function withAgent<T>(
  services: WorkbenchServices,
  config: ExternalAgentConfig,
  run: (client: AcpClient, root: string) => Promise<T>,
): Promise<T> {
  const root = services.workspace.root.peek() ?? (await scratchIpc.dir("one-off"));
  const host: AcpHost = {
    update: () => {},
    requestPermission: async () => ({ outcome: "cancelled" }),
    readTextFile: async () => refuse(),
    writeTextFile: async () => refuse(),
    createTerminal: async () => refuse(),
    terminalOutput: () => refuse(),
    waitForTerminalExit: async () => refuse(),
    killTerminal: () => {},
    releaseTerminal: () => {},
  };
  let exited: (() => void) | null = null;
  const process = await startStdioProcess(
    `acp-sessions:${newId("o")}`,
    {
      command: config.command,
      args: expandArgs(config.args, root),
      cwd: root,
      env: config.env ?? {},
      framing: "ndjson",
    },
    { stderr: () => {}, exit: () => exited?.() },
  );
  const client = new AcpClient(process.transport, host);
  exited = () => client.connection.close("the agent exited");
  try {
    // A package runner may fetch the agent first (npx): as long as a chat's start waits.
    await client.initialize(product.nameLong, 600000);
    return await run(client, root);
  } finally {
    client.dispose();
    void process.stop().catch(() => {});
  }
}

const ARCHIVED = "agentSessionsArchived";

/** The sessions archived here, by agent: `<agent>\n<session id>` lines kept with the UI's choices. */
function archivedSet(services: WorkbenchServices): Set<string> {
  try {
    const raw = JSON.parse(services.persistence.uiChoice(ARCHIVED) ?? "[]") as unknown;
    return new Set(Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

const archiveKey = (agent: string, id: string) => `${agent}\n${id}`;

export interface ListedAgentSession extends AgentSessionInfo {
  /** The chat that is this session, when there is one. */
  chat: string | null;
  archived: boolean;
}

export function registerAgentSessions(
  sub: DisposableStore,
  services: WorkbenchServices,
  sessions: SessionManager,
): void {
  const { dispatcher, quickInput } = services;
  const agentNamed = (name: string | undefined): ExternalAgentConfig => {
    const all = externalAgents(services);
    const config = name ? all.find((a) => a.name === name) : all.length === 1 ? all[0] : undefined;
    if (!config)
      throw new Error(
        name
          ? `No external agent named ${name} (ide://agent/chatModes lists them).`
          : "Say which agent (`agent`): more than one is set up.",
      );
    return config;
  };

  /** Chats by the agent session they hold: the loaded ones, then the saved ones' meta. */
  const chatsBySession = async (): Promise<Map<string, string>> => {
    const out = new Map<string, string>();
    for (const row of await agentStoreIpc.list().catch(() => [])) {
      const id = (row.meta as { agentSession?: unknown } | undefined)?.agentSession;
      if (typeof id === "string") out.set(id, row.id);
    }
    for (const chat of sessions.all()) if (chat.acpResume) out.set(chat.acpResume.id, chat.id);
    return out;
  };

  const list = async (config: ExternalAgentConfig, everything: boolean) => {
    const folder = services.workspace.root.peek();
    const found = await withAgent(services, config, async (client) => {
      if (!client.sessions.list) throw new Error(`${config.name} doesn't list its saved sessions.`);
      return client.listSessions(everything ? null : folder);
    });
    const chats = await chatsBySession();
    const archived = archivedSet(services);
    return found
      .map(
        (x): ListedAgentSession => ({
          ...x,
          chat: chats.get(x.id) ?? null,
          archived: archived.has(archiveKey(config.name, x.id)),
        }),
      )
      .sort((a, b) => b.updatedAt - a.updatedAt);
  };

  const open = async (config: ExternalAgentConfig, id: string, cwd: string) => {
    const existing = (await chatsBySession()).get(id);
    if (existing) {
      await dispatcher.execute("agent.openThread", { session: existing });
      return { session: existing, opened: "chat" as const };
    }
    const folder = services.workspace.root.peek();
    if (!folder || (cwd && !samePath(cwd, folder)))
      throw new Error(
        cwd
          ? `That session belongs to ${cwd}: open that folder first (agent.openFolder), then open it again.`
          : "Open the session's folder first.",
      );
    const chat = sessions.get();
    chat.model.value = `acp/${config.name}`;
    chat.acpResume = { agent: config.name, id, root: folder };
    chat.acpImport = true;
    sessions.changed();
    try {
      await dispatcher.execute("agent.openThread", { session: chat.id });
      await chat.prepareExternal();
    } catch (err) {
      chat.acpImport = false;
      chat.acpResume = null;
      throw err;
    }
    if (!chat.items.length) {
      chat.acpResume = null;
      throw new Error(`${config.name} had nothing to show for that session.`);
    }
    await chat.save().catch(() => {});
    sessions.changed();
    return { session: chat.id, opened: "new" as const };
  };

  sub.add(
    dispatcher.register({
      id: "agent.agentSessions",
      title: "List an agent's saved sessions",
      category: "Agent",
      description:
        "The sessions an external agent (Claude Code, Codex…) saved itself, for the open folder, newest first: each with its id, title, folder, when it last changed, the chat that already holds it (`chat`) and whether it is archived here. They include sessions started outside the IDE (in the agent's own terminal app). `agent`: its name (needed when more than one is set up). `all`: every folder's. Starts the agent for a moment to ask it. Open one with agent.openAgentSession.",
      input: s.object({
        agent: s.string().describe("The external agent's name").optional(),
        all: s.boolean().describe("Sessions of every folder, not only the open one").optional(),
        archived: s.boolean().describe("Include the ones archived here").optional(),
      }),
      effects: ["exec"],
      agent: "discoverable",
      palette: false,
      run: async ({ agent, all, archived }) => {
        const config = agentNamed(agent);
        const found = await list(config, all === true);
        return {
          agent: config.name,
          sessions: archived ? found : found.filter((x) => !x.archived),
        };
      },
    }),
  );

  sub.add(
    dispatcher.register({
      id: "agent.openAgentSession",
      title: "Open an agent's saved session",
      category: "Agent",
      description:
        "Opens one of an external agent's own saved sessions (agent.agentSessions lists them) as a chat: the agent replays the conversation into a new chat and goes on from it with all it remembers. A session a chat already holds opens that chat. The session's folder must be the open one.",
      input: s.object({
        agent: s.string().describe("The external agent's name").optional(),
        id: s.string({ minLength: 1 }).describe("The session's id"),
        cwd: s.string().describe("The session's folder, as listed").optional(),
      }),
      effects: ["exec"],
      agent: "discoverable",
      palette: false,
      run: ({ agent, id, cwd }) => open(agentNamed(agent), id, cwd ?? ""),
    }),
  );

  sub.add(
    dispatcher.register({
      id: "agent.renameAgentSession",
      title: "Rename an agent's saved session",
      category: "Agent",
      description:
        "Renames one of an external agent's own saved sessions in the agent's list (ACP session/set_title); the chat that holds it, if any, takes the name too. Asks for the name when `title` is missing.",
      input: s.object({
        agent: s.string().describe("The external agent's name").optional(),
        id: s.string({ minLength: 1 }).describe("The session's id"),
        title: s.string({ minLength: 1 }).optional(),
      }),
      effects: ["write"],
      agent: "hidden",
      palette: false,
      run: async ({ agent, id, title }) => {
        const config = agentNamed(agent);
        const name =
          title ??
          (await quickInput.prompt({
            prompt: "Session name",
            validate: (v) => (v.trim() ? undefined : "Type a name."),
          }));
        const clean = name?.replace(/\s+/g, " ").trim().slice(0, 80);
        if (!clean) return { renamed: false };
        const renamed = await withAgent(services, config, async (client) => {
          if (!client.sessions.title) throw new Error(`${config.name} can't rename its sessions.`);
          return client.setSessionTitle(id, clean);
        });
        if (!renamed) throw new Error(`${config.name} didn't rename that session.`);
        const chat = (await chatsBySession()).get(id);
        if (chat) await dispatcher.execute("agent.renameSession", { session: chat, title: clean });
        return { renamed: true, title: clean };
      },
    }),
  );

  sub.add(
    dispatcher.register({
      id: "agent.archiveAgentSession",
      title: "Archive an agent's saved session",
      category: "Agent",
      description:
        "Hides one of an external agent's own saved sessions from the IDE's list of them (`archived: false` shows it again). Nothing is deleted: the agent keeps the session.",
      input: s.object({
        agent: s.string().describe("The external agent's name").optional(),
        id: s.string({ minLength: 1 }).describe("The session's id"),
        archived: s.boolean().describe("false: show it again").optional(),
      }),
      effects: ["write"],
      agent: "hidden",
      palette: false,
      run: async ({ agent, id, archived }) => {
        const config = agentNamed(agent);
        const set = archivedSet(services);
        const key = archiveKey(config.name, id);
        if (archived === false) set.delete(key);
        else set.add(key);
        // The newest thousand: the list is only a filter.
        services.persistence.setUiChoice(ARCHIVED, JSON.stringify([...set].slice(-1000)));
        return { archived: archived !== false };
      },
    }),
  );

  sub.add(
    dispatcher.register({
      id: "agent.browseAgentSessions",
      title: "Agent sessions…",
      category: "Agent",
      description:
        "Shows an external agent's own saved sessions for the open folder in a list (those started in the agent's terminal app too): pick one to open it as a chat, rename it or archive it. Asks which agent when more than one is set up. For agents: agent.agentSessions returns the list.",
      input: s.object({ agent: s.string().describe("The external agent's name").optional() }),
      effects: ["exec"],
      agent: "hidden",
      run: async ({ agent }) => {
        const all = externalAgents(services);
        if (!all.length) throw new Error("No external agent is set up (Settings > Agents).");
        let name = agent ?? (all.length === 1 ? all[0]?.name : undefined);
        if (!name) {
          const which = await quickInput.pick(
            all.map((a) => ({ id: a.name, label: a.name, icon: "agent" as const })),
            { placeholder: "Whose saved sessions?" },
          );
          if (!which) return null;
          name = which.id;
        }
        const config = agentNamed(name);
        const found = await list(config, false);
        const shown = found.filter((x) => !x.archived);
        const hidden = found.length - shown.length;
        if (!found.length) throw new Error(`${config.name} has no saved sessions for this folder.`);
        const picked = await quickInput.pick(
          [
            ...shown.map((x) => ({
              id: x.id,
              label: x.title || "Untitled session",
              description: `${x.updatedAt ? new Date(x.updatedAt).toLocaleString() : ""}${x.chat ? " · open as a chat" : ""}`,
              icon: "agent" as const,
            })),
            ...(hidden
              ? [{ id: "\u0000archived", label: `Archived (${hidden})…`, icon: "archive" as const }]
              : []),
          ],
          { placeholder: `${config.name}'s sessions for this folder` },
        );
        if (!picked) return null;
        if (picked.id === "\u0000archived") {
          const back = await quickInput.pick(
            found
              .filter((x) => x.archived)
              .map((x) => ({
                id: x.id,
                label: x.title || "Untitled session",
                description: x.updatedAt ? new Date(x.updatedAt).toLocaleString() : "",
              })),
            { placeholder: "Show a session in the list again" },
          );
          if (!back) return null;
          return dispatcher.execute("agent.archiveAgentSession", {
            agent: config.name,
            id: back.id,
            archived: false,
          });
        }
        const target = found.find((x) => x.id === picked.id);
        const action = await quickInput.pick(
          [
            {
              id: "open",
              label: target?.chat ? "Open its chat" : "Open as a chat",
              icon: "agent" as const,
            },
            { id: "rename", label: "Rename…", icon: "pencil" as const },
            { id: "archive", label: "Archive (hide from this list)", icon: "archive" as const },
          ],
          { placeholder: target?.title || "Session" },
        );
        if (!action) return null;
        const input = { agent: config.name, id: picked.id };
        if (action.id === "open")
          return dispatcher.execute("agent.openAgentSession", { ...input, cwd: target?.cwd ?? "" });
        if (action.id === "rename") return dispatcher.execute("agent.renameAgentSession", input);
        return dispatcher.execute("agent.archiveAgentSession", input);
      },
    }),
  );
}

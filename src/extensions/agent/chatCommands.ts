// The Chats list's commands (D124, D125): rename, pin, archive, fork, clear. A chat that isn't loaded is changed
// in its saved file, without touching when it was last active. Also agent.showMessage (a thread's
// "Show it in the conversation").
import { forkedChat, storedImageIds } from "../../core/agent/forks";
import { unsentText } from "../../core/agent/unsentText";
import { agentStoreIpc, chatFilesIpc } from "../../core/ipc/agent";
import type { DisposableStore } from "../../core/lifecycle/index";
import { s } from "../../core/schema/index";
import { confirmAction, showDialog } from "../../ui/Dialog";
import type { WorkbenchServices } from "../../workbench/services";
import { backgroundProcesses } from "./backgroundProcesses";
import { chatOrder, restoreChatOrder, setChatOrder } from "./chatOrder";
import { isThisWorkspace } from "./chatWorkspace";
import { memberInfo } from "./groupChat";
import { newId } from "./ids";
import { showMoreMenu } from "./menus";
import { forgetPrWatch } from "./prWatches";
import { updateSavedMeta } from "./sessionStore";
import type { SessionManager } from "./sessions";
import { subagentRuns } from "./subagentRuns";
import { messageReveal } from "./threadTabs";
import { helperRootOf } from "./toolRoots";

/** What a chat's commands change in its saved meta. */
interface ChatMeta {
  title?: string;
  pinned?: boolean;
  archived?: boolean;
}

export function registerChatCommands(
  sub: DisposableStore,
  services: WorkbenchServices,
  sessions: SessionManager,
): void {
  const { dispatcher, dock, quickInput, workspace } = services;
  const register: typeof dispatcher.register = (c) =>
    sub.add(dispatcher.register({ category: "Agent", ...c }));
  const sessionInput = s.string().describe("Session id (default: the active session)").optional();

  /**
   * Changes a chat's saved details (title, pinned, archived): a loaded session directly, a saved one in
   * its file — without touching when it was last active.
   */
  const updateChat = async (
    session: string | undefined,
    change: (meta: ChatMeta) => void,
  ): Promise<ChatMeta> => {
    const loaded = sessions.find(session);
    if (loaded) {
      const meta: ChatMeta = {
        title: loaded.title.peek(),
        pinned: loaded.pinned,
        archived: loaded.archived,
      };
      change(meta);
      if (meta.title) loaded.title.value = meta.title;
      loaded.pinned = meta.pinned === true;
      loaded.archived = meta.archived === true;
      await loaded.save();
      sessions.changed();
      return meta;
    }
    if (!session) throw new Error("No agent session.");
    const meta = await updateSavedMeta<ChatMeta>(session, change);
    sessions.changed();
    return meta;
  };
  const chatTitle = async (session: string | undefined): Promise<string> => {
    const loaded = sessions.find(session);
    if (loaded) return loaded.title.peek();
    const text = session ? await agentStoreIpc.load(session) : null;
    return (text && (JSON.parse(text) as { meta?: { title?: string } }).meta?.title) || "";
  };

  register({
    id: "agent.renameSession",
    title: "Rename chat…",
    description: "Renames an agent chat (asks for the name when `title` is missing).",
    input: s.object({
      session: sessionInput,
      title: s.string({ minLength: 1 }).optional(),
    }),
    effects: ["write"],
    agent: "hidden",
    run: async ({ session, title }) => {
      const name =
        title ??
        (await quickInput.prompt({
          prompt: "Chat name",
          value: await chatTitle(session),
          validate: (v) => (v.trim() ? undefined : "Type a name."),
        }));
      const clean = name?.replace(/\s+/g, " ").trim().slice(0, 80);
      if (!clean) return { renamed: false };
      await updateChat(session, (m) => {
        m.title = clean;
      });
      return { renamed: true, title: clean };
    },
  });

  restoreChatOrder(services);
  register({
    id: "agent.orderChats",
    title: "Order chats",
    description:
      'Arranges the Chats list as dragging does: `folders` (folder paths in list order, "" for chats without a folder), or one `folder` with its `chats` (session ids in list order). What isn\'t named stays first, newest first. `reset: true` puts everything back by latest activity. ide://agent/chatOrder has the order.',
    input: s.object({
      folders: s.array(s.string()).optional(),
      folder: s.string().optional(),
      chats: s.array(s.string()).optional(),
      reset: s.boolean().optional(),
    }),
    effects: ["write"],
    agent: "hidden",
    palette: false,
    run: (change) => setChatOrder(services, change),
  });
  sub.add(
    services.state.register("ide://agent/chatOrder", {
      description:
        "The Chats list as the user arranged it (D513): `folders` (paths in list order) and `chats` (each folder's session ids in list order). Empty when the list is by latest activity.",
      get: () => chatOrder.peek(),
    }),
  );

  register({
    id: "agent.pinSession",
    title: "Pin chat",
    description:
      "Pins an agent chat to the top of the Chats list (`pinned: false` unpins; default: toggles).",
    input: s.object({ session: sessionInput, pinned: s.boolean().optional() }),
    effects: ["write"],
    agent: "hidden",
    run: async ({ session, pinned }) => {
      const meta = await updateChat(session, (m) => {
        m.pinned = pinned ?? !m.pinned;
        if (!m.pinned) delete m.pinned;
      });
      return { pinned: meta.pinned === true };
    },
  });

  register({
    id: "agent.archiveSession",
    title: "Archive chat",
    description:
      "Archives an agent chat: out of its folder's list, under Archived in the Chats view (`archived: false` restores it; default: toggles). Archiving unpins it.",
    input: s.object({ session: sessionInput, archived: s.boolean().optional() }),
    effects: ["write"],
    agent: "hidden",
    run: async ({ session, archived }) => {
      const meta = await updateChat(session, (m) => {
        m.archived = archived ?? !m.archived;
        if (m.archived) delete m.pinned;
        else delete m.archived;
      });
      return { archived: meta.archived === true };
    },
  });

  register({
    id: "agent.chatMenu",
    title: "Chat actions…",
    description:
      "Opens a chat's menu of actions (new session, sessions, checkpoints, export, rename, delete…): what the ⋯ button beside the chat's tabs opens (D426). `x` / `y`: where (default: the middle of the window).",
    input: s.object({
      session: sessionInput,
      x: s.number().optional(),
      y: s.number().optional(),
    }),
    effects: [],
    agent: "hidden",
    palette: false,
    run: ({ session, x, y }) => {
      const target = sessions.require(session);
      showMoreMenu(services, target, {
        x: x ?? Math.round(window.innerWidth / 2),
        y: y ?? Math.round(window.innerHeight / 3),
      });
      return { session: target.id };
    },
  });

  register({
    id: "agent.forkSession",
    title: "Fork chat",
    description:
      "Starts a new chat from a point in an agent chat (D422): copies the conversation up to and including `item` (the id of a message in ide://agent/session; default: all of it; one of the user's own messages: the conversation before it, with that message in the new chat's box to change and send) into a new chat (\"… (fork)\") and opens it. The original stays as it is and the two go on separately; the Chats list shows the fork under it. `agent` hands the fork to another agent (a name as agent.handoff takes: the name of an agent, `agent`, `plan` or `ask`). Edits waiting for review stay with the original. `side`: a side chat (D493), opened beside the original for a question about that answer, so the original isn't led off its work.",
    input: s.object({
      session: sessionInput,
      item: s.string().describe("Fork from this message (default: the whole chat)").optional(),
      agent: s.string().describe("Hand the fork to this agent").optional(),
      side: s.boolean().describe("Open it beside the chat, as a side chat").optional(),
    }),
    effects: ["write"],
    agent: "hidden",
    run: async ({ session, item, agent, side }, ctx) => {
      const loaded = sessions.find(session);
      const id = loaded?.id ?? session;
      if (!id) throw new Error("No agent session.");
      // Before anything is saved: a name nobody has would leave a fork behind and an error.
      const to = agent?.trim();
      if (to && to !== "plan" && to !== "ask" && !memberInfo(to).known)
        throw new Error(`No agent named ${to} (ide://agent/chatModes lists them).`);
      if (loaded) await loaded.save();
      const text = await agentStoreIpc.load(id);
      if (!text) throw new Error("That chat has nothing to fork yet.");
      const saved = JSON.parse(text) as Record<string, unknown>;
      // From one of the user's own messages (D493): the conversation before it, with the message
      // in the fork's box to change and send (an unanswered message would end the fork).
      const from =
        item !== undefined && Array.isArray(saved.items)
          ? (saved.items as { id?: unknown; type?: unknown; text?: unknown }[]).find(
              (i) => i?.id === item,
            )
          : undefined;
      const own = from?.type === "user" && typeof from.text === "string" ? from.text : null;
      const copy = forkedChat(saved, {
        from: id,
        now: Date.now(),
        ...(item !== undefined && { item }),
        ...(side && { side }),
        ...(own !== null && { before: true }),
      });
      if (!copy) throw new Error(`That chat has no message ${item}.`);
      // An external agent that can fork its own session does (D562): the fork's agent then
      // remembers the conversation itself, up to the same message, where before it started
      // anew with a recap. Not when the fork goes to another agent, nor mid-turn.
      const external = loaded?.external;
      if (
        external &&
        !to &&
        !external.scratch &&
        loaded.status.peek() === "idle" &&
        loaded.model.peek() === `acp/${external.config.name}`
      ) {
        const all = Array.isArray(saved.items)
          ? (saved.items as { id?: unknown; type?: unknown }[])
          : [];
        const at = item === undefined ? -1 : all.findIndex((i) => i?.id === item);
        // What the fork leaves out starts at the next message of the user's.
        const next =
          item === undefined
            ? undefined
            : all.find((i, n) => i?.type === "user" && (own !== null ? n >= at : n > at));
        const before = typeof next?.id === "string" ? next.id : null;
        const ref = await external.forkAt(before).catch(() => null);
        if (ref) {
          copy.acpResume = ref;
          copy.meta = { ...(copy.meta as Record<string, unknown>), agentSession: ref.id };
        }
      }
      const fork = newId("s");
      await agentStoreIpc.save(fork, JSON.stringify(copy));
      // Its images whole, not only their previews (D381: they're kept by chat).
      for (const image of storedImageIds(copy.items)) {
        const data = await agentStoreIpc.mediaGet(id, image).catch(() => null);
        if (data) await agentStoreIpc.mediaPut(fork, image, data).catch(() => {});
      }
      // And its own copies of the files attached to it (D485).
      await chatFilesIpc.copyAll(id, fork).catch(() => {});
      sessions.changed();
      await ctx.execute("agent.openThread", { session: fork, ...(side && { side: true }) });
      // Handed over in the fork: the original keeps its agent.
      if (to) await ctx.execute("agent.handoff", { session: fork, to });
      if (own) await ctx.execute("agent.compose", { session: fork, text: own });
      return { session: fork, forkOf: id, ...(side && { side: true }) };
    },
  });

  register({
    id: "agent.clearChats",
    title: "Clear chats…",
    description:
      'Deletes saved agent chats: `scope` "folder" (the open folder\'s) or "all". Chats that are still running are kept. Asks first when run by the user.',
    input: s.object({
      scope: s
        .enum(["folder", "all"] as const)
        .describe("Which chats (asked when missing)")
        .optional(),
    }),
    effects: ["destructive"],
    agent: "hidden",
    run: async ({ scope }, ctx) => {
      const root = workspace.root.peek();
      const saved = await agentStoreIpc.list();
      // This window's chats (D251: its folder, or its multi-root workspace).
      const inFolder = (r: (typeof saved)[number]) =>
        isThisWorkspace(services, ((r.meta ?? {}) as { workspace?: string | null }).workspace);
      let which = scope;
      if (!which) {
        const here = root ? saved.filter(inFolder).length : 0;
        which = await showDialog<"folder" | "all" | undefined>({
          title: "Clear chats?",
          message: `Deletes ${saved.length === 1 ? "the saved chat" : `all ${saved.length} saved chats`} and their checkpoints${here ? `, or only the ${here} from this folder` : ""}. Running chats are kept.\n\nThis can't be undone.`,
          actions: [
            { label: "Cancel", value: undefined },
            ...(here && here < saved.length
              ? [{ label: "This folder's", value: "folder" as const }]
              : []),
            { label: "Delete all", value: "all" as const, variant: "danger" as const },
          ],
          cancelValue: undefined,
        });
        if (!which) return { deleted: 0 };
      } else if (
        ctx.caller.kind === "user" &&
        !(await confirmAction("Clear chats?", "This can't be undone.", "Delete", true))
      )
        return { deleted: 0 };
      const running = new Set(
        sessions
          .all()
          .filter((sess) => sess.status.peek() !== "idle")
          .map((sess) => sess.id),
      );
      let deleted = 0;
      for (const r of saved) {
        if (running.has(r.id) || (which === "folder" && !inFolder(r))) continue;
        sessions.find(r.id)?.markDeleted();
        // Its dev servers and watchers go with it, as with Delete chat (D201).
        backgroundProcesses.killSession(r.id);
        subagentRuns.forgetSession(r.id);
        forgetPrWatch(r.id);
        for (const t of dock.tabs("agent"))
          if ((t.viewState as { session?: string } | null)?.session === r.id)
            await dock.closeTab(t.id, true);
        sessions.forget(r.id);
        // After its tabs closed (D558): a box going away keeps its text.
        unsentText.forget(r.id);
        await agentStoreIpc.delete(r.id).catch(() => {});
        deleted++;
      }
      sessions.changed();
      return { deleted, kept: running.size };
    },
  });

  /** The folder a chat belongs to: the loaded session's, else its saved file's. */
  const folderOf = async (session: string | undefined): Promise<string | null> => {
    const loaded = sessions.find(session);
    if (loaded) return loaded.folder.peek();
    const text = session ? await agentStoreIpc.load(session) : null;
    return (
      (text && (JSON.parse(text) as { meta?: { workspace?: string } }).meta?.workspace) || null
    );
  };

  register({
    id: "agent.openChatFolder",
    title: "Open the chat's folder",
    description:
      "Opens the folder (or multi-root workspace file) an agent chat was started in as the workspace, then shows the chat there (its tools work on that project).",
    input: s.object({ session: sessionInput }),
    effects: [],
    agent: "hidden",
    run: async ({ session }, ctx) => {
      const id = sessions.find(session)?.id ?? session;
      const folder = await folderOf(id);
      if (!id || !folder) throw new Error("This chat isn't tied to a folder.");
      if (!isThisWorkspace(services, folder)) {
        await ctx.execute("workspace.openFolder", { path: folder });
        if (!isThisWorkspace(services, folder)) return { opened: false };
      }
      await ctx.execute("agent.openSession", { session: id });
      return { opened: true, folder };
    },
  });

  register({
    id: "agent.showMessage",
    title: "Show message in its conversation",
    description:
      "Opens the conversation `session` (a channel's, a direct message or a chat) and scrolls message `item` into view, highlighted for a moment: a thread's \"Show it in the conversation\".",
    input: s.object({
      session: s.string().describe("The conversation's session id"),
      item: s.string().describe("The message's item id"),
    }),
    effects: [],
    agent: "hidden",
    run: async ({ session, item }, ctx) => {
      // Asked first, so a view made by opening the tab finds it too.
      messageReveal.value = { session, item, at: Date.now() };
      await ctx.execute("agent.openThread", { session });
      return { session, item };
    },
  });

  register({
    id: "agent.restartAgent",
    title: "Restart this chat's agent",
    description:
      "Starts an external agent's process (Claude Code, Codex…) over for this chat, so it reads its own configuration again: MCP servers added to it, settings, a sign-in. The chat stays, and the agent picks its session up where it can (else it gets the conversation so far). Called by the agent itself, or while it works, it happens when the turn ends: say so and ask the user to send the next message. Not needed for connectors added in the IDE (agent.addMcpServer): those work at once.",
    input: s.object({ session: sessionInput }),
    effects: [],
    run: async ({ session }, ctx) => {
      const { caller } = ctx;
      const own = caller.kind === "agent" || caller.kind === "acp" ? caller.session : undefined;
      const sess = sessions.require(session ?? own);
      if (!sess.model.peek()?.startsWith("acp/"))
        throw new Error(
          "This chat's agent is the IDE's own: there's nothing to restart, and connectors added in the IDE work from its next step.",
        );
      if (sess.status.peek() !== "idle") {
        sess.restartExternal = true;
        return {
          restarted: false,
          note: "It starts over when this turn ends: finish your answer and tell the user their next message reaches the restarted agent.",
        };
      }
      const external = sess.external;
      sess.external = undefined;
      await external?.stop().catch(() => {});
      return { restarted: true };
    },
  });

  register({
    id: "agent.moveChatHere",
    title: "Continue chat in this folder",
    description:
      "Ties an agent chat that was started in another folder, or with no folder open, to the folder open in this window: it's listed with this folder's chats and its tools work here (the chat's \"Continue here\"). Without `session`, the chat calling. To move a chat to a folder that isn't open yet: agent.openFolder.",
    input: s.object({ session: sessionInput }),
    effects: ["write"],
    when: "workspaceOpen",
    run: async ({ session }, ctx) => {
      const { caller } = ctx;
      // An agent's own chat when it names none (the active one may be another).
      const own = caller.kind === "agent" || caller.kind === "acp" ? caller.session : undefined;
      const sess = sessions.require(session ?? own);
      if (helperRootOf(sess.id))
        throw new Error("This chat works in its own worktree: it can't move to the open folder.");
      if (isThisWorkspace(services, sess.folder.peek()))
        return { folder: sess.folder.peek(), moved: false };
      sess.moveToOpenFolder();
      sessions.changed();
      return { folder: sess.folder.peek(), moved: true };
    },
  });
}

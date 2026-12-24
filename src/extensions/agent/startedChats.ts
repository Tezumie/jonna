// Chats an agent starts (D550; the texts and rules are in core/agent/startedChats.ts): start_chat
// opens a new chat that works on a brief at once (with this chat's agent, another of the user's
// agents or an external agent; in a worktree of its own when asked), and each time that chat
// finishes work its starter gave it, its report comes back here as a message the starter's agent
// carries on from. read_chat reads what a chat said; stop_chat stops one this chat started.
// list_chats marks the chats this one started, and message_chat to one of them brings a report
// back without notify_when_idle (chatMessaging.ts, which registers these with its own). The
// IDE's own agent has them as tools; an external agent through agent.useTool (lentTools.ts).
// Command: agent.startedChats; state: ide://agent/startedChats.

import { chatAgentOf, SendLimiter } from "../../core/agent/chatMessages";
import { findCustomMode } from "../../core/agent/chatModes";
import { transcript } from "../../core/agent/compact";
import type { Item } from "../../core/agent/conversation";
import { forkBudget, forkTranscript } from "../../core/agent/fork";
import { beforeCall } from "../../core/agent/handOff";
import {
  chatTail,
  HANDOVER_WORK_MAX,
  MAX_STARTED_WORKING,
  MAX_STARTS,
  parseStartChat,
  readCount,
  START_TITLE_MAX,
  START_WINDOW_MS,
  startChatResult,
  startedChatContext,
  startedChatMessage,
  startedChats,
  starterOf,
  taskHandover,
} from "../../core/agent/startedChats";
import type { DisposableStore } from "../../core/lifecycle/index";
import { s } from "../../core/schema/index";
import type { WorkbenchServices } from "../../workbench/services";
import { externalAgents } from "./acpAgents";
import { ensureChatFolder } from "./chatFolder";
import { chatWorktrees } from "./chatWorktrees";
import { customModes } from "./customModes";
import { newId } from "./ids";
import type { AgentSession } from "./session";
import { flushReports } from "./sessionSubagents";
import type { SessionManager } from "./sessions";
import { subagentRuns } from "./subagentRuns";
import { helperRootOf } from "./toolRoots";
import type { AgentTool } from "./tools";

export interface StartedChatDeps {
  services: WorkbenchServices;
  sessions: SessionManager;
  /** A report in `from` when `to` has taken the message and gone idle (chatMessaging.ts). */
  watchReport(from: AgentSession, to: AgentSession, messageId: string): void;
  /** Whether `id` is one of this folder's chats (saved or loaded), and its title. */
  chatTitle(id: string): Promise<string | null>;
}

/** Who answers in a chat, in words: its agent, or the external agent it runs on. */
export function agentLabel(session: AgentSession): string {
  const model = session.model.peek();
  if (model?.startsWith("acp/")) return model.slice(4);
  return chatAgentOf({ mode: session.chatMode.peek(), members: session.members.peek() });
}

type Who = { label: string; apply(next: AgentSession): void } | { error: string };

/** The agent a new chat gets: the starter's own, or the one named. */
function whoWorks(services: WorkbenchServices, from: AgentSession, named?: string): Who {
  if (!named)
    return {
      label: agentLabel(from),
      // The same agent and model carry on.
      apply: (next) => {
        next.setAgent(from.chatMode.peek());
        if (from.model.peek()) next.model.value = from.model.peek();
      },
    };
  const want = named.toLowerCase();
  // The main agent as set up (sessions.get gave the new chat its model already).
  if (want === "agent" || want === "main") return { label: "agent", apply: () => {} };
  const external = externalAgents(services).find((a) => a.name.toLowerCase() === want);
  if (external)
    return {
      label: external.name,
      apply: (next) => {
        next.model.value = `acp/${external.name}`;
      },
    };
  const mine = customModes.peek().find((m) => m.name.toLowerCase() === want);
  if (mine && findCustomMode(customModes.peek(), `custom:${mine.name}`))
    return { label: mine.name, apply: (next) => next.setAgent(`custom:${mine.name}`) };
  const known = [
    "agent",
    ...customModes.peek().map((m) => m.name),
    ...externalAgents(services).map((a) => a.name),
  ];
  return { error: `No agent named "${named}". There are: ${known.join(", ")}.` };
}

const statusWord = (session: AgentSession | undefined) => {
  const status = session?.status.peek();
  return status === "running" ? "working" : status === "waiting" ? "waiting for the user" : "idle";
};

/**
 * A background subagent of chat `session` whose task a chat takes over (D556): the brief the
 * chat gets, and `stop` for when the chat starts. One only its own agent can stop (an external
 * agent's subagent) can be taken over once it has ended.
 */
function takeTask(
  session: string,
  id: string,
): { title: string; brief: string; stop(): void } | { error: string } {
  const run = subagentRuns.get(id);
  if (!run || run.session !== session)
    return {
      error: `this chat has no background subagent "${id}" (ide://agent/background lists them).`,
    };
  if (run.chat)
    return {
      error: `"${run.title}" already works in a chat of its own (${run.chat}): open that one.`,
    };
  const running = run.status === "running";
  if (running && run.stoppable === false)
    return {
      error: `"${run.title}" is run by the agent itself and can't be stopped from here: move it into a chat once it has ended.`,
    };
  return {
    title: run.title.slice(0, START_TITLE_MAX),
    brief: taskHandover(run, transcript(run.items, HANDOVER_WORK_MAX * 2), running),
    stop: () => {
      if (run.status === "running") run.stop();
    },
  };
}

function startTool(deps: StartedChatDeps, granted: Set<string>, limiter: SendLimiter): AgentTool {
  const { services, sessions } = deps;
  return {
    spec: {
      name: "start_chat",
      description:
        "Start a new chat that works on a task of its own, at once, while you go on here. Its agent sees only your brief (and, with context \"fork\", this conversation so far), so write the brief to stand alone: the goal, the files or area, what you already ruled out, what done looks like. When it finishes, its report comes to you here as a message and you carry on from it: don't wait or poll. A chat is the exception, not the way to do things in parallel: work that runs beside you (a search, a check, a review, two pieces done at the same time, \"in the background\") is a subagent's job, delegated in the background, and it reports to you the same way without opening anything for the user. Start a chat only when the user asked for a chat or session by name, or when the work is a task of its own that they will want to open, follow and steer apart from this conversation and that ends in something of its own (another feature, a branch or worktree of its own, a long job that outlives this conversation). When unsure, use a subagent; a subagent's task can still be moved into a chat later (task). agent: who works there (one of the user's agents, an external agent such as Codex, or \"agent\" for the main one; default: the same as here). worktree: true gives it a branch and folder of its own, for work that changes the same files as yours or another chat's. The user is asked the first time this chat starts another. Its agent works under its own permissions: never use this to get something done that the user denied or that this chat can't do.",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "The task, under 60 characters." },
          brief: { type: "string", description: "The task, written to stand alone." },
          context: {
            type: "string",
            enum: ["fresh", "fork"],
            description:
              "fresh (default): the brief alone. fork: this conversation goes along as background.",
          },
          agent: { type: "string", description: "Who works there (default: the same as here)" },
          worktree: {
            type: "boolean",
            description: "Give it a git worktree of its own (default false)",
          },
          task: {
            type: "string",
            description:
              "A background subagent of this chat (its run id) whose task the new chat takes over: it is stopped if it runs, and the chat gets its task and what it did so far. brief is then optional (what to add).",
          },
        },
        required: ["title"],
      },
    },
    // It starts work that edits files: offered in Agent mode only.
    readOnly: false,
    concurrent: false,
    verb: "Started chat",
    target: (a) => String(a.title ?? ""),
    async run(args, host, itemId) {
      const from = sessions.find(host.session);
      if (!from) return { result: "Error: this chat isn't loaded.", isError: true };
      // A subagent's task moved into the chat (D556): its brief and its work so far.
      const taskId = typeof args.task === "string" ? args.task.trim() : "";
      const taken = taskId ? takeTask(from.id, taskId) : null;
      if (taken && "error" in taken) return { result: `Error: ${taken.error}`, isError: true };
      const extra = typeof args.brief === "string" ? args.brief.trim() : "";
      const r = parseStartChat(
        taken ? { ...args, brief: extra ? `${taken.brief}\n\nAlso: ${extra}` : taken.brief } : args,
      );
      if ("error" in r) return { result: `Error: ${r.error}`, isError: true };
      const { start } = r;
      // A helper's chat works in its own worktree: a new chat would work in the window's folder.
      if (helperRootOf(host.session))
        return {
          result: "Error: a helper in its own worktree can't start chats; finish or report back.",
          isError: true,
        };
      // One level: a chat that was started for a task does the task (two agents can't keep
      // starting chats for each other).
      const starter = starterOf(from.items);
      if (starter)
        return {
          result: `Error: this chat was started by chat "${starter.title}" for a task, so it can't start chats of its own. Do the task here (a subagent can help), or report back what should be started.`,
          isError: true,
        };
      const working = startedChats(from.items).filter(
        (id) => sessions.find(id)?.status.peek() === "running",
      );
      if (working.length >= MAX_STARTED_WORKING)
        return {
          result: `Error: ${working.length} chats this one started are working now (the most at once). Wait for a report, or stop one (stop_chat).`,
          isError: true,
        };
      const who = whoWorks(services, from, start.agent);
      if ("error" in who) return { result: `Error: ${who.error}`, isError: true };
      if (!granted.has(from.id)) {
        const answer = await host.ask({
          title: `Start chat "${start.title}"`,
          heading: "Start a new chat",
          detail: `Its agent (${who.label}) starts working on this at once${start.worktree ? ", in a git worktree of its own" : ""}, using the model, and reports back here (asked once per chat that starts others).`,
          code: start.brief.slice(0, 600),
          kind: "agent",
        });
        if (answer === "deny")
          return {
            result: "The user declined starting this chat. Don't try another way around it.",
            denied: true,
            summary: "denied",
          };
        granted.add(from.id);
      }
      if (!limiter.take(from.id, Date.now()))
        return {
          result:
            "Error: this chat has started too many chats in the last ten minutes. Wait, or ask the user.",
          isError: true,
        };
      // Stopped only now, once the chat is sure to start.
      if (taken) taken.stop();
      const next = sessions.get();
      next.title.value = start.title;
      who.apply(next);
      let worktree: { branch: string; folder: string } | undefined;
      if (start.worktree) {
        const entered = await (sessions.enterWorktree?.(next.id) ??
          Promise.resolve({
            result: "Error: worktrees aren't available in this window.",
            isError: true,
          }));
        const w = chatWorktrees.peek().get(next.id);
        if (entered.isError || !w) {
          sessions.forget(next.id);
          return {
            result: `${entered.result} The chat wasn't started: start it without worktree, or fix that first.`,
            isError: true,
          };
        }
        worktree = { branch: w.branch, folder: w.folder };
      }
      sessions.changed();
      const me = { id: from.id, title: from.title.peek() };
      const context =
        start.context === "fork"
          ? startedChatContext(
              me,
              forkTranscript(
                beforeCall(from.items, itemId),
                forkBudget(from.usage.peek()?.limit ?? null),
              ).text,
            )
          : null;
      // No folder open: the chat works in its own (D474), there before its first tool runs.
      await ensureChatFolder(services, next.id).catch(() => null);
      // As a message from this chat (the user sees who asked), in a turn of its own.
      const item: Item = {
        type: "user",
        id: newId("u"),
        text: startedChatMessage(me, start.brief, worktree),
        auto: "chat",
        ...(context && { context: [context] }),
      };
      next.reports.push(item);
      flushReports(next);
      deps.watchReport(from, next, item.id);
      return {
        result: startChatResult({ id: next.id, title: start.title, agent: who.label }, worktree),
        summary: "started",
        // The card's link: the new chat (core/agent/startedChats.ts startedChatOf).
        detail: next.id,
      };
    },
  };
}

function stopTool({ sessions }: StartedChatDeps): AgentTool {
  return {
    spec: {
      name: "stop_chat",
      description:
        "Stop the work in a chat this chat started (start_chat, a handed-off or proposed task): its turn ends where it is, and what it changed stays. Only for chats this one started; another chat is the user's to stop.",
      parameters: {
        type: "object",
        properties: { chat: { type: "string", description: "The chat's id" } },
        required: ["chat"],
      },
    },
    readOnly: false,
    concurrent: false,
    verb: "Stopped chat",
    target: (a) => String(a.chat ?? ""),
    async run(args, host) {
      const id = typeof args.chat === "string" ? args.chat.trim() : "";
      const from = sessions.find(host.session);
      if (!id || !from) return { result: 'Error: give "chat" (its id).', isError: true };
      if (!startedChats(from.items).includes(id))
        return {
          result: `Error: this chat didn't start "${id}". It can stop only the chats it started (list_chats marks them).`,
          isError: true,
        };
      const target = sessions.find(id);
      if (!target || target.deleted || target.status.peek() === "idle")
        return { result: `Chat "${id}" isn't working: nothing to stop.`, summary: "idle" };
      const title = target.title.peek();
      target.stop("stopped by the chat that started it");
      return { result: `Stopped chat "${title}" (${id}).`, summary: `stopped ${title}` };
    },
  };
}

function readTool(deps: StartedChatDeps): AgentTool {
  const { sessions } = deps;
  return {
    spec: {
      name: "read_chat",
      description:
        "Read what was said in another of the user's chats in this folder (its id from list_chats, or a chat you started): its newest messages and answers, oldest first, without its tools' output. Use it to see a started chat's whole report, or where a chat stands before messaging it.",
      parameters: {
        type: "object",
        properties: {
          chat: { type: "string", description: "The chat's id" },
          messages: { type: "number", description: "How many of the newest (default 6, most 30)" },
        },
        required: ["chat"],
      },
    },
    readOnly: true,
    verb: "Read chat",
    target: (a) => String(a.chat ?? ""),
    async run(args, host) {
      const id = typeof args.chat === "string" ? args.chat.trim() : "";
      if (!id) return { result: 'Error: give "chat" (its id).', isError: true };
      if (id === host.session) return { result: "Error: that's this chat.", isError: true };
      const known = sessions.find(id) ? "" : await deps.chatTitle(id);
      if (known === null)
        return {
          result: `Error: no chat "${id}" in this folder (list_chats lists them).`,
          isError: true,
        };
      const target = sessions.find(id) ?? sessions.get(id);
      await target.loaded();
      if (target.deleted) return { result: `Error: chat "${id}" was deleted.`, isError: true };
      const tail = chatTail(target.items, readCount(args.messages));
      return {
        result: `Chat "${target.title.peek()}" (${id}) · ${agentLabel(target)} · ${statusWord(target)}\n\n${tail || "Nothing was said in it yet."}`,
        summary: target.title.peek(),
      };
    },
  };
}

/** The chats `session` started and the chat that started it, as they are now. */
async function linksOf(
  sessions: SessionManager,
  session: AgentSession,
  savedTitle: (id: string) => Promise<string | null>,
) {
  const chats = [];
  for (const id of startedChats(session.items)) {
    const chat = sessions.find(id);
    chats.push({
      id,
      // Not loaded in this window (closed since): nothing runs in it here; its saved title.
      title: chat?.title.peek() ?? (await savedTitle(id).catch(() => null)),
      agent: chat ? agentLabel(chat) : null,
      status: chat?.deleted ? "deleted" : statusWord(chat),
    });
  }
  return { session: session.id, startedBy: starterOf(session.items), chats };
}

/** The tools, the command and the state path (called by chatMessaging.ts with its watcher). */
export function registerStartedChats(sub: DisposableStore, deps: StartedChatDeps): AgentTool[] {
  const { services, sessions } = deps;
  /** Chats the user allowed to start others, for this window's life. */
  const granted = new Set<string>();
  const limiter = new SendLimiter(MAX_STARTS, START_WINDOW_MS);
  sub.add(
    services.dispatcher.register({
      id: "agent.startedChats",
      title: "Chats this chat started",
      category: "Agent",
      description:
        "The chats a chat's agent started (start_chat, a handed-off or proposed task, D550), each with its title, agent and whether it is working, waiting for the user or idle, and the chat that started this one, if any. `session`: the chat (default the active one). Open one with agent.openThread.",
      input: s.object({ session: s.string().optional() }),
      effects: [],
      agent: "discoverable",
      palette: false,
      // An agent asking means its own chat.
      run: ({ session }, ctx) =>
        linksOf(
          sessions,
          sessions.require(
            session ??
              ((ctx.caller.kind === "agent" || ctx.caller.kind === "acp") && ctx.caller.session
                ? ctx.caller.session
                : undefined),
          ),
          deps.chatTitle,
        ),
    }),
  );
  sub.add(
    services.dispatcher.register({
      id: "agent.taskToChat",
      title: "Continue a background task in a chat",
      category: "Agent",
      description:
        "Moves a background subagent's task into a chat of its own (D556; \"Continue in a chat\" in a background task's menu): a running one is stopped, and a new chat with the same agent as `session` gets its task and what it did so far, starts working, opens beside the chat, and reports back to it when done. `task`: the subagent run's id (ide://agent/background). Not for one that already works in a chat, nor for a running one only its own agent can stop.",
      input: s.object({
        session: s
          .string()
          .describe("The chat the task belongs to (default: the active one)")
          .optional(),
        task: s.string(),
      }),
      effects: ["exec"],
      agent: "hidden",
      palette: false,
      run: async ({ session, task }, ctx) => {
        const from = sessions.require(session);
        const taken = takeTask(from.id, task);
        if ("error" in taken)
          throw new Error(taken.error.charAt(0).toUpperCase() + taken.error.slice(1));
        const who = whoWorks(services, from, undefined);
        if ("error" in who) throw new Error(who.error);
        taken.stop();
        const next = sessions.get();
        next.title.value = taken.title;
        who.apply(next);
        sessions.changed();
        await ensureChatFolder(services, next.id).catch(() => null);
        const item: Item = {
          type: "user",
          id: newId("u"),
          text: startedChatMessage({ id: from.id, title: from.title.peek() }, taken.brief),
          auto: "chat",
        };
        next.reports.push(item);
        flushReports(next);
        deps.watchReport(from, next, item.id);
        await ctx.execute("agent.openThread", { session: next.id, side: true }).catch(() => null);
        return { session: next.id, title: taken.title };
      },
    }),
  );
  sub.add(
    services.state.register("ide://agent/startedChats", {
      description:
        "Chats started by an agent in another chat (D550): for each loaded chat that started some, or was started by one, `startedBy` { id, title } and `chats` [{ id, title, agent, status }].",
      get: async () => {
        const links = [];
        for (const c of sessions.all())
          if (!c.deleted) links.push(await linksOf(sessions, c, deps.chatTitle));
        return { chats: links.filter((l) => l.startedBy || l.chats.length) };
      },
    }),
  );
  return [startTool(deps, granted, limiter), stopTool(deps), readTool(deps)];
}

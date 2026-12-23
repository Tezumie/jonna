// One of the user's agents does a task for a chat, privately (D537): `agent.askAgent` and the
// built-in agent's `ask_agent` tool. The agent works in a chat of its own, on its own model (an
// external agent such as Codex included), and its last answer comes back as the result; unlike
// hand_off / agent.inviteAgent, nothing of it is said in the asking chat. A subagent whose model
// is an external agent runs the same way (the IDE's loop can't run on one). The run shows in the
// asking chat's Background tasks, with its conversation, and can be stopped there.
//
// A run that outlasts the wait (or is asked for in the background) reports later as a message,
// like a background subagent.

import { customModeId, findCustomMode } from "../../core/agent/chatModes";
import { MAIN_MEMBER } from "../../core/agent/groupChat";
import { agentLabel, isSubagent, type SubagentDef } from "../../core/agent/subagents";
import type { DisposableStore } from "../../core/lifecycle/index";
import { effect } from "../../core/reactive/index";
import { s } from "../../core/schema/index";
import type { WorkbenchServices } from "../../workbench/services";
import { agentFor } from "./acpOneShot";
import { agentFiles } from "./agentManage";
import { ensureChatFolder, shareChatFolder } from "./chatFolder";
import { customModes } from "./customModes";
import { newId } from "./ids";
import { mainAgent } from "./mainAgent";
import type { AgentSession } from "./session";
import { deliverReport } from "./sessionSubagents";
import type { SessionManager } from "./sessions";
import type { ChatMode } from "./sessionTypes";
import { subagentRuns } from "./subagentRuns";
import { type SubagentRegistry, subagentEnabled, subagentModel } from "./subagents";
import { showThreadTab } from "./threadTabs";
import type { AgentTool } from "./tools";

/** How long a call waits for the answer before the run goes on in the background. */
const WAIT_MS = 8 * 60_000;
/** A report's cap, as a subagent's. */
const REPORT_CHARS = 12_000;
/** An agent asked by an agent that was itself asked: this deep, no further. */
const MAX_DEPTH = 2;

/** Chats that are a run (the asked agent's own chat) → how deep, and who asked. */
const runChats = new Map<string, { depth: number; from: string }>();

export interface AgentRunResult {
  /** The asked agent's last answer; empty while it still works (`background`). */
  report: string;
  /** Its own chat, which the user can open. */
  session: string;
  /** Its id in the asking chat's Background tasks. */
  run: string;
  agent: string;
  /** True when the report comes later, as a message to the asking chat. */
  background: boolean;
}

interface RunDeps {
  services: WorkbenchServices;
  sessions: SessionManager;
  registry: SubagentRegistry;
}

/** What `name` names for a run: one of the user's agents that is on, or a subagent on an external agent. */
function runnable(deps: RunDeps, name: string): SubagentDef {
  const { registry, services } = deps;
  const def = registry.get(name);
  const agents = registry
    .agents()
    .filter((d) => subagentEnabled(services, d.name))
    .map((d) => (agentLabel(d) !== d.name ? `${agentLabel(d)} (${d.name})` : d.name));
  if (!def)
    throw new Error(`No agent named ${name}. Agents to ask: ${agents.join(", ") || "none"}.`);
  if (!subagentEnabled(services, def.name))
    throw new Error(`${agentLabel(def)} is switched off (Customize, Agents).`);
  if (isSubagent(def) && !subagentModel(services, def)?.startsWith("acp/"))
    throw new Error(
      `${def.name} is a subagent on one of the IDE's models: the delegate tool runs it. Agents to ask: ${agents.join(", ") || "none"}.`,
    );
  return def;
}

const lastAnswer = (session: AgentSession): string => {
  for (let i = session.items.length - 1; i >= 0; i--) {
    const item = session.items[i];
    if (item?.type === "assistant" && item.text.trim()) return item.text.trim();
  }
  return "";
};

/** Who asks, as the asked agent is told. */
function askerName(from: AgentSession | null): string {
  if (!from) return "the user";
  const mode = findCustomMode(customModes.peek(), from.chatMode.peek());
  return mode?.agent?.label ?? mainAgent.peek().label;
}

async function taskMessage(
  deps: RunDeps,
  from: AgentSession | null,
  def: SubagentDef,
  task: string,
  withInstructions: boolean,
): Promise<string> {
  const root =
    from?.workspaceRoot ??
    deps.services.workspace.root.peek() ??
    (from ? await ensureChatFolder(deps.services, from.id).catch(() => null) : null);
  return [
    `${askerName(from)} asks you to do a task${from ? ` for the chat "${from.title.peek() || "Untitled"}"` : ""}. You work on your own: nobody reads this chat while you do, so don't ask questions; decide and say what you assumed.`,
    ...(withInstructions && def.prompt ? [`Your instructions:\n${def.prompt}`] : []),
    ...(root
      ? [
          `You work in ${root}, where the asking chat works too: save what you make there unless the task names another place, once, with no copy elsewhere.`,
        ]
      : []),
    `The task:\n${task}`,
    "Your last message is the result that goes back, and nothing else of this chat does: give whole paths of every file you made or changed, what you did, and anything that went wrong. If you can't do it, say why plainly.",
  ].join("\n\n");
}

/**
 * Runs `def` on `task` in a chat of its own. Resolves with its answer, or, when it takes longer
 * than the wait or `background` is set, at once with `background: true` (the report then
 * arrives in the asking chat as a message).
 */
export async function runAgentTask(
  deps: RunDeps,
  opts: {
    from: AgentSession | null;
    def: SubagentDef;
    task: string;
    title?: string;
    background?: boolean;
    /** The asking turn was stopped: the run stops too. */
    cancelled?: () => boolean;
    waitMs?: number;
  },
): Promise<AgentRunResult> {
  const { services, sessions } = deps;
  const { from, def } = opts;
  const task = opts.task.trim();
  if (!task) throw new Error("Say what it should do (`task`).");
  const label = agentLabel(def);
  const depth = (from ? (runChats.get(from.id)?.depth ?? 0) : 0) + 1;
  if (depth > MAX_DEPTH)
    throw new Error(`${label} can't be asked from here: this chat is already a task of a task.`);
  const sub = isSubagent(def);
  const mode = sub ? null : customModeId(def.name);
  if (mode && !findCustomMode(customModes.peek(), mode))
    throw new Error(`${label} can't take a task (its agent file is gone).`);
  if (from && mode && from.chatMode.peek() === mode && !from.members.peek().length)
    throw new Error(`${label} is the agent in this chat: do the task yourself.`);
  const model = subagentModel(services, def);
  if (model?.startsWith("acp/") && !agentFor(services, model))
    throw new Error(`${label} runs on ${model.slice(4)}, which isn't set up (Customize, Models).`);

  const runId = newId("s");
  const child = sessions.get();
  const title = (opts.title?.trim() || task.split("\n")[0] || "").slice(0, 60);
  const named = `${label}: ${title}`;
  child.title.value = named;
  // Not one of the user's chats in the Chats list (they didn't start it): it belongs to the
  // chat that asked, whose Background tasks show it, as a thread belongs to its message.
  if (from) child.parent = { session: from.id, item: runId, author: askerName(from), text: title };
  // With no folder open it works in the asking chat's folder, not one of its own (D538).
  if (from) shareChatFolder(child.id, from.id);
  if (mode) child.setAgent(mode as ChatMode);
  // A subagent on an external agent: the chat is that agent's, told the subagent's instructions.
  else if (model) child.model.value = model;
  // As free as the chat that asked, never freer.
  child.autoApply.value = from ? from.autoApply.peek() : sessions.startsApplying();
  runChats.set(child.id, { depth, from: from?.id ?? "" });
  sessions.changed();

  const text = await taskMessage(deps, from, def, task, sub);
  let stopped = false;
  if (from)
    subagentRuns.begin({
      id: runId,
      session: from.id,
      agent: label,
      title,
      brief: task,
      model: model ?? null,
      background: !!opts.background,
      startedAt: Date.now(),
      items: child.items,
      chat: child.id,
      stop: () => {
        stopped = true;
        child.stop("the task was stopped");
      },
    });
  // It waits for the user (a permission, a question): its chat comes up beside, once, since
  // nothing in the asking chat shows the card.
  let shown = false;
  const watch = effect(() => {
    const waiting = child.permissions.value.length + child.questions.value.length > 0;
    if (waiting && !shown) {
      shown = true;
      showThreadTab(services.dock, child.id, { focus: false, side: true });
      from?.addNotice(`${label} needs your answer in its own chat to go on.`);
    }
    return undefined;
  });
  const cancelTimer = opts.cancelled
    ? setInterval(() => {
        if (opts.cancelled?.() && !stopped) {
          stopped = true;
          child.stop("the chat that asked was stopped");
        }
      }, 500)
    : undefined;

  const finished = (async (): Promise<string> => {
    let failure = "";
    try {
      await child.send(text);
    } catch (err) {
      failure = err instanceof Error ? err.message : String(err);
    } finally {
      watch.dispose();
      clearInterval(cancelTimer);
      // The name it was given stays: an agent's own name for it would be about this task's
      // wording, not the work.
      if (child.title.peek() !== named) {
        child.title.value = named;
        void child.save();
      }
    }
    failure ||= child.error.peek() ?? "";
    const answer = lastAnswer(child).slice(0, REPORT_CHARS);
    if (from) subagentRuns.end(runId, stopped ? "stopped" : failure ? "failed" : "done");
    if (stopped) return `${answer}\n\n(${label} was stopped before it finished.)`.trim();
    if (failure)
      return `${label} couldn't finish: ${failure}${answer ? `\n\nWhat it said last:\n${answer}` : ""}`;
    return (
      answer ||
      `${label} ended without an answer. Its chat ("${child.title.peek()}") has what it did.`
    );
  })();

  const base = { session: child.id, run: runId, agent: def.name };
  const later = () => {
    if (from) void finished.then((report) => deliverReport(from, label, report)).catch(() => {});
    return { ...base, report: "", background: true };
  };
  if (opts.background && from) return later();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const waited = await Promise.race([
    finished.then((report) => ({ report })),
    new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), opts.waitMs ?? WAIT_MS);
    }),
  ]);
  clearTimeout(timer);
  // Still working and someone to tell later: the call ends, the report follows as a message.
  if (!waited && from) return later();
  return { ...base, report: waited ? waited.report : await finished, background: false };
}

/** The result as an agent reads it. */
export function runResultText(r: AgentRunResult, label: string): string {
  return r.background
    ? `${label} is working on it in the background (task ${r.run}). Its report will arrive as a message; go on with other work meanwhile, and don't do this task yourself.`
    : r.report;
}

/** The built-in agent's tool: ask one of the user's agents to do a task and report back. */
function askAgentTool(deps: RunDeps, agents: readonly SubagentDef[]): AgentTool {
  const names = agents.map((d) => d.name);
  return {
    spec: {
      name: "ask_agent",
      description: `Give one of the user's agents a task to do on its own, and get its result back: it works privately in a chat of its own, on its own model (which can be another product, such as an external agent with tools you don't have), and only its last message returns to you. Use it when a task is one of theirs: what the user set an agent up for goes to that agent rather than to another tool or service of yours. Write the task so it stands alone (it sees nothing of this conversation): what to make, where to save it, what to report. Unlike hand_off, the agent doesn't join this chat. \`background\` true returns at once and its report arrives later as a message. The agents:\n${agents
        .map(
          (d) =>
            `- ${d.name}${agentLabel(d) !== d.name ? ` ("${agentLabel(d)}")` : ""}: ${d.description}`,
        )
        .join("\n")}`,
      parameters: {
        type: "object",
        properties: {
          agent: { type: "string", enum: names, description: "Which agent does it" },
          task: { type: "string", description: "The whole task, standing alone" },
          title: { type: "string", description: "The task in a few words" },
          background: { type: "boolean", description: "Don't wait for the result" },
        },
        required: ["agent", "task"],
      },
    },
    // What it does is the asked agent's, under its own access.
    readOnly: true,
    concurrent: true,
    verb: "Asked",
    target: (a) => {
      const def = agents.find((d) => d.name === String(a.agent ?? ""));
      return `${def ? agentLabel(def) : String(a.agent ?? "")}${a.title ? `: ${String(a.title).slice(0, 70)}` : ""}`;
    },
    async run(args, host) {
      try {
        const def = runnable(deps, typeof args.agent === "string" ? args.agent : "");
        const r = await runAgentTask(deps, {
          from: deps.sessions.find(host.session) ?? null,
          def,
          task: typeof args.task === "string" ? args.task : "",
          ...(typeof args.title === "string" && { title: args.title }),
          background: args.background === true,
          cancelled: () => host.cancelled(),
        });
        const text = runResultText(r, agentLabel(def));
        return {
          result: text,
          summary: r.background ? "in the background" : agentLabel(def),
          detail: text,
        };
      } catch (err) {
        return {
          result: `Error: ${err instanceof Error ? err.message : String(err)}`,
          isError: true,
        };
      }
    },
  };
}

/**
 * Hands the conversation to one of the user's agents (D288, as OpenBot's and Grok's teammates
 * hand work on): it joins this chat and answers right after this reply, seeing the whole
 * conversation, and can hand it back the same way. Unlike a subagent, it works in the open.
 */
function handOffTool(agents: readonly SubagentDef[], services: WorkbenchServices): AgentTool {
  const names = [MAIN_MEMBER, ...agents.map((d) => d.name)];
  return {
    spec: {
      name: "hand_off",
      description: `Hand the conversation to another of the user's agents: it joins this chat and answers right after your reply, seeing everything said so far, and can hand it back. Use it when another agent's job fits better (planning, a second view, the main agent building a plan), and say in your reply what you want from it. To have a task done privately with only a result back, use ask_agent (one of these agents) or delegate (a subagent) instead. Agents (name, then what it does):\n- ${MAIN_MEMBER} ("${mainAgent.peek().label}"): the main agent; builds and hands work out\n${agents
        .map(
          (d) =>
            `- ${d.name}${agentLabel(d) !== d.name ? ` ("${agentLabel(d)}")` : ""}: ${d.description}`,
        )
        .join("\n")}`,
      parameters: {
        type: "object",
        properties: {
          agent: { type: "string", enum: names, description: "Which agent answers next" },
          reason: { type: "string", description: "What you want from it, in a few words" },
        },
        required: ["agent"],
      },
    },
    readOnly: true,
    verb: "Handed to",
    target: (a) => {
      const name = String(a.agent ?? "");
      const def = agents.find((d) => d.name === name);
      const who = name === MAIN_MEMBER ? mainAgent.peek().label : def ? agentLabel(def) : name;
      return `${who}${a.reason ? `: ${String(a.reason).slice(0, 70)}` : ""}`;
    },
    async run(args, host) {
      const name = typeof args.agent === "string" ? args.agent : "";
      if (!names.includes(name))
        return {
          result: `Error: no agent named ${name}. Agents: ${names.join(", ")}.`,
          isError: true,
        };
      try {
        const r = (await services.dispatcher.execute(
          "agent.inviteAgent",
          { agent: name },
          { kind: "agent", session: host.session },
        )) as { answersNext?: boolean };
        return {
          result: r.answersNext
            ? `${name} answers right after your reply, seeing this conversation. Finish your reply with what you want from it.`
            : `${name} won't answer next: it's the agent answering now, or it can't take a turn here.`,
        };
      } catch (err) {
        return {
          result: `Error: ${err instanceof Error ? err.message : String(err)}`,
          isError: true,
        };
      }
    },
  };
}

export function registerAgentRuns(
  sub: DisposableStore,
  services: WorkbenchServices,
  sessions: SessionManager,
  registry: SubagentRegistry,
): void {
  const deps: RunDeps = { services, sessions, registry };
  registry.agentTools = (agents, speaker) => {
    // Not the agent answering, which would ask itself.
    const others = agents.filter((d) => d.name.toLowerCase() !== speaker?.toLowerCase());
    return [handOffTool(agents, services), ...(others.length ? [askAgentTool(deps, others)] : [])];
  };
  // A subagent whose model is an external agent (D537): the delegate tool runs it this way.
  registry.runExternal = async ({ def, task, title, session, background, cancelled }) => {
    const r = await runAgentTask(deps, {
      from: sessions.find(session) ?? null,
      def,
      task,
      ...(title && { title }),
      background,
      cancelled,
    });
    return runResultText(r, agentLabel(def));
  };
  sub.add({
    dispose: () => {
      registry.agentTools = null;
      registry.runExternal = null;
    },
  });

  sub.add(
    services.dispatcher.register({
      id: "agent.askAgent",
      title: "Ask an agent to do a task",
      category: "Agent",
      description:
        "Gives one of the user's agents a task to do on its own and returns its result (D537): it works privately in a chat of its own, on its own model (another product included: an agent on Codex makes the image, one on Claude Code reviews), and its last message comes back as `report`. Use it when a request is what the user set an agent up for, rather than another tool or service of your own; ide://agent/agents lists them with what each does. `task` must stand alone: the agent sees nothing of your conversation, so say what to make, where to save it (whole paths) and what to report. It can take minutes; past eight, or with `background` true, the call returns `background: true` and the report arrives in your chat as a message. agent.inviteAgent is the other way: the agent joins the conversation and answers in the open. Needs the user's \"Let agents hand work to each other\" when an agent calls it.",
      input: s.object({
        agent: s.string().describe("The agent's id or the name it shows"),
        task: s.string().describe("The whole task, standing alone"),
        title: s.string().describe("The task in a few words").optional(),
        background: s.boolean().describe("Don't wait for the result").optional(),
        session: s.string().describe("The chat that asks (default: yours)").optional(),
      }),
      effects: [],
      palette: false,
      run: async ({ agent, task, title, background, session }, ctx) => {
        // Who works for a chat is the user's and its agent's business (D233), as with invites.
        if (ctx.caller.kind === "ext" || ctx.caller.kind === "mcp")
          throw new Error("Only you or the chat's agent can ask an agent to do a task.");
        const own = ctx.caller.kind === "agent" || ctx.caller.kind === "acp";
        if (own && services.settings.peek<boolean>("agent.handOff") === false)
          throw new Error(
            'The user has "Let agents hand work to each other" off (Customize, Agents): ask them to turn it on, or do the task another way.',
          );
        if (own) await agentFiles.reload();
        const from = own
          ? sessions.find((ctx.caller as { session: string }).session)
          : session
            ? sessions.find(session)
            : sessions.find(undefined);
        const def = runnable(deps, agent);
        const r = await runAgentTask(deps, {
          from: from ?? null,
          def,
          task,
          ...(title && { title }),
          background: background === true,
        });
        return { ...r, ...(r.background && { note: runResultText(r, agentLabel(def)) }) };
      },
    }),
  );
}

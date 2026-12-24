// The IDE's own agent tools an external agent may use (D489). An external agent (Claude Code,
// Codex…) has its own tools for files, commands and the web; the IDE's commands are lent to it
// over the IDE's MCP server (D211). What it had no way to reach were the chat's own tools, which
// are tools of the built-in agent and not commands: the files attached to the chat, pictures made
// in it, the IDE's memory and skills, a notification, the chat's background commands. Two
// commands lend those: agent.lentTools lists them with their arguments, agent.useTool runs one in
// the calling chat.
//
// Widgets are lent too (D529): show_widget's call becomes a step of the chat's own, which is
// what its card draws from, so an external agent draws the same charts, diagrams and interactive
// widgets as the built-in one. So are the chats an agent starts (D550): start_chat's step is
// what its card draws from and what marks the new chat as started by this one, and the started
// chat's report arrives as the external agent's next message.
//
// Left out on purpose: the other tools that draw from their own step in the conversation (links,
// chapters, the plan, a question card), since an external agent's step isn't theirs; tools the
// agent has itself (files, search, commands, subagents); and the ones that wake the agent later
// (monitors, wake-ups), which its own turn loop wouldn't hear.

import type { DisposableStore } from "../../core/lifecycle/index";
import { s } from "../../core/schema/index";
import type { WorkbenchServices } from "../../workbench/services";
import { newId } from "./ids";
import type { AgentSession } from "./session";
import type { SessionManager } from "./sessions";
import { runToolGate } from "./toolGate";
import type { AgentTool, ToolHost } from "./tools";

/** The built-in tools lent, by name, with what each is for in one line (for the list). */
export const LENT_TOOLS: Readonly<Record<string, string>> = {
  chat_attachments: "The files and pictures the user attached to this chat, and where they are",
  save_attachment: "Copy a file attached to this chat into the project",
  save_image: "Save a picture from this chat into the project",
  generate_image: "Make a picture with the image model set up in the IDE",
  remember: "Keep a fact in the IDE's memory for later chats",
  recall: "Look something up in the IDE's memory",
  use_skill: "Read one of the skills set up in the IDE",
  notify: "Send the user a notification (and to their phone, when set up)",
  process_output: "Read a background command's output",
  kill_process: "Stop a background command",
  list_chats: "The user's other chats",
  message_chat: "Send a message to another of the user's chats",
  start_chat:
    "Start a new chat that works on a task of its own at once; its report comes back to you as a message",
  read_chat: "Read what was said in another of the user's chats",
  stop_chat: "Stop the work in a chat you started",
  watch_pr: "Watch a pull request's checks and comments",
  mcp_status: "The state of the connectors set up in the IDE",
  widget_guide: "The design rules for show_widget: read once before the first widget",
  show_widget:
    "Draw in the chat: an SVG picture, a chart, a diagram or an interactive HTML widget (sliders, buttons, a timer)",
};

/** Tools whose call is drawn in the chat from a step of its own (their card reads its arguments). */
const DRAWN = new Set(["show_widget", "start_chat"]);

/** Tools that write into the project: asked about unless edits are applied by themselves. */
const WRITES = new Set(["save_attachment", "save_image"]);

function lent(session: AgentSession): AgentTool[] {
  // The Agent mode's list: what the chat's mode leaves out for the IDE's own agent (Plan and Ask
  // drop the tools that change things) doesn't decide what an external agent is lent.
  const split = session.splitTools("agent");
  const seen = new Set<string>();
  return [...split.tools, ...split.deferred].filter((t) => {
    if (!(t.spec.name in LENT_TOOLS) || seen.has(t.spec.name)) return false;
    seen.add(t.spec.name);
    return true;
  });
}

function hostFor(services: WorkbenchServices, session: AgentSession): ToolHost {
  return {
    services,
    session: session.id,
    turn: () => session.turn,
    changeset: session.changeset,
    autoApply: () => session.autoApply.peek(),
    ask: (request) => session.ask(request),
    output: () => {},
    cancelled: () => false,
    plan: () => session.plan.peek(),
    setPlan: (steps) => {
      session.plan.value = steps;
      session.bump();
    },
    items: () => session.items,
    toolNames: () => lent(session).map((t) => t.spec.name),
  };
}

export function registerLentTools(
  sub: DisposableStore,
  services: WorkbenchServices,
  sessions: SessionManager,
): void {
  const chatOf = (caller: { kind: string; session?: string }, session?: string) =>
    sessions.require(
      (caller.kind === "agent" || caller.kind === "acp") && caller.session
        ? caller.session
        : session,
    );
  sub.add(
    services.dispatcher.register({
      id: "agent.lentTools",
      title: "List the chat tools lent to an external agent",
      category: "Agent",
      description: `Lists the chat's own tools an external agent may use with agent.useTool: ${Object.keys(LENT_TOOLS).join(", ")}. Each with what it does and its arguments (a JSON schema). \`tool\` gives one tool's full description.`,
      input: s.object({
        tool: s.string().describe("Only this tool, with its full description").optional(),
        session: s.string().describe("The chat (default: the one calling)").optional(),
      }),
      effects: [],
      agent: "discoverable",
      palette: false,
      run: ({ tool, session }, ctx) => {
        const target = chatOf(ctx.caller, session);
        const tools = lent(target).filter((t) => !tool || t.spec.name === tool);
        if (tool && !tools.length)
          throw new Error(
            `No lent tool named ${tool}. Lent: ${lent(target)
              .map((t) => t.spec.name)
              .join(", ")}.`,
          );
        return {
          tools: tools.map((t) => ({
            name: t.spec.name,
            about: LENT_TOOLS[t.spec.name] ?? "",
            ...(tool && { description: t.spec.description }),
            arguments: t.spec.parameters,
          })),
        };
      },
    }),
  );
  sub.add(
    services.dispatcher.register({
      id: "agent.useTool",
      title: "Use one of the chat's tools",
      category: "Agent",
      description:
        'Runs one of the chat\'s own tools for an external agent, in the calling chat: see agent.lentTools for the list and each tool\'s arguments. For example { tool: "chat_attachments" } lists what the user attached, { tool: "recall", arguments: { query } } looks in the IDE\'s memory, { tool: "notify", arguments: { message } } tells the user something while they are away, { tool: "show_widget", arguments: { title, widget_code } } draws an SVG or an interactive HTML widget in the chat (read { tool: "widget_guide" } once first). A tool that writes into the project asks the user first, unless edits are applied by themselves.',
      input: s.object({
        tool: s.string().describe("The tool's name"),
        arguments: s.unknown().describe("The tool's arguments, an object").optional(),
        session: s.string().describe("The chat (default: the one calling)").optional(),
      }),
      effects: [],
      agent: "discoverable",
      palette: false,
      run: async ({ tool, arguments: given, session }, ctx) => {
        const target = chatOf(ctx.caller, session);
        const found = lent(target).find((t) => t.spec.name === tool);
        if (!found)
          throw new Error(
            `No lent tool named ${tool}. Lent: ${lent(target)
              .map((t) => t.spec.name)
              .join(", ")}.`,
          );
        if (
          given !== undefined &&
          (typeof given !== "object" || given === null || Array.isArray(given))
        )
          throw new Error("`arguments` is an object: the tool's arguments by name.");
        const args = (given ?? {}) as Record<string, unknown>;
        // The checks every tool call of this chat goes through (sandbox notes, risky folders).
        const gated = await runToolGate({
          session: target.id,
          name: found.spec.name,
          args,
          ask: (request) => target.ask(request),
          note: (text) => target.addNotice(text),
        });
        const out =
          gated ??
          (WRITES.has(found.spec.name) &&
          !target.autoApply.peek() &&
          (await target.ask({
            title: `${found.verb} \`${found.target(args) || found.spec.name}\``,
            heading: found.verb,
            code: JSON.stringify(args, null, 2).slice(0, 600),
            kind: "tool",
          })) === "deny"
            ? { result: "The user denied this.", denied: true }
            : await found.run(args, hostFor(services, target), newId("i")));
        // Its card draws from a step with the tool's own name: the agent's step is its call to
        // this command, which says nothing to the chat's view.
        if (DRAWN.has(found.spec.name) && !out.isError && !out.denied) {
          target.items.push({
            type: "tool",
            id: newId("i"),
            callId: newId("c"),
            name: found.spec.name,
            args,
            status: "done",
            ...(out.summary && { summary: out.summary }),
            // start_chat's new chat: its card links to it, and the chat is one this one started.
            ...(out.detail && { detail: out.detail }),
          });
          target.bump();
        }
        return {
          result: out.result,
          ...(out.isError && { isError: true }),
          ...(out.denied && { denied: true }),
          // Pictures it made go back as pictures (the IDE's tool server sends them as images).
          ...(out.media?.length && {
            images: out.media.slice(0, 4).map((m) => ({ mime: m.mime, data: m.data })),
          }),
        };
      },
    }),
  );
}

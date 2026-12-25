// agent.openFolder (D470): an agent opens a folder in the window for the chat it's working in, and
// the chat goes with it. A chat may start with no folder open; "make a project and open it" had
// nothing an agent could call (workspace.openFolder is the user's), so an external agent moved
// its own session instead: the window stayed empty and the IDE's tools were gone.

import { fsIpc } from "../../core/ipc/fs";
import { instancesIpc } from "../../core/ipc/instances";
import { appIpc } from "../../core/ipc/system";
import { ideServerName } from "../../core/mcp/agentAccess";
import {
  basename,
  dirname,
  isAbsolute,
  isNetworkPath,
  resolveInRoot,
  samePath,
} from "../../core/paths/index";
import { product } from "../../core/product";
import { s } from "../../core/schema/index";
import type { WorkbenchServices } from "../../workbench/services";
import { isThisWorkspace } from "./chatWorkspace";
import type { SessionManager } from "./sessions";

/** What an agent is told, with its messages, while the window has no folder open. */
export function noFolderNote(privateFolder: string | null): string {
  return [
    `No folder is open in ${product.nameShort}, the IDE this chat is in, so the user sees no files yet.`,
    privateFolder &&
      `Your working directory (${privateFolder}) is this chat's own folder: use it freely for what the chat itself needs (notes, a quick script, a download, a screenshot, a small file the user asked for). The user can open it from the chat, and editor.openFile shows them a file in it. It isn't where a project belongs.`,
    "When the user wants a project, or files somewhere of theirs, or a folder opened or linked to this chat, call the IDE's tool agent.openFolder { path, create } (agent_openFolder over MCP): it opens the folder in this window and this chat moves into it. If they didn't say where, pick a sensible place, or run agent.askForFolder to let them choose.",
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * The names of the connectors (MCP servers) set up in the IDE, for the note below (D489). Set by
 * the MCP clients when they register; none until then.
 */
export const ideConnectors: { names: () => Promise<string[]> } = { names: async () => [] };

/**
 * The user's agents an external agent may hand the chat to (D536), a line each ("- name: what it
 * does"); empty while "Let agents hand work to each other" is off. Set where the agents register.
 */
export const ideAgents: { lines: () => string[] } = { lines: () => [] };

/** What an external agent is told with each message, beside the IDE's state. */
export function ideToolsNote(
  connectors: readonly string[] = [],
  agents: readonly string[] = [],
): string {
  const server = ideServerName(product.nameShort);
  // The connectors the user set up in the IDE are the agent's to use as well (D489).
  const lent = connectors.length
    ? ` The user's connectors set up in the IDE (${connectors.slice(0, 12).join(", ")}${connectors.length > 12 ? "…" : ""}) are yours to use through it: agent.mcpTools lists their tools, agent.callMcpTool { server, tool, arguments } calls one.`
    : "";
  // The built-in agent has these as its hand_off tool's list; an external one is told here.
  const team = agents.length
    ? ` The user set up other agents for particular work. When a request, or a part of one, is what one of them is for (see what each does), give it to that agent rather than doing it with another tool or service of your own, even one you have, and say that you did. agent.askAgent { agent, task } has it do the task on its own and returns its result to you (write the task to stand alone, with whole paths; it can take minutes), so you carry on with what it made: the usual way. agent.inviteAgent { agent } brings it into this chat instead, to answer in the open right after your reply. They are:\n${agents.join("\n")}`
    : "";
  return `You are running inside ${product.nameShort}, an IDE: show the user things there with the tools of its MCP server "${server}" (editor.openFile opens a file, agent.openFolder a folder, and this chat moves into it; ide_find_commands finds more), not with the system's own "open" or start command, which may open another program. Don't change your own session's directory or project to follow the user to a folder: that can leave the IDE's tools behind and changes nothing they see. What should keep running after your turn (a server, a watcher) goes in a terminal the user can see and stop, terminal.start { command }, never a hidden or detached process; to keep the computer awake, system.keepAwake { on }. To show, run or test a page (the project's dev server, an HTML file, a site), open it in the IDE's own browser pane, which the user sees beside this chat: browser.open { url } or { path }, then the browser commands read it, click in it and take its screenshot. That is the default: don't start Chrome or the system's browser for it. A real Chrome, Edge or Brave is for when the user asks for one, when ide://browser shows they already have one connected, or when the page needs their own sign-in or something the pane can't show; the IDE does that too, with nothing to install: browser.launchExternal, or browser.connectExternal { running: "chrome" } for the window they have open, then the browser commands (browser.snapshot, click, type, screenshot…) on tab "external". An MCP server added to your own configuration loads only when your session starts over (agent.restartAgent does that after this turn, keeping the chat); one added to the IDE (agent.addMcpServer) is yours at once through agent.callMcpTool. This chat's own tools are yours through agent.useTool { tool, arguments }: chat_attachments (what the user attached, and where each file is), save_attachment, recall and remember (the IDE's memory), use_skill, notify, and show_widget, which draws in the chat (a chart, a diagram, or an interactive widget with sliders and buttons: arguments { title, widget_code }, SVG or HTML; read widget_guide once before your first); agent.lentTools lists them all. Among them are the user's other chats: start_chat { title, brief } starts a new chat that works on a task of its own at once, in parallel with you (agent: another of the user's agents or an external agent; worktree: true for a branch and folder of its own), and its report comes to you here as a message when it finishes, so don't wait for it or poll; list_chats, read_chat, message_chat and stop_chat follow, send more to and stop the chats you started. A chat is the exception: work that runs beside you (a search, a check, a review, two pieces done at the same time, "in the background") goes to your own subagents or background tasks, which open nothing for the user. Start a chat only when the user asks for a chat or session by name, or for a task of its own that they will want to open, follow and steer apart from this conversation (another feature, a branch or worktree of its own, a long job that outlives this conversation); when unsure, use a subagent. The user follows your progress on a task list the IDE shows under your message, drawn from your own to-do or task tool: for every request that edits files or runs more than one command, short ones too, call that tool (TodoWrite, or TaskCreate and TaskUpdate, or whatever yours is called) with the whole plan before your first step, and tick each step off as you go. Only a plain answer or a single command goes without a list. The IDE has agents of its own (Your agents in its Customize page: a name, instructions and a model each, picked for a chat or handed work): when the user asks you to make, change or remove an agent they mean one of those, not a subagent file in your own format, unless they say so. agent.createAgent makes one (model acp/<external agent> runs it on that agent), agent.updateAgent changes one, ide://agent/agents lists them; help.agentGuide { topic: "agents" } has the rest. A page you opened only to do or check something yourself (Settings, Customize, a file you read) is yours to close when you finish (layout.closeTab): leave open only what the user should look at or act on next, and say what it is.${lent}${team}`;
}

/**
 * Chats whose own agent is switching the window to another folder right now (D492): the folder
 * that closes doesn't stop their turn, which is the one doing it.
 */
const moving = new Set<string>();
export const movesWithFolder = (id: string): boolean => moving.has(id);

/** `path` as given by an agent, made a whole local path ("~/x" is in the home folder). */
async function localFolder(path: string): Promise<string> {
  let given = path.trim().replace(/^["']|["']$/g, "");
  if (/^~(?=$|[\\/])/.test(given)) {
    const home = (await appIpc.info().catch(() => null))?.homeDir;
    if (home) given = `${home}${given.slice(1)}`;
  }
  if (!isAbsolute(given) || isNetworkPath(given))
    throw new Error(`Pass the folder's whole path on this computer (got "${path}").`);
  return resolveInRoot(given, given);
}

export function registerOpenFolder(
  register: WorkbenchServices["dispatcher"]["register"],
  services: WorkbenchServices,
  sessions: SessionManager,
  showSession: (id: string) => void,
): void {
  const { workspace } = services;
  register({
    id: "agent.openFolder",
    title: "Open a folder for this chat",
    description:
      "Opens a project folder in this window and moves the chat into it: the file explorer, editor, terminal and git then work on it, and so do your tools. Use it when the user asks to start, open, switch to or link a project or folder, or to move this chat to another folder. `create` makes the folder if it isn't there. When another folder is open, the window switches to the new one and the chat goes along: this is the default, and it is safe with unsaved files, since the user is asked to save, discard or stay and nothing is lost (the old folder's terminals and background commands end). `newWindow: true` leaves the open folder as it is and opens the other in a second window, where this chat doesn't follow: only when the user asks for a second window, wants both folders open, or declined the switch. Unsaved files are no reason for it.",
    input: s.object({
      path: s.string().describe("The folder's whole path, or ~/… for the home folder"),
      create: s.boolean().describe("Make the folder if it isn't there").optional(),
      newWindow: s
        .boolean()
        .describe(
          "Only when the user wants a second window: opens the folder there and leaves the chat where it is",
        )
        .optional(),
      session: s.string().describe("The chat (default: the one calling)").optional(),
    }),
    effects: ["write"],
    agent: "core",
    run: async ({ path, create, newWindow, session }, ctx) => {
      const { caller } = ctx;
      const target = sessions.require(
        caller.kind === "agent" || caller.kind === "acp" ? caller.session : session,
      );
      if (workspace.remote.peek())
        throw new Error("This window works on another computer: ask the user to open the folder.");
      const wanted = await localFolder(path);
      const there = await fsIpc.pickerBrowse(wanted).catch(() => null);
      if (!there && !create)
        throw new Error(`There's no folder ${wanted}. Pass create: true to make it.`);
      let folder = there?.path ?? wanted;
      const current = workspace.root.peek();
      const already = workspace.folderPaths().some((f) => samePath(f, folder));
      if (!there || (!there.entries.length && !already)) {
        // New, or empty: nothing in it comes from anyone else, so opening it asks nothing (D273).
        folder = await fsIpc.createProjectFolder(dirname(wanted), basename(wanted));
        await services.trust.trustCreated(folder);
      }
      if (current && !already) {
        // Open in another window already: that one comes to the front (two windows don't share
        // a folder), and a chat lives in one window.
        if (await instancesIpc.focusFolder(folder).catch(() => false))
          return {
            folder,
            newWindow: true,
            note: `${folder} is open in another window, which is in front now. ${current} stays open here, and this chat with it: the user can open this chat in that window and press "Continue here".`,
          };
        // Other chats at work here would be stopped by their folder closing: theirs stays.
        const busy = sessions
          .all()
          .some((s) => s.id !== target.id && s.status.peek() !== "idle" && !s.disposed);
        if (newWindow || busy) {
          await appIpc.newWindow(folder);
          return {
            folder,
            newWindow: true,
            note: `${current} stays open here, and this chat with it${busy && !newWindow ? " (another chat is working in it)" : ""}. The folder opened in a new window.`,
          };
        }
        // The window switches (D492): the closing folder stops every chat's turn but this one's.
        moving.add(target.id);
        try {
          if (!(await workspace.open(folder)))
            throw new Error(
              `${folder} wasn't opened: the user kept ${current} open. Pass newWindow: true to open it in a second window.`,
            );
        } finally {
          moving.delete(target.id);
        }
      } else if (!already && !(await workspace.open(folder)))
        throw new Error(`${folder} wasn't opened: the user said no.`);
      if (!isThisWorkspace(services, target.folder.peek())) {
        target.moveToOpenFolder();
        sessions.changed();
      }
      showSession(target.id);
      return {
        folder: workspace.root.peek() ?? folder,
        note: `Open in the IDE, and this chat works there now. Use whole paths for the rest of this turn; your working directory follows with the user's next message.${current && !already ? ` ${current} is closed here: once your working directory has followed, nothing of the IDE holds it and it can be renamed or deleted.` : ""}`,
      };
    },
  });
}

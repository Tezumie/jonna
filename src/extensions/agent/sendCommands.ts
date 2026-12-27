// agent.send and agent.startInFolder (split from commands.ts in D221): a message with its
// attachments, @-mentions and slash commands goes to a session, or waits for a folder first.

import {
  countLines,
  fileSizeLabel,
  mediaKind,
  previewOf,
  type SentAttachment,
  sentAttachment,
  uploadContext,
  viewText,
} from "../../core/agent/attachments";
import { suggestFolderName } from "../../core/agent/projectFolder";
import { canonicalSlash } from "../../core/agent/slash";
import { fsIpc } from "../../core/ipc/fs";
import { appIpc, dialogIpc, openerIpc } from "../../core/ipc/system";
import { joinPath, relativePath } from "../../core/paths/index";
import { s } from "../../core/schema/index";
import type { WorkbenchServices } from "../../workbench/services";
import { agentOwnsSlash } from "./acp";
import { AGENT_READ_MAX_BYTES, looksBinary, readText } from "./changeset";
import { ensureChatFolder } from "./chatFolder";
import { expandExtraSlash, extraSendContext } from "./composerExtras";
import { agentIgnored } from "./ignore";
import { mentionContext, mentionLabel } from "./mentionContext";
import { planEditContext } from "./planDocs";
import type { ProviderRegistry } from "./providers";
import { conversationRoom } from "./roomState";
import type { SessionManager } from "./sessions";
import { actionSlashFor, BUILTIN_COMMANDS, promptSlash, sessionSlashFor } from "./slashCommands";
import { showThreadTab } from "./threadTabs";
import { pageNotesGone } from "./uploads";

/** Sessions whose folder card is starting its request (a double click starts once). */
const startingFolder = new Set<string>();

/**
 * A project file that isn't text: sound or video by its name (not read at all), or one whose
 * start holds a NUL byte. Null for text, and for a file open in an editor (its buffer is text).
 */
async function binaryFile(
  services: WorkbenchServices,
  path: string,
): Promise<{ size: number } | null> {
  if (services.quickDiff.bufferText(path) !== null) return null;
  try {
    const stat = await fsIpc.stat(path);
    if (mediaKind(path)) return { size: stat.size };
    // Larger files are left to the text path, which cuts them (as before).
    if (stat.size > AGENT_READ_MAX_BYTES) return null;
    return looksBinary(await fsIpc.read(path)) ? { size: stat.size } : null;
  } catch {
    return null;
  }
}

export function registerSendCommands(
  register: WorkbenchServices["dispatcher"]["register"],
  services: WorkbenchServices,
  sessions: SessionManager,
  providers: ProviderRegistry,
  /** Opens (or focuses) the tab of session `id`. */
  showSession: (id: string) => void,
): void {
  const { dock, workspace } = services;
  const sessionInput = s.string().describe("Session id (default: the active session)").optional();
  register({
    id: "agent.startInFolder",
    title: "Start the agent in a folder",
    description:
      'Answers a session\'s "where should I work?" card (a message sent with no folder open): `create` makes the folder `name` in `parent` and opens it; `open` opens `path` (or asks); `chat` sends without a folder; `cancel` drops the message. Then the waiting message is sent.',
    input: s.object({
      session: sessionInput,
      choice: s.enum(["create", "open", "chat", "cancel"] as const),
      name: s.string().optional(),
      parent: s.string().optional(),
      path: s.string().optional(),
    }),
    effects: ["write"],
    agent: "hidden",
    run: async ({ session, choice, name, parent, path }) => {
      const target = sessions.require(session);
      const request = target.folderRequest.peek();
      if (!request) return { started: false };
      if (choice === "cancel") {
        // The message isn't thrown away: it goes back to the box.
        target.folderRequest.value = null;
        if (!target.draft.peek()) target.draft.value = request.message;
        return { started: false };
      }
      // A double click on "Create and start" starts once (D159).
      if (startingFolder.has(target.id)) return { started: false };
      startingFolder.add(target.id);
      try {
        if (choice !== "chat") {
          let folder: string | null = null;
          if (choice === "create") {
            const where = parent ?? request.parent;
            if (!where) throw new Error("Choose where to put the folder first.");
            folder = await fsIpc.createProjectFolder(where, name ?? request.name);
            // Made empty here: trusted, so opening it asks nothing and stops nothing (D273).
            await services.trust.trustCreated(folder);
          } else folder = path ?? (await dialogIpc.pickFolder("Open folder for the agent"));
          if (!folder) return { started: false };
          if (!(await workspace.open(folder))) return { started: false };
        }
        target.folderRequest.value = null;
        showSession(target.id);
        // The agent asked (agent.askForFolder): no message waits to be sent.
        if (!request.message) return { started: true, folder: workspace.root.peek() };
        void services.dispatcher
          .execute("agent.send", {
            session: target.id,
            message: request.message,
            wait: false,
            noFolder: choice === "chat",
          })
          .catch(() => {});
        return { started: true, folder: workspace.root.peek() };
      } finally {
        startingFolder.delete(target.id);
      }
    },
  });

  register({
    id: "agent.chatFolder",
    title: "This chat's own folder",
    description:
      "The folder a chat works in while no folder is open in the window (D474): its own, in the app's data, where its agent's files, commands and screenshots go. `reveal` shows it in the system's file manager. Null with a folder open: the chat works there.",
    input: s.object({ session: sessionInput, reveal: s.boolean().optional() }),
    effects: [],
    palette: false,
    run: async ({ session, reveal }) => {
      const target = sessions.require(session);
      const folder = await ensureChatFolder(services, target.id);
      if (folder && reveal) await openerIpc.revealInOs(folder).catch(() => {});
      return { folder };
    },
  });

  register({
    id: "agent.askForFolder",
    title: "Ask where to work",
    description:
      'Shows the user the "Where should this project live?" card when the chat has no folder open and the work needs one (files to create, a project to build): they make a folder, open one, or keep chatting. `name` suggests the new folder\'s name. A chat with no folder never asks on its own (D473): use this when the user should choose the place.',
    input: s.object({
      session: sessionInput,
      name: s.string().describe("A name for the new folder").optional(),
    }),
    effects: [],
    run: async ({ session, name }) => {
      if (workspace.root.peek()) return { asked: false, folder: workspace.root.peek() };
      const target = session ? sessions.get(session) : (sessions.find(undefined) ?? sessions.get());
      const home = (await appIpc.info().catch(() => null))?.homeDir ?? null;
      const base =
        services.settings.peek<string>("agent.projectsFolder") ||
        (home ? joinPath(home, "Projects") : "");
      target.folderRequest.value = {
        message: "",
        name: name?.trim() || suggestFolderName(target.title.peek()),
        parent: base,
      };
      return { asked: true, session: target.id };
    },
  });

  register({
    id: "agent.send",
    title: "Send to agent",
    description:
      "Sends a message to an agent session and waits until the agent is done (or `wait: false`). While the agent is working, the message is queued and joins its work at the next step (returns `queued`).",
    input: s.object({
      // May be empty when something is attached (an image alone, D160).
      message: s.string(),
      session: sessionInput,
      wait: s.boolean().optional(),
      noFolder: s
        .boolean()
        .describe("No longer needed (D473): a chat with no folder open sends without asking")
        .optional(),
    }),
    effects: ["write"],
    agent: "hidden",
    run: async ({ message, session, wait }, ctx) => {
      const target = session ? sessions.get(session) : (sessions.find(undefined) ?? sessions.get());
      if (!message.trim() && !target.attachments.peek().length && !target.uploads.peek().length)
        throw new Error("Type a message or attach something to send.");
      // No folder open: the message is sent as it is (D473). The chat just starts; an agent that
      // needs a place to work makes or opens a folder itself (D470), or shows the folder card
      // (agent.askForFolder). Before, the first message of such a chat asked first (D121, D239).
      // /plugin (D358) and other commands that act instead of sending.
      // An external agent's own command of that name wins (D489): it goes to the agent as typed.
      const agentsOwn = agentOwnsSlash(target, message);
      const action = agentsOwn ? null : actionSlashFor(message);
      if (action) return { session: target.id, ...(await action.run(action.args, ctx.caller)) };
      // /undo, /btw, /context… (D389): they act on this chat instead of sending.
      const chatAction = agentsOwn ? null : sessionSlashFor(message);
      if (chatAction)
        return {
          session: target.id,
          ...(await chatAction.run(target, chatAction.args, ctx.caller)),
        };
      // /new and /reset are /clear (Claude Code's other names, D389).
      if (!agentsOwn) message = canonicalSlash(message, BUILTIN_COMMANDS);
      // "/compact [focus]": summarize the conversation so far instead of sending.
      const compact = agentsOwn ? null : /^\/compact\b\s*(.*)$/s.exec(message.trim());
      if (compact) {
        const { count } = await target.compact(compact[1]?.trim() || undefined);
        return { session: target.id, compacted: count };
      }
      // /output-style [name] (D356): picks the style instead of sending.
      const styleCmd = agentsOwn ? null : /^\/output-style(?:\s+([\s\S]*))?$/.exec(message.trim());
      if (styleCmd) {
        const style = styleCmd[1]?.trim();
        const r = await ctx.execute("agent.setOutputStyle", style ? { style } : {});
        return { session: target.id, outputStyle: r };
      }
      // /clear, /model, /review (D200): they act instead of sending.
      const builtin = agentsOwn
        ? null
        : /^\/(clear|model|review)\b\s*([\s\S]*)$/.exec(message.trim());
      if (builtin) {
        const arg = builtin[2]?.trim() ?? "";
        if (builtin[1] === "clear") {
          if (target.busyNow()) throw new Error("The agent is working; stop it first.");
          const next = sessions.get();
          // Claude Code's /clear: the old chat ends, the new one starts "clear" (D371).
          target.endHooks("clear");
          next.hookStart = "clear";
          showThreadTab(dock, next.id);
          sessions.active.value = next.id;
          // The old chat stays in Chats; its tab gives way to the new one.
          for (const t of dock.tabs("agent"))
            if ((t.viewState as { session?: string } | null)?.session === target.id)
              await dock.closeTab(t.id, true);
          return { session: next.id, cleared: target.id };
        }
        if (builtin[1] === "model") {
          const key = arg
            ? (providers.find(arg)?.key ??
              providers.models.peek().find((m) => m.model === arg || m.key === arg)?.key ??
              (arg.startsWith("acp/") ? arg : undefined))
            : undefined;
          if (arg && !key) throw new Error(`No model named ${arg}: /model alone lists them.`);
          if (!key && ctx.caller.kind !== "user")
            return { session: target.id, models: providers.models.peek().map((m) => m.key) };
          const picked = await ctx.execute("agent.selectModel", {
            session: target.id,
            ...(key && { model: key }),
          });
          return { session: target.id, model: target.model.peek(), picked };
        }
        const model = target.model.peek();
        return ctx.execute("agent.reviewChanges", {
          scope: "uncommitted",
          ...(arg && { focus: arg }),
          ...(model && { model }),
        });
      }
      // A channel's or a direct message's conversation shows in the channel tab when that's
      // opened (D238); a post to it (an agent's, a task channel) doesn't open a chat tab.
      if (
        !conversationRoom(target.id) &&
        !dock
          .tabs("agent")
          .some((t) => (t.viewState as { session?: string } | null)?.session === target.id)
      )
        showSession(target.id);
      // Before taking the attachments: a send that can't start keeps them.
      await target.settle();
      // agent.whileWorking "interrupt" (D179): the user's message stops the running turn and
      // starts a new one, instead of joining it at its next step.
      if (
        target.busyNow() &&
        ctx.caller.kind === "user" &&
        services.settings.peek<string>("agent.whileWorking") === "interrupt" &&
        target.questions.peek().length === 0
      ) {
        target.stop("you sent a new message");
        for (let i = 0; i < 200 && target.busyNow(); i++)
          await new Promise((r) => setTimeout(r, 25));
      }
      // While a turn runs, the message joins it at its next step (D151); during a summary or
      // a side task it can't, and the text goes back to the box.
      const queue = target.busyNow();
      if (queue && !target.canQueue()) {
        if (message.trim() && !target.draft.peek()) target.draft.value = message;
        throw new Error("The agent is busy for a moment; send it again when it's done.");
      }
      // The agent is waiting on its question (ask_user, D171): a typed message is the answer
      // (anything attached stays in the box for the next message).
      if (queue && message.trim() && target.answer(message))
        return { session: target.id, answered: true };
      // Only attachments while it asks: they'd wait for a step that comes after the answer.
      if (queue && !message.trim() && target.questions.peek().length)
        throw new Error("The agent is waiting for your answer: type it (or pick a choice) first.");
      // Attached files and @-mentions go with the message as context (current text, capped).
      const attached = target.attachments.peek();
      target.attachments.value = [];
      const uploads = target.uploads.peek();
      target.uploads.value = [];
      pageNotesGone(target, uploads);
      const restoreBox = () => {
        // A command's model and tools were for this message only (D203 audit).
        target.nextTurnModel = null;
        target.nextTurnTools = null;
        target.nextTurnEffort = null;
        target.attachments.value = [...attached, ...target.attachments.peek()];
        target.uploads.value = [...uploads, ...target.uploads.peek()];
        if (message.trim() && !target.draft.peek()) target.draft.value = message;
      };
      const context: string[] = [];
      const cards: SentAttachment[] = [];
      for (const path of attached) {
        if (path.startsWith("@")) {
          context.push(await mentionContext(services, path, sessions, target, message));
          cards.push({ kind: "mention", name: mentionLabel(path) });
          continue;
        }
        // As the workspace names it ("api/…" in another folder of a multi-root workspace, D251).
        const rel =
          (workspace.root.peek() ? workspace.relative(path) : relativePath("", path)) || path;
        // Excluded from the agent (D199): named, not sent.
        if (agentIgnored(services, path)) {
          context.push(`Attached file ${rel} (excluded from the agent: its content wasn't sent)`);
          cards.push({ kind: "file", name: rel });
          continue;
        }
        // Sound, video and other files that aren't text (D485): named with what they are, never
        // read as text (a video's bytes as a message), and played from the card.
        const binary = await binaryFile(services, path);
        if (binary) {
          const what = [mediaKind(path) ?? "", fileSizeLabel(binary.size)]
            .filter(Boolean)
            .join(", ");
          context.push(
            `Attached file ${rel} (${what}). It isn't text, so its content isn't included here; it is in the project at that path.`,
          );
          cards.push({ kind: "file", name: rel, path, size: binary.size });
          continue;
        }
        const text = await readText(services, path);
        cards.push({
          kind: "file",
          name: rel,
          ...(text !== null && {
            preview: previewOf(text, 300),
            text: viewText(text),
            lines: countLines(text),
          }),
        });
        if (text === null) context.push(`Attached file ${rel} (couldn't be read)`);
        // Sent whole, an attached file counts as read (D309: edit_file needs no read_file first).
        else if (text.length <= 20000) target.changeset.noteSeen(path, text);
        if (text !== null)
          context.push(
            `Attached file ${rel}:\n\`\`\`\n${text.length > 20000 ? `${text.slice(0, 20000)}\n… (truncated; use read_file for the rest)` : text}\n\`\`\``,
          );
      }
      for (const u of uploads) {
        // The IDE's own agent copies a kept file in with save_attachment; another agent has its
        // own file tools and the paths.
        const c = uploadContext(u, !target.model.peek()?.startsWith("acp/"));
        if (c) context.push(c);
        cards.push(sentAttachment(u));
      }
      // Attached MCP resources that changed since (D204, resources/subscribe).
      context.push(...(await extraSendContext(target)));
      // D330: in Plan mode, the plan file as the user edited it.
      context.push(...(await planEditContext(target)));
      // "/name args": /init, or a prompt file from <workspace folder>/commands, .claude/commands,
      // .cursor/commands or the user's own (D200: front matter, $1…$9, !`shell`, @files); else an
      // MCP prompt or an external agent's own command (D200).
      const custom = agentsOwn
        ? null
        : await promptSlash(services, target, message).catch((err) => {
            restoreBox();
            throw err;
          });
      if (custom) {
        context.unshift(custom.context);
        if (custom.model) target.nextTurnModel = custom.model;
        target.nextTurnTools = custom.turnTools ?? null;
      } else {
        const extra = await expandExtraSlash(message, target);
        if (extra) context.unshift(extra);
      }
      const images = uploads.filter((u) => u.kind === "image").map((u) => u.data);
      const text = message.trim() || "(See the attachments.)";
      const extras = {
        ...(images.length && { images }),
        ...(cards.length && { attachments: cards }),
      };
      // A send that didn't start loses nothing: the text, the attachments and the pasted files
      // go back to the box.
      const restore = restoreBox;
      // Finished meanwhile (reading the attachments): it's sent as a new message instead. Started
      // meanwhile (a round's next agent, a report): it's queued rather than refused (D244).
      if (target.busyNow() && target.canQueue()) {
        // A message joining the running turn skips the turn's start, where UserPromptSubmit
        // hooks run: they run here (a held one goes through them when it's sent).
        if (target.joinsTurn()) {
          const hook = await target.runHook("UserPromptSubmit", { prompt: text });
          if (hook?.block || hook?.halt) {
            restore();
            throw new Error(`A hook stopped this message: ${hook.reason}`);
          }
          if (hook?.context) context.push(`From the user's hooks:\n${hook.context}`);
        }
        // The cards go with it, so Take back / Stop can put them back in the box (D160).
        // The turn may have ended or been stopped while the hook ran: the message and its cards
        // go back to the box rather than being lost.
        try {
          const queued = target.enqueue(text, context, { ...extras, uploads, paths: attached });
          return { session: target.id, queued: queued.id };
        } catch (err) {
          restore();
          throw err;
        }
      }
      const done = target.send(text, context, extras);
      if (wait === false) {
        done.catch(restore);
        return { session: target.id };
      }
      try {
        await done;
      } catch (err) {
        restore();
        throw err;
      }
      const last = [...target.items].reverse().find((i) => i.type === "assistant" && i.text);
      return {
        session: target.id,
        answer: last?.type === "assistant" ? last.text : "",
        pending: target.changeset.files.peek().map((f) => f.path),
        error: target.error.peek(),
      };
    },
  });
}

// Built-in MCP server control (D64): starts/stops the Rust server with the `mcp.enabled` setting,
// keeps its catalog (commands → tools, state paths → resources) current, and runs forwarded calls
// as caller `{ kind: "mcp", client }` (a chat's external agent: `{ kind: "acp" }`, D419) so the
// permission policy decides. Status bar shows it.

import type { CommandInfo } from "../../core/dispatcher/index";
import type { Caller } from "../../core/dispatcher/types";
import type { BuiltinExtension } from "../../core/extensions/index";
import { hasBackend } from "../../core/ipc/invoke";
import { clipboardIpc, type McpInfo, type McpRequest, mcpIpc } from "../../core/ipc/system";
import { chatToken, type LentTo, mcpAgentAccess, newChatKey } from "../../core/mcp/agentAccess";
import { readAllowedClients } from "../../core/mcp/allowedClients";
import { appGuides, type ConnectTarget, serverName, shellQuote } from "../../core/mcp/connectApps";
import { product } from "../../core/product";
import { effect, signal } from "../../core/reactive/index";
import { s } from "../../core/schema/index";
import { showDialog } from "../../ui/Dialog";
import type { WorkbenchServices } from "../../workbench/services";
import { showConnectDialog } from "./connectDialog";
import manifest from "./extension.json";
import { registerIdeIntegration } from "./ideIntegration";

const CATALOG_REFRESH_MS = 5000;

export const mcpExtension: BuiltinExtension<WorkbenchServices> = {
  manifest,
  activate({ subscriptions: sub, services }) {
    const { dispatcher, settings, state, statusBar, events, notifications } = services;
    const running = signal<McpInfo | null>(null);
    let lastCatalog = "";

    const pushCatalog = () => {
      if (!running.peek()) return;
      const tools = dispatcher
        .list()
        .filter((c: CommandInfo) => c.agent !== "hidden" && !c.id.startsWith("mcp."))
        .map((c) => ({
          command: c.id,
          title: c.category ? `${c.category}: ${c.title}` : c.title,
          description: c.description,
          inputSchema: c.inputSchema,
          core: c.agent === "core",
          readOnly: c.effects.every((e) => e === "read"),
        }));
      const resources = state.list().map((p) => ({ uri: p.path, description: p.description }));
      const key = JSON.stringify([tools.map((t) => t.command), resources.map((r) => r.uri)]);
      if (key === lastCatalog) return;
      lastCatalog = key;
      void mcpIpc.setCatalog(tools, resources).catch(() => {});
    };

    /** The chats borrowing the server, by the key in their token (D419). */
    const chats = new Map<string, LentTo>();
    const chatKeys = new Map<string, string>();

    const handle = (request: McpRequest) => {
      // Only Claude Code's WebSocket cancels calls (D223); nothing to drop here.
      if (request.kind === "cancel") return;
      // A chat's agent (its token carried the chat's key, D419) is that chat's caller; any
      // other client, or a key no chat holds any more, is an MCP client.
      const chat = request.chat ? chats.get(request.chat) : undefined;
      const caller: Caller = chat
        ? { kind: "acp", agent: chat.agent, session: chat.session }
        : { kind: "mcp", client: request.client };
      const work =
        request.kind === "call"
          ? dispatcher.execute(request.command, request.input ?? {}, caller)
          : state.get(request.uri, { budget: 50_000 }).then((snap) => snap.value);
      const fail = (err: unknown) =>
        mcpIpc.respond(request.id, null, err instanceof Error ? err.message : String(err));
      // A result that can't be sent (not JSON) still answers, with why: the client would wait.
      void work
        .then((result) => mcpIpc.respond(request.id, result).catch(fail), fail)
        .catch(() => {});
    };

    /** External agents borrowing the server (D211): it stays up while any does. */
    const borrowers = new Set<string>();
    const enabled = () => settings.peek<boolean>("mcp.enabled") === true || borrowers.size > 0;
    /**
     * The start in flight, shared: the setting's effect and mcp.start both call start(), and
     * stop() must wait for it, or a server that finishes starting after Stop keeps running.
     */
    let starting: Promise<void> | null = null;
    const start = (): Promise<void> => {
      if (!hasBackend() || running.peek()) return Promise.resolve();
      if (starting) return starting;
      const attempt = (async () => {
        try {
          running.value = await mcpIpc.start(handle);
          lastCatalog = "";
          pushCatalog();
        } catch (err) {
          notifications.show(
            "error",
            `MCP server didn't start: ${err instanceof Error ? err.message : String(err)}`,
          );
        } finally {
          starting = null;
        }
        // Turned off while it started: the stop() that ran then found nothing to stop yet.
        if (!enabled()) await stop();
      })();
      starting = attempt;
      return attempt;
    };
    /** `force` stops even if the setting is on again (disposal); otherwise a stale stop yields. */
    const stop = async (force = false) => {
      if (starting) {
        await starting;
        if (!force && enabled()) return;
      }
      if (!running.peek()) return;
      await mcpIpc.stop().catch(() => {});
      running.value = null;
    };

    sub.add(
      effect(() => {
        const on = settings.get<boolean>("mcp.enabled") === true;
        // Off with chats still borrowing it (D211): it stops when the last one leaves.
        if (on) void start();
        else if (borrowers.size === 0) void stop();
        return undefined;
      }),
    );
    // Other apps find this window's server only while the setting is on (D497): a server that
    // runs because a chat borrowed it stays that chat's.
    sub.add(
      effect(() => {
        const announced = running.value !== null && settings.get<boolean>("mcp.enabled") === true;
        if (hasBackend()) void mcpIpc.announce(announced).catch(() => {});
        return undefined;
      }),
    );
    /** What another app starts to reach the IDE: this executable, finding the window itself. */
    const connectTarget = async (): Promise<ConnectTarget> => {
      const proxy = await mcpIpc.stdioProxy();
      return {
        command: proxy.command,
        args: proxy.connectArgs,
        name: serverName(product.nameShort),
      };
    };
    const copy = (text: string, what: string) => {
      void clipboardIpc.writeText(text).then(
        () => notifications.show("info", `${what} copied.`),
        () => notifications.show("warning", "Couldn't copy; select the text instead."),
      );
    };
    mcpAgentAccess.provide({
      acquire: async (owner, chat) => {
        borrowers.add(owner);
        await start();
        const info = running.peek();
        if (!info) {
          borrowers.delete(owner);
          return null;
        }
        if (!chat) return { url: info.url, token: info.token };
        // One key per borrower: asked again (a session loaded twice), the same chat's.
        const key = chatKeys.get(owner) ?? newChatKey((bytes) => crypto.getRandomValues(bytes));
        chatKeys.set(owner, key);
        chats.set(key, chat);
        return { url: info.url, token: chatToken(info.token, key) };
      },
      release: (owner) => {
        const key = chatKeys.get(owner);
        if (key) {
          chats.delete(key);
          chatKeys.delete(owner);
        }
        if (!borrowers.delete(owner)) return;
        if (!enabled()) void stop();
      },
    });
    sub.add({ dispose: () => mcpAgentAccess.provide(null) });
    sub.add(events.on("command.registered", () => queueMicrotask(pushCatalog)));
    const timer = setInterval(pushCatalog, CATALOG_REFRESH_MS);
    sub.add({ dispose: () => clearInterval(timer) });
    sub.add({ dispose: () => void stop(true) });

    sub.add(
      statusBar.add({
        id: "mcp",
        name: "MCP servers",
        alignment: "right",
        priority: 10,
        text: () => (running.value ? "$(radio) MCP" : ""),
        tooltip: () => {
          const info = running.value;
          return info ? `MCP server on ${info.url} (click for connection info)` : "";
        },
        command: "mcp.showConnectionInfo",
      }),
    );

    sub.add(
      dispatcher.register({
        id: "mcp.start",
        title: "Start MCP server",
        category: "MCP",
        description: "Turns on the MCP server (sets mcp.enabled) and shows how to connect.",
        input: s.empty(),
        effects: [],
        agent: "hidden",
        run: async (_input, ctx) => {
          await settings.update("mcp.enabled", true, "user");
          await start();
          await ctx.execute("mcp.showConnectionInfo");
        },
      }),
    );
    sub.add(
      dispatcher.register({
        id: "mcp.stop",
        title: "Stop MCP server",
        category: "MCP",
        description:
          "Turns off the MCP server (clears mcp.enabled); connected clients are cut off.",
        input: s.empty(),
        effects: [],
        agent: "hidden",
        run: async () => {
          await settings.update("mcp.enabled", false, "user");
          await stop();
        },
      }),
    );
    sub.add(
      dispatcher.register({
        id: "mcp.showConnectionInfo",
        title: "Show MCP connection info",
        category: "MCP",
        description:
          "Shows how another app connects to the running MCP server: a setup snippet per app, and the server's address and token.",
        input: s.empty(),
        effects: [],
        agent: "hidden",
        run: async () => {
          const info = running.peek();
          if (!info) throw new Error('The MCP server is off. Run "MCP: Connect another app".');
          await showConnectDialog({ target: await connectTarget(), info, copy });
        },
      }),
    );
    sub.add(
      dispatcher.register({
        id: "mcp.connectApp",
        title: "Connect another app…",
        category: "MCP",
        description:
          "Shows how to set up another app on this computer (Claude Desktop, Claude Code, Cursor, VS Code, Codex or any MCP client) to use the IDE's commands and state. Asks before turning the MCP server on (mcp.enabled) when it's off.",
        input: s.empty(),
        effects: [],
        agent: "hidden",
        run: async (_input, ctx) => {
          if (settings.peek<boolean>("mcp.enabled") !== true) {
            const choice = await showDialog<"on" | "cancel">({
              title: "Turn on the MCP server?",
              message:
                "Other apps reach the IDE through its MCP server, which is off. It listens on this computer only and needs a token; reading is allowed, and anything that changes files, runs programs or reaches the network asks you first.",
              actions: [
                { label: "Cancel", value: "cancel" },
                { label: "Turn on", value: "on", variant: "primary" },
              ],
              cancelValue: "cancel",
            });
            if (choice !== "on") return;
            await settings.update("mcp.enabled", true, "user");
          }
          await start();
          await ctx.execute("mcp.showConnectionInfo");
        },
      }),
    );
    sub.add(
      dispatcher.register({
        id: "mcp.setupSnippets",
        title: "MCP setup for other apps",
        category: "MCP",
        description:
          "Returns what another app's configuration needs to start the IDE's MCP server: the command and arguments (commandLine: both as one shell line), and a ready snippet per app (Claude Desktop, Claude Code, Cursor, VS Code, Codex, other). Changes nothing.",
        input: s.empty(),
        effects: ["read"],
        agent: "discoverable",
        run: async () => {
          const target = await connectTarget();
          return {
            command: target.command,
            args: [...target.args],
            name: target.name,
            commandLine: [target.command, ...target.args].map(shellQuote).join(" "),
            enabled: settings.peek<boolean>("mcp.enabled") === true,
            apps: appGuides(target).map((g) => ({ id: g.id, label: g.label, snippet: g.snippet })),
          };
        },
      }),
    );
    sub.add(
      dispatcher.register({
        id: "mcp.forgetAllowedApps",
        title: "Forget allowed apps",
        category: "MCP",
        description:
          "Clears the list of apps allowed to run commands without asking (mcp.allowedClients): every app connected over MCP asks again.",
        input: s.empty(),
        effects: ["write"],
        agent: "hidden",
        run: async () => {
          await settings.update("mcp.allowedClients", {}, "user");
          notifications.show("info", "Apps connected over MCP ask again.");
        },
      }),
    );
    // Claude Code's /ide (D204).
    registerIdeIntegration(sub, services);
    sub.add(
      state.register("ide://mcp", {
        description:
          "MCP server: whether it runs, its URL (the token is not exposed here), whether other apps can find it, and the apps allowed to run commands without asking.",
        get: () => ({
          enabled: settings.peek("mcp.enabled") === true,
          running: running.peek() !== null,
          url: running.peek()?.url ?? null,
          announced: running.peek() !== null && settings.peek("mcp.enabled") === true,
          allowedClients: readAllowedClients(settings.peek<unknown>("mcp.allowedClients")),
        }),
      }),
    );
  },
};

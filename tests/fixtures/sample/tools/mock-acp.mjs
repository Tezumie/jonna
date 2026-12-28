// A tiny ACP agent over stdio (newline-delimited JSON-RPC) for tests/scripts/m6-94.jsonc: on a
// prompt it thinks, reads README.md through the client, asks permission, writes the file back
// with a line added (through the client), and answers. D200 (agent-m7-1-mcp.jsonc): it can load
// a session (session/load replays the chat), lists its own slash commands, and "exit now" makes
// it answer and quit, so the next message starts it again and loads the session.
// D208 (acp-m7-6.jsonc): "agent writes itself" writes files without the client (as Codex does),
// streams a Guardian review before the PowerShell command it reviewed and a denied one, and
// reports usage (usage_update with a cost, and usage in its answer); "scratch check" writes and
// reads in its folder through the client and tries a file outside it.
// D489 (acp-parity-d489.jsonc), with --parity: it has /compact and /context commands of its own,
// session modes (default, acceptEdits, plan), and "parity …" messages: a plan in two updates, a
// permission request with its own three answers and a plan, one with a diff, a step that returns
// a picture, work it does by itself after its turn ended, a name for its session, and calls of
// the IDE's lent commands (the connectors' tools, the chat's own tools).
// D573 (acp-dialects-d573.jsonc), with --d573: what other agents send in their own way: a to-do
// step in place of a plan, and subagents marked by the subagent's id or by its child session.
import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { createInterface } from "node:readline";

let nextId = 1;
const pending = new Map();
const send = (msg) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
const request = (method, params) =>
  new Promise((resolve) => {
    const id = `a${nextId++}`;
    pending.set(id, resolve);
    send({ id, method, params });
  });
// Its settings (D193): a model and a reasoning level, as ACP session config options.
const current = { model: "fast", effort: "low" };
const configOptions = () => [
  {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: current.model,
    options: [
      { value: "fast", name: "Fast model" },
      { value: "smart", name: "Smart model" },
    ],
  },
  {
    id: "effort",
    name: "Effort",
    category: "thought_level",
    type: "select",
    currentValue: current.effort,
    options: [
      { value: "low", name: "Low" },
      { value: "high", name: "High" },
    ],
  },
];
const update = (sessionId, u) =>
  send({ method: "session/update", params: { sessionId, update: u } });
// The session this process picked up with session/load, if any.
let loadedFrom = null;
const commands = (sessionId) =>
  update(sessionId, {
    sessionUpdate: "available_commands_update",
    availableCommands: [
      {
        name: "mock-plan",
        description: "Plan with the mock agent",
        input: { hint: "what to plan" },
      },
      { name: "mock-status", description: "Show the mock agent's status" },
      ...(parity
        ? [
            { name: "compact", description: "Compact the mock agent's own context" },
            { name: "context", description: "The mock agent's own context report" },
          ]
        : []),
    ],
  });

/** The MCP servers the IDE handed over with the session (D211). */
let mcpServers = [];

/** One Streamable HTTP MCP request (JSON or an SSE stream with one answer). */
async function mcpCall(server, sessionHeader, body) {
  const headers = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    ...Object.fromEntries(server.headers.map((h) => [h.name, h.value])),
    ...(sessionHeader.id && { "mcp-session-id": sessionHeader.id }),
  };
  const res = await fetch(server.url, { method: "POST", headers, body: JSON.stringify(body) });
  sessionHeader.id ??= res.headers.get("mcp-session-id") ?? undefined;
  if (body.id === undefined) return null;
  const text = await res.text();
  if (!text)
    throw new Error(`HTTP ${res.status} ${res.headers.get("content-type")} for ${body.method}`);
  if ((res.headers.get("content-type") ?? "").includes("text/event-stream")) {
    for (const line of text.split("\n"))
      if (line.startsWith("data:") && line.slice(5).trim()) {
        const m = JSON.parse(line.slice(5));
        if (m.id === body.id) return m;
      }
    return null;
  }
  return JSON.parse(text);
}

/** With MOCK_ACP_STDIO_MCP=1 it takes only stdio MCP servers (D223), as many agents do. */
const stdioOnly = process.env.MOCK_ACP_STDIO_MCP === "1";
const slowSettings = process.argv.includes("--slow-settings");
/** D489: commands of its own named like the IDE's, and session modes. */
const parity = process.argv.includes("--parity");
/**
 * D591: with --steering it takes a message into a running turn (`_session/steering`, as Claude
 * Code's and Codex's adapters do). `steerable` is the turn that reads them, when one runs.
 */
const steering = process.argv.includes("--steering");
let steerable = null;
// Whether the client said it takes the agent's own reports of its background tasks (D525).
let asyncTasksAsked = false;
let mode = "default";
const modes = () => ({
  currentModeId: mode,
  availableModes: [
    { id: "default", name: "Manual" },
    { id: "acceptEdits", name: "Accept edits" },
    { id: "plan", name: "Plan mode" },
  ],
});

/** One of the IDE's commands through its lent MCP server (ide_run_command): the result's parts. */
async function ideCommand(command, input) {
  const server = mcpServers.find((s) => s.type === "http");
  if (!server) return [{ type: "text", text: "no IDE tools" }];
  const session = {};
  const call = (body) => mcpCall(server, session, body);
  await call({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "mock-acp", version: "1" },
    },
  });
  await call({ jsonrpc: "2.0", method: "notifications/initialized" });
  const r = await call({
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: { name: "ide_run_command", arguments: { command, input } },
  });
  return r?.result?.content ?? [{ type: "text", text: JSON.stringify(r?.error ?? r) }];
}
const partsText = (parts) =>
  parts.map((p) => (p.type === "text" ? p.text : `[${p.type} ${p.mimeType ?? ""}]`)).join(" ");

/** A 1x1 PNG. */
const DOT =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

/** A stdio MCP server started as the session says (command, args, env): one request at a time. */
function stdioMcp(server) {
  const env = { ...process.env };
  for (const e of server.env ?? []) env[e.name] = e.value;
  const child = spawn(server.command, server.args ?? [], {
    env,
    stdio: ["pipe", "pipe", "inherit"],
  });
  const waiting = new Map();
  createInterface({ input: child.stdout }).on("line", (line) => {
    if (!line.trim()) return;
    const m = JSON.parse(line);
    if (m.id !== undefined && waiting.has(m.id)) {
      waiting.get(m.id)(m);
      waiting.delete(m.id);
    }
  });
  return {
    call: (body) =>
      new Promise((resolve, reject) => {
        if (body.id !== undefined) waiting.set(body.id, resolve);
        child.stdin.write(`${JSON.stringify(body)}\n`);
        if (body.id === undefined) resolve(null);
        else setTimeout(() => reject(new Error(`no answer to ${body.method}`)), 30000);
      }),
    close: () => child.stdin.end(),
  };
}

/** Reads the most recent terminal through the IDE's MCP tools. */
async function readTerminalThroughIde() {
  if (stdioOnly) {
    const server = mcpServers.find((s) => s.type === undefined && s.command);
    if (!server) return "no IDE tools";
    // The token travels in the environment, never on the command line.
    if (server.args.some((a) => /^[0-9a-f]{40,}$/.test(a))) return "token on the command line";
    const mcp = stdioMcp(server);
    try {
      return `${await readTerminal((body) => mcp.call(body))} over stdio`;
    } finally {
      mcp.close();
    }
  }
  const server = mcpServers.find((s) => s.type === "http");
  if (!server) return "no IDE tools";
  const session = {};
  return readTerminal((body) => mcpCall(server, session, body));
}

async function readTerminal(mcpRequest) {
  await mcpRequest({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "mock-acp", version: "1" },
    },
  });
  await mcpRequest({ jsonrpc: "2.0", method: "notifications/initialized" });
  const listed = await mcpRequest({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  const names = (listed?.result?.tools ?? []).map((t) => t.name);
  const tool = names.find((n) => n.includes("readOutput"));
  if (!tool) return `no read tool in ${names.length} tools`;
  const r = await mcpRequest({
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: { name: tool, arguments: { lines: 50 } },
  });
  const out = (r?.result?.content ?? []).map((c) => c.text ?? "").join("");
  return out.includes("TERMINAL-MARKER-42") ? "saw the marker" : `no marker: ${out.slice(0, 200)}`;
}

// ---- D562 (acp-sessions-d562.jsonc), with --d562: an agent that keeps its sessions ----
// Its sessions outlive the process (a file in the system's temp folder, named after the folder
// it runs in: a file in the project would show as a change of the agent's), so another process
// lists, loads, forks and renames them. Each prompt but a session's first announces a place to
// rewind to or fork from ("before:<turn>"). "d562 …" messages send what the client said it
// takes: a notice, a compaction, several plans (its own, a subagent's, a document), a suggested
// next prompt. "d562 recall" answers with the messages it remembers, and whether it was handed a
// recap. Everything here is behind the flag: without it nothing below runs.
const d562 = process.argv.includes("--d562");
const d562Node = d562
  ? {
      fs: await import("node:fs"),
      os: await import("node:os"),
      crypto: await import("node:crypto"),
    }
  : null;
/** What the client said it takes (`initialize`), by short name. */
const d562Declared = new Set();
let d562Made = 0;
const d562File = () => {
  const folder = process.cwd().replace(/\\/g, "/").toLowerCase();
  const hash = d562Node.crypto.createHash("sha1").update(folder).digest("hex").slice(0, 16);
  return `${d562Node.os.tmpdir()}/ide-mock-acp-d562-${hash}.json`;
};
/** The store as it is on disk now: other processes of the mock write it too. */
const d562Load = () => {
  try {
    const store = JSON.parse(d562Node.fs.readFileSync(d562File(), "utf8"));
    return store && typeof store === "object" ? store : {};
  } catch {
    return {};
  }
};
const d562Save = (store) => {
  const file = d562File();
  const temp = `${file}.${process.pid}.tmp`;
  try {
    d562Node.fs.writeFileSync(temp, JSON.stringify(store));
    d562Node.fs.renameSync(temp, file);
  } catch {
    // Another process holds the file (Windows): written in place.
    d562Node.fs.writeFileSync(file, JSON.stringify(store));
  }
};
/** Now, and later than every session's last change (the list's order never ties). */
const d562Now = (store) =>
  Math.max(Date.now(), ...Object.values(store).map((s) => (s.updatedAt ?? 0) + 1));
const d562NewId = () => `d562-${Date.now().toString(36)}-${process.pid}-${++d562Made}`;
const d562SameFolder = (a, b) => {
  const flat = (p) =>
    String(p ?? "")
      .replace(/\\/g, "/")
      .replace(/\/+$/, "")
      .toLowerCase();
  return flat(a) === flat(b);
};
const d562Wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** A request about sessions. True: answered here. */
function d562Request(msg) {
  const p = msg.params ?? {};
  const ok = (result) => {
    send({ id: msg.id, result });
    return true;
  };
  const fail = (message, code = -32602) => {
    send({ id: msg.id, error: { code, message } });
    return true;
  };
  if (msg.method === "initialize") {
    const caps = p.clientCapabilities ?? {};
    const session = caps.session ?? {};
    const has = (v) => typeof v === "object" && v !== null;
    d562Declared.clear();
    if (has(caps.plan)) d562Declared.add("plan");
    for (const name of ["notices", "compaction", "cursors", "rewind", "promptSuggestions"])
      if (has(session[name])) d562Declared.add(name);
    if (caps._meta?.["subagent-transcript"] === true) d562Declared.add("subagent-transcript");
    return ok({
      protocolVersion: 1,
      agentCapabilities: {
        loadSession: true,
        mcpCapabilities: stdioOnly ? {} : { http: true },
        quota: {},
        sessionCapabilities: { fork: {}, list: {}, title: {}, close: {}, resume: {} },
      },
      authMethods: [],
      agentInfo: { name: "mock-acp" },
    });
  }
  if (msg.method === "session/new") {
    mcpServers = p.mcpServers ?? [];
    const store = d562Load();
    const sessionId = d562NewId();
    store[sessionId] = {
      title: "",
      cwd: p.cwd ?? process.cwd(),
      updatedAt: d562Now(store),
      turns: [],
    };
    d562Save(store);
    setTimeout(() => commands(sessionId), 20);
    return ok({ sessionId, configOptions: configOptions(), modes: modes() });
  }
  if (msg.method === "session/load" || msg.method === "session/resume") {
    mcpServers = p.mcpServers ?? [];
    const session = d562Load()[p.sessionId];
    if (!session) return fail(`no session ${p.sessionId}`);
    loadedFrom = p.sessionId;
    // Loading replays the conversation before the answer; resuming doesn't.
    if (msg.method === "session/load")
      for (const turn of session.turns) {
        update(p.sessionId, {
          sessionUpdate: "user_message_chunk",
          content: { type: "text", text: turn.user },
        });
        if (turn.answer)
          update(p.sessionId, {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: turn.answer },
          });
      }
    commands(p.sessionId);
    return ok({ configOptions: configOptions(), modes: modes() });
  }
  if (msg.method === "session/rewind") {
    const store = d562Load();
    const session = store[p.sessionId];
    const at = /^before:(\d+)$/.exec(String(p.cursorId ?? ""));
    if (!session) return fail(`no session ${p.sessionId}`);
    if (!at || Number(at[1]) > session.turns.length) return fail(`no cursor ${p.cursorId}`);
    session.turns.length = Number(at[1]);
    session.updatedAt = d562Now(store);
    d562Save(store);
    update(p.sessionId, { sessionUpdate: "session_rewound", cursorId: p.cursorId });
    return ok({});
  }
  if (msg.method === "session/fork") {
    const store = d562Load();
    const from = store[p.sessionId];
    if (!from) return fail(`no session ${p.sessionId}`);
    let keep = from.turns.length;
    if (p.cursorId !== undefined && p.cursorId !== null) {
      const at = /^before:(\d+)$/.exec(String(p.cursorId));
      if (!at || Number(at[1]) > from.turns.length) return fail(`no cursor ${p.cursorId}`);
      keep = Number(at[1]);
    }
    const sessionId = d562NewId();
    store[sessionId] = {
      title: `${from.title} (fork)`,
      cwd: p.cwd ?? from.cwd,
      updatedAt: d562Now(store),
      turns: from.turns.slice(0, keep).map((t) => ({ ...t })),
    };
    d562Save(store);
    return ok({ sessionId, configOptions: configOptions(), modes: modes() });
  }
  if (msg.method === "session/list") {
    // Sessions nothing was said in aren't saved ones (a chat that only started the agent).
    const sessions = Object.entries(d562Load())
      .filter(([, s]) => s.turns.length > 0 && (!p.cwd || d562SameFolder(s.cwd, p.cwd)))
      .sort(([, a], [, b]) => b.updatedAt - a.updatedAt)
      .map(([sessionId, s]) => ({
        sessionId,
        cwd: s.cwd,
        title: s.title,
        updatedAt: new Date(s.updatedAt).toISOString(),
      }));
    return ok({ sessions });
  }
  if (msg.method === "session/set_title") {
    const store = d562Load();
    const session = store[p.sessionId];
    if (!session) return fail(`no session ${p.sessionId}`);
    session.title = String(p.title ?? "");
    d562Save(store);
    return ok({});
  }
  if (msg.method === "session/close") return ok({});
  return false;
}

/** A prompt of a --d562 session: always answered here (true). */
async function d562Prompt(id, sessionId, blocks) {
  const say = (text) =>
    update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
  // The user's own text is the last text block: what the client adds comes before it.
  const texts = (blocks ?? []).filter((b) => b.type === "text").map((b) => b.text ?? "");
  const text = (texts[texts.length - 1] ?? "").trim();
  const recap = texts.slice(0, -1).some((t) => t.startsWith("Earlier in this conversation"));
  const earlier = d562Load()[sessionId]?.turns ?? [];
  const index = earlier.length;
  let answer = "";
  const answerWith = (said) => {
    answer += said;
    say(said);
  };
  /** The turn joins what the session remembers, whatever other processes wrote meanwhile. */
  const remember = () => {
    const store = d562Load();
    const session = store[sessionId] ?? { title: "", cwd: process.cwd(), turns: [] };
    store[sessionId] = session;
    session.turns.push({ user: text, answer });
    if (index === 0) session.title = text.slice(0, 30);
    session.updatedAt = d562Now(store);
    d562Save(store);
  };
  const done = () => {
    remember();
    send({ id, result: { stopReason: "end_turn" } });
    return true;
  };
  if (index > 0 && d562Declared.has("cursors"))
    update(sessionId, {
      sessionUpdate: "cursor_update",
      cursorId: `before:${index}`,
      capabilities: { fork: {}, rewind: {} },
      anchor: { type: "user_message", index },
    });
  if (index === 0)
    update(sessionId, { sessionUpdate: "session_info_update", title: text.slice(0, 30) });
  const is = (start) => text.toLowerCase().startsWith(start);
  if (is("d562 caps")) {
    const order = [
      "plan",
      "notices",
      "compaction",
      "cursors",
      "rewind",
      "promptSuggestions",
      "subagent-transcript",
    ];
    answerWith(`MOCK caps: ${order.filter((name) => d562Declared.has(name)).join(" ")}`);
    return done();
  }
  if (is("d562 recall")) {
    answerWith(
      `MOCK remembers: ${earlier.map((t) => t.user).join(" | ")} (recap: ${recap ? "yes" : "no"})`,
    );
    return done();
  }
  if (is("d562 notice")) {
    if (d562Declared.has("notices"))
      update(sessionId, {
        sessionUpdate: "notice",
        severity: "warning",
        title: "Connector failed",
        description: "demo: connection closed",
      });
    // What an agent writes into its answer for a client that takes no notices.
    else answerWith("\n\n> **Connector failed:** demo: connection closed\n\n");
    answerWith("MOCK noticed.");
    return done();
  }
  if (is("/compact") || is("d562 compact")) {
    if (!d562Declared.has("compaction")) {
      answerWith("MOCK compacted its own context.");
      return done();
    }
    const compactionId = `compaction-${index}`;
    update(sessionId, { sessionUpdate: "compaction_update", compactionId, status: "in_progress" });
    await d562Wait(300);
    for (const part of ["Summary part one. ", "Part two."])
      update(sessionId, {
        sessionUpdate: "compaction_summary_chunk",
        compactionId,
        content: { type: "text", text: part },
      });
    // The end carries no summary (the chunks were it); a second one adds what started it.
    update(sessionId, { sessionUpdate: "compaction_update", compactionId, status: "completed" });
    update(sessionId, {
      sessionUpdate: "compaction_update",
      compactionId,
      status: "completed",
      _meta: { jetbrains: { air: { contextCompaction: { trigger: "manual" } } } },
    });
    return done();
  }
  if (is("d562 plans")) {
    const items = (planId, entries) =>
      update(sessionId, {
        sessionUpdate: "plan_update",
        plan: {
          type: "items",
          planId,
          entries: entries.map(([content, status]) => ({ content, status, priority: "medium" })),
        },
      });
    const markdown = (planId, content) =>
      update(sessionId, {
        sessionUpdate: "plan_update",
        plan: { type: "markdown", planId, content },
      });
    items("plan", [
      ["Read", "completed"],
      ["Change", "in_progress"],
      ["Test", "pending"],
    ]);
    // A subagent with a checklist of its own, named after the step that launched it.
    update(sessionId, {
      sessionUpdate: "tool_call",
      toolCallId: "sub1",
      title: "Look around",
      kind: "think",
      status: "in_progress",
      rawInput: {
        subagent_type: "Explore",
        description: "Look around",
        prompt: "Look around the code",
      },
    });
    items("plan:sub1", [
      ["Find files", "in_progress"],
      ["Report", "pending"],
    ]);
    update(sessionId, {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "Child says hi." },
      _meta: { claudeCode: { parentToolUseId: "sub1" } },
    });
    update(sessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId: "sub1",
      status: "completed",
    });
    // A plan as a document, sent again whole as it grows; and one the client shows elsewhere.
    markdown("doc-1", "# Plan doc\n\nStep one");
    markdown("doc-1", "# Plan doc\n\nStep one\n\nStep two");
    markdown("plan-mode:x", "HIDDEN PLAN");
    answerWith("MOCK planned.");
    return done();
  }
  if (is("d562 remove plan")) {
    update(sessionId, { sessionUpdate: "plan_removed", planId: "plan" });
    answerWith("MOCK removed.");
    return done();
  }
  if (is("d562 suggest")) {
    answerWith("MOCK suggests.");
    done();
    // After the turn, in both forms an agent may use.
    if (d562Declared.has("promptSuggestions"))
      setTimeout(() => {
        update(sessionId, {
          sessionUpdate: "prompt_suggestions_update",
          suggestions: [{ prompt: [{ type: "text", text: "run the tests" }] }],
        });
        update(sessionId, {
          sessionUpdate: "session_info_update",
          _meta: { promptSuggestions: { suggestions: [{ text: "run the tests" }] } },
        });
      }, 80);
    return true;
  }
  answerWith(`MOCK heard: ${text.split("\n")[0]}`);
  return done();
}

// ---- D573 (acp-dialects-d573.jsonc), with --d573: other agents' ways of saying things ----
// "d573-todo": a checklist kept with a to-do step and no plan (as OpenCode's `todowrite`): the
// step first with no input, then the whole list in each update, with a pause for the test to
// see the list half done. "d573-tagged": a subagent whose words and steps are marked with the
// subagent's own id (as Copilot's). "d573-child": one marked with its child session (as
// OpenCode's), whose launching step gets its input in an update. Everything here is behind the
// flag: without it nothing below runs.
const d573 = process.argv.includes("--d573");

/** A prompt of a --d573 session. True: answered here. */
async function d573Prompt(id, sessionId, blocks) {
  // The user's own text is the last text block: what the client adds comes before it.
  const texts = (blocks ?? []).filter((b) => b.type === "text").map((b) => b.text ?? "");
  const text = texts[texts.length - 1] ?? "";
  const say = (said, meta) =>
    update(sessionId, {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: said },
      ...(meta && { _meta: meta }),
    });
  const done = () => {
    send({ id, result: { stopReason: "end_turn" } });
    return true;
  };
  // D574 (acp-dialects-d574.jsonc): what two agents send beside the protocol when asked.
  // "d574-events": two subagents at once, the second speaking first, with the agent's event
  // saying which step launched it (as Copilot's), and a detached command whose end comes as an
  // event after the turn. "d574-after": a subagent started to run on, whose words and end come
  // after the turn in a notification of the agent's own (as OpenCode's).
  if (text.includes("d574-events")) {
    const event = (type, data, agentId) =>
      send({
        method: "github.com/copilot/sessionEvent",
        params: { sessionId, type, data, ...(agentId && { agentId }) },
      });
    for (const [toolCallId, description] of [
      ["ev1", "First haiku"],
      ["ev2", "Second haiku"],
    ])
      update(sessionId, {
        sessionUpdate: "tool_call",
        toolCallId,
        title: description,
        kind: "other",
        status: "pending",
        rawInput: { description, prompt: "Write one haiku.", agent_type: "general-purpose" },
      });
    const second = { "github.com/copilot": { agentId: "ev-b" } };
    event("subagent.started", { toolCallId: "ev2", agentName: "general-purpose" }, "ev-b");
    say("EVENT-SECOND-WORDS snow on the gate.", second);
    update(sessionId, {
      sessionUpdate: "tool_call",
      toolCallId: "ev2-a",
      title: "EVENT-SECOND-STEP count syllables",
      kind: "other",
      status: "completed",
      _meta: second,
    });
    update(sessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId: "ev1",
      status: "completed",
    });
    await new Promise((r) => setTimeout(r, 300));
    update(sessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId: "ev2",
      status: "completed",
    });
    update(sessionId, {
      sessionUpdate: "tool_call",
      toolCallId: "evsh",
      title: "node mock-detached.js",
      kind: "execute",
      status: "pending",
      rawInput: { command: "node mock-detached.js", mode: "async", detach: true },
    });
    update(sessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId: "evsh",
      status: "completed",
      content: [
        {
          type: "content",
          content: {
            type: "text",
            text: "<command started in detached background with shellId: 7>",
          },
        },
      ],
    });
    say("MOCK events done.");
    setTimeout(
      () =>
        event("system.notification", {
          content: "Detached shell has completed.",
          kind: { type: "shell_detached_completed", shellId: "7" },
        }),
      4000,
    );
    return done();
  }
  if (text.includes("d574-after")) {
    const child = (rest) =>
      send({
        method: "opencode/session/child_update",
        params: {
          rootSessionId: sessionId,
          childSessionId: "ses_late",
          parentSessionId: sessionId,
          depth: 1,
          title: "Late haiku",
          ...rest,
        },
      });
    update(sessionId, {
      sessionUpdate: "tool_call",
      toolCallId: "late1",
      name: "subagent",
      title: "subagent",
      kind: "think",
      status: "completed",
      rawInput: {
        agent: "general",
        description: "Late haiku",
        prompt: "Write later.",
        background: true,
      },
    });
    say("MOCK after started.");
    setTimeout(
      () =>
        child({
          type: "update",
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "LATE-CHILD-WORDS frost on the pane." },
          },
        }),
      3000,
    );
    setTimeout(() => child({ type: "status", status: "completed" }), 4500);
    return done();
  }
  if (text.includes("d573-todo")) {
    const list = (status, statuses) =>
      update(sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId: "todo1",
        status,
        rawInput: {
          todos: ["Draft the haiku", "Count the syllables"].map((content, i) => ({
            content,
            status: statuses[i],
          })),
        },
      });
    update(sessionId, {
      sessionUpdate: "tool_call",
      toolCallId: "todo1",
      name: "todowrite",
      title: "todowrite",
      kind: "other",
      status: "pending",
      rawInput: {},
    });
    list("in_progress", ["in_progress", "pending"]);
    await new Promise((r) => setTimeout(r, 2500));
    list("completed", ["completed", "completed"]);
    say("MOCK todo done.");
    return done();
  }
  if (text.includes("d573-tagged")) {
    const child = { "github.com/copilot": { agentId: "sub-1" } };
    update(sessionId, {
      sessionUpdate: "tool_call",
      toolCallId: "tagged1",
      title: "Write a rain haiku",
      kind: "other",
      status: "pending",
      rawInput: {
        description: "Write a rain haiku",
        prompt: "Write one haiku.",
        agent_type: "general-purpose",
        name: "rain-haiku",
      },
    });
    say("TAGGED-CHILD-WORDS rain taps ", child);
    update(sessionId, {
      sessionUpdate: "tool_call",
      toolCallId: "tagged1-a",
      title: "TAGGED-CHILD-STEP count syllables",
      kind: "other",
      status: "completed",
      _meta: child,
    });
    say("on the tin roof.", child);
    update(sessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId: "tagged1",
      status: "completed",
    });
    say("MOCK tagged done.");
    return done();
  }
  if (text.includes("d573-child")) {
    const child = {
      "opencode/child-session": {
        id: "ses_child",
        parentID: "ses_parent",
        depth: 1,
        title: "Write rain haiku",
      },
    };
    update(sessionId, {
      sessionUpdate: "tool_call",
      toolCallId: "child1",
      title: "subagent",
      kind: "think",
      status: "pending",
      rawInput: {},
    });
    update(sessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId: "child1",
      status: "in_progress",
      rawInput: {
        agent: "general",
        description: "Write rain haiku",
        prompt: "Write one haiku.",
        background: false,
      },
    });
    say("SESSION-CHILD-WORDS clouds lean ", child);
    update(sessionId, {
      sessionUpdate: "tool_call",
      toolCallId: "child1-a",
      title: "SESSION-CHILD-STEP count syllables",
      kind: "other",
      status: "completed",
      _meta: child,
    });
    say("over the hill.", child);
    update(sessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId: "child1",
      status: "completed",
    });
    say("MOCK child done.");
    return done();
  }
  return false;
}

async function prompt(id, { sessionId, prompt: blocks }) {
  if (d562 && (await d562Prompt(id, sessionId, blocks))) return;
  if (d573 && (await d573Prompt(id, sessionId, blocks))) return;
  // "just answer": no edit, no permission prompt (the model-choice test, D193).
  const said = (word) => (blocks ?? []).some((b) => b.type === "text" && b.text.includes(word));
  const say = (text) =>
    update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
  const done = () => send({ id, result: { stopReason: "end_turn" } });
  // ---- D591: a turn that works for a while and reads what it is handed meanwhile ----
  // "steer wait" ends once a steer says "finish" (or after 20 s); each steer is answered.
  if (steering && said("steer wait")) {
    say("MOCK working. ");
    const taken = [];
    steerable = { sessionId, taken };
    const until = Date.now() + 20000;
    let read = 0;
    while (Date.now() < until) {
      await new Promise((r) => setTimeout(r, 100));
      while (read < taken.length) {
        const text = taken[read++];
        say(`MOCK read: ${text}. `);
      }
      if (taken.some((t) => t.includes("finish"))) break;
    }
    steerable = null;
    say("MOCK finished.");
    return done();
  }
  // ---- D489: what an external agent does that the IDE has to show and handle ----
  if (parity) {
    const typed = (blocks ?? []).map((b) => (b.type === "text" ? b.text : "")).join("\n");
    const line = (start) => typed.split("\n").some((l) => l.trim().startsWith(start));
    if (line("/compact")) {
      update(sessionId, { sessionUpdate: "usage_update", used: 900, size: 200000 });
      say(`MOCK compacted its own context${line("/compact keep") ? " (with a focus)" : ""}.`);
      return done();
    }
    if (line("/context")) {
      say("MOCK context report: 900 of 200000 tokens.");
      return done();
    }
    if (said("parity plan")) {
      const plan = (statuses) =>
        update(sessionId, {
          sessionUpdate: "plan",
          entries: ["Read the code", "Change it", "Run the tests"].map((content, i) => ({
            content,
            priority: "medium",
            status: statuses[i],
          })),
        });
      plan(["in_progress", "pending", "pending"]);
      await new Promise((r) => setTimeout(r, 150));
      plan(["completed", "in_progress", "pending"]);
      update(sessionId, { sessionUpdate: "usage_update", used: 20000, size: 200000 });
      say("Planned in two updates.");
      return done();
    }
    if (said("parity mode")) {
      say(`MOCK mode: ${mode}.`);
      return done();
    }
    if (said("parity choices")) {
      update(sessionId, {
        sessionUpdate: "tool_call",
        toolCallId: "p1",
        title: "Ready to code?",
        kind: "switch_mode",
        status: "pending",
      });
      const perm = await request("session/request_permission", {
        sessionId,
        toolCall: {
          toolCallId: "p1",
          title: "Ready to code?",
          kind: "switch_mode",
          rawInput: { plan: "1. Add the endpoint\n2. Test it" },
        },
        options: [
          { optionId: "acceptEdits", name: "Yes, and auto-accept edits", kind: "allow_always" },
          { optionId: "default", name: "Yes, and manually approve edits", kind: "allow_once" },
          { optionId: "plan", name: "No, keep planning", kind: "reject_once" },
        ],
      });
      const chosen = perm.outcome?.optionId ?? perm.outcome?.outcome ?? "nothing";
      if (chosen === "acceptEdits" || chosen === "default") {
        mode = chosen;
        update(sessionId, { sessionUpdate: "current_mode_update", currentModeId: mode });
      }
      update(sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId: "p1",
        status: "completed",
      });
      say(`MOCK choice: ${chosen}.`);
      return done();
    }
    if (said("parity diff")) {
      const perm = await request("session/request_permission", {
        sessionId,
        toolCall: {
          toolCallId: "d1",
          title: "Edit notes.md",
          kind: "edit",
          content: [
            {
              type: "diff",
              path: "notes.md",
              oldText: "one\ntwo\nthree",
              newText: "one\n2\nthree",
            },
          ],
        },
        options: [
          { optionId: "ok", name: "Allow", kind: "allow_once" },
          { optionId: "no", name: "Reject", kind: "reject_once" },
        ],
      });
      say(`MOCK diff answer: ${perm.outcome?.optionId ?? "nothing"}.`);
      return done();
    }
    // D498: a subagent, as Claude Code's adapter reports one: the launching step, then the
    // subagent's own steps and words marked with that step's id.
    if (said("parity subagent")) {
      const child = { _meta: { claudeCode: { parentToolUseId: "sub1" } } };
      update(sessionId, {
        sessionUpdate: "tool_call",
        toolCallId: "sub1",
        title: "Find the entry point",
        kind: "think",
        status: "pending",
        rawInput: {
          subagent_type: "Explore",
          description: "Find the entry point",
          prompt: "Look for where the program starts.",
        },
      });
      update(sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "CHILD-WORDS looking around. " },
        ...child,
      });
      update(sessionId, {
        sessionUpdate: "tool_call",
        toolCallId: "sub1-a",
        title: "Read README.md",
        kind: "read",
        status: "pending",
        ...child,
      });
      // An update of a subagent's step can come without the mark.
      update(sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId: "sub1-a",
        status: "completed",
      });
      update(sessionId, {
        sessionUpdate: "tool_call",
        toolCallId: "sub1-b",
        title: "Search for main",
        kind: "search",
        status: "failed",
        ...child,
      });
      update(sessionId, {
        sessionUpdate: "plan",
        entries: [{ content: "CHILD-PLAN step", status: "pending" }],
        ...child,
      });
      update(sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId: "sub1",
        status: "completed",
        content: [{ type: "content", content: { type: "text", text: "It starts in main." } }],
      });
      say("MOCK subagent reported.");
      return done();
    }
    // D524: a command the agent runs in the background inside itself, as Claude Code's Bash
    // does: the launch ends at once with the id it gave it; a later step reads it by that id.
    if (said("parity background start")) {
      update(sessionId, {
        sessionUpdate: "tool_call",
        toolCallId: "bgc1",
        title: "node counter.js",
        kind: "execute",
        status: "pending",
        rawInput: {
          command: "node counter.js",
          description: "Demo counter",
          run_in_background: true,
        },
      });
      update(sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId: "bgc1",
        status: "completed",
        content: [
          {
            type: "content",
            content: { type: "text", text: "Command running in background with ID: mockbg7." },
          },
        ],
      });
      say("MOCK background started.");
      return done();
    }
    // D526: one whose end the agent never tells.
    if (said("parity background stuck")) {
      update(sessionId, {
        sessionUpdate: "tool_call",
        toolCallId: "bgc9",
        title: "node stuck.js",
        kind: "execute",
        status: "completed",
        rawInput: { command: "node stuck.js", run_in_background: true },
        content: [
          {
            type: "content",
            content: { type: "text", text: "Command running in background with ID: stuck9." },
          },
        ],
      });
      say("MOCK background stuck.");
      return done();
    }
    if (said("parity background read")) {
      update(sessionId, {
        sessionUpdate: "tool_call",
        toolCallId: "bgc2",
        title: "Read the counter's output",
        kind: "other",
        status: "pending",
        rawInput: { task_id: "mockbg7", block: false },
      });
      update(sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId: "bgc2",
        status: "completed",
        content: [
          {
            type: "content",
            content: {
              type: "text",
              text: "<status>completed</status>\n<exit_code>0</exit_code>\n<stdout>\nCOUNTER-TICK 60\n</stdout>",
            },
          },
        ],
      });
      say("MOCK background read.");
      return done();
    }
    // D525: an agent that reports its background tasks itself, as Claude Code's adapter does
    // to a client that says it takes the reports: two at once, one ends, the other is stopped
    // by the client's request.
    if (said("parity reported start")) {
      for (const [call, task, command] of [
        ["rp1", "task-long", "node long.js"],
        ["rp2", "task-short", "node short.js"],
      ]) {
        update(sessionId, {
          sessionUpdate: "tool_call",
          toolCallId: call,
          title: command,
          kind: "execute",
          status: "completed",
          rawInput: { command, run_in_background: true },
          content: [
            {
              type: "content",
              content: { type: "text", text: `Command running in background with ID: ${task}.` },
            },
          ],
        });
        update(sessionId, {
          sessionUpdate: "async_task_spawned",
          asyncTaskId: task,
          name: "Background task",
          taskType: "shell",
          description: command,
          showInTranscript: false,
          canStop: true,
          toolCallId: call,
        });
      }
      // The agent working by itself is a task in its reports too: not a command.
      update(sessionId, {
        sessionUpdate: "async_task_spawned",
        asyncTaskId: "autonomous-turn-1",
        name: "Agent is working",
        taskType: "turn",
        description: "A background command finished.",
        showInTranscript: false,
        canStop: true,
      });
      say(`MOCK reported started${asyncTasksAsked ? "" : " (the client didn't ask for reports)"}.`);
      return done();
    }
    if (said("parity reported end")) {
      update(sessionId, {
        sessionUpdate: "async_task_state_update",
        asyncTaskId: "task-short",
        state: "completed",
        summary: "SHORT-TASK-SUMMARY exit code 0",
      });
      say("MOCK reported ended.");
      return done();
    }
    // D561 (acp-live-output-d561.jsonc): a background command whose output goes to a file in
    // the system's temp directory as it runs, `<tmp>/ide-mock-acp/tasks/<id>.output`, as
    // Claude Code's does. "parity live text": only the launching step's answer names the file,
    // nothing is reported, and the file's last line says how it ended (code 3). "parity live
    // output": the agent reports the task, a report names the file, and a report ends it.
    if (said("parity live text") || said("parity live output")) {
      const { tmpdir } = await import("node:os");
      const { join } = await import("node:path");
      const reported = said("parity live output");
      const task = reported ? "live-reported" : "live-text";
      const call = reported ? "lv1" : "lv2";
      const command = reported ? "node live.js" : "node live-text.js";
      const dir = join(tmpdir(), "ide-mock-acp", "tasks");
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `${task}.output`);
      const tag = reported ? "LIVE-LINE" : "TEXT-LINE";
      writeFileSync(file, `${tag} 1\n`);
      update(sessionId, {
        sessionUpdate: "tool_call",
        toolCallId: call,
        title: command,
        kind: "execute",
        status: "completed",
        rawInput: { command, run_in_background: true },
        content: [
          {
            type: "content",
            content: {
              type: "text",
              text: reported
                ? `Command running in background with ID: ${task}.`
                : `Command running in background with ID: ${task}. Output is being written to: ${file}. You will be told when it ends.`,
            },
          },
        ],
      });
      if (reported) {
        update(sessionId, {
          sessionUpdate: "async_task_spawned",
          asyncTaskId: task,
          name: "Live output",
          taskType: "shell",
          description: command,
          showInTranscript: false,
          canStop: true,
          toolCallId: call,
        });
        update(sessionId, {
          sessionUpdate: "async_task_progress",
          asyncTaskId: task,
          outputFilePath: file,
        });
      }
      // The rest of what it prints, then its end.
      setTimeout(() => appendFileSync(file, `${tag} 2\n`), reported ? 2000 : 700);
      setTimeout(() => appendFileSync(file, `${tag} 3\n`), reported ? 4000 : 1400);
      setTimeout(
        () => {
          appendFileSync(file, reported ? "[exited with code 0]\n" : "[exited with code 3]\n");
          if (reported)
            update(sessionId, {
              sessionUpdate: "async_task_state_update",
              asyncTaskId: task,
              state: "completed",
              summary: "LIVE-TASK-SUMMARY exit code 0",
            });
        },
        reported ? 8000 : 2100,
      );
      say(`MOCK live ${reported ? "output" : "text"} started.`);
      return done();
    }
    if (said("parity picture")) {
      update(sessionId, {
        sessionUpdate: "tool_call",
        toolCallId: "i1",
        title: "Take a picture",
        kind: "other",
        status: "pending",
        locations: [{ path: `${process.cwd()}/README.md`, line: 3 }],
      });
      update(sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId: "i1",
        status: "completed",
        content: [
          { type: "content", content: { type: "image", data: DOT, mimeType: "image/png" } },
        ],
      });
      update(sessionId, {
        sessionUpdate: "tool_call",
        toolCallId: "i2",
        title: "Count things",
        kind: "other",
        status: "completed",
        rawOutput: { counted: 42 },
      });
      say("MOCK picture sent.");
      return done();
    }
    if (said("parity later")) {
      say("MOCK will go on by itself.");
      done();
      // After its turn: a step that writes a file itself, then a few words.
      setTimeout(() => {
        update(sessionId, {
          sessionUpdate: "tool_call",
          toolCallId: "l1",
          title: "Write later.txt",
          kind: "edit",
          status: "in_progress",
          locations: [{ path: `${process.cwd()}/later.txt` }],
        });
        setTimeout(() => {
          writeFileSync(`${process.cwd()}/later.txt`, "written between turns\n");
          update(sessionId, {
            sessionUpdate: "tool_call_update",
            toolCallId: "l1",
            status: "completed",
          });
          say(" MOCK wrote later.txt by itself.");
        }, 600);
      }, 500);
      return;
    }
    if (said("parity title")) {
      update(sessionId, { sessionUpdate: "session_info_update", title: "Named by the agent" });
      say("MOCK named its session.");
      return done();
    }
    if (said("parity connectors")) {
      const told = said("agent.mcpTools") ? "told" : "not told";
      const list = partsText(await ideCommand("agent.mcpTools", { schemas: false }));
      const has = list.includes('"tool": "echo"')
        ? "echo listed"
        : `no echo: ${list.slice(0, 300)}`;
      const called = partsText(
        await ideCommand("agent.callMcpTool", {
          server: "mock",
          tool: "echo",
          arguments: { text: "through the ide" },
        }),
      );
      say(
        `MOCK connectors: ${told}, ${has}, ${called.includes("THROUGH THE IDE") ? "called" : `not called: ${called.slice(0, 300)}`}.`,
      );
      return done();
    }
    // D537: asked to do a task for another chat (agent.askAgent, ask_agent): the result is its
    // last message. Before the other rules: the task's text may hold their words.
    if (said("asks you to do a task")) {
      say(
        `MOCK painted cat.png (${said("You work on your own") ? "alone" : "not told alone"}, ${said("The task:\nDraw one cat.") ? "task read" : "no task"}).`,
      );
      return done();
    }
    // D540: a file it opens goes beside the chat, not over it.
    if (said("parity open file")) {
      const r = partsText(await ideCommand("editor.openFile", { path: "README.md" }));
      say(`MOCK opened: ${r.slice(0, 200)}`);
      return done();
    }
    if (said("parity agents ask")) {
      const r = partsText(
        await ideCommand("agent.askAgent", { agent: "Painter", task: "Draw one cat." }),
      );
      say(`MOCK asked: ${r.slice(0, 400)}`);
      return done();
    }
    // D534: the user's agents are an external agent's to manage through the IDE's commands.
    if (said("parity agents make")) {
      const guide = partsText(await ideCommand("help.agentGuide", { topic: "agents" }));
      const made = partsText(
        await ideCommand("agent.createAgent", {
          label: "Painter",
          description: "Makes pictures when asked.",
          instructions: "You make pictures.",
          access: "read",
        }),
      );
      const changed = partsText(
        await ideCommand("agent.updateAgent", {
          // By the name it shows, as after a rename (D535).
          name: "Painter",
          role: "Images",
          instructions: "You make pictures, one at a time.",
          model: "acp/Parity agent",
        }),
      );
      const refused = partsText(
        await ideCommand("agent.setSubagent", { name: "painter", access: "edit" }),
      );
      const invited = partsText(await ideCommand("agent.inviteAgent", { agent: "Painter" }));
      say(
        `MOCK agents: ${guide.includes("agent.createAgent") ? "guide read" : "no guide"}, ${made.includes("painter") ? "made" : `not made: ${made.slice(0, 200)}`}, ${changed.includes('"changed":true') || changed.includes('"changed": true') ? "changed" : `not changed: ${changed.slice(0, 200)}`}, ${refused.includes("Only the user") ? "edit access refused" : `edit access: ${refused.slice(0, 200)}`}, ${invited.includes("painter") ? "invited" : `not invited: ${invited.slice(0, 200)}`}.`,
      );
      return done();
    }
    // D536: the note with each message lists the user's agents to hand the chat to, and says to
    // close what was opened.
    if (said("parity agents told")) {
      say(
        `MOCK told: ${said('- painter ("Painter"): Makes pictures when asked.') ? "painter listed" : "painter not listed"}, ${said("agent.inviteAgent { agent }") ? "invite named" : "no invite"}, ${said("layout.closeTab") ? "close named" : "no close"}.`,
      );
      return done();
    }
    if (said("parity agents remove")) {
      const gone = partsText(await ideCommand("agent.deleteSubagent", { name: "painter" }));
      say(
        `MOCK agents: ${gone.includes("true") ? "removed" : `not removed: ${gone.slice(0, 200)}`}.`,
      );
      return done();
    }
    if (said("parity widget")) {
      const guide = partsText(
        await ideCommand("agent.useTool", {
          tool: "widget_guide",
          arguments: { modules: ["interactive"] },
        }),
      );
      const shown = partsText(
        await ideCommand("agent.useTool", {
          tool: "show_widget",
          arguments: {
            title: "parity_slider",
            widget_code:
              '<h2 class="sr-only">A slider and its value.</h2><input type="range" id="r" min="0" max="10" value="4"><strong id="v">4</strong><button class="primary" id="go"><i data-icon="play"></i>Start</button><script>document.getElementById("r").addEventListener("input", (e) => { document.getElementById("v").textContent = e.target.value; });</script>',
          },
        }),
      );
      say(
        `MOCK widget: ${guide.includes("## Interactive") && !guide.includes("## Charts") ? "guide read" : `no guide: ${guide.slice(0, 200)}`}, ${shown.includes("Shown to the user") ? "shown" : `not shown: ${shown.slice(0, 200)}`}.`,
      );
      return done();
    }
    // D550: chats this agent starts. The started chat's own task first (its message names the
    // starter, whose title holds the trigger), then the report that comes back.
    if (said("pkgz-task")) {
      say("PkgZ child did the task. Result: 42.");
      return done();
    }
    if (said("Report from chat")) {
      const mine = partsText(await ideCommand("agent.startedChats", {}));
      say(
        `MOCK got the report: ${said("PkgZ child did the task. Result: 42.") ? "with the answer" : "no answer"}, ${mine.includes("Parity child") ? "chat listed" : `not listed: ${mine.slice(0, 200)}`}.`,
      );
      return done();
    }
    if (said("parity start chat")) {
      const started = partsText(
        await ideCommand("agent.useTool", {
          tool: "start_chat",
          arguments: { title: "Parity child", brief: "pkgz-task: compute the answer" },
        }),
      );
      say(
        `MOCK started: ${started.includes("Started chat") ? "yes" : `no: ${started.slice(0, 300)}`}.`,
      );
      return done();
    }
    if (said("parity lent")) {
      const list = partsText(await ideCommand("agent.lentTools", {}));
      const attachments = partsText(
        await ideCommand("agent.useTool", { tool: "chat_attachments" }),
      );
      const refused = partsText(await ideCommand("agent.useTool", { tool: "edit_file" }));
      say(
        `MOCK lent: ${list.includes("chat_attachments") && list.includes("recall") ? "listed" : `not listed: ${list.slice(0, 200)}`}, ${attachments.includes("No attachments") ? "none attached" : attachments.slice(0, 200)}, ${refused.includes("No lent tool") ? "edit_file refused" : `not refused: ${refused.slice(0, 200)}`}.`,
      );
      return done();
    }
    if (said("parity shot")) {
      const parts = await ideCommand("workbench.screenshot", { inline: true });
      say(
        `MOCK shot: ${parts.some((p) => p.type === "image") ? "an image" : "no image"}, text ${partsText(parts.filter((p) => p.type === "text")).length < 4000 ? "short" : "long"}.`,
      );
      return done();
    }
    if (said("parity limit")) {
      say("Usage limit reached. Your limit will reset in 3 hours.");
      return done();
    }
    if (said("parity hooks")) {
      say(`MOCK hooks: ${said("session-start-marker") ? "context received" : "no context"}.`);
      return done();
    }
  }
  // A one-off answer for a feature (D207: a commit message written by an external agent).
  if (said("Answer with the text only")) {
    update(sessionId, {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "Write it with the mock agent" },
    });
    return send({ id, result: { stopReason: "end_turn" } });
  }
  // A group chat answered by an external agent (D232): it answers as the member it's told it is.
  if (said("acpgroup check") || said("handed the conversation to you, Forge")) {
    const text = said("You are Forge")
      ? "Forge via acp: built it."
      : said("You are Scout")
        ? "Scout via acp: researched.\n@Forge, please build it."
        : "No member brief.";
    update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
    return send({ id, result: { stopReason: "end_turn" } });
  }
  // One of the user's agents on an external agent (D249): it answers, told whose instructions.
  if (said("acpagent check")) {
    const text = said("chat mode (the user's own mode")
      ? "Chat via acp: answered."
      : "No agent instructions.";
    update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
    return send({ id, result: { stopReason: "end_turn" } });
  }
  // A member on its own model spoke meanwhile (D235): the agent is told what it missed.
  if (said("acpmixed")) {
    const text = said("REV: Rev on its own model.")
      ? "Main via acp: saw what Rev said."
      : "Main via acp: missed it.";
    update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
    return send({ id, result: { stopReason: "end_turn" } });
  }
  // Codex's /status card (D233): plan limits only as text.
  if ((blocks ?? []).some((b) => b.type === "text" && b.text.trim().startsWith("/status"))) {
    const text = [
      ">_ Mock Codex (v0.0.1)",
      " Model:            mock-codex (reasoning medium)",
      " Context window:   100% left (0 used / 272K)",
      " 5h limit:         [████░░░░░░░░░░░░] 30% used (resets 14:32)",
      " Weekly limit:     [█░░░░░░░░░░░░░░░] 5% used (resets 09:00 on 3 Nov)",
    ].join("\n");
    update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
    return send({ id, result: { stopReason: "end_turn" } });
  }
  // D294: a command that makes a folder of files (a clone), and one file beside it.
  if (said("clone a folder")) {
    const cwd = process.cwd();
    mkdirSync(`${cwd}/cloned-repo/pkg`, { recursive: true });
    for (let i = 0; i < 120; i++) writeFileSync(`${cwd}/cloned-repo/pkg/f${i}.py`, `x = ${i}\n`);
    writeFileSync(`${cwd}/clone-note.txt`, "cloned\n");
    update(sessionId, {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "Cloned it." },
    });
    return send({ id, result: { stopReason: "end_turn" } });
  }
  // D403: a read, a pause in which the test edits a file of its own, then a command that writes
  // one: only the command's file is the agent's.
  if (said("while others edit")) {
    const cwd = process.cwd();
    update(sessionId, {
      sessionUpdate: "tool_call",
      toolCallId: "r1",
      title: "Read notes.txt",
      kind: "read",
      status: "completed",
    });
    await new Promise((r) => setTimeout(r, 6000));
    update(sessionId, {
      sessionUpdate: "tool_call",
      toolCallId: "c1",
      title: "echo made > by-command.txt",
      kind: "execute",
      status: "in_progress",
    });
    writeFileSync(`${cwd}/by-command.txt`, "made\n");
    await new Promise((r) => setTimeout(r, 300));
    update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed" });
    update(sessionId, {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "Others checked." },
    });
    return send({ id, result: { stopReason: "end_turn" } });
  }
  if (said("read my terminal")) {
    const found = await readTerminalThroughIde().catch((e) => `failed: ${e.message}`);
    update(sessionId, {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: `Terminal check: ${found}` },
    });
    return send({ id, result: { stopReason: "end_turn" } });
  }
  // D365: the IDE's state comes with the message (its browser tabs) and browser_console is listed.
  if (said("check the browser")) {
    const server = mcpServers.find((s) => s.type === "http");
    let listed = "no IDE tools";
    if (server) {
      const session = {};
      const call = (body) => mcpCall(server, session, body);
      await call({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "mock-acp", version: "1" },
        },
      });
      await call({ jsonrpc: "2.0", method: "notifications/initialized" });
      const r = await call({ jsonrpc: "2.0", id: 2, method: "tools/list" });
      const names = (r?.result?.tools ?? []).map((t) => t.name);
      listed = names.includes("browser_console") ? "console tool listed" : "no console tool";
    }
    const state = said("<ide_state>") ? "state sent" : "no state";
    const tabs = said("Browser tabs open in the IDE") ? "tabs told" : "no tabs";
    update(sessionId, {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: `Browser check: ${listed}, ${state}, ${tabs}` },
    });
    return send({ id, result: { stopReason: "end_turn" } });
  }
  if (said("where are you")) {
    update(sessionId, {
      sessionUpdate: "agent_message_chunk",
      content: {
        type: "text",
        text: `In ${process.cwd().split(/[\\/]/).pop()}, ${said("Earlier in this conversation") ? "with the chat so far" : "no history"}, ${said("No folder is open in") ? "no folder" : "a folder"}`,
      },
    });
    return send({ id, result: { stopReason: "end_turn" } });
  }
  // D470: no folder open. It is told so, opens one through the IDE's tool, writes a file there in
  // the same turn and opens it in the editor. The next message finds it started in that folder.
  const project = (blocks ?? [])
    .map((b) => /start a project at "([^"]+)"/.exec(b.text ?? "")?.[1])
    .find(Boolean);
  if (project) {
    const server = mcpServers.find((s) => s.type === "http");
    const session = {};
    let n = 1;
    const rpc = (method, params) =>
      mcpCall(server, session, { jsonrpc: "2.0", id: n++, method, params });
    const tool = async (name, args) => {
      const r = await rpc("tools/call", { name, arguments: args });
      return `${r?.result?.isError ? "error: " : ""}${(r?.result?.content ?? []).map((c) => c.text).join("")}`;
    };
    await rpc("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "mock-acp", version: "1" },
    });
    await mcpCall(server, session, { jsonrpc: "2.0", method: "notifications/initialized" });
    const told = said("No folder is open in") && said("agent.openFolder") ? "told" : "not told";
    const early = await tool("editor_openFile", { path: `${project}/notes.md` });
    const missing = await tool("agent_openFolder", { path: project });
    const opened = await tool("agent_openFolder", { path: project, create: true });
    // The folder as the tool names it (the test's own path has a ".." step in it).
    let folder = project;
    try {
      folder = JSON.parse(opened).folder;
    } catch {}
    const file = `${folder}/notes.md`;
    const wrote = await request("fs/write_text_file", {
      sessionId,
      path: file,
      content: "# Notes\n",
    })
      .then((r) => (r?.error ? `write failed: ${r.error.message}` : "wrote"))
      .catch((e) => `write failed: ${e?.message ?? JSON.stringify(e)}`);
    const shown = await tool("editor_openFile", { path: file });
    const text = [
      told,
      early.includes("agent.openFolder") ? "hinted" : `no hint: ${early}`,
      missing.includes("create: true") ? "asks to create" : `no: ${missing}`,
      opened.includes("works there now") ? "opened" : `not opened: ${opened}`,
      wrote,
      shown.startsWith("error") ? shown : "shown",
    ].join(", ");
    update(sessionId, {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: `Project: ${text}` },
    });
    return send({ id, result: { stopReason: "end_turn" } });
  }
  if (said("agent writes itself")) {
    const cwd = process.cwd();
    appendFileSync(`${cwd}/notes.txt`, "Changed by the agent.\n");
    writeFileSync(`${cwd}/made-by-agent.txt`, "new\n");
    // Guardian reviews the command before the command's own step appears.
    update(sessionId, {
      sessionUpdate: "tool_call",
      toolCallId: "guardian_assessment:r1",
      title: "Guardian Review",
      kind: "think",
      status: "in_progress",
      content: [
        {
          type: "content",
          content: { type: "text", text: "Status: In progress\nAction: shell npm run check" },
        },
      ],
      rawInput: { targetItemId: "cmd1", reviewId: "r1" },
    });
    update(sessionId, {
      sessionUpdate: "tool_call_update",
      toolCallId: "guardian_assessment:r1",
      status: "completed",
      content: [
        {
          type: "content",
          content: {
            type: "text",
            text: "Status: Approved\nAction: shell npm run check\nRisk: low\nAuthorization: high\nRationale: Runs the project's own checks.",
          },
        },
      ],
      rawOutput: { targetItemId: "cmd1", reviewId: "r1" },
    });
    update(sessionId, {
      sessionUpdate: "tool_call",
      toolCallId: "cmd1",
      title: `"C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command 'npm run check'`,
      kind: "execute",
      status: "completed",
    });
    // A review that stops its command: the command never runs.
    update(sessionId, {
      sessionUpdate: "tool_call",
      toolCallId: "guardian_assessment:r2",
      title: "Guardian Review",
      kind: "think",
      status: "failed",
      content: [
        {
          type: "content",
          content: {
            type: "text",
            text: "Status: Denied\nAction: shell rm -rf /\nRisk: high\nRationale: It would delete everything.",
          },
        },
      ],
      rawInput: { targetItemId: "cmd2", reviewId: "r2" },
    });
    update(sessionId, {
      sessionUpdate: "usage_update",
      used: 1200,
      size: 200000,
      cost: { amount: 0.05, currency: "USD" },
    });
    update(sessionId, {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "Wrote the files myself." },
    });
    return send({
      id,
      result: {
        stopReason: "end_turn",
        usage: {
          inputTokens: 10,
          outputTokens: 20,
          cachedReadTokens: 1000,
          cachedWriteTokens: 5,
          totalTokens: 1035,
        },
      },
    });
  }
  // D223 (mcp-acp-m7-7.jsonc): one step edits a git-ignored file that already exists, its card
  // shows the change while the turn goes on (a pause for the test to look and save a file of its
  // own), and the answer splits the turn's tokens by model.
  if (said("step by step")) {
    const cwd = process.cwd();
    const file = `${cwd}/build/step-a.txt`;
    mkdirSync(`${cwd}/build`, { recursive: true });
    // There before the step (an ignored file git has no copy of).
    writeFileSync(file, "before\n");
    update(sessionId, {
      sessionUpdate: "tool_call",
      toolCallId: "s1",
      title: "Edit build/step-a.txt",
      kind: "edit",
      status: "pending",
      locations: [{ path: file }],
    });
    await new Promise((r) => setTimeout(r, 300));
    writeFileSync(file, "before\nafter\n");
    update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: "s1", status: "completed" });
    await new Promise((r) => setTimeout(r, 5000));
    update(sessionId, {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "Steps done." },
    });
    return send({
      id,
      result: {
        stopReason: "end_turn",
        usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
        _meta: {
          quota: {
            token_count: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
            model_usage: [
              {
                model: "fast",
                token_count: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
              },
              {
                model: "mock-haiku",
                token_count: { inputTokens: 40, outputTokens: 7, totalTokens: 47 },
              },
            ],
          },
        },
      },
    });
  }
  // D476: a terminal of its own that keeps running shows among the chat's background commands.
  if (said("long terminal check")) {
    const made = await request("terminal/create", {
      sessionId,
      command: process.platform === "win32" ? "ping -n 90 127.0.0.1" : "sleep 90",
    });
    update(sessionId, {
      sessionUpdate: "agent_message_chunk",
      content: {
        type: "text",
        text: `Terminal: ${(made?.result?.terminalId ?? made?.terminalId) ? "started" : "none"}`,
      },
    });
    return send({ id, result: { stopReason: "end_turn" } });
  }
  if (said("scratch check")) {
    const cwd = process.cwd();
    const inside = `${cwd}/scratch-note.txt`;
    const wrote = await request("fs/write_text_file", { sessionId, path: inside, content: "kept" });
    const back = await request("fs/read_text_file", { sessionId, path: inside });
    const outside = await request("fs/read_text_file", {
      sessionId,
      path: `${cwd}/../../../../config/settings.json`,
    });
    update(sessionId, {
      sessionUpdate: "agent_message_chunk",
      content: {
        type: "text",
        text: `Scratch: wrote=${wrote.error ? "no" : "yes"}/read=${back.content ?? "-"}/outside=${outside.error ? "refused" : "READ"}/cwd=${basename(cwd)}`,
      },
    });
    return send({ id, result: { stopReason: "end_turn" } });
  }
  if (said("exit now")) {
    update(sessionId, {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "Exiting." },
    });
    send({ id, result: { stopReason: "end_turn" } });
    return void setTimeout(() => process.exit(0), 50);
  }
  if (said("just answer") || said("/mock-status")) {
    const recap = said("you were restarted") ? " with a recap" : "";
    update(sessionId, {
      sessionUpdate: "agent_message_chunk",
      content: {
        type: "text",
        text: `ACP done on ${current.model} (${current.effort})${loadedFrom ? ` loaded ${loadedFrom}` : ""}${recap}.`,
      },
    });
    return send({ id, result: { stopReason: "end_turn" } });
  }
  update(sessionId, {
    sessionUpdate: "agent_thought_chunk",
    content: { type: "text", text: "Planning an edit." },
  });
  update(sessionId, {
    sessionUpdate: "tool_call",
    toolCallId: "t1",
    title: "Add a line to README.md",
    kind: "edit",
    status: "pending",
    locations: [{ path: `${process.cwd()}/README.md` }],
  });
  const read = await request("fs/read_text_file", {
    sessionId,
    path: `${process.cwd()}/README.md`,
  });
  const perm = await request("session/request_permission", {
    sessionId,
    toolCall: { toolCallId: "t1", title: "Add a line to README.md", kind: "edit" },
    options: [
      { optionId: "ok", name: "Allow", kind: "allow_once" },
      { optionId: "no", name: "Reject", kind: "reject_once" },
    ],
  });
  if (perm.outcome?.optionId === "ok") {
    await request("fs/write_text_file", {
      sessionId,
      path: `${process.cwd()}/README.md`,
      content: `${read.content}\nAdded by ACP.\n`,
    });
    update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" });
  } else
    update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "failed" });
  update(sessionId, {
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text: `ACP done on ${current.model} (${current.effort}).` },
  });
  send({ id, result: { stopReason: "end_turn" } });
}

createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === undefined && pending.has(msg.id)) {
    pending.get(msg.id)(msg.error ? { error: msg.error } : (msg.result ?? {}));
    pending.delete(msg.id);
    return;
  }
  if (d562 && d562Request(msg)) return;
  if (msg.method === "initialize")
    asyncTasksAsked =
      msg.params?.clientCapabilities?._meta?.jetbrains?.air?.capabilities?.includes(
        "asyncTasks",
      ) === true;
  if (msg.method === "initialize")
    return send({
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: true,
          mcpCapabilities: stdioOnly ? {} : { http: true },
          quota: {},
        },
        authMethods: [],
        agentInfo: { name: "mock-acp" },
        ...(steering && { _meta: { steering: { supported: true } } }),
      },
    });
  // Plan usage (the protocol's draft quota method, D482): a 5-hour and a weekly window.
  if (msg.method === "quota/status") {
    const at = (ms) => new Date(Date.now() + ms).toISOString();
    return send({
      id: msg.id,
      result: {
        pools: [
          {
            poolId: "plan",
            label: "Plan usage",
            url: "https://example.com/usage",
            state: "available",
            meters: [
              {
                meterId: "five_hour",
                label: "5-hour limit",
                usedPercent: 13,
                window: "PT5H",
                resetsAt: at(4 * 3_600_000),
                status: "ok",
              },
              {
                meterId: "seven_day",
                label: "Weekly limit",
                usedPercent: 86,
                window: "P7D",
                resetsAt: at(6 * 86_400_000),
                status: "warning",
              },
            ],
          },
        ],
      },
    });
  }
  if (msg.method === "session/new" || msg.method === "session/load")
    mcpServers = msg.params.mcpServers ?? [];
  if (msg.method === "session/set_mode") {
    mode = msg.params.modeId;
    return send({ id: msg.id, result: {} });
  }
  if (msg.method === "session/new") {
    send({
      id: msg.id,
      result: {
        sessionId: "acp1",
        configOptions: configOptions(),
        ...(parity && { modes: modes() }),
      },
    });
    return void setTimeout(() => commands("acp1"), 20);
  }
  if (msg.method === "session/load") {
    const sid = msg.params.sessionId;
    loadedFrom = sid;
    // The replay of the conversation, before the answer (the client already shows it).
    update(sid, {
      sessionUpdate: "user_message_chunk",
      content: { type: "text", text: "earlier" },
    });
    update(sid, {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "REPLAYED answer" },
    });
    commands(sid);
    return send({ id: msg.id, result: { configOptions: configOptions() } });
  }
  if (msg.method === "session/set_config_option") {
    const answer = () => {
      current[msg.params.configId] = msg.params.value;
      send({ id: msg.id, result: { configOptions: configOptions() } });
    };
    // With --slow-settings it takes its time, as a real agent switching models can.
    return void (slowSettings ? setTimeout(answer, 4000) : answer());
  }
  // D591: a message for the turn that runs. With none, the client's `idleBehavior` decides.
  if (steering && msg.method === "_session/steering") {
    const p = msg.params ?? {};
    const text = (p.prompt ?? [])
      .map((b) => (b.type === "text" ? b.text : `[${b.type}]`))
      .join(" | ");
    if (steerable && steerable.sessionId === p.sessionId) {
      steerable.taken.push(text);
      return void send({ id: msg.id, result: { outcome: "injected" } });
    }
    const outcome =
      p._meta?.steering?.idleBehavior === "promptRequired"
        ? { outcome: "promptRequired", reason: "noRunningTurn" }
        : { outcome: "failed" };
    return void send({ id: msg.id, result: outcome });
  }
  if (msg.method === "session/prompt") return void prompt(msg.id, msg.params);
  if (msg.method === "session/cancel") return;
  // D525: the client stops one reported task.
  if (msg.method === "_session/async_task/stop") {
    const stopped = msg.params?.asyncTaskId === "task-long";
    if (stopped)
      update(msg.params.sessionId, {
        sessionUpdate: "async_task_state_update",
        asyncTaskId: "task-long",
        state: "stopped",
      });
    return void send({ id: msg.id, result: { stopped } });
  }
  if (msg.id !== undefined)
    send({ id: msg.id, error: { code: -32601, message: `unknown ${msg.method}` } });
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { Emitter } from "../events/index";
import { RpcConnection } from "../lsp/jsonrpc";
import {
  AcpClient,
  type AcpHost,
  parseAvailableCommands,
  parseSettings,
  type SessionUpdate,
  STEERING_METHOD,
  steerOutcome,
} from "./client";
import { DIALECT_META } from "./dialects";

function pipe() {
  const a = new Emitter<string>();
  const b = new Emitter<string>();
  return {
    client: { send: (m: string) => queueMicrotask(() => b.fire(m)), onMessage: a.event },
    server: { send: (m: string) => queueMicrotask(() => a.fire(m)), onMessage: b.event },
  };
}

test("a prompt turn: updates, file read/write, permission", async () => {
  const { client, server } = pipe();
  const agent = new RpcConnection(server);
  agent.onRequest("initialize", (p) => ({
    protocolVersion: (p as { protocolVersion: number }).protocolVersion,
    agentCapabilities: {},
    authMethods: [],
    agentInfo: { name: "fake" },
  }));
  agent.onRequest("session/new", () => ({ sessionId: "s1" }));
  agent.onRequest("session/prompt", async () => {
    agent.notify("session/update", {
      sessionId: "s1",
      update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "hm" } },
    });
    const read = await agent.request<{ content: string }>("fs/read_text_file", {
      sessionId: "s1",
      path: "/w/a.txt",
    });
    agent.notify("session/update", {
      sessionId: "s1",
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "t1",
        title: "Edit a.txt",
        kind: "edit",
        status: "pending",
      },
    });
    const perm = await agent.request<{ outcome: { outcome: string; optionId?: string } }>(
      "session/request_permission",
      {
        sessionId: "s1",
        toolCall: { toolCallId: "t1" },
        options: [
          { optionId: "yes", name: "Allow", kind: "allow_once" },
          { optionId: "no", name: "Reject", kind: "reject_once" },
        ],
      },
    );
    if (perm.outcome.optionId === "yes")
      await agent.request("fs/write_text_file", {
        sessionId: "s1",
        path: "/w/a.txt",
        content: `${read.content}!`,
      });
    agent.notify("session/update", {
      sessionId: "s1",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "done" } },
    });
    return { stopReason: "end_turn" };
  });
  const updates: SessionUpdate[] = [];
  const written: string[] = [];
  const host: AcpHost = {
    update: (_s, u) => updates.push(u),
    requestPermission: async (p) => ({
      outcome: "selected",
      optionId: p.options[0]?.optionId ?? "",
    }),
    readTextFile: async () => "hello",
    writeTextFile: async (p) => {
      written.push(p.content);
    },
    createTerminal: async () => "t",
    terminalOutput: () => ({ output: "", truncated: false, exitStatus: null }),
    waitForTerminalExit: async () => ({ exitCode: 0, signal: null }),
    killTerminal: () => {},
    releaseTerminal: () => {},
  };
  const c = new AcpClient(client, host);
  await c.initialize("test");
  assert.equal(c.agentName, "fake");
  const sid = await c.newSession("/w");
  assert.equal(await c.prompt(sid, [{ type: "text", text: "add !" }]), "end_turn");
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(written, ["hello!"]);
  assert.deepEqual(
    updates.map((u) => u.sessionUpdate),
    ["agent_thought_chunk", "tool_call", "agent_message_chunk"],
  );
});

test("the agent's models and reasoning levels: config options, or the older models list", async () => {
  const settings = parseSettings({
    configOptions: [
      {
        id: "mode",
        name: "Mode",
        category: "mode",
        type: "select",
        currentValue: "x",
        options: [],
      },
      {
        id: "model",
        name: "Model",
        category: "model",
        type: "select",
        currentValue: "sonnet",
        options: [
          {
            group: "anthropic",
            name: "Anthropic",
            options: [{ value: "sonnet", name: "Sonnet (recommended)" }],
          },
          { group: "other", name: "Other", options: [{ value: "opus" }] },
        ],
      },
      {
        id: "effort",
        name: "Effort",
        category: "thought_level",
        type: "select",
        currentValue: "high",
        options: [
          { value: "low", name: "Low" },
          { value: "high", name: "High" },
        ],
      },
      { id: "flag", name: "Flag", category: "model", type: "boolean", currentValue: true },
    ],
  });
  assert.deepEqual(
    settings.map((s) => [s.configId, s.category, s.current, s.options.map((o) => o.id)]),
    [
      ["model", "model", "sonnet", ["sonnet", "opus"]],
      ["effort", "thought_level", "high", ["low", "high"]],
    ],
  );
  assert.equal(settings[0]?.options[1]?.name, "opus");
  assert.equal(settings[0]?.options[0]?.name, "Sonnet");
  assert.equal(settings[0]?.options[0]?.group, "Anthropic");
  const legacy = parseSettings({
    models: {
      currentModelId: "b",
      availableModels: [{ modelId: "a" }, { modelId: "b", name: "B" }],
    },
  });
  assert.deepEqual(legacy[0], {
    configId: null,
    name: "Model",
    category: "model",
    current: "b",
    options: [
      { id: "a", name: "a" },
      { id: "b", name: "B" },
    ],
  });

  // Changing them over the wire.
  const { client, server } = pipe();
  const agent = new RpcConnection(server);
  agent.onRequest("initialize", () => ({ protocolVersion: 1 }));
  agent.onRequest("session/new", () => ({
    sessionId: "s1",
    models: { currentModelId: "a", availableModels: [{ modelId: "a" }, { modelId: "b" }] },
  }));
  const calls: unknown[] = [];
  agent.onRequest("session/set_model", (p) => {
    calls.push(p);
    return {};
  });
  const host = { update: () => {} } as unknown as AcpHost;
  const c = new AcpClient(client, host);
  await c.initialize("test");
  const sid = await c.newSession("/w");
  const model = c.settings[0];
  assert.ok(model);
  const after = await c.setSetting(sid, model, "b");
  assert.equal(after[0]?.current, "b");
  assert.deepEqual(calls, [{ sessionId: "s1", modelId: "b" }]);
});

test("session/load and the agent's slash commands (D200)", async () => {
  const { client, server } = pipe();
  const agent = new RpcConnection(server);
  agent.onRequest("initialize", () => ({
    protocolVersion: 1,
    agentCapabilities: { loadSession: true },
  }));
  let loaded: unknown = null;
  agent.onRequest("session/load", (p) => {
    loaded = p;
    agent.notify("session/update", {
      sessionId: "old",
      update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: "hi" } },
    });
    return { configOptions: [] };
  });
  const updates: string[] = [];
  const host = {
    update: (_s: string, u: SessionUpdate) => updates.push(u.sessionUpdate),
  } as unknown as AcpHost;
  const c = new AcpClient(client, host);
  await c.initialize("test");
  assert.equal(c.canLoadSession, true);
  await c.loadSession("old", "/w");
  assert.deepEqual(loaded, { sessionId: "old", cwd: "/w", mcpServers: [] });
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(updates, ["user_message_chunk"]);
  assert.deepEqual(
    parseAvailableCommands({
      sessionUpdate: "available_commands_update",
      availableCommands: [
        { name: "web", description: "Search the web", input: { hint: "query" } },
        { name: "/plan", description: "Plan" },
        { name: "web", description: "duplicate" },
        { name: "bad name", description: "x" },
        { description: "no name" },
      ],
    }),
    [
      { name: "web", description: "Search the web", hint: "query" },
      { name: "plan", description: "Plan" },
    ],
  );
  assert.deepEqual(parseAvailableCommands({}), []);
});

/** What the adapter of one agent answers to `initialize` (captured, D562). */
const SESSION_CAPABILITIES = {
  additionalDirectories: {},
  close: {},
  delete: {},
  fork: {},
  list: {},
  options: {},
  resume: {},
  status: {},
  title: {},
  subagents: {},
};

/** A client and an in-memory agent that advertises these session abilities. */
async function connected(sessionCapabilities: unknown, init: { suggestions?: boolean } = {}) {
  const { client, server } = pipe();
  const agent = new RpcConnection(server);
  let initialized: unknown = null;
  agent.onRequest("initialize", (p) => {
    initialized = p;
    return {
      protocolVersion: 1,
      agentCapabilities: {
        loadSession: true,
        ...(sessionCapabilities !== undefined && { sessionCapabilities }),
      },
    };
  });
  const calls: [string, unknown][] = [];
  /** Answers a request and keeps what was asked. */
  const on = (method: string, answer: (params: unknown) => unknown) =>
    agent.onRequest(method, (p) => {
      calls.push([method, p]);
      return answer(p);
    });
  const c = new AcpClient(client, { update: () => {} } as unknown as AcpHost);
  await c.initialize("test", 120000, init);
  return { c, agent, on, calls, initialized: () => initialized };
}

/** Lets what was sent without waiting (a fire-and-forget request) arrive. */
const settle = () => new Promise((r) => setTimeout(r, 5));

test("initialize: what the client declares, and the agent's session abilities (D562)", async () => {
  const none = { fork: false, list: false, resume: false, title: false, close: false };
  const plain = await connected(undefined);
  assert.deepEqual(plain.c.sessions, none);
  const declared = plain.initialized() as {
    protocolVersion: number;
    clientCapabilities: Record<string, unknown>;
    clientInfo: unknown;
  };
  assert.equal(declared.protocolVersion, 1);
  assert.deepEqual(declared.clientInfo, { name: "test", version: "1" });
  assert.deepEqual(declared.clientCapabilities, {
    fs: { readTextFile: true, writeTextFile: true },
    terminal: true,
    plan: {},
    // No suggestions unless asked: they cost a model request a turn.
    session: { compaction: {}, notices: {}, cursors: {}, rewind: {} },
    _meta: {
      jetbrains: { air: { version: 1, capabilities: ["asyncTasks"] } },
      "subagent-transcript": true,
      // What OpenCode and Copilot send only when asked (D574).
      ...DIALECT_META,
    },
  });

  const asked = await connected(SESSION_CAPABILITIES, { suggestions: true });
  const caps = (asked.initialized() as { clientCapabilities: { session: unknown } })
    .clientCapabilities;
  assert.deepEqual(caps.session, {
    compaction: {},
    notices: {},
    cursors: {},
    rewind: {},
    promptSuggestions: {},
  });
  assert.deepEqual(asked.c.sessions, {
    fork: true,
    list: true,
    resume: true,
    title: true,
    close: true,
  });
  assert.equal(asked.c.canLoadSession, true);

  const some = await connected({ list: {}, fork: null, title: true });
  assert.deepEqual(some.c.sessions, { ...none, list: true });
  const off = await connected(SESSION_CAPABILITIES, { suggestions: false });
  const offCaps = (off.initialized() as { clientCapabilities: { session: object } })
    .clientCapabilities;
  assert.equal("promptSuggestions" in offCaps.session, false);

  // Before initialize, and with an agent that answers nothing: no abilities.
  const { client, server } = pipe();
  const agent = new RpcConnection(server);
  agent.onRequest("initialize", () => null);
  const bare = new AcpClient(client, { update: () => {} } as unknown as AcpHost);
  assert.deepEqual(bare.sessions, none);
  await bare.initialize("test");
  assert.deepEqual(bare.sessions, none);
});

test("session/rewind: true unless the agent says it couldn't", async () => {
  const { c, agent, on, calls } = await connected(SESSION_CAPABILITIES);
  // No such request.
  assert.equal(await c.rewind("s1", "before:1"), false);
  on("session/rewind", () => ({}));
  assert.equal(await c.rewind("s1", "before:30de5cd0"), true);
  assert.deepEqual(calls, [["session/rewind", { sessionId: "s1", cursorId: "before:30de5cd0" }]]);
  on("session/rewind", () => ({ rewound: true }));
  assert.equal(await c.rewind("s1", "c"), true);
  on("session/rewind", () => null);
  assert.equal(await c.rewind("s1", "c"), true);
  on("session/rewind", () => ({ rewound: false }));
  assert.equal(await c.rewind("s1", "c"), false);
  on("session/rewind", () => {
    throw new Error("Cursor is before the last compaction");
  });
  assert.equal(await c.rewind("s1", "c"), false);
  // Rewinding doesn't depend on a session ability: an agent says it by its cursors.
  const without = await connected(undefined);
  without.on("session/rewind", () => ({}));
  assert.equal(await without.c.rewind("s1", "c"), true);
  // A closed connection is an answer too, not a throw.
  agent.dispose();
  c.dispose();
  assert.equal(await c.rewind("s1", "c"), false);
});

test("session/fork: the new session's id, closed again when the agent can", async () => {
  const { c, on, calls } = await connected(SESSION_CAPABILITIES);
  on("session/fork", () => ({ sessionId: "new-id", modes: null, configOptions: [] }));
  on("session/close", () => ({}));
  assert.equal(await c.forkSession("s1", "C:/x", "before:30de5cd0"), "new-id");
  await settle();
  assert.deepEqual(calls, [
    ["session/fork", { sessionId: "s1", cwd: "C:/x", mcpServers: [], cursorId: "before:30de5cd0" }],
    ["session/close", { sessionId: "new-id" }],
  ]);
  // The whole session: no cursor sent at all.
  calls.length = 0;
  const servers = [{ name: "ide", command: "node", args: ["mcp.js"], env: [] }];
  assert.equal(await c.forkSession("s1", "C:/x", null, servers), "new-id");
  assert.equal(await c.forkSession("s1", "C:/x", ""), "new-id");
  await settle();
  const forks = calls.filter(([m]) => m === "session/fork").map(([, p]) => p);
  assert.deepEqual(forks, [
    { sessionId: "s1", cwd: "C:/x", mcpServers: servers },
    { sessionId: "s1", cwd: "C:/x", mcpServers: [] },
  ]);
  for (const p of forks) assert.equal("cursorId" in (p as object), false);
  assert.equal(calls.filter(([m]) => m === "session/close").length, 2);
  // The fork doesn't replace what the client knows of its own session.
  assert.deepEqual(c.settings, []);
  assert.equal(c.modes, null);
});

test("session/fork: null without the ability, on an error, or without an id", async () => {
  // Not advertised: not even asked.
  const without = await connected({ list: {}, close: {} });
  without.on("session/fork", () => ({ sessionId: "new-id" }));
  without.on("session/close", () => ({}));
  assert.equal(await without.c.forkSession("s1", "/w", "c"), null);
  await settle();
  assert.deepEqual(without.calls, []);

  const failing = await connected(SESSION_CAPABILITIES);
  failing.on("session/close", () => ({}));
  // Advertised but unanswered (method not found).
  assert.equal(await failing.c.forkSession("s1", "/w", null), null);
  failing.on("session/fork", () => {
    throw new Error("No such cursor");
  });
  assert.equal(await failing.c.forkSession("s1", "/w", "gone"), null);
  for (const answer of [{}, null, { sessionId: 5 }, { sessionId: null }]) {
    failing.on("session/fork", () => answer);
    assert.equal(await failing.c.forkSession("s1", "/w", null), null);
  }
  // An empty id is no session either (it comes back as "" today, not null: callers test for truth).
  failing.on("session/fork", () => ({ sessionId: "" }));
  assert.ok(!(await failing.c.forkSession("s1", "/w", null)));
  await settle();
  // Nothing forked: nothing to close.
  assert.equal(failing.calls.filter(([m]) => m === "session/close").length, 0);
});

test("session/fork: the copy stays open when the agent can't close, and a failed close is nothing", async () => {
  const noClose = await connected({ fork: {} });
  noClose.on("session/fork", () => ({ sessionId: "new-id" }));
  noClose.on("session/close", () => ({}));
  assert.equal(await noClose.c.forkSession("s1", "/w", "c"), "new-id");
  await settle();
  assert.deepEqual(
    noClose.calls.map(([m]) => m),
    ["session/fork"],
  );

  const badClose = await connected({ fork: {}, close: {} });
  badClose.on("session/fork", () => ({ sessionId: "new-id" }));
  badClose.on("session/close", () => {
    throw new Error("Not open");
  });
  const unhandled: unknown[] = [];
  const onUnhandled = (e: unknown) => unhandled.push(e);
  process.on("unhandledRejection", onUnhandled);
  try {
    assert.equal(await badClose.c.forkSession("s1", "/w", "c"), "new-id");
    await settle();
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
  assert.deepEqual(unhandled, []);
  assert.deepEqual(
    badClose.calls.map(([m]) => m),
    ["session/fork", "session/close"],
  );
});

test("session/list: pages by the agent's cursor, each session once", async () => {
  const { c, on, calls } = await connected(SESSION_CAPABILITIES);
  on("session/list", (p) => {
    const cursor = (p as { cursor?: string }).cursor;
    if (!cursor)
      return {
        sessions: [
          {
            sessionId: "2d00",
            cwd: "C:/x",
            title: "FORKED",
            updatedAt: "2026-12-25T00:11:18.856Z",
          },
          {
            sessionId: "b102",
            cwd: "C:/x",
            title: "To-do list steps",
            updatedAt: "2026-12-25T00:11:15.541Z",
          },
        ],
        nextCursor: "offset:1000",
      };
    if (cursor === "offset:1000")
      return {
        // One the first page had already (a session that moved while paging).
        sessions: [{ sessionId: "b102", title: "again" }, { sessionId: "c3" }],
        nextCursor: "offset:2000",
      };
    return { sessions: [{ sessionId: "d4" }] };
  });
  const all = await c.listSessions("C:/x");
  assert.deepEqual(
    all.map((s) => [s.id, s.title]),
    [
      ["2d00", "FORKED"],
      ["b102", "To-do list steps"],
      ["c3", ""],
      ["d4", ""],
    ],
  );
  assert.equal(all[0]?.updatedAt, Date.parse("2026-12-25T00:11:18.856Z"));
  assert.equal(all[0]?.cwd, "C:/x");
  assert.deepEqual(calls, [
    ["session/list", { cwd: "C:/x" }],
    ["session/list", { cwd: "C:/x", cursor: "offset:1000" }],
    ["session/list", { cwd: "C:/x", cursor: "offset:2000" }],
  ]);

  // Every folder's: no `cwd` sent.
  calls.length = 0;
  assert.equal((await c.listSessions(null, 1)).length, 2);
  assert.equal((await c.listSessions("", 1)).length, 2);
  assert.deepEqual(calls, [
    ["session/list", {}],
    ["session/list", {}],
  ]);
});

test("session/list: stops at `pages`, at an empty page, and without the ability", async () => {
  const { c, on, calls } = await connected(SESSION_CAPABILITIES);
  // An agent that always has a next page.
  let served = 0;
  on("session/list", () => {
    served++;
    return { sessions: [{ sessionId: `s${served}` }], nextCursor: `page:${served}` };
  });
  assert.deepEqual(
    (await c.listSessions("/w")).map((s) => s.id),
    ["s1", "s2", "s3"],
  );
  assert.equal(served, 3);
  served = 0;
  assert.deepEqual(
    (await c.listSessions("/w", 2)).map((s) => s.id),
    ["s1", "s2"],
  );
  assert.equal(served, 2);
  served = 0;
  assert.deepEqual(await c.listSessions("/w", 0), []);
  assert.equal(served, 0);

  // A page with a cursor but no sessions: the end, not another request.
  calls.length = 0;
  on("session/list", () => ({ sessions: [], nextCursor: "more" }));
  assert.deepEqual(await c.listSessions("/w", 5), []);
  assert.equal(calls.length, 1);
  // An answer that isn't a list.
  for (const answer of [null, {}, { sessions: "x" }, 5, []]) {
    on("session/list", () => answer);
    assert.deepEqual(await c.listSessions("/w"), []);
  }
  // A cursor that isn't text ends the paging.
  calls.length = 0;
  on("session/list", () => ({ sessions: [{ sessionId: "a" }], nextCursor: 5 }));
  assert.equal((await c.listSessions("/w")).length, 1);
  assert.equal(calls.length, 1);

  const without = await connected({ fork: {}, title: {} });
  without.on("session/list", () => ({ sessions: [{ sessionId: "a" }] }));
  assert.deepEqual(await without.c.listSessions("/w"), []);
  assert.deepEqual(without.calls, []);
});

test("session/set_title: only when the agent names sessions", async () => {
  const { c, on, calls } = await connected(SESSION_CAPABILITIES);
  // Advertised but unanswered.
  assert.equal(await c.setSessionTitle("s1", "A name"), false);
  on("session/set_title", () => ({}));
  assert.equal(await c.setSessionTitle("s1", "A name"), true);
  assert.deepEqual(calls, [["session/set_title", { sessionId: "s1", title: "A name" }]]);
  on("session/set_title", () => null);
  assert.equal(await c.setSessionTitle("s1", "x"), true);
  on("session/set_title", () => {
    throw new Error("No such session");
  });
  assert.equal(await c.setSessionTitle("gone", "x"), false);

  const without = await connected({ list: {}, fork: {} });
  without.on("session/set_title", () => ({}));
  assert.equal(await without.c.setSessionTitle("s1", "x"), false);
  assert.deepEqual(without.calls, []);
});

test("steering: a message into the running turn, only for an agent that says it takes one (D591)", async () => {
  const start = async (meta: unknown, where: "top" | "capabilities" = "top") => {
    const { client, server } = pipe();
    const agent = new RpcConnection(server);
    agent.onRequest("initialize", () => ({
      protocolVersion: 1,
      agentCapabilities: where === "capabilities" ? { _meta: meta } : {},
      ...(where === "top" && meta !== undefined ? { _meta: meta } : {}),
    }));
    const asked: unknown[] = [];
    let answer: unknown = { outcome: "injected" };
    agent.onRequest(STEERING_METHOD, (p) => {
      asked.push(p);
      if (answer === "throw") throw new Error("no");
      return answer;
    });
    const c = new AcpClient(client, { update: () => {} } as unknown as AcpHost);
    await c.initialize("test");
    return { c, asked, answers: (a: unknown) => (answer = a) };
  };
  // Not advertised: nothing is sent, and the message stays the caller's.
  const plain = await start(undefined);
  assert.equal(plain.c.canSteer, false);
  assert.equal(await plain.c.steer("s1", [{ type: "text", text: "wait" }]), "failed");
  assert.deepEqual(plain.asked, []);
  assert.equal((await start({ steering: { supported: false } })).c.canSteer, false);
  assert.equal((await start({ steering: { supported: true } }, "capabilities")).c.canSteer, true);

  const steering = await start({ steering: { supported: true } });
  assert.equal(steering.c.canSteer, true);
  assert.equal(await steering.c.steer("s1", [{ type: "text", text: "wait" }]), "injected");
  // The agent is asked not to start a turn of its own when none runs.
  assert.deepEqual(steering.asked, [
    {
      sessionId: "s1",
      prompt: [{ type: "text", text: "wait" }],
      _meta: { steering: { idleBehavior: "promptRequired" } },
    },
  ]);
  steering.answers({ outcome: "promptRequired", reason: "noRunningTurn" });
  assert.equal(await steering.c.steer("s1", []), "idle");
  steering.answers({ outcome: "failed" });
  assert.equal(await steering.c.steer("s1", []), "failed");
  steering.answers(null);
  assert.equal(await steering.c.steer("s1", []), "failed");
  steering.answers("throw");
  assert.equal(await steering.c.steer("s1", []), "failed");
  assert.equal(steerOutcome("startedNewTurn"), "injected");
});

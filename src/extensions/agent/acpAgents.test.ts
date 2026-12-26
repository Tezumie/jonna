import assert from "node:assert/strict";
import { test } from "node:test";
import { ACP_PRESETS, launchEnv } from "./acpAgents";

test("the Claude Code adapter starts with its to-do tools on (D571)", () => {
  const preset = ACP_PRESETS.find((p) => p.name === "Claude Code");
  assert.ok(preset);
  assert.deepEqual(launchEnv(preset), { CLAUDE_CODE_ENABLE_TODO_TOOLS: "1" });
  // Installed another way: recognized by the adapter's name anywhere in its command line.
  assert.equal(
    launchEnv({ name: "Mine", command: "node", args: ["C:/x/claude-agent-acp/dist/index.js"] })
      .CLAUDE_CODE_ENABLE_TODO_TOOLS,
    "1",
  );
});

test("an agent's own environment wins, and other agents get nothing added", () => {
  assert.deepEqual(
    launchEnv({
      name: "Claude Code",
      command: "npx",
      args: ["-y", "@agentclientprotocol/claude-agent-acp"],
      env: { CLAUDE_CODE_ENABLE_TODO_TOOLS: "0", OTHER: "x" },
    }),
    { CLAUDE_CODE_ENABLE_TODO_TOOLS: "0", OTHER: "x" },
  );
  assert.deepEqual(launchEnv({ name: "Other", command: "npx", args: ["-y", "other-acp"] }), {});
  assert.deepEqual(launchEnv({ name: "Gemini CLI", command: "gemini", env: { A: "b" } }), {
    A: "b",
  });
});

test("the Codex adapter starts with its plan tool on (D572)", () => {
  const preset = ACP_PRESETS.find((p) => p.name === "Codex");
  assert.ok(preset);
  assert.deepEqual(JSON.parse(launchEnv(preset).CODEX_CONFIG ?? ""), {
    tools: { update_plan: { enabled: true } },
  });
  // A config of the user's own replaces it whole.
  assert.equal(launchEnv({ ...preset, env: { CODEX_CONFIG: "{}" } }).CODEX_CONFIG, "{}");
});

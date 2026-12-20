import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isGuardianStep,
  mcpToolOf,
  ownChoices,
  packageRunner,
  parseReview,
  permissionPreview,
  prettyCommand,
  promptUsage,
  reviewLine,
  reviewTarget,
  updateCost,
  usedConnectors,
} from "./display";

test("prettyCommand: Windows PowerShell titles become the command (D208)", () => {
  assert.deepEqual(
    prettyCommand(
      `"C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command 'npm run check'`,
    ),
    { command: "npm run check", shell: "PowerShell" },
  );
  // Debug-quoted (doubled backslashes), with switches before -Command.
  assert.deepEqual(
    prettyCommand(
      `"C:\\\\WINDOWS\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe" -NoProfile -ExecutionPolicy Bypass -Command "git status"`,
    ),
    { command: "git status", shell: "PowerShell" },
  );
  assert.deepEqual(prettyCommand(`pwsh -c 'echo ''hi'''`), {
    command: "echo 'hi'",
    shell: "PowerShell",
  });
  assert.deepEqual(prettyCommand(`cmd.exe /d /s /c "npm test"`), {
    command: "npm test",
    shell: "cmd",
  });
  assert.deepEqual(prettyCommand(`/bin/bash -lc 'ls -la'`), { command: "ls -la", shell: "bash" });
  assert.deepEqual(prettyCommand(`bash -lc 'echo '\\''x'\\'''`), {
    command: "echo 'x'",
    shell: "bash",
  });
  // Two quoted arguments stay quoted (only one whole argument is unwrapped).
  assert.deepEqual(prettyCommand(`powershell.exe -Command 'a' 'b'`), {
    command: "'a' 'b'",
    shell: "PowerShell",
  });
  assert.deepEqual(prettyCommand("npm run check"), { command: "npm run check" });
  assert.deepEqual(prettyCommand(`"C:\\Program Files\\nodejs\\node.exe" build.mjs`), {
    command: "node build.mjs",
  });
  assert.deepEqual(prettyCommand(`"powershell.exe -Command 'npm test'"`), {
    command: "npm test",
    shell: "PowerShell",
  });
  assert.deepEqual(prettyCommand("Read file 'src/a.ts'"), { command: "Read file 'src/a.ts'" });
  assert.deepEqual(prettyCommand(""), { command: "" });
});

test("Guardian reviews: recognised, parsed, one line (D208)", () => {
  assert.equal(isGuardianStep("guardian_assessment:r1", undefined), true);
  assert.equal(isGuardianStep("t1", "Guardian Review"), true);
  assert.equal(isGuardianStep("t1", "Run tests"), false);
  const r = parseReview(
    "Status: Approved\nAction: shell npm run check\nRisk: low\nAuthorization: high\nRationale: Runs the project's\nown checks.",
  );
  assert.deepEqual(r, {
    by: "Guardian",
    status: "approved",
    risk: "low",
    authorization: "high",
    action: "shell npm run check",
    rationale: "Runs the project's\nown checks.",
  });
  assert.equal(r && reviewLine(r), "Guardian: approved · low risk");
  assert.equal(reviewLine({ by: "Guardian", status: "in progress" }), "Guardian: reviewing…");
  assert.equal(parseReview("no fields here"), null);
  assert.equal(reviewTarget({ targetItemId: "call_1" }), "call_1");
  assert.equal(reviewTarget(null), null);
});

test("promptUsage: each agent's way of counting input (D208)", () => {
  // Claude Code / Codex: input without the cache, total with it.
  assert.deepEqual(
    promptUsage({
      usage: {
        inputTokens: 10,
        outputTokens: 50,
        cachedReadTokens: 900,
        cachedWriteTokens: 40,
        totalTokens: 1000,
      },
    }),
    { input: 950, output: 50, cacheRead: 900, cacheWrite: 40 },
  );
  // Gemini CLI: input with the cache, total = input + output.
  assert.deepEqual(
    promptUsage({
      usage: { inputTokens: 1000, outputTokens: 50, cachedReadTokens: 900, totalTokens: 1050 },
    }),
    { input: 1000, output: 50, cacheRead: 900, cacheWrite: 0 },
  );
  assert.deepEqual(promptUsage({ usage: { inputTokens: 5, outputTokens: 2, totalTokens: 7 } }), {
    input: 5,
    output: 2,
    cacheRead: 0,
    cacheWrite: 0,
  });
  assert.deepEqual(
    promptUsage({ _meta: { quota: { token_count: { input_tokens: 7, output_tokens: 3 } } } }),
    { input: 7, output: 3, cacheRead: 0, cacheWrite: 0 },
  );
  assert.equal(promptUsage({ stopReason: "end_turn" }), null);
  assert.equal(promptUsage({ usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } }), null);
  assert.equal(promptUsage(null), null);
});

test("updateCost: dollars only", () => {
  assert.equal(updateCost({ cost: { amount: 0.25, currency: "USD" } }), 0.25);
  assert.equal(updateCost({ cost: { amount: 1, currency: "EUR" } }), null);
  assert.equal(updateCost({ used: 1, size: 2 }), null);
});

test("packageRunner: npx-like launchers, by name or path", () => {
  assert.equal(packageRunner("npx"), "npx");
  assert.equal(packageRunner("C:\\Program Files\\nodejs\\npx.cmd"), "npx");
  assert.equal(packageRunner("/usr/local/bin/uvx"), "uvx");
  assert.equal(packageRunner("claude"), null);
  assert.equal(packageRunner("opencode2"), null);
});

test("an agent's own connectors: the server of a step, and those a chat used (D484)", () => {
  const step = (toolName: unknown) => ({ toolCallId: "1", _meta: { claudeCode: { toolName } } });
  assert.deepEqual(mcpToolOf(step("mcp__suno__account-me")), {
    server: "suno",
    tool: "account-me",
  });
  // A server's name may hold underscores; the tool is what follows the last pair.
  assert.deepEqual(mcpToolOf(step("mcp__my_tools__echo")), { server: "my_tools", tool: "echo" });
  assert.equal(mcpToolOf(step("Bash")), null);
  assert.equal(mcpToolOf(step(7)), null);
  assert.equal(mcpToolOf({ toolCallId: "1" }), null);
  assert.equal(mcpToolOf(null), null);

  const tool = (mcpServer: string, mcpTool: string) => ({
    type: "tool",
    args: { mcpServer, mcpTool },
  });
  const items = [
    { type: "user" },
    tool("suno", "account-me"),
    { type: "tool", args: { title: "Read a file" } },
    tool("github", "list_issues"),
    tool("suno", "audio-create"),
    tool("suno", "account-me"),
    tool("The_IDE", "editor_open"),
  ];
  assert.deepEqual(usedConnectors(items, ["the ide"]), [
    { name: "suno", tools: 2 },
    { name: "github", tools: 1 },
  ]);
  assert.deepEqual(usedConnectors([]), []);
});

test("a permission card shows the proposed change or the plan (D489)", () => {
  assert.equal(
    permissionPreview({
      content: [
        { type: "diff", path: "a.ts", oldText: "one\ntwo\nthree", newText: "one\n2\nthree" },
      ],
    }),
    "a.ts (line 2)\n- two\n+ 2",
  );
  assert.equal(
    permissionPreview({ content: [{ type: "diff", path: "new.md", newText: "hello" }] }),
    "new.md (new file)\n+ hello",
  );
  assert.equal(
    permissionPreview({ rawInput: { plan: "1. Do it\n2. Test it" } }),
    "1. Do it\n2. Test it",
  );
  assert.equal(
    permissionPreview({ content: [{ type: "content", content: { type: "text", text: " why " } }] }),
    "why",
  );
  assert.equal(permissionPreview({ content: [{ type: "terminal", terminalId: "t" }] }), null);
  assert.equal(permissionPreview({}), null);
});

test("an agent's own answers show when allow or deny would lose them (D489)", () => {
  const plainOptions = [
    { optionId: "a", name: "Allow", kind: "allow_once" },
    { optionId: "b", name: "Always", kind: "allow_always" },
    { optionId: "c", name: "Reject", kind: "reject_once" },
  ];
  assert.equal(ownChoices({ kind: "edit" }, plainOptions), null);
  // Leaving plan mode: each answer says how it goes on.
  assert.deepEqual(
    ownChoices({ kind: "switch_mode" }, [
      { optionId: "acceptEdits", name: "Yes, and auto-accept edits", kind: "allow_always" },
      { optionId: "default", name: "Yes, and manually approve edits", kind: "allow_once" },
      { optionId: "plan", name: "No, keep planning", kind: "reject_once" },
    ]),
    [
      { id: "acceptEdits", label: "Yes, and auto-accept edits", refuses: false },
      { id: "default", label: "Yes, and manually approve edits", refuses: false },
      { id: "plan", label: "No, keep planning", refuses: true },
    ],
  );
  // Two ways to always allow.
  assert.equal(
    ownChoices({ kind: "execute" }, [
      { optionId: "1", name: "Yes", kind: "allow_once" },
      { optionId: "2", name: "Yes, for this session", kind: "allow_always" },
      { optionId: "3", name: "Yes, for this project", kind: "allow_always" },
      { optionId: "4", name: "No", kind: "reject_once" },
    ])?.length,
    4,
  );
  assert.equal(
    ownChoices({ kind: "switch_mode" }, [plainOptions[0] ?? { optionId: "", name: "", kind: "" }]),
    null,
  );
});

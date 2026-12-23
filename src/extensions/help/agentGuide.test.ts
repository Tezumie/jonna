import assert from "node:assert/strict";
import { test } from "node:test";
import { AGENT_GUIDE_TOPICS, agentGuide } from "./agentGuide";

const facts = { workspaceFolder: ".acme" };

test("agent guide: the overview says how to reach the IDE and points at the topics", () => {
  const text = agentGuide(undefined, facts);
  assert.match(text, /not VS Code/);
  assert.match(text, /ide_find_commands/);
  assert.match(text, /help\.readDocs/);
  assert.match(text, /\.acme\//);
  assert.match(text, /"topic": "extensions"/);
});

test("agent guide: extensions cover the formats, the checks, the log and updating", () => {
  const text = agentGuide("extensions", facts);
  for (const needle of [
    "extensions.guide",
    "choosing-a-format",
    '"host": "node"',
    'require("vscode")',
    "extensions.create",
    "extensions.loadUnpacked",
    "extensions.installFromFolder",
    "extensions.installPermanently",
    "extensions.copyForDevelopment",
    "ide://extensions?id=<id>",
    "extensions.try",
    ".acme/extensions/<name>",
  ])
    assert.ok(text.includes(needle), needle);
  assert.deepEqual([...AGENT_GUIDE_TOPICS], ["extensions", "voice", "agents"]);
});

test("agent guide: agents names the commands and tells agents from subagents", () => {
  assert.match(agentGuide(undefined, facts), /"topic": "agents"/);
  const text = agentGuide("agents", facts);
  for (const needle of [
    "agent.createAgent",
    "agent.updateAgent",
    "agent.setSubagent",
    "agent.deleteSubagent",
    "agent.inviteAgent",
    "ide://agent/agents",
    "ide://agent/subagents",
    "acp/Codex",
    ".claude/agents",
    ".acme/agents",
  ])
    assert.ok(text.includes(needle), needle);
});

test("agent guide: voice names every setting and the commands that check the setup", () => {
  assert.match(agentGuide(undefined, facts), /"topic": "voice"/);
  const text = agentGuide("voice", facts);
  for (const needle of [
    "agent.readAloud.provider",
    "agent.readAloud.voice",
    "agent.readAloud.model",
    "agent.readAloud.command",
    "agent.readAloud.voices",
    "ide://agent/readAloud",
    "/audio/speech",
    "agent.voice.provider",
    "agent.voice.command",
    "agent.voice.replacements",
    "agent.voice.downloadModel",
    "ide://agent/voice",
    "/audio/transcriptions",
  ])
    assert.ok(text.includes(needle), needle);
});

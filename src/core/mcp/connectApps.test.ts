import assert from "node:assert/strict";
import { test } from "node:test";
import { appGuides, serverName, shellQuote, tomlString } from "./connectApps";

const windows = {
  command: "C:\\Users\\Ann Lee\\AppData\\Local\\Editor\\Editor.exe",
  args: ["--mcp"],
  name: "editor",
};

const guide = (id: string, target = windows) => {
  const found = appGuides(target).find((g) => g.id === id);
  assert.ok(found, id);
  return found;
};

test("the server's name is one every app's configuration takes", () => {
  assert.equal(serverName("My IDE 2"), "my-ide-2");
  assert.equal(serverName("Editor"), "editor");
  assert.equal(serverName("***"), "ide");
});

test("the JSON snippets hold the command and its arguments, backslashes escaped", () => {
  const desktop = JSON.parse(guide("claude-desktop").snippet);
  assert.deepEqual(desktop, {
    mcpServers: { editor: { command: windows.command, args: ["--mcp"] } },
  });
  assert.equal(guide("cursor").snippet, guide("claude-desktop").snippet);
  const code = JSON.parse(guide("vscode").snippet);
  assert.deepEqual(code.servers.editor, {
    type: "stdio",
    command: windows.command,
    args: ["--mcp"],
  });
});

test("the command line quotes a path with spaces and nothing else", () => {
  assert.equal(
    guide("claude-code").snippet,
    'claude mcp add --scope user editor -- "C:\\Users\\Ann Lee\\AppData\\Local\\Editor\\Editor.exe" --mcp',
  );
  const plain = {
    command: "/opt/editor/editor",
    args: ["--mcp", "--user-data-dir", "/tmp/p"],
    name: "editor",
  };
  assert.equal(guide("other", plain).snippet, "/opt/editor/editor --mcp --user-data-dir /tmp/p");
  assert.equal(shellQuote('a "b" $c'), '"a \\"b\\" \\$c"');
});

test("the TOML snippet keeps a Windows path literal", () => {
  assert.equal(
    guide("codex").snippet,
    "[mcp_servers.editor]\ncommand = 'C:\\Users\\Ann Lee\\AppData\\Local\\Editor\\Editor.exe'\nargs = ['--mcp']",
  );
  assert.equal(tomlString("it's"), '"it\'s"');
});

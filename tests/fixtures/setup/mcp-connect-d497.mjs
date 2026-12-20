// D497: an app outside the IDE, for tests/scripts/mcp-connect-d497.jsonc. Starts what another
// app's configuration would hold (the IDE's executable with --mcp …) and talks MCP to it over
// stdin/stdout:  node mcp-connect-d497.mjs <read|closed|write> <command> [args…]
//   read    lists the tools and reads a resource of the running IDE
//   closed  the same program pointed at a profile no IDE runs with: what it offers then
//   write   runs a command that changes something (the IDE asks its user first)
//   grant   tries to allow itself every command (the setting is the user's alone)
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const [mode, command, ...args] = process.argv.slice(2);
if (mode === "closed") {
  const at = args.indexOf("--user-data-dir");
  const nowhere = `${process.cwd()}/../no-such-profile`;
  if (at >= 0) args[at + 1] = nowhere;
  else args.push("--user-data-dir", nowhere);
}

const child = spawn(command, args, { stdio: ["pipe", "pipe", "inherit"] });
const waiting = new Map();
createInterface({ input: child.stdout }).on("line", (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message.method) return;
  waiting.get(message.id)?.(message);
  waiting.delete(message.id);
});

let nextId = 1;
const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const ask = (method, params, timeoutMs = 20000) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => reject(new Error(`${method}: no answer`)), timeoutMs);
    waiting.set(id, (message) => {
      clearTimeout(timer);
      resolve(message);
    });
    send({ id, method, params });
  });

const text = (answer) => answer.result?.content?.[0]?.text ?? JSON.stringify(answer.error ?? {});

try {
  const hello = await ask("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "mcp-e2e", version: "1" },
  });
  send({ method: "notifications/initialized" });
  const names = ((await ask("tools/list", {})).result?.tools ?? []).map((t) => t.name);
  if (mode === "read") {
    const workspace = await ask("resources/read", { uri: "ide://workspace" });
    const found = await ask("tools/call", {
      name: "ide_find_commands",
      arguments: { query: "open file editor" },
    });
    console.log(
      [
        `server=${hello.result?.serverInfo?.version ? "ok" : "none"}`,
        `open=${names.includes("ide_open")}`,
        `many=${names.length > 5}`,
        `resource=${workspace.result?.contents?.length ? "ok" : "none"}`,
        `find=${text(found).includes("editor.openFile")}`,
      ].join(" "),
    );
  } else if (mode === "closed") {
    const call = await ask("tools/call", {
      name: "ide_run_command",
      arguments: { command: "editor.openFile" },
    });
    console.log(`offline=${names.join(",")} error=${call.result?.isError === true}`);
    console.log(`why=${text(call)}`);
  } else if (mode === "grant") {
    const granted = await ask(
      "tools/call",
      {
        name: "ide_run_command",
        arguments: {
          command: "settings.set",
          input: { key: "mcp.allowedClients", value: { "mcp-e2e": ["*"] } },
        },
      },
      120000,
    );
    console.log(`grant=${granted.result?.isError ? "refused" : "ok"} ${text(granted)}`);
  } else {
    const ran = await ask(
      "tools/call",
      { name: "ide_run_command", arguments: { command: "explorer.toggleExcludedFiles" } },
      120000,
    );
    console.log(`write=${ran.result?.isError ? "refused" : "ok"}`);
  }
} catch (err) {
  console.log(`failed: ${err.message}`);
} finally {
  child.stdin.end();
  setTimeout(() => child.kill(), 2000).unref();
}

// How another app is set up to use the IDE over MCP (D497): the IDE's executable started with
// its self-finding flag (`--mcp`, Rust: mcp/stdio_connect.rs), written the way each app's
// configuration wants it. The line stays right across restarts: the program finds the running
// IDE itself. DOM-free; the dialog is in extensions/mcp/connectDialog.ts.

/** What the app starts. */
export interface ConnectTarget {
  /** The IDE's executable. */
  command: string;
  /** Its arguments (`--mcp`, and the profile folder when the IDE runs with one). */
  args: readonly string[];
  /** The server's name in the app's list (lowercase letters, digits and dashes). */
  name: string;
}

export interface AppGuide {
  id: string;
  /** The app's name, as its makers write it. */
  label: string;
  /** Where the snippet goes, and what to do afterwards. */
  steps: string;
  snippet: string;
}

/** A name every app's configuration takes: lowercase letters, digits and dashes. */
export function serverName(product: string): string {
  const name = product
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return name || "ide";
}

/** One argument for a command line that PowerShell, cmd and POSIX shells all read the same. */
export function shellQuote(arg: string): string {
  if (/^[A-Za-z0-9_\-./:=@]+$/.test(arg)) return arg;
  // Inside double quotes a backslash stays itself before anything but these (POSIX); cmd and
  // PowerShell keep it as it is.
  return `"${arg.replace(/(["$`])/g, "\\$1")}"`;
}

/** A TOML string: literal (single quotes) when it can be, so Windows paths stay readable. */
export function tomlString(value: string): string {
  // A literal string holds no quote of its own and no control character.
  const literal = !value.includes("'") && [...value].every((c) => c.charCodeAt(0) >= 0x20);
  return literal ? `'${value}'` : JSON.stringify(value);
}

const json = (value: unknown): string => JSON.stringify(value, null, 2);

export function appGuides(target: ConnectTarget): AppGuide[] {
  const { command, args, name } = target;
  const entry = { command, args: [...args] };
  const mcpServers = json({ mcpServers: { [name]: entry } });
  const line = [command, ...args].map(shellQuote).join(" ");
  return [
    {
      id: "claude-desktop",
      label: "Claude Desktop",
      steps:
        'In Claude Desktop: Settings → Developer → Edit Config opens claude_desktop_config.json. Add this (into "mcpServers" if the file already has one), then quit Claude Desktop and open it again.',
      snippet: mcpServers,
    },
    {
      id: "claude-code",
      label: "Claude Code",
      steps:
        "Run this in a terminal. It adds the IDE for every project; leave out --scope user to add it to the current project only.",
      snippet: `claude mcp add --scope user ${name} -- ${line}`,
    },
    {
      id: "cursor",
      label: "Cursor",
      steps:
        'Put this in ~/.cursor/mcp.json (every project) or .cursor/mcp.json in a project (into "mcpServers" if the file already has one).',
      snippet: mcpServers,
    },
    {
      id: "vscode",
      label: "VS Code",
      steps:
        'Put this in .vscode/mcp.json in a project, or run "MCP: Open User Configuration" for every project (into "servers" if the file already has one).',
      snippet: json({ servers: { [name]: { type: "stdio", ...entry } } }),
    },
    {
      id: "codex",
      label: "Codex",
      steps: "Add this to ~/.codex/config.toml.",
      snippet: `[mcp_servers.${name}]\ncommand = ${tomlString(command)}\nargs = [${args
        .map(tomlString)
        .join(", ")}]`,
    },
    {
      id: "other",
      label: "Other",
      steps:
        "Any app that starts MCP servers as programs (stdio) takes this command. Where it asks for a command and arguments separately, the first part is the command.",
      snippet: line,
    },
  ];
}

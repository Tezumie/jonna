// The apps the user allowed for good to run commands through the IDE's MCP server (D497): the
// setting `mcp.allowedClients`, `{ "<app's name>": ["<command id>", …] }`. "*" in a list stands
// for every command. Commands that can't be undone are asked about every time, whatever is here
// (core/permissions). The name is the one the app gives itself when it connects.

export type AllowedClients = Record<string, readonly string[]>;

/** The setting's value, with anything that isn't a list of command ids left out. */
export function readAllowedClients(value: unknown): AllowedClients {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const out: Record<string, string[]> = {};
  for (const [client, commands] of Object.entries(value)) {
    if (!client || !Array.isArray(commands)) continue;
    const ids = commands.filter((c): c is string => typeof c === "string" && c.length > 0);
    if (ids.length > 0) out[client] = [...new Set(ids)];
  }
  return out;
}

export function isClientAllowed(
  allowed: AllowedClients,
  client: string,
  commandId: string,
): boolean {
  const commands = Object.hasOwn(allowed, client) ? allowed[client] : undefined;
  return commands?.some((c) => c === "*" || c === commandId) === true;
}

/** The value with one more command allowed for `client` (unchanged when it already is). */
export function withClientAllowed(
  allowed: AllowedClients,
  client: string,
  commandId: string,
): AllowedClients {
  if (!client || isClientAllowed(allowed, client, commandId)) return allowed;
  const before = Object.hasOwn(allowed, client) ? (allowed[client] ?? []) : [];
  return { ...allowed, [client]: [...before, commandId] };
}

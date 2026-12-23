// Managing the user's agents from a chat (D534): agent.updateAgent changes an agent's file by
// fields, as the agent editor does, so a chat's agent (the built-in one or an external one) can
// keep the user's agents for them. With agent.createAgent, agent.setSubagent and
// agent.deleteSubagent, which agents may run too, that is the whole of it. `agentFiles.reload`
// reads the agents folders again for what was written without the IDE (an agent's own file
// tool, another editor).

import { setBody, setHeaderFields } from "../../core/agent/agentFile";
import { accessFields } from "../../core/agent/agentTemplates";
import { BUILT_IN_MODES } from "../../core/agent/chatModes";
import { encodeFace, MODEL_ICON, parseFace } from "../../core/agent/faces";
import { agentLabel, isSubagent } from "../../core/agent/subagents";
import { fsIpc } from "../../core/ipc/fs";
import type { DisposableStore } from "../../core/lifecycle/index";
import { s } from "../../core/schema/index";
import type { WorkbenchServices } from "../../workbench/services";
import { modesSettled } from "./customModes";
import { ideAgents } from "./openFolder";
import { type SubagentRegistry, subagentEnabled } from "./subagents";

const ACCESS = ["read", "edit", "full"] as const;

/**
 * Reads the agents folders again and waits for the chat modes made from them, so an agent
 * written a moment ago can be chatted with or invited at once. Set when the agents register.
 */
export const agentFiles: { reload: () => Promise<void> } = { reload: async () => {} };

/** How many agents the note to an external agent lists, and how much of each description. */
const MAX_LISTED = 12;
const MAX_DESCRIPTION = 300;

/** At most one reload for window focus in this long: coming back to the window is frequent. */
const FOCUS_RELOAD_MS = 2000;

export function registerAgentManage(
  sub: DisposableStore,
  services: WorkbenchServices,
  registry: SubagentRegistry,
): void {
  const { dispatcher } = services;

  agentFiles.reload = async () => {
    await registry.refresh();
    await modesSettled();
  };
  // Who an external agent may hand its chat to (D536): the agents that are on, while the user
  // lets agents hand work on. The built-in agent reads the same from its hand_off tool.
  ideAgents.lines = () =>
    services.settings.peek<boolean>("agent.handOff") === false
      ? []
      : registry
          .agents()
          .filter((d) => subagentEnabled(services, d.name))
          .slice(0, MAX_LISTED)
          .map(
            (d) =>
              `- ${d.name}${agentLabel(d) !== d.name ? ` ("${agentLabel(d)}")` : ""}: ${d.description.slice(0, MAX_DESCRIPTION)}`,
          );
  sub.add({
    dispose: () => {
      agentFiles.reload = async () => {};
      ideAgents.lines = () => [];
    },
  });

  // A file changed outside the IDE (another editor, an agent's own file tool) is seen when the
  // window comes back to the front: nothing watches the agents folders.
  let lastFocus = 0;
  const onFocus = () => {
    const now = Date.now();
    if (now - lastFocus < FOCUS_RELOAD_MS) return;
    lastFocus = now;
    void registry.refresh();
  };
  // No window where the IDE runs with no screen.
  if (typeof window !== "undefined") {
    window.addEventListener("focus", onFocus);
    sub.add({ dispose: () => window.removeEventListener("focus", onFocus) });
  }

  sub.add(
    dispatcher.register({
      id: "agent.updateAgent",
      title: "Change an agent",
      category: "Agent",
      description:
        "Changes one of the user's agents (ide://agent/agents lists them; not a subagent, whose file is edited as text): only the fields given change. `label` its name as shown, `role` a word or two under it, `description` what it does (other agents read it to decide when to hand it work), `instructions` its whole prompt (replaces the old one), `icon` a face code or model, `access` read, edit or full (or an explicit `tools` list), `mode` what its chats start in, `maxSteps`. `model` is who answers as it: provider/model, acp/<external agent> to run it on an external agent such as acp/Codex (with `agentModel`, one of that agent's own models), or empty for the chat's model. `enabled` turns it on or off. The change applies at once: no restart.",
      input: s.object({
        name: s.string().describe("The agent's id (it stays when renamed), or the name it shows"),
        label: s.string().optional(),
        role: s.string().describe("Empty: none").optional(),
        description: s.string().optional(),
        instructions: s.string().optional(),
        icon: s.string().optional(),
        access: s.enum(ACCESS).optional(),
        tools: s.array(s.string()).optional(),
        maxSteps: s.integer({ min: 1, max: 200 }).optional(),
        mode: s.enum(["agent", "plan", "ask"] as const).optional(),
        model: s.string().describe("provider/model, acp/<agent>, or empty: the chat's").optional(),
        agentModel: s.string().optional(),
        enabled: s.boolean().optional(),
      }),
      effects: ["write"],
      agent: "discoverable",
      palette: false,
      run: async (input) => {
        await registry.refresh();
        const def = registry.get(input.name);
        if (!def || BUILT_IN_MODES.has(input.name.toLowerCase()))
          throw new Error(
            `No agent named ${input.name}. The user's agents: ${
              registry
                .agents()
                .map((d) => (d.label && d.label !== d.name ? `${d.label} (id ${d.name})` : d.name))
                .join(", ") || "none yet"
            }.`,
          );
        if (isSubagent(def))
          throw new Error(
            `${def.name} is a subagent (a Claude Code file${def.path ? `, ${def.path}` : ""}): edit that file. agent.setSubagent sets its model or turns it off.`,
          );
        if (def.source === "team")
          throw new Error(`${agentLabel(def)} is from the team's library: it is changed there.`);
        if (!def.path) throw new Error(`${agentLabel(def)} has no file to change.`);

        const fields: Record<string, string | null> = {};
        if (input.label !== undefined) {
          const label = input.label.trim();
          fields.label = label && label !== def.name ? label : null;
        }
        if (input.role !== undefined) fields.role = input.role.trim() || null;
        if (input.description !== undefined) {
          const description = input.description.trim();
          if (!description) throw new Error("An agent needs a description: say what it does.");
          fields.description = description;
        }
        if (input.icon !== undefined) {
          const face = parseFace(input.icon);
          fields.icon = face ? encodeFace(face) : MODEL_ICON;
        }
        if (input.mode !== undefined) fields.mode = input.mode === "agent" ? null : input.mode;
        if (input.maxSteps !== undefined) fields.maxTurns = String(input.maxSteps);

        const before = new TextDecoder().decode(await fsIpc.read(def.path));
        let text = before;
        if (input.access !== undefined)
          text = setHeaderFields(text, accessFields(input.access, text));
        if (input.tools?.length) text = setHeaderFields(text, { tools: input.tools.join(", ") });
        if (Object.keys(fields).length) text = setHeaderFields(text, fields);
        if (input.instructions !== undefined) {
          const instructions = input.instructions.trim();
          if (!instructions) throw new Error("An agent needs instructions: say how it works.");
          text = setBody(text, instructions);
        }
        const changed = text !== before;
        if (changed) await fsIpc.write(def.path, new TextEncoder().encode(text));

        // Its model and switch are the user's choices in the settings, not the file's.
        if (
          input.model !== undefined ||
          input.agentModel !== undefined ||
          input.enabled !== undefined
        )
          await dispatcher.execute("agent.setSubagent", {
            name: def.name,
            ...(input.model !== undefined && { model: input.model }),
            ...(input.agentModel !== undefined && { agentModel: input.agentModel }),
            ...(input.enabled !== undefined && { enabled: input.enabled }),
          });
        await agentFiles.reload();
        return { name: def.name, path: def.path, changed };
      },
    }),
  );
}

// An external agent's mode and its model settings (D193, D194, D227, D288, D489): the mode that
// matches the IDE's permission settings and the chat's Plan or Ask mode, the settings the model
// menu shows (ACP's, or the models a launch flag takes), and the choice remembered for the
// agent's next sessions. Apart from `acp.ts` because it is one job read by itself: what the
// agent is set to, not what it does in a turn.
//
// To take this out: move the class's members back into `AcpBackend` in `acp.ts` (they reach its
// state through `SettingsHost`; every call goes through `this.settings`), and `LAUNCH_SETTING`
// with them.

import type { AcpClient, AcpSetting } from "../../core/acp/client";
import { findMode, findQuietMode, permissionLevel, pickMode } from "../../core/acp/modes";
import { execIpc } from "../../core/ipc/process";
import type { WorkbenchServices } from "../../workbench/services";
import { type ExternalAgentConfig, helpChoices, helpCommandLine } from "./acpAgents";
import { rememberSettings } from "./acpSettingsCache";
import { newId } from "./ids";
import type { AgentSession } from "./session";

/** A model chosen by launch flag (not an ACP setting): changing it restarts the agent. */
export const LAUNCH_SETTING = "#launch";

/** What the settings read of the agent's session as it is now, and what they ask of it. */
export interface SettingsHost {
  /** The connection to the agent, while it runs. */
  client(): AcpClient | undefined;
  /** The agent's session, once it has one. */
  acpSession(): string | undefined;
  /** No folder was open: the agent works in the chat's private folder. */
  scratch(): boolean;
  /** Starts the agent when it isn't running. */
  start(): Promise<void>;
  /** Stops the agent's process. */
  stop(): Promise<void>;
  /** Started over with another launch model: the agent's own memory of the chat is gone. */
  markLostContext(): void;
  /** The chat changed: its views draw again. */
  bump(): void;
}

export class AgentSettings {
  constructor(
    private readonly services: WorkbenchServices,
    private readonly session: AgentSession,
    private readonly config: ExternalAgentConfig,
    private readonly backend: SettingsHost,
  ) {}

  // The session's state under the names the methods below were written with.
  private get client(): AcpClient | undefined {
    return this.backend.client();
  }
  private get acpSession(): string | undefined {
    return this.backend.acpSession();
  }
  private get scratch(): boolean {
    return this.backend.scratch();
  }
  private start(): Promise<void> {
    return this.backend.start();
  }
  private stop(): Promise<void> {
    return this.backend.stop();
  }
  private bump(): void {
    this.backend.bump();
  }

  /**
   * Puts the agent in the mode that matches the IDE's permission settings (D227): Codex and
   * Claude Code write files themselves, so with "Review edits" or "Ask before commands" on they
   * must ask before writing, not only show the change afterwards. When the IDE asks and the
   * switch fails, this throws: the turn mustn't run in a mode that writes unasked.
   */
  async syncMode(): Promise<void> {
    const client = this.client;
    if (!client || !this.acpSession || this.scratch) return;
    const level = permissionLevel(
      !this.session.autoApply.peek(),
      this.services.settings.peek<string>("agent.runCommands") ?? "ask",
    );
    // A chat in Plan or Ask mode puts the agent in its own plan or read-only mode (D489):
    // before, only the mode's rules went along as text, and with Accept edits on the agent
    // was in a mode that writes.
    const work = this.session.work();
    const quiet = work === "plan" || work === "ask" ? findQuietMode(client.modes, work) : null;
    this.quietMode = quiet;
    if (quiet) {
      if (quiet !== client.modes?.current)
        await client.setMode(this.acpSession, quiet).catch(() => {
          // It stays where it was: the mode's rules still tell it not to change files.
          this.quietMode = null;
        });
      return;
    }
    const mode = pickMode(client.modes, level);
    if (mode)
      await client.setMode(this.acpSession, mode).catch((err: unknown) => {
        // Left in a mode that writes without asking while the IDE asks: the turn doesn't start
        // (it would edit unasked). Other levels: the agent's own mode is no worse than asked.
        if (level === "ask")
          throw new Error(
            `${this.config.name} couldn't be put in a mode that asks before writing (${err instanceof Error ? err.message : String(err)}), so the message wasn't sent. Try again, or turn off Review edits.`,
          );
      });
    // An agent that can't be asked to wait (no modes, or none that asks): said once, so "Review
    // edits" doesn't look ignored when its changes show up after they're made.
    if (level === "ask" && !findMode(client.modes, "ask") && !this.toldNoAskMode) {
      this.toldNoAskMode = true;
      this.session.items.push({
        type: "notice",
        id: newId("n"),
        text: `${this.config.name} writes files itself and has no mode that asks first: its changes show for review after each step, and Reject puts a file back.`,
        tone: "info",
      });
      this.bump();
    }
  }
  private toldNoAskMode = false;
  /** The plan or read-only mode the agent was put in for this turn (Plan or Ask mode), if any. */
  quietMode: string | null = null;

  /** The settings shown now (ACP's, plus a launch-flag model for agents like Copilot). */
  shown: AcpSetting[] = [];

  /** The agent's settings, for the model menu (the session shows them; kept for next time). */
  publish(settings: AcpSetting[]): void {
    this.shown = settings;
    this.session.agentSettings.value = { agent: this.config.name, settings };
    rememberSettings(this.session.services, this.config.name, settings);
  }

  /** With `modelFlag` and no ACP model choice: the models its `--help` lists. */
  async withLaunchModels(settings: AcpSetting[], root: string): Promise<AcpSetting[]> {
    const flag = this.config.modelFlag;
    if (!flag || settings.some((s) => s.category === "model")) return settings;
    let help = "";
    await execIpc
      .run(
        `acp-help:${this.session.id}`,
        helpCommandLine(this.config.command, this.services.platform === "windows"),
        { cwd: root, timeoutMs: 15000 },
        (chunk) => {
          help += chunk;
        },
      )
      .catch(() => {});
    const ids = helpChoices(help, flag);
    const current = this.remembered().model ?? "";
    const options = [
      { id: "", name: "Default" },
      ...ids.map((id) => ({ id, name: id })),
      ...(current && !ids.includes(current) ? [{ id: current, name: current }] : []),
    ];
    return [
      { configId: LAUNCH_SETTING, name: "Model", category: "model", current, options },
      ...settings,
    ];
  }

  /** The model / reasoning level picked last time for this agent (agent.externalAgentChoices). */
  remembered(): Record<string, string> {
    const all =
      this.services.settings.peek<Record<string, Record<string, string>>>(
        "agent.externalAgentChoices",
      ) ?? {};
    const mine = all[this.config.name];
    return mine && typeof mine === "object" ? mine : {};
  }

  async applyRemembered(): Promise<void> {
    const wanted = this.remembered();
    for (const setting of this.client?.settings ?? []) {
      const value = wanted[setting.category];
      if (!value || value === setting.current || !setting.options.some((o) => o.id === value))
        continue;
      // A model that went away, or an agent that refuses: it keeps its own choice.
      await this.setSetting(setting.category, value, false).catch(() => {});
    }
  }

  /**
   * The model for the turn about to run (D288): the answering agent's own (Plato on Claude Code ·
   * Sonnet), else the one remembered for this external agent (the main agent's), so the two take
   * turns on one connection. Not remembered. An agent whose model is a launch flag keeps its own
   * (switching would restart it and lose the conversation).
   */
  async syncModel(id?: string): Promise<void> {
    if (this.shown.some((s) => s.configId === LAUNCH_SETTING)) return;
    const wanted = id ?? this.remembered().model;
    if (!wanted) return;
    const setting = this.client?.settings.find((s) => s.category === "model");
    if (!this.client || !this.acpSession || !setting || setting.current === wanted) return;
    if (!setting.options.some((o) => o.id === wanted)) return;
    const next = await this.client.setSetting(this.acpSession, setting, wanted);
    this.publish([...this.shown.filter((s) => s.configId === LAUNCH_SETTING), ...next]);
  }

  /** Picks the agent's model (or reasoning level); remembered for its next sessions. */
  async setSetting(
    category: AcpSetting["category"],
    value: string,
    remember = true,
  ): Promise<void> {
    const launch = this.shown.find((s) => s.configId === LAUNCH_SETTING);
    if (category === "model" && (launch || (this.config.modelFlag && !this.client))) {
      // Chosen at launch: remembered, then the agent starts over with it (D194).
      if (value && !/^[\w.:/-]+$/.test(value)) throw new Error(`Not a model name: ${value}`);
      await this.remember(category, value);
      if (this.client) {
        await this.stop();
        this.backend.markLostContext();
      }
      this.publish(
        this.shown.map((s) =>
          s.configId === LAUNCH_SETTING
            ? {
                ...s,
                current: value,
                options: s.options.some((o) => o.id === value)
                  ? s.options
                  : [...s.options, { id: value, name: value }],
              }
            : s,
        ),
      );
      return;
    }
    await this.start();
    const client = this.client;
    const setting = client?.settings.find((s) => s.category === category);
    if (!client || !this.acpSession || !setting)
      throw new Error(
        `${this.config.name} doesn't offer a choice of ${category.replace("_", " ")}.`,
      );
    if (!setting.options.some((o) => o.id === value))
      throw new Error(
        `${this.config.name} has no ${category === "model" ? "model" : "level"} ${value} (it has ${setting.options.map((o) => o.id).join(", ")}).`,
      );
    const next = await client.setSetting(this.acpSession, setting, value);
    this.publish([...this.shown.filter((s) => s.configId === LAUNCH_SETTING), ...next]);
    if (remember) await this.remember(category, value);
  }

  private async remember(category: AcpSetting["category"], value: string): Promise<void> {
    const all = {
      ...(this.services.settings.peek<Record<string, Record<string, string>>>(
        "agent.externalAgentChoices",
      ) ?? {}),
    };
    all[this.config.name] = { ...this.remembered(), [category]: value };
    await this.services.settings.update("agent.externalAgentChoices", all, "user").catch(() => {});
  }
}

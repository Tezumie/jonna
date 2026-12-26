// An external agent's subagents as runs in the Background tasks view (D498), like the IDE's own
// agent's: each subagent the agent launches (Claude Code's Agent tool) gets a run with its task
// and its own conversation, and the steps and text it sends go there, not into the chat, where
// only the launching step shows. An agent that doesn't mark its subagents' updates
// (`core/acp/subagents.ts`) is shown as before. One subagent can't be stopped by itself: Stop on
// the chat stops the agent, and its subagents with it.
//
// To take this out: delete this file and its calls in `acp.ts` (every one goes through
// `this.subagents`), and `stoppable` in `subagentRuns.ts`.

import type { ToolCallFields } from "../../core/acp/client";
import type { PlanEntry } from "../../core/acp/sessionUpdates";
import { type SubagentLaunch, subagentLaunch } from "../../core/acp/subagents";
import { subagentTitle, type TaskStatus } from "../../core/agent/backgroundTasks";
import type { Item } from "../../core/agent/conversation";
import { planText } from "./acpSessionUpdates";
import { newId } from "./ids";
import { type SubagentRun, subagentRuns } from "./subagentRuns";

type AssistantItem = Extract<Item, { type: "assistant" }>;

interface Child {
  run: SubagentRun;
  background: boolean;
  /** The message it is writing (a step ends it). */
  assistant: AssistantItem | undefined;
  /** Its checklist's step, when it keeps one. */
  plan?: Extract<Item, { type: "tool" }>;
}

export class AgentSubagents {
  /** Launching step id → its subagent. */
  private readonly children = new Map<string, Child>();

  constructor(
    private readonly session: string,
    private readonly agentName: string,
  ) {}

  private begin(callId: string, launch: SubagentLaunch | null, fallbackTitle: string): Child {
    const task = launch?.task ?? "";
    const run = subagentRuns.begin({
      id: newId("s"),
      session: this.session,
      agent: launch?.agent ?? "subagent",
      title: subagentTitle(launch?.description || fallbackTitle, task),
      brief: task,
      model: null,
      background: launch?.background ?? false,
      startedAt: Date.now(),
      items: task ? [{ type: "user", id: newId("u"), text: task }] : [],
      stoppable: false,
      stop: () => {},
    });
    const child: Child = { run, background: launch?.background ?? false, assistant: undefined };
    this.children.set(callId, child);
    return child;
  }

  /**
   * A step of the agent's own: when it launches a subagent its run starts, and ends when the
   * step does (a background one goes on: `settle` ends it).
   */
  step(f: ToolCallFields): void {
    let child = this.children.get(f.toolCallId);
    if (!child) {
      const launch = subagentLaunch(f.rawInput);
      // Without a task yet (its input is still streaming) the run waits for it.
      if (!launch?.task) return;
      child = this.begin(f.toolCallId, launch, f.title ?? "");
    }
    if (child.background) return;
    if (f.status === "completed") this.end(child, "done");
    else if (f.status === "failed") this.end(child, "failed");
  }

  /**
   * The subagent an update marked with `parent` belongs to. `parentInput` and `parentTitle` are
   * the launching step's, for a run that starts here (its step said too little before).
   */
  of(parent: string, parentInput: unknown, parentTitle: string): Child {
    return (
      this.children.get(parent) ?? this.begin(parent, subagentLaunch(parentInput), parentTitle)
    );
  }

  /** A step of a subagent's: on its run, after what it wrote. */
  addStep(child: Child, item: Item): void {
    if (child.assistant) child.assistant.streaming = false;
    child.assistant = undefined;
    child.run.items.push(item);
    subagentRuns.changed();
  }

  /** Text or thinking a subagent wrote. */
  write(child: Child, kind: "text" | "thinking", chunk: string): void {
    if (!chunk) return;
    if (!child.assistant) {
      child.assistant = {
        type: "assistant",
        id: newId("i"),
        text: "",
        thinking: "",
        streaming: child.run.status === "running",
        model: this.agentName,
        modelKey: `acp/${this.agentName}`,
      };
      child.run.items.push(child.assistant);
    }
    if (kind === "text") child.assistant.text += chunk;
    else child.assistant.thinking += chunk;
    subagentRuns.changed();
  }

  /** A subagent's own checklist (D562): one step in its run, rewritten as the list changes. */
  plan(child: Child, entries: readonly PlanEntry[]): void {
    if (!entries.length) return;
    const { summary, detail } = planText(entries);
    if (!child.plan || !child.run.items.includes(child.plan)) {
      child.plan = {
        type: "tool",
        id: newId("i"),
        callId: newId("plan"),
        name: "acp:think",
        args: { title: "Plan" },
        status: "done",
      };
      this.addStep(child, child.plan);
    }
    child.plan.summary = summary;
    child.plan.detail = detail;
    subagentRuns.changed();
  }

  /** The agent said a subagent is over (D574): one started to run on ends here. */
  finish(child: Child, status: Exclude<TaskStatus, "running">): void {
    if (child.run.status === "running") this.end(child, status);
  }

  /** A subagent of the agent's still runs. */
  anyRunning(): boolean {
    return [...this.children.values()].some((c) => c.run.status === "running");
  }

  /** One of its steps changed (its status, its output). */
  changed(): void {
    subagentRuns.changed();
  }

  private end(child: Child, status: Exclude<TaskStatus, "running">): void {
    if (child.assistant) child.assistant.streaming = false;
    for (const item of child.run.items)
      if (item.type === "tool" && item.status === "running")
        item.status = status === "done" ? "done" : "error";
    subagentRuns.end(child.run.id, status);
  }

  /**
   * The turn ended, the agent went quiet or stopped: what still runs is over. `background`
   * false leaves the ones started to run on (a turn's end doesn't end those).
   */
  settle(status: Exclude<TaskStatus, "running">, background: boolean): void {
    for (const child of this.children.values())
      if (child.run.status === "running" && (background || !child.background))
        this.end(child, status);
  }
}

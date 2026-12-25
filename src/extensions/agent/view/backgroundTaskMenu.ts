// A background task's right-click menu (D526), in the Background tasks view and the details
// panel: its transcript or output, Stop when the IDE can stop it, "Mark as ended" for one only
// its agent runs (so a row whose end was never reported can always be put away), Dismiss for a
// finished one, Clear finished. Every item runs a command (the agent uses the same ones).

import { type BackgroundTask, taskActions } from "../../../core/agent/backgroundTasks";
import { clipboardIpc } from "../../../core/ipc/system";
import type { MenuItem } from "../../../ui/Menu";

export function backgroundTaskMenu(
  task: BackgroundTask,
  session: string,
  finishedCount: number,
  run: (command: string, input: unknown) => void,
): MenuItem[] {
  const id = task.id;
  let grouped = false;
  const items: MenuItem[] = [];
  for (const action of taskActions(task, finishedCount)) {
    // The actions that change something come after a line.
    const changes =
      action !== "open" &&
      action !== "chat" &&
      action !== "toChat" &&
      action !== "output" &&
      action !== "copy" &&
      action !== "terminal" &&
      action !== "copyOutput";
    const separatorBefore = changes && !grouped && items.length > 0;
    if (changes) grouped = true;
    const base = separatorBefore ? { separatorBefore } : {};
    switch (action) {
      case "open":
        items.push({
          ...base,
          label: "Open transcript",
          icon: "messages-square",
          run: () => run("agent.showBackgroundTasks", { session, task: id }),
        });
        break;
      case "chat":
        items.push({
          ...base,
          label: "Open its chat",
          icon: "message-square",
          run: () => run("agent.openThread", { session: task.chat }),
        });
        break;
      case "toChat":
        items.push({
          ...base,
          label: "Continue in a chat",
          icon: "message-square-plus",
          tooltip:
            task.status === "running"
              ? "Stops it here and carries its task on in a chat of its own, which you can follow and steer"
              : "Opens a chat of its own that carries on from what it did",
          run: () => run("agent.taskToChat", { session, task: id }),
        });
        break;
      case "output":
        items.push({
          ...base,
          label: "Open output",
          icon: "terminal",
          run: () => run("agent.showProcessOutput", { id }),
        });
        break;
      case "copy":
        items.push({
          ...base,
          label: "Copy command",
          icon: "copy",
          run: () =>
            void clipboardIpc
              .writeText(task.kind === "monitor" ? (task.detail ?? task.title) : task.title)
              .catch(() => {}),
        });
        break;
      // A terminal tab (D559): the tab itself, and what it shows.
      case "terminal":
        items.push({
          ...base,
          label: "Show terminal",
          icon: "square-terminal",
          run: () => run("terminal.focus", { id: task.terminal }),
        });
        break;
      case "copyOutput":
        items.push({
          ...base,
          label: "Copy output",
          icon: "copy",
          run: () => run("terminal.copyOutput", { id: task.terminal }),
        });
        break;
      case "stop":
        items.push({
          ...base,
          label: "Stop",
          icon: "square",
          run: () => run("agent.stopBackgroundTask", { session, id }),
        });
        break;
      case "end":
        items.push({
          ...base,
          label: "Mark as ended",
          icon: "x",
          run: () => run("agent.dismissBackgroundTask", { session, id }),
        });
        break;
      case "dismiss":
        items.push({
          ...base,
          label: "Dismiss",
          icon: "x",
          run: () => run("agent.dismissBackgroundTask", { session, id }),
        });
        break;
      case "clear":
        items.push({
          ...base,
          label: "Clear finished",
          icon: "ban",
          run: () => run("agent.clearBackgroundTasks", { session }),
        });
        break;
    }
  }
  return items;
}

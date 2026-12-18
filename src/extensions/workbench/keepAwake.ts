// Keep the computer awake (D476): one switch, for a long task someone is waiting on. While it's
// on the system doesn't sleep and the display stays on; the status bar says so, and a click turns
// it off. It ends with the program, or after `minutes` when given. Agents use it too: asked to
// "keep the PC awake", a script calling the system's API in a hidden process was the answer, which
// nobody could see or stop.
import { powerIpc } from "../../core/ipc/system";
import type { DisposableStore } from "../../core/lifecycle/index";
import { signal } from "../../core/reactive/index";
import { s } from "../../core/schema/index";
import type { WorkbenchServices } from "../../workbench/services";

export function registerKeepAwake(sub: DisposableStore, services: WorkbenchServices): void {
  const { dispatcher, state, statusBar } = services;
  const on = signal(false);
  /** When it turns itself off (ms since the epoch), if a limit was given. */
  const until = signal<number | null>(null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clearTimer = () => {
    clearTimeout(timer);
    timer = undefined;
    until.value = null;
  };
  const set = async (want: boolean, minutes?: number) => {
    on.value = await powerIpc.setKeepAwake(want);
    clearTimer();
    if (on.value && minutes) {
      until.value = Date.now() + minutes * 60_000;
      timer = setTimeout(() => void set(false).catch(() => {}), minutes * 60_000);
    }
    return { on: on.value, until: until.value ? new Date(until.value).toISOString() : null };
  };
  // A window reloaded while it was on: the program still holds it.
  void powerIpc.keepAwake().then(
    (now) => {
      on.value = now;
    },
    () => {},
  );
  sub.add({ dispose: () => clearTimeout(timer) });

  sub.add(
    dispatcher.register({
      id: "system.keepAwake",
      title: "Keep computer awake",
      category: "View",
      description:
        "Keeps this computer from sleeping and its display on (`on: true`), or lets it sleep again (`on: false`; no `on`: toggles). `minutes` turns it off by itself after that long; without it, it stays on until turned off or the program closes. The status bar shows it while on. Use this when the user asks to keep the computer awake, not a script or a background process.",
      input: s.object({
        on: s.boolean().optional(),
        minutes: s.integer({ min: 1, max: 1440 }).describe("Turn off after this long").optional(),
      }),
      effects: [],
      agent: "core",
      run: ({ on: want, minutes }) => set(want ?? !on.peek(), minutes),
    }),
  );
  sub.add(
    statusBar.add({
      id: "system.keepAwake",
      name: "Keep awake",
      alignment: "right",
      priority: 40,
      text: () => (on.value ? "$(sun) Awake" : ""),
      tooltip: () => {
        const end = until.value;
        return end
          ? `This computer is kept awake until ${new Date(end).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}. Click to let it sleep.`
          : "This computer is kept awake. Click to let it sleep.";
      },
      command: "system.keepAwake",
    }),
  );
  sub.add(
    state.register("ide://system/keepAwake", {
      description:
        "Whether the computer is being kept awake (system.keepAwake), and until when if a limit was set.",
      get: () => ({
        on: on.value,
        until: until.value ? new Date(until.value).toISOString() : null,
      }),
    }),
  );
}

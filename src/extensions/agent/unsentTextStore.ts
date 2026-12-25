// Unsent text across restarts (D558): what was typed in chats' message boxes and not sent
// (core/agent/unsentText.ts, D544) is read from the global state when the agent starts and
// written back a moment after it changes, and before the window closes. In the global state
// and not a chat's own file: a chat's transcript isn't written again for a few typed words, a
// new chat has no file yet, and a chat with no folder open has no workspace state. Every
// window shares the file, so only this window's changes are written into it.

import {
  mergeUnsent,
  parseUnsent,
  type SavedUnsent,
  unsentText,
} from "../../core/agent/unsentText";
import { on } from "../../core/dom/index";
import type { DisposableStore } from "../../core/lifecycle/index";
import { s } from "../../core/schema/index";
import type { WorkbenchServices } from "../../workbench/services";

/** The wait after the last change before the texts are written. */
const SAVE_DELAY_MS = 800;

export function registerUnsentText(sub: DisposableStore, services: WorkbenchServices): void {
  const { persistence } = services;
  /** This window's texts as it last read or wrote them. */
  let before: SavedUnsent = { chats: [], waiting: [] };
  let written = "";
  const read = (stored: unknown) => {
    unsentText.load(parseUnsent(stored));
    before = unsentText.toJSON();
    written = JSON.stringify(before);
  };
  read(persistence.globalState().agentUnsent);

  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Writes, one after the other: each is this window's changes since the one before. */
  let saving: Promise<void> = Promise.resolve();
  const save = (): Promise<void> => {
    clearTimeout(timer);
    timer = undefined;
    saving = saving.then(async () => {
      const now = unsentText.toJSON();
      const text = JSON.stringify(now);
      if (text === written) return;
      const from = before;
      const ok = await persistence
        .saveGlobalChecked((stored) => ({
          agentUnsent: mergeUnsent(stored.agentUnsent, from, now),
        }))
        .catch(() => false);
      // Not written: the same changes are tried again with the next one.
      if (!ok) return;
      before = now;
      written = text;
    });
    return saving;
  };
  unsentText.onChange = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void save(), SAVE_DELAY_MS);
  };
  sub.add({
    dispose: () => {
      clearTimeout(timer);
      unsentText.onChange = null;
    },
  });
  // The window or the folder is closing: written first. Never in the way of closing.
  sub.add(
    services.workspace.onWillClose(async () => {
      await save().catch(() => {});
      return true;
    }),
  );
  // A reload of the window asks nobody: written as it goes, as far as that gets.
  if (typeof window !== "undefined") sub.add(on(window, "pagehide", () => void save()));

  sub.add(
    services.state.register("ide://agent/unsent", {
      description:
        "What was typed in chats' message boxes and not sent (D558): `chats` (each chat's `id` and `text`, the oldest first; `fresh` for a new chat with nothing sent yet), `waiting` (texts of new chats that were left, which the next new chat takes) and `saved` (whether all of it is written for the next start).",
      get: () => {
        const now = unsentText.toJSON();
        return { ...now, saved: timer === undefined && JSON.stringify(now) === written };
      },
    }),
  );
  sub.add(
    services.dispatcher.register({
      id: "agent.rereadUnsentText",
      title: "Read unsent text again",
      category: "Agent",
      description:
        "Reads the unsent texts of chats' message boxes again as a start of the IDE does: what this window holds is written first, then dropped and read from disk (so texts typed in other windows are known here too). Boxes that are open keep what they show. Returns how many chats have a text.",
      input: s.empty(),
      effects: [],
      agent: "hidden",
      palette: false,
      run: async () => {
        await save();
        read((await persistence.refreshGlobal()).agentUnsent);
        return { chats: before.chats.length, waiting: before.waiting.length };
      },
    }),
  );
}

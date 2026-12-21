// Storage (D499, Rust: src-tauri/src/ipc/storage.rs): what the IDE keeps on this computer by
// part, the package and build folders in agents' worktrees, and clearing what is safe to clear.
import type { StorageReport } from "../storage/report";
import { call, isDesktopShell } from "./invoke";

export const storageIpc = {
  /** Null outside the desktop app (the web app, the windowless host). */
  measure: (worktrees: string[]): Promise<StorageReport | null> =>
    isDesktopShell()
      ? call<StorageReport>("storage_measure", { worktrees })
      : Promise.resolve(null),
  /** Deletes the package and build folders of the linked worktrees given. */
  clearWorktrees: (folders: string[]): Promise<{ bytes: number; folders: number }> =>
    call<{ bytes: number; folders: number }>("storage_clear_worktrees", { folders }),
  /**
   * Marks the web cache and old logs to be cleared at the next start and restarts when
   * `restart`. Returns whether the app restarts (test runs never do).
   */
  clearCache: (restart: boolean): Promise<boolean> =>
    call<boolean>("storage_clear_cache", { restart }),
};

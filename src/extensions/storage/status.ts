// What the window last measured (D499): the Storage page, the chat details' warning and
// ide://storage read it. One measure at a time; the agent's worktrees come from its state path,
// so this extension needs nothing of the agent's code.
import { storageIpc } from "../../core/ipc/storage";
import { signal } from "../../core/reactive/index";
import {
  isGettingFull,
  type StorageReport,
  type StorageSummary,
  summarize,
} from "../../core/storage/report";
import type { WorkbenchServices } from "../../workbench/services";

export interface StorageMeasured {
  report: StorageReport;
  summary: StorageSummary;
  at: number;
}

/** The last measure, or null before the first (and where there is nothing to measure). */
export const storageMeasured = signal<StorageMeasured | null>(null);
export const storageMeasuring = signal(false);

/** The total when it is past the size the user is warned at (`storage.warnAtGb`), else null. */
export function storageWarning(services: WorkbenchServices): number | null {
  const total = storageMeasured.value?.summary.total ?? 0;
  return isGettingFull(total, services.settings.get<unknown>("storage.warnAtGb")) ? total : null;
}

async function worktreeFolders(services: WorkbenchServices): Promise<string[]> {
  const snap = await services.state
    .get("ide://agent/worktrees", { budget: 200_000 })
    .catch(() => null);
  const agents = (snap?.value as { agents?: unknown } | undefined)?.agents;
  if (!Array.isArray(agents)) return [];
  return agents.flatMap((a) => {
    const folder = (a as { folder?: unknown } | null)?.folder;
    return typeof folder === "string" && folder ? [folder] : [];
  });
}

let running: Promise<StorageMeasured | null> | null = null;

/** Measures now (a second call while one runs gets the same result). */
export function measureStorage(services: WorkbenchServices): Promise<StorageMeasured | null> {
  running ??= (async () => {
    storageMeasuring.value = true;
    try {
      const report = await storageIpc.measure(await worktreeFolders(services));
      if (!report) return null;
      const measured = { report, summary: summarize(report), at: Date.now() };
      storageMeasured.value = measured;
      return measured;
    } finally {
      storageMeasuring.value = false;
      running = null;
    }
  })();
  return running;
}

// The Storage page's model (D499): what the backend measured (`storage_measure`), grouped and
// named for people, the worktrees idle long enough to clear, and when the total is worth a
// warning. DOM-free and tested; the page is extensions/storage.

export interface StoragePart {
  /** `chats.history`, `extensions.installed`, `app.webCache`… (src-tauri/src/storage). */
  id: string;
  bytes: number;
  files: number;
}

export interface StorageWorktree {
  folder: string;
  /** False: gone, or not a linked worktree (nothing to clear there). */
  worktree: boolean;
  /** Its package and build folders together. */
  bytes: number;
  dirs: string[];
  lastUsedMs: number;
}

export interface StorageReport {
  folder: string;
  parts: StoragePart[];
  worktrees: StorageWorktree[];
  chats: number;
}

export type StorageGroupId = "chats" | "extensions" | "files" | "app";

export interface StorageGroup {
  id: StorageGroupId;
  title: string;
  bytes: number;
  /** Its parts with something in them, largest first. */
  details: { id: string; label: string; bytes: number }[];
}

export interface StorageSummary {
  total: number;
  groups: StorageGroup[];
}

const GROUP_TITLES: Record<StorageGroupId, string> = {
  chats: "Chats",
  extensions: "Extensions and tools",
  files: "File history and trash",
  app: "App data, caches and logs",
};

const PART_LABELS: Record<string, string> = {
  "chats.history": "Conversation history",
  "chats.media": "Attached files and media",
  "chats.checkpoints": "Checkpoints",
  "chats.scratch": "Chats' own folders",
  "chats.other": "Usage log and other",
  "extensions.installed": "Installed extensions",
  "extensions.data": "Extensions' own data",
  "tools.agents": "External agents and tools",
  "tools.speech": "Dictation models",
  "files.history": "Local history",
  "files.trash": "Trash",
  "app.webCache": "Web cache",
  "app.webData": "Browser panes and page data",
  "app.logs": "Logs",
  "app.state": "Window layouts",
  "app.sync": "Sync",
  "app.other": "Settings and other",
};

const GROUP_ORDER: StorageGroupId[] = ["chats", "extensions", "files", "app"];

function groupOf(part: string): StorageGroupId {
  const head = part.split(".")[0];
  if (head === "chats") return "chats";
  if (head === "extensions" || head === "tools") return "extensions";
  if (head === "files") return "files";
  return "app";
}

/** The report by group, each with its parts that hold something. */
export function summarize(report: Pick<StorageReport, "parts">): StorageSummary {
  const groups = new Map<StorageGroupId, StorageGroup>(
    GROUP_ORDER.map((id) => [id, { id, title: GROUP_TITLES[id], bytes: 0, details: [] }]),
  );
  let total = 0;
  for (const part of report.parts) {
    const bytes = Number.isFinite(part.bytes) && part.bytes > 0 ? part.bytes : 0;
    const group = groups.get(groupOf(part.id));
    if (!group) continue;
    group.bytes += bytes;
    total += bytes;
    if (bytes > 0)
      group.details.push({ id: part.id, label: PART_LABELS[part.id] ?? part.id, bytes });
  }
  for (const group of groups.values()) group.details.sort((a, b) => b.bytes - a.bytes);
  return { total, groups: GROUP_ORDER.flatMap((id) => groups.get(id) ?? []) };
}

/** 2.2 GB, 326.5 MB, 29 kB, 512 B. */
export function sizeLabel(bytes: number): string {
  const n = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} kB`;
  return `${Math.round(n)} B`;
}

/** Each part's share of a bar, in percent; a part that holds something keeps a sliver. */
export function shares(values: readonly number[]): number[] {
  const total = values.reduce((sum, v) => sum + Math.max(0, v), 0);
  if (total <= 0) return values.map(() => 0);
  return values.map((v) => (v > 0 ? Math.max(0.5, (v / total) * 100) : 0));
}

export const IDLE_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

/** The worktrees with packages to clear that nothing touched for `days` days. */
export function idleWorktrees(
  worktrees: readonly StorageWorktree[],
  now: number,
  days = IDLE_DAYS,
): StorageWorktree[] {
  return worktrees.filter(
    (w) => w.worktree && w.bytes > 0 && w.lastUsedMs > 0 && now - w.lastUsedMs >= days * DAY_MS,
  );
}

/** The size from which the chat's details warn, in bytes; 0: never. */
export function warnBytes(setting: unknown): number {
  const gb = typeof setting === "number" && Number.isFinite(setting) ? setting : 5;
  return gb <= 0 ? 0 : gb * 1024 ** 3;
}

/** Whether `total` is worth the warning. */
export function isGettingFull(total: number, setting: unknown): boolean {
  const at = warnBytes(setting);
  return at > 0 && total >= at;
}

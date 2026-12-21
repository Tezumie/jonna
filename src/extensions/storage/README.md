# extensions/storage

Storage (D499): what the IDE keeps on this computer, and clearing what is safe to clear.
Measuring and deleting are Rust (`src-tauri/src/storage`, typed calls in `core/ipc/storage.ts`);
grouping, labels and the idle and warning rules are `core/storage/report.ts` (DOM-free, tested).
Desktop only: the web app and the windowless host measure nothing.

- `status.ts` — `storageMeasured` / `storageMeasuring` (the last measure, shared by the page, the
  chat details' warning and `ide://storage`), `measureStorage` (one at a time; the agent's
  worktrees come from `ide://agent/worktrees`), `storageWarning` (the total once it is past
  `storage.warnAtGb`; the agent's chat details read it).
- `view.ts` — `StorageView` (view type `storage`, opens in the floating window): the total and
  its bar, a row per group with Details, the idle worktrees' row with Clear folders, the switch
  for clearing automatically, Clear cache and restart, Open folder, Refresh. Buttons run commands.
- `index.ts` — the commands, the state path, and the background check (90 seconds after the
  window opens, then every 6 hours: measures, and clears idle worktrees when the setting is on).

## Commands

| Command | What it does |
|---|---|
| `storage.show` | Opens the Storage page |
| `storage.refresh` | Measures now; returns what `ide://storage` has |
| `storage.clearWorktreePackages` | Deletes package and build folders in idle worktrees (`folders`: in those); asks a person first |
| `storage.clearCacheAndRestart` | Restarts; the next start clears the web cache and old logs; asks a person first |
| `storage.openFolder` | Shows the data folder in the file manager |

## State

`ide://storage`: `measured`, `measuring`, `checkedAt`, `folder`, `total`, `totalLabel`, `warnAt`,
`gettingFull`, `chats`, `groups` (id, title, bytes, details), `worktrees`, `idleWorktrees`,
`clearIdleWorktrees`.

## Settings

`storage.warnAtGb` (5; 0 never warns; its row has Manage), `storage.clearIdleWorktrees` (false).

Styles: `src/styles/storage.css`. Test: `tests/scripts/storage-d499.jsonc`.

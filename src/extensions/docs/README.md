# Docs

Documents the person and agents write together: a title, tabs of blocks, comments beside the
text and suggestions that wait for Accept or Reject. Each doc is a dock tab.

**Unfinished, and off in releases.** `main.ts` loads this extension only in a build with the dev
features (`__DEV__`), so a release has no tab, command or `ide://docs`. Nothing here has been
tried in the running app yet: the model has unit tests, the view has none. "Left to do" below is
the list to work through before it is turned on.

## Parts

- `core/docs/model.ts`: the doc (blocks, comments, suggestions, tabs) and every change to it,
  as pure functions. `core/docs/markdown.ts`: Markdown in and out, inline marks, line shortcuts.
  `core/docs/html.ts`: a doc as a web page. Tested in `core/docs/docs.test.ts`.
- `store.ts`: the workspace's docs as one signal, kept with the workspace (`persistence`, key
  `docs`).
- `view.ts`: the tab. Header (copy and tabs, Editing / Suggesting / Viewing, comments, Share),
  the page, keys (Enter, Backspace, Tab, arrows, `# `, `- `, `1. `, `[] `, `> `, `---`, three
  backticks, Ctrl+Shift+7 / 8 / 9). `inline.ts`: inline Markdown drawn and read back.
  `toolbar.ts`: the floating toolbar. `comments.ts`: the threads beside the page.
- `commands.ts`: the `docs.*` commands. Styles: `styles/docs.css`.

## Commands

For agents (core): `docs.create` (title and sections, each a pending block), `docs.read`
(Markdown with block ids, comments), `docs.write` (fill or replace a block, add after one, or
append; `suggest` for a suggestion; `next` shows where the agent writes next).

Also: `docs.list`, `docs.open`, `docs.delete`, `docs.rename`, `docs.insert`,
`docs.insertMedia`, `docs.insertInline` (date, dropdown, footnote), `docs.patch`, `docs.remove`,
`docs.join`, `docs.table`, `docs.comment`, `docs.resolveComment`, `docs.removeComment`,
`docs.settleSuggestions`, `docs.setFont`, `docs.setMargin`, `docs.addTab`, `docs.renameTab`,
`docs.removeTab`, `docs.copy`, `docs.export` (Markdown or HTML), `docs.askAgent`.

State: `ide://docs`.

## Left to do

- Try everything in the app and fix what the first run shows; a UI script
  (`tests/scripts/docs-*.jsonc`).
- When agents reach for it: today only the commands' descriptions say (a document to keep or
  share, not an answer in chat, not files that belong in the code). The agent's guide and the
  note external agents get should say the same, and a comment addressed to the agent should
  start a turn by itself.
- A setting to turn it off, a menu entry and a place that lists the docs (the sidebar or a page).
- Where docs live: with the workspace's saved state now, so they are not files, don't travel
  with the repository and need an open folder. Decide between that and a file per doc.
- Sharing: with a team through sync, a link, who may comment. Export to Word and PDF; import.
- Suggestions are per block (a changed block shows as one suggestion); per-word marks, and
  comments on a selection of text rather than a block.
- Undo and redo of structural changes, drag to reorder blocks, paste of rich text and pictures,
  tables with more than adding and removing the last row or column, inline formatting that nests.
- The wider goal this belongs to: artifacts (pages an agent publishes: dashboards, slides,
  designs), matched to what other agent apps offer. Not started.

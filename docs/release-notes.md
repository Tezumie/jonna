# What's new

Short notes for each release, newest first. The IDE shows this page after an update (turn it off
with the setting `update.showReleaseNotes`), and Help → Release notes opens it any time.

## 0.1.46

- **The title bar's terminal button in the agent layout**: it hides the terminal beside the
  chat and brings the same one back, where it used to open another terminal on every click.
  The chat's button no longer hides the terminal with it.
- **Talk to Claude Code, Codex and GitHub Copilot while they work**: a message you send mid-task now reaches
  them at their next step instead of waiting for them to finish, and a background agent's
  report arrives while they still work. Other external agents keep waiting until the turn ends.
- **A waiting message shows its attachments**, and the line of explanation under it is gone.
- The side panel's count of finished background tasks matches the Background tasks tab, and
  spinners side by side turn in step.

## 0.1.45

- **A new chat's effect follows the season**: snow from late November (it flutters around
  the pointer), fireworks around the new year and in early July, nothing the rest of the
  year. The title bar's button now opens a menu to pick one yourself (Dots, a quiet grid, is
  there too) or turn it off; a pick plays until the season next changes, and off stays off.

## 0.1.44

- Fixed: before a model is connected, a click on **Set up AI models** or **Start free with
  OpenCode** could do nothing the first time.
- With no model connected, a chat shows the app's logo instead of a character.
- **Point things out to the agent** in the browser tab: the new button in its toolbar opens a
  bar under the page. Click an element, type a note, and it is in the chat's message box with
  its picture. Or draw on the page (pencil, arrows, boxes, numbered steps, text) and press Add
  to chat.
- The browser tab's DevTools button shows one dot for what the console holds (red, yellow or
  gray) instead of two numbers.
- Fixed: a copy of a shared project whose commits were all pushed failed when made without
  cloning, and left a folder behind. The dialog now says when the copy needs the clone.
- **A new chat has a little life**: occasional fireworks behind the greeting, and a click on
  empty space sets one off. The button in the title bar turns it off; Settings → New chat
  effect removes it altogether.
- The Allow and Deny buttons no longer carry key hints (Enter and Esc still work).
- Fixed: the Environment card could keep saying "Loading models…" when no model is connected.
- A snapshot of a folder that isn't trusted yet says so, instead of an error about git.

## 0.1.43

- Fixed: Claude Code's task list never showed under its message. Its sessions had no to-do
  tool; the IDE now starts it with that tool on. The same for Codex, which wrote its
  checklist into the message again at every change.
- **OpenCode's task list shows** as the chat's plan: its to-do tool is turned on at launch,
  and the list it keeps there is the plan under the message.
- **Copilot's, OpenCode's and Qwen Code's subagents** have rows of their own in Background
  tasks, with what they wrote and did. Before, a subagent's text ran into the agent's answer.
- **Copilot's detached commands** are listed in Background tasks and end when Copilot says
  they have; two subagents it starts at once each keep their own work; its `/compact` shows
  the summary card. **OpenCode's background subagents** keep reporting after the turn ends.
- **Suggested next prompts are on by default.** One more short model request a turn; turn it
  off under Settings → Agent → Conversation.
- **SSH, WSL and dev container folders work from an installed copy.** Until now the
  installers were built without the server those connections need.
- Fixed: a file with a byte order mark (many PowerShell and .NET files) lost it when the
  agent edited it or a checkpoint was restored.
- Fixed: sending a picture to a model that can't see pictures broke the chat; the IDE now
  notices, says so, and carries on without the picture.
- Fixed: a model provider that never answers no longer leaves a chat stuck where Stop did
  nothing.
- Fixed: when an external agent crashed or failed a turn, its steps and Background tasks
  rows kept spinning; a crash now says the agent stopped, with its last error lines, and
  an agent that isn't installed is named as such.
- The agent asks before saving a picture or attachment into protected folders, as it does
  for other writes.
- **VS Code extensions: a second compatibility pass.** An extension asking for something
  the IDE doesn't have no longer fails on it. Extension packs install, ES-module
  extensions load, extensions that show problems inline (Error Lens) see TypeScript's and
  language servers' problems, binary data reaches webviews, and one extension calling
  `process.exit` no longer stops the others.
- **The changes card under a turn starts open**, with its first four files and Show more.
- **The picture viewer's arrows go through every picture in the chat**, not only the ones
  beside the one you clicked, and its backdrop is darker.
- Fixed: **DeepSeek** stopped answering after its first tool call, and **Gemini 3 and 4**
  could refuse a tool call's follow-up. Both now get back what their APIs ask for.
- Fixed: chat titles and suggested prompts could come back empty on models that always
  think.
- Image generation and voice input use OpenAI's current models (the old defaults were
  retired). Costs show for current Claude, OpenAI, Gemini, DeepSeek and Grok models, so a
  per-chat budget is enforced on them again.
- A finished task list from an external agent no longer stays under your next message.
- Fixed: a chat's tab could show the logo of the agent picked last in another chat.
- The suggested next prompt is taken with the right arrow, and the hint no longer names a key.

## 0.1.42

- **What you typed and didn't send is still there after a restart**: each chat's message box
  gets its text back, and a new chat's text goes to the next new chat. Text only, not
  attachments.
- **Terminals the agent works in** are listed in Background tasks: a dev server or a watcher
  it started in a terminal tab has a row with Show terminal, Copy output and Stop (which
  presses Ctrl+C and leaves the tab open). They don't count as work in progress: Stop all
  leaves them running.
- **External agents (Claude Code and others) work more like the IDE's own agent**: their
  notices are a line in the chat, their own summarizing shows as the "Summarized…" row with
  the summary inside, and a subagent's checklist and its own words show in its run in
  Background tasks.
- **Edit, retry and fork without starting the agent over**: editing or restoring an earlier
  message rewinds the agent's own session, so it keeps everything before that message, and
  a fork's agent remembers the conversation itself. Where an agent can't, it gets a recap as
  before.
- **Agent sessions…** in the command palette lists the sessions an external agent saved for
  the open folder, those started in its own terminal app too: open one as a chat and carry
  on, rename it, or archive it.
- **Suggest the next prompt** (Settings → Agent → Conversation, off by default): after a
  turn the message box shows what you might ask next; Tab takes it. Works with Claude Code
  and with the IDE's own agent, at one more short model request a turn.
- An external agent's background command shows its output while it runs.
- Agents show a page in the IDE's own browser tab by default, and use Chrome only when you
  ask or the page needs your sign-in.
- A page in the browser tab keeps running when the layout around it changes (opening
  Settings no longer reloads it).
- With no folder open, an HTML file the agent made in the chat's own folder previews in the
  browser tab.
- Pictures an external agent looked at (a screenshot it took) are small thumbnails on the
  work line; click one for the whole picture.
- Fixed: opening a work line before its first step drew an empty box.
- Fixed: a long name in the picture viewer wrapped over the picture; it now shortens on one
  line, with the whole name on hover.
- Fixed: a screenshot of a browser tab taken right after its device size changed could show
  the page from before the change.

## 0.1.41

- **Chats the agent starts**: ask for a separate chat on a task and the agent starts one, with
  a brief. The chat works at once, and its report comes back to the first chat by
  itself, where the agent carries on. The agent can send it more, read it and stop it, pick who
  works there, and give it a git worktree of its own. External agents (Claude Code, Codex and
  others) can do the same. Work beside the agent still goes to its subagents first; right-click
  one in Background tasks and choose **Continue in a chat** to move its task into a chat.
- External agents are asked to keep a task list on longer work, so the plan shows under their
  message.
- **Memory and Instructions pages**: read, edit, add and delete the notes the agent keeps, and
  write what it is told in every chat, for everyone on the project or only you. Open them from
  the chat's details, the Chats menu or the settings.
- Chats view: right-click its empty part for a menu, and a Collapse folders button. Connectors
  in the chat's details open a menu with Reconnect and Disconnect, and say whether each is the
  project's or yours. An italic or bold tab title is no longer cut at its end.
- Fixed: a folder you had trusted was asked about again at every start when an extension
  that runs code had a file open.

## 0.1.40

- **Blood files**: `.blood` files are highlighted with the language's own grammar, show their
  declarations in the outline, and get the `blood` language server (`blood lsp`) when Blood is
  installed. A folder with `package.blood` gets tasks for build, run, check, test and lint.
- A new color theme, **Blood Dark**, with the colors of the language's website.
- `.blood` files have their own icon, also under file icon themes that have none for them.
- An extension's page, the rebase page and the pull request page have the same background as
  every other page.
- An agent that opens another project switches this window to it by default, and opens a
  second window only when you want one.
- Fixed: after an update changed a color theme, the editor kept the old version's colors until
  the theme was picked again.

## 0.1.39

- The Context card's row for an external agent's own part is "System and tools" (it was cut
  off).
- Dictation's bars move from the first word, on a quiet microphone too.
- What you typed and didn't send stays with its chat when you look at another one, and a new
  chat you left hands its text to the next new chat.
- The Chats list is quieter: long titles fade out, and a chat's face shows when you hover it
  or it is the open chat.

## 0.1.38

- **Ask a chat to manage your agents**: "make me an agent for images that runs on Codex" now
  makes one of your agents (under Your agents in Customize), whichever agent the chat is on.
  It can change or delete one the same way, and what it changes applies at once.
- **Your agents work for any chat**: with "Let agents hand work to each other" on, a chat's
  agent (the built-in one, Claude Code, Codex…) can give one of your agents a task and get
  the result back, on that agent's own model. An image agent on Codex makes pictures for
  every chat this way. The run shows in Background tasks, with a button to open the agent's
  chat.
- A subagent can be set to an external agent.
- A file an agent opens no longer covers its chat: it goes to a window beside it, or a split
  to the right.
- Agents close pages they opened only to do something, such as Settings.
- Subagents in your home folder (`~/.claude/agents`) are listed in every project, and New
  subagent works with no folder open.

## 0.1.37

- **Widgets in chat look like the app**: sliders, buttons, icons and cards come ready-styled,
  so a timer or a table with sliders you ask for fits the theme. Each widget sits in its own
  card and can be folded. External agents (Claude Code and others) can draw them too.
- **Auto is the starting mode** for a new install, and in Auto the agent no longer asks before
  changing the IDE itself (a setting turns that back on).
- **Background tasks**: the view is headed by its chat's name (click it to show the chat),
  with Stop all and Clear finished.
- In the agent layout, a terminal opens beside the chat and no longer takes its height.
- Code blocks in an answer are colored right away (some stayed plain until a restart).
- Claude Dark: the terminal's colors are the theme's syntax colors, as bright as in a file.
- Read aloud shows its loading line again while a slow voice makes the next piece.
- An empty chat with no model: the two setup cards are quieter and sit apart from the
  message box.

## 0.1.36

- **Background tasks**: while something runs, a one-line pill sits above the message box.
  Right-click a task to open it, stop it, dismiss it, or mark one as ended that an agent
  never reported as finished. You can also ask the chat's agent to stop or clear them.
- **Claude Code's own background commands** are listed with a chat's background tasks. Each
  ends when it does, and Stop works on them.
- A theme's syntax colors now reach the terminal's command line and a tool call's JSON in a
  chat (they kept the default theme's).
- A copy button shows a check for a moment in place of a "Copied" notification.
- A development build keeps its web view apart from the installed app's, so one can no
  longer freeze the other.

## 0.1.35

- **Customize is reorganized.** A navigation on the left, as Settings has, groups everything
  by what it is for: models, agents, what the agent knows, what it can do, what it may do. An
  overview says what needs you, and the search finds a rule, a server or a skill by name.
- New pages: **Permissions** (how much the agent asks, the exceptions and the protections in
  one place), **Memory** (the notes it keeps) and **Hooks**.
- **Which model does what** is one table on the Models page: the chat's model, the backup,
  and each AI feature.
- **Agents** are a list: one row each, with its model and switch. A new install starts with
  the main agent alone; Plato and Gabby are there, switched off, to turn on or copy from.
- **Browser tab**: a site no longer draws over the pane below it or over a floating window.
  The element picker left the toolbar (it is in DevTools' Elements), and the address field
  has one button.
- **Pictures and drawings**: the wheel zooms around the pointer and dragging (left or middle
  button) moves them; double-click for fit or actual size.
- The Chats panel never lists a folder with no chats in it.
- The new agent page is tidier: the face sits beside the name, and the rest is in cards.
- Search fields in Settings, Docs and the browser's address bar take their panel's color.

## 0.1.34

- **Right-click a message** in a chat: copy it (as it reads, or as Markdown), attach it to
  your next message, pin it as a chapter, or fork from there.
- A link's menu names your browser (**Open in Firefox**), and the built-in one is **Open in
  browser pane**.
- The browser tab's address field has the lighter fill the other inputs have, and the
  message box in a chat stands out a little more from the conversation.
- Buttons in a chat's details (Compact session) change their fill on hover, with no outline.
- A folder whose chats are all pinned is no longer listed empty; a pinned chat's tooltip
  says which folder it is in.

## 0.1.33

- **Arrange the Chats list by dragging.** Drag a chat up or down in its folder, or a folder
  by its name: the others glide out of the way and the order is kept. New chats still come
  first. Right-click a folder's name, **Sort by latest activity**, to go back.
- **A dot on a chat** in the list means something of it still runs after its turn: a
  subagent, a background command or a server.
- **Code blocks in answers are syntax colored,** as the editor colors them, in your theme.
  JSON a step printed is colored too.
- **A turn's steps** are rounded rows like the changed-files card, with room between a step
  and what it printed.
- **Right-click a web link** in an answer or a Markdown preview: open it in the built-in
  browser or your own, or copy it.
- A link in the terminal shows the hand when you hover it, and a collapsible section's
  heading too.

## 0.1.32

- **Read aloud.** A speaker under each answer reads it to you (code blocks are named, not
  read); it turns into Stop while it reads. It uses your computer's own voices to start with:
  nothing to download, nothing sent anywhere. Settings → **Read aloud** picks a voice, speed
  and volume, or another voice altogether: a speech service, a voice model running on your
  computer, or a program of your own.
- **It starts on the first sentence,** whatever the answer's length, and a voice model on your
  computer can stay loaded between readings (**Voice server to keep running**). While a voice
  gets ready, a line runs around the Stop button.
- **Read by itself:** **Read every answer aloud** reads each finished answer of the chat in
  front. You can also ask the agent: "read your next message aloud", "read your last two
  messages aloud".
- **Dictation has more choices:** a program of your own as the transcriber, a hint for the
  service (names and terms it should know), and replacements for words it keeps getting wrong.
- **The agent can set a voice up for you.** Ask it ("set up a local voice for read aloud"); it
  has a guide to what the IDE needs.
- **A new chat starts in the middle of the panel,** with a larger greeting and message box; on
  your first message the box travels down to its place.
- **The changed-files card** shows a bar of added and removed lines per file, A and D for new
  and deleted files, and **Undo** for a turn's changes. Closed, it still says how much changed.
- **Storage:** a page (**Manage** in Settings, or a chat's menu) shows what the IDE keeps on
  this computer, and can clear the package folders of idle worktrees and the cache. A chat's
  details warn once it has grown large.
- **Ctrl+F in a view with its own search field** (the chat list, extensions, settings) goes to
  that field.
- **An external agent's subagents** are listed in the Background tasks view with their own
  steps, not as steps in the chat.
- **The background tasks' card** stays with the turn that ran them once they finish, and has a
  × to put it away.
- **Sync** no longer forgets this computer when its keys can't be read for a moment; it finds
  its way back from the keys it still has.
- A table's header line matches its outline.

## 0.1.31

- **Other apps can use the IDE.** Help → **Connect another app…** gives Claude Desktop, Claude
  Code, Cursor, VS Code, Codex or any MCP client one snippet to paste, and it keeps working:
  the app finds the running IDE by itself, also after a restart. From there the app can open
  files, search, run commands in the terminal and read what the IDE shows, in the window you
  used last (or one folder's, with `--folder`).
- **Opening projects from the other app:** it can open a folder in a new window, and start the
  IDE when it's closed. (Claude Desktop on Windows can't start it from closed; open the IDE
  yourself there.)
- **Don't ask again:** the question for a command that changes something can remember the
  answer for that app. Commands that can't be undone still ask every time. **Forget allowed
  apps** clears the list.

## 0.1.30

- **Find in an open chat.** Ctrl+F (Cmd+F) with the chat focused marks a word in your messages
  and the answers; Enter and Shift+Enter step through, Escape closes.
- **The logo in the title bar is a menu:** About, Release notes, Check for updates, the website,
  the source code, Report a problem and Settings.
- **Menus are text only to start with,** and every menu keeps the icons' place, so the text
  lines up from one menu to the next. **Icons in menus** in Settings turns the icons on.
- **Find in the release notes:** Ctrl+F here too.
- **An update that downloads slowly shows how far it is,** and a download that breaks off starts
  again by itself, up to three times. After that the error has **Try again**.
- A settings search marks what it found with a soft tint; a title is no longer cut apart
  ("Ico n theme").

## 0.1.29

- **Agents can work in your own Chrome, Edge or Brave.** Ask in words ("open Chrome and check
  my dashboard"). The agent starts the browser with a profile the IDE keeps for it, so a site
  you sign in to there stays signed in, in every project. Or it uses the window you already
  have open: turn on remote debugging in it (`chrome://inspect/#remote-debugging`) and allow
  the connection when the browser asks. It can list, switch, open and close tabs. Nothing is
  installed and no extension is needed.
- **An agent that opens another folder switches the window to it,** and its chat goes along,
  instead of starting a second window and leaving the chat behind. Agents can also tie a chat
  to the open folder, as **Continue here** does.
- **Ask in a side chat.** Under an answer, a copy of the chat opens beside it for a question
  about that answer, so the chat itself stays on its work.
- **Fork from your own message.** The new chat holds what came before, with your message in
  the box to change and send.
- **When each message was written** shows under your messages and after the agent's name
  ("3 minutes ago"); the tooltip has the exact time.
- **New connectors without a new chat.** A connector added in the IDE works for Claude Code or
  Codex at once. For a server added to the agent's own configuration, **Restart this chat's
  agent** reads it again and keeps the chat.
- The chat shows **Working…** right after you send, before the agent's first step.
- **Send now** and **Take back** on a waiting message are buttons; your messages are a little
  rounder; the status bar's folder has its icon.

## 0.1.28

External agents, first class.

- **Claude Code, Codex and other external agents work like the built-in agent.** Their own
  commands (`/compact`, `/context`, `/review`…) reach them, and **Compact session** compacts
  the agent's own context. Their plan is one Plan card that updates. Plan and Ask put them in
  their own read-only mode, and a finished plan has **Build**.
- **Approval cards show what is asked:** the changed lines, the plan, the command, and the
  agent's own answers when it has more than allow or reject.
- **What they do between turns is reviewed.** When an agent goes on by itself after a
  background command, its changes land under Changed files, and Stop stops it.
- **They can use the IDE's connectors** and the chat's own tools: attached files, saving one
  into the project, images, memory, skills, other chats. A screenshot reaches them as a picture.
- **Your hooks, budget and format-on-save** apply to their turns too.
- **A Windows notification when a chat needs you.** When a chat finishes or asks something
  while you are in another program, a system notification shows; click it to go to the chat.
  `agent.systemNotifications` turns it off.
- **Continue when the limit resets.** A chat stopped by a usage limit that says when it lifts
  has **Continue at …**, and goes on by itself then (while the IDE is open).
- **A model for one subagent task.** Say "use <model> for that" and the agent's subagent runs
  on it.
- **The backup model** (`agent.fallbackModel`) now also takes over when a provider stays down,
  not only at a usage limit.
- **Remembered across restarts:** folded folders in Chats, the Inbox's board or list, folded
  sections in Extensions and Source Control.
- Fixed: a sound or video in a chat didn't play until a restart when its folder was opened
  after the chat. A file that isn't on this computer now says so.
- Fixed: a browser tab closed while loading could open its page in a window of its own.

## 0.1.27

- **The floating window follows the IDE's window.** One you haven't moved stays centered at its
  starting size when you maximize the IDE or make it smaller; it used to be left small and off
  center, or hanging over the edge. One you placed yourself stays where you put it.

## 0.1.26

Any file in a chat.

- **Attach anything.** Songs, videos, PDFs, documents, archives: a chat takes every kind of
  file now, not only text and pictures. Drag it in, paste it, or use **Upload from computer…**
- **The agent knows where it came from**, so you can say "add this to the project" and it
  copies the file in.
- **Play it in the chat.** Sound and video play right under the message, before and after you
  send it. Click a file's card to open it in the viewer for its kind.
- **The chat keeps its own copy** of what you attach (up to 1 GB a file), so it still plays
  and can still be saved after the original was moved or deleted.
- Fixed: files a program made in a folder shown in the Explorer (a rendered video, say)
  sometimes didn't appear until you chose Refresh.
- Fixed: an answer could keep its blinking cursor when an agent went on by itself after a
  background command finished.

## 0.1.25

- **The floating window** opens a little narrower, has the same soft edge as the panels, and
  stays where you put it when you minimize the IDE and bring it back.
- **Edit in settings.json** opens the file with that setting already in it, at its current
  value, so you can see what to change.
- **Connectors of an external agent.** When Claude Code uses a connector set up in Claude Code
  itself, the chat's details list it under Connectors.

## 0.1.24

A floating window.

- **Settings open in a floating window**, over what you were doing, as do Keyboard shortcuts,
  the guide, release notes, Customize, Usage and Sync. Drag it by its tabs, resize it from its
  edges, maximize it, move it back into the layout or close it. Pages you open from it open in
  it as tabs.
- **Any tab can float.** Right-click a tab: **Move into floating window**, or **Copy into
  floating window** to keep it where it is too.
- **You choose what floats**: the setting **Open in the floating window**; empty it and
  everything opens as a tab, as before.
- **Models and providers, tidied.** Each row has one button and a ⋯ menu for the rest (Change
  key, Check again, Remove), all in line.
- **Icons in menus** can be turned off in Settings → Appearance.
- Claude Dark's accent is a slightly deeper blue, and the Usage page's bars have a soft edge.

## 0.1.23

Usage you can read at a glance.

- **Plan limits on the Usage page.** An agent that reports its plan shows it there: Claude Code's
  5-hour and weekly windows as bars, with when each resets and where the window stands now.
  Codex shows its limits after you send it `/status`. Only what the agent itself reports is
  shown.
- **The Usage page, laid out again.** Tokens come first, with one switch to cost that everything
  on the page follows.
- **Context length and Auto-compact on the Context card.** Pick how much context hosted or local
  models get (or type your own), and at what size a long chat is summarized, or turn that off.
- **Connectors** in the chat's details: your MCP servers, with their actions a click away.
- **Each chat keeps its own details.** Folding a card in one chat no longer folds it in the
  others, and the Context card is there again after a restart.
- **Sites open inside the browser tab by default**, and no longer show a white page there.
- Fixed: the changed-files strip and the message box didn't join at the corner.

## 0.1.22

- **A project finds its folder again.** If this computer's note of which folder syncs as a
  project is lost, opening the folder brings it back by itself, as long as this computer synced
  it before and you didn't stop it here.
- **Clearer words** for a project that has no folder on this computer: it no longer says "from
  another computer" when its last change was made on this one.

## 0.1.21

- **Fixed: stored keys reading as missing.** When the computer's keychain had no room left
  (Windows Credential Manager), the app treated it as absent: sync said this computer's key was
  missing, and saved provider keys weren't found. The keys were there all along and are read
  again now. Nothing needs to be set up again.

## 0.1.20

Sync that says what is wrong.

- **A computer whose sync keys are gone says so.** The Sync tab stayed on "Checking where sync
  stands…" when this computer's keys were missing from its keychain. Sync now turns off there
  with a notice, and the tab offers to join again with the recovery key or from another of your
  computers. Your files and chats are untouched.
- **A keychain that doesn't answer for a moment no longer costs the keys.** Sync waits and tries
  again.
- **When sync can't be checked, the tab says why**, with Try again.

## 0.1.19

The chat comes first.

- **A new default layout: Agent.** The window opens on the chat, and files open to its right.
  The layout with the editor in the middle is now called IDE, and Code is as before. Choose
  yours in Settings > Layout; with nothing open it applies at once. A layout you chose earlier
  is kept.
- **Just start typing.** A chat with no folder open sends right away, with no question about
  where the project should live.
- **Every chat has a folder of its own.** With no folder open, the agent still has somewhere to
  write files, save screenshots and run commands. "This chat's files" in the chat's details
  opens it.
- **The header buttons are icons of what they show**: the side bar, the terminal panel and the
  chat.
- **The Welcome tab** appears only when the last tab closes.
- **The side bar has its own color by default**, and its fields take that color with an
  outline. The setting Side bar color has the matching look.
- **Claude Dark is blue throughout**: buttons, focus outlines and badges use its blue in place
  of the orange. Its git colors in the explorer are the code view's green and orange.
- **Inspect tokens** and **Force retokenize** are in the command palette (Developer).
- **Fixed:** the agent typing into a page in the built-in browser while the window is behind
  another; the terminal ending up beside the editor after the last file closed.
- **Keep computer awake** (command palette, or ask the agent): the status bar shows Awake while
  it's on; click it to let the computer sleep.
- **What an agent leaves running shows in the chat.** Agents start servers and long jobs as
  background commands you can read and stop, and an external agent's long-running terminal
  joins that list.

## 0.1.18

Viewers for the files that had none.

- **Video and audio of any size.** They play from disk now; the 50 MB limit is gone. More
  formats too (.mkv, .aiff, .weba), and one your system can't play says so.
- **PDF.** Pages, zoom, fit, rotate, the outline, links, selectable text, and find.
- **3D models** (.glb, .gltf, .obj, .stl, .ply): turn, zoom, wireframe, grid, animations.
- **Diagrams.** draw.io and Excalidraw files open as drawings; Mermaid files (.mmd) preview like
  Markdown.
- **Databases and tables.** SQLite files show their tables, page and sort, and take a read-only
  query. Parquet and Excel files open as tables.
- **Documents.** Word, PowerPoint and OpenDocument files show their text with headings, lists
  and tables.
- **A JSON tree**: Open preview on a .json or .jsonl file folds and unfolds it.
- **More images**: TIFF, TGA, Photoshop (.psd), camera raw previews, and HEIC on Windows.
- **More archives**: .tar.gz, .7z and .rar list what's inside.
- **Find (Ctrl+F)** works in the viewers that show text, as in the Markdown preview.

## 0.1.17

Windows knows the app as an editor.

- **Right-click a file → Open with lists it**, with an icon per file type, for more than a
  hundred code and text types. To always open a type here: Open with → Choose another app,
  pick it, then Always. It never makes itself the default.
- **A double-clicked file opens in the window you already have open.** Folders open as a
  workspace.
- **"Open with …" in the right-click menu** of files, folders and the space inside a folder
  (on Windows 11 under Show more options).
- It is registered for Settings → Apps → Default apps too; Windows may show it there only
  after you next sign in.
- Uninstalling takes all of it out again.

## 0.1.16

Start a project from a chat with no folder open.

- **Ask for a project in an empty window** ("make a folder on my desktop for a game and open
  it"): the agent makes the folder, opens it in the window, and the same chat goes on there.
  With a folder already open, another one opens in a new window. Outside Auto it can ask
  first, showing the path.
- **External agents (OpenCode, Claude Code, Codex…) know they are in the IDE**: they open
  files in its editor, not in the system's default program, and are told when no folder is
  open and how to open one.

## 0.1.15

Fixes from a full review of the app: safer agent commands and extensions, and files that can't be lost to a failed read.

**Your files**

- **settings.json and keybindings.json can no longer be replaced by a near-empty file** when
  they were briefly unreadable (another program holding them) or had a syntax error: the change
  is refused with a message. Settings changes are made on the file as it is, so an edit from
  another window or by hand isn't dropped.
- **Regex "Replace in files" changes only what the search showed** and keeps each file's line
  endings. Dismissed matches are left alone by Replace all.
- **Discarding or staging a file whose name has brackets** (`[id].tsx`) no longer touches its
  neighbours.
- **Unsaved edits restored after a restart** show "changed on disk" when the file changed
  meanwhile, instead of saving over it.
- **Staging or reverting one change of a file that isn't UTF-8** is refused with a message
  instead of damaging the file.
- "Change keybinding" really removes the old keys; resetting a setting keeps nearby comments.

**The agent**

- **Allowed commands can't be stretched with quoting tricks.** A line with escaped or curly
  quotes always asks. "Always allow" on a command that starts with a flag (`git -C web
  status`) remembers that line, not every `git` command.
- **Terminal commands run through IDE commands follow the same rules as run_command**:
  deletion protection and your Ask patterns apply even in Auto, one line at a time.
- **Files you excluded from the agent** (`.env`, keys, `.aiignore`) can't be opened through
  the browser preview either.
- **Deleting a chat ends its pull request watch.** Auto-merge always asks, waits for checks
  to start on the newest commit, and merges only the commit it looked at.
- **Chats are saved before the window closes**, a checkpoint exists from a turn's first edit
  (so Restore works after a crash), a chat that couldn't be saved is retried and said, and a
  chat deleted in another window stays deleted.
- A cut-off tool call no longer blocks the chat on Ollama and other strict servers; parallel
  tool calls from some OpenAI-compatible servers are kept apart; a provider's "retry after"
  is honoured; titles and summaries work on OpenAI's reasoning models.

**Extensions**

- **An extension can't change settings that start programs, or read settings it has no
  business reading.** A package's keybindings can't run IDE commands that write, run programs
  or use the network.
- **Installing over an installed extension asks first**; only extensions installed from the
  store update from it (each needs one confirmed update before automatic updates resume); a
  download with another id than asked for is refused.
- **A link from outside the IDE that names an extension asks before it reaches it**, and an
  extension without the network permission asks before opening a site in your browser.
- An extension that keeps crashing stays stopped; one uncaught error no longer stops a
  healthy one.
- **VS Code extensions** follow changes to editor and files settings without a restart, see
  the cursor where it is after a tab switch, use the file's real indentation, and can save
  into their storage folder on first use.

**Also**

- AltGr characters (ś, @, €) type normally instead of running Ctrl+Alt shortcuts.
- Closing the last tab while the terminal panel is hidden shows Welcome, and the terminal
  keeps running.
- Copying or moving a folder together with files inside it no longer leaves strays.
- On Windows: names like `nul` or `a.` are refused; a terminal never starts a `pwsh.exe`
  found in the folder the app was started from; deleting a folder with links in it to the
  trash on another drive works.
- Task inputs with quotes are passed as one argument; terminal suggestions quote branch names.

## 0.1.14

Fewer notifications.

- **One notice when a chat needs you, and none when you can see it.** A chat that finished
  or asks for an approval while it is on screen says nothing more; otherwise there is one
  notice, with Show. The setting `agent.notifyWhenDone` is gone: there is nothing left to
  turn off.
- **No notice for what the window already shows:** a push or pull that worked, an extension
  installed from the store, files kept unsaved over a restart, signing out.
- **One notice for one problem.** A formatter that fails, a wrong line in keybindings.json,
  an MCP server that doesn't start or a language server that stops are said once, not every
  time they happen again.
- **Setting up an agent shows that it is downloading,** wherever it was started from.

## 0.1.13

Fixes for the agent on Anthropic models, after a review of 0.1.12.

- **A subagent keeps its tools on Anthropic models.** One that named an MCP tool, or one of
  the tools that load on demand, could find it out of reach.
- **A tool the chat loaded stays loaded after a summary.** It went back to being found by
  search first.
- **A long chat through a server that only speaks Anthropic's protocol** (a proxy) is
  shortened here again before it reaches the model's limit.
- **One refused request no longer turns the cache savings off** for that model until the app
  restarts: it is tried again after half an hour.

## 0.1.12

Sharing a project with chosen people, and its chats.

- **Share a project with the people you choose,** not only the whole team: "Share with" on
  the project's card. Taking someone off makes new keys at once.
- **Share a project's chats too** (off until you turn it on). Teammates read them, and
  **Continue as my own chat** makes a copy to go on from. Files you attached, tool calls that
  name a key file and text that looks like a key or token are left out; anything else said
  in a chat is shared, so look before you turn it on.
- **A notice when a teammate shares** a project or its chats (setting `team.shareNotices`),
  and **Ask to share…** on a teammate, which leaves them a note on their Team page.
- **Long chats on Anthropic models keep more of the provider's cache:** a tool loaded in the
  middle of a chat no longer changes what was already sent, and over the limit with
  summaries off the provider clears old tool results itself.

## 0.1.11

A fix for chats on the newest Claude models, which also makes long chats cheaper.

- **"The block is bound to a different conversation" no longer stops a chat.** The newest
  Claude models check that the conversation sent back to them is the one they wrote in. The
  IDE now sends replies back exactly as they came and keeps earlier messages unchanged, and
  where the conversation does change (an update, a summary, a tool that joins) the model
  carries on without its earlier reasoning instead of failing. A chat that showed this error
  works again: press Retry.
- **Long chats read more from the provider's cache**, for the same reason: fewer things change
  what was already sent (screenshots now leave in groups, a summary starts clean).

## 0.1.10

Web search without a key, and three fixes in the agent's chats.

- **Web search without a key of its own.** "Agent: Set up web search" has a new choice, **the
  model provider's own search**: in a chat on an Anthropic model, the provider runs the
  searches and bills each one with the model. Each search shows as a line over the reply
  (hover it for the results). Searches run without asking first, so it's off until you choose
  it.
- **Chats started with no folder open** are listed under **No folder** once you open a folder
  (they were in no list), and offer **Continue here** to become one of that folder's chats.
- **The plan card shows finished work as finished.** An agent that did everything but didn't
  tick its last steps left them open; wrapping up now ticks them off, except the ones it says
  it didn't finish.
- "Still starting…: npx is downloading it" no longer stays under an external agent's work
  once it has started.

## 0.1.9

Sharing with your team, a look inside snapshots, and a security review.

- **Look inside a snapshot before restoring it.** Open a snapshot (Sync → Projects) to see its
  files and how each differs from your folder, open any of them as a diff, and restore one
  file or all of them from there.
- **Share a project with your team.** Turn on "Share with team" for a synced project:
  teammates see its snapshots, what changed, and can open a copy. Read-only for them; your
  own synced copy is untouched. Key files (`.env`, keys and tokens) are left out. Sync →
  Team has **People**, where you can compare fingerprints with a teammate, and **Shared
  projects**.
- **The team library has required items.** The team's owner can make an item required
  (always on) as well as a default, and is the only one who decides what is on for everyone.
  The Team page says who published each item and when, and has a filter.
- **Pin a snapshot from your account page,** as well as in the app.
- **Git is off until you trust a folder.** A repository's own settings can run programs, so
  git now waits for your answer to "Do you trust this folder?", as in other editors. Source
  control says so and takes you there.
- **A review for what arrives from your other computers.** Skills, commands and keybindings
  that could run something are held until you accept them once on each computer.
- **Security fixes from a full review of accounts and Sync:**
  - a model provider's key is only ever sent to the address it was saved for (after
    changing a provider's address, enter its key again);
  - the sync service can't hand back an older copy of something, or one item in place of
    another;
  - removing a computer always makes new keys;
  - if sync goes off by itself, your keys are kept for 30 days, not deleted;
  - settings that choose a model or loosen a protection no longer sync between computers.
- Signing in from the app now needs a confirmed email address (email and password accounts).

## 0.1.8

Sync: your settings, chats and unfinished work on every computer.

- **Sync** (a paid add-on; the editor stays free). Sign in, turn it on, and your settings,
  keyboard shortcuts, rules, skills and chats follow you to your other computers. Turn it on
  for a project and its chats travel too, with **snapshots** of unfinished work: commits you
  haven't pushed, staged and unstaged changes, stashes, or the whole folder when there is no
  git. Continue on another computer from the latest one, or go back to any of the last 30
  days you worked on it.
- **Encrypted before it leaves.** What you sync is encrypted on your computer with keys we
  never have. A second computer joins by showing the same six digits as one that already
  syncs, or with the recovery key you are shown once. Keep that key: without it or one of
  your computers, nobody can open the synced copy.
- **The Sync tab** (Accounts menu → Sync): what is in your account, your projects as folders,
  your computers, storage and recent activity. The website's account page shows the same.
- **Teams.** Add people to your Sync subscription from your account page: one bill, one pool
  of storage, and what each person syncs stays their own. A team also has a **library**
  (Sync → Team): publish your rules, skills, commands, agents, MCP server lists and default
  settings, and every member's editor can use them. Defaults are on from the start; anyone
  can switch an item off. A team's items never run anything without asking, and can't change
  what the agent is allowed to do on your computer.
- **The Documentation tab has search,** and looks like Settings: pages with icons on the
  left, the open page's sections under its name, Previous and Next at the end of a page. It
  has a new page, **Sync and teams**.
- **You can rename a computer and a synced project,** and stop syncing a project from the
  Projects page, where projects now look like folders.

## 0.1.7

The agent can run without the window, and a round of fixes.

- **The agent at the command line** (build it yourself for now). The same agent, with your
  settings, keys and chats, runs in a terminal: a session you type into, one-shot runs for
  scripts and CI, and a mode other editors can drive. It isn't in the installers yet; the
  repository's README says how to build it. Nothing about the app's own agent changes.
- **A menu's button closes it on a second click,** also for a tab's ⋯, a sidebar view's ⋯ and
  the terminal's profiles. They used to close and open again.
- **The details panel reads like the Chats list:** the same text size, icons and row height.
- **An external agent can't reach outside the folder with `..`** in a file request.
- **A click the agent makes in the browser pane lands** on a page that has only just loaded.
- **A tab moved into its own window** is ready for clicks as soon as it shows.
- **A notebook doesn't open again by itself** after its folder is closed.
- **Linux:** widgets in a chat draw (their scripts were refused there).

## 0.1.6

More room for the conversation, and two fixes.

- **A chat has no header row.** The line under a chat's tab that repeated its name is gone, so
  the conversation gets that space. Its buttons are beside the tabs now, where a terminal's and
  a preview's are: **Chapters** (when the chat has some), **Chat actions** (the ⋯ menu: new
  session, sessions, checkpoints, export, delete and the rest) and **Chat details**. New chat
  and Sessions are in the Chats list and the ⋯ menu. A thread and a channel keep their title.
- **Dragging a divider follows the mouse** even while something else on screen updates. A tab
  refreshing during the drag could put the old sizes back until the next move.
- **The logo is dark on light themes,** in the title bar, the Welcome page and menus. It was
  faint there.

## 0.1.5

A layout to start from, and fixes from daily use.

- **Choose your default layout.** Settings → Default layout has three cards: **Default** (Chats,
  the Welcome page, the agent on the right), **Agent** (Chats and the chat, filling the window)
  and **Code** (the Welcome page alone, as VS Code starts). It is what a window starts with when
  it opens without a folder, when you close a folder, and the first time you open one.
- **No terminal opens by itself.** A folder opened for the first time used to start one.
  Ctrl+` opens it when you want it.
- **Changing an external agent's model shows that it's working.** The model pill shows the model
  you picked with a spinner until Claude Code, Codex or another agent has taken it; the first
  change starts the agent and can take a while. The same for its reasoning level.
- **The chat details panel and folders.** With nothing open, Environment shows "No folder":
  click it to open one. Right-click a folder there to reveal it, copy its path, open a terminal
  in it, change folder, or add another folder beside it; added folders are listed under the
  first, and the agent works in all of them.
- **A folder's tooltip in the Chats list no longer covers its + button.**
- **Forks:** a fork of a thread or of a channel's conversation is a chat of its own (it wasn't
  listed, or went with the channel); it starts with its own spend, takes its images along whole,
  and a chat forked while it works no longer opens as interrupted.
- **Extensions:** an update whose details couldn't be read isn't offered unchecked, and
  pre-releases aren't offered as updates.

## 0.1.4

Two follow-ups to 0.1.3.

- **Double-clicking a preview tab (italic title) keeps it open.** 0.1.3's fix didn't work with a
  real mouse; this one does.
- **Extensions install their newest version.** The IDE now reports VS Code 1.146 to extensions,
  so the store no longer holds one back at an older release (Error Lens stayed on 3.26.0). An
  extension that relies on something very new in VS Code may still not work.

## 0.1.3

Fork a chat from any reply, and several fixes from daily use.

- **Fork a chat from any reply.** Every reply has a Fork button: it starts a new chat from that
  point and leaves this one as it is. Its menu opens at the button, with the chat's own agent
  first and your other agents below, so a fork can go on with another agent. It takes the place
  of "Hand to another agent…" on replies.
- **Forks sit under their chat** in the Chats list, and a fork of a fork under that. Right-click
  a chat and choose Fork, or type `/fork`, to fork all of it.
- **Very large files open at once.** A text file of a few hundred thousand lines (a model's
  tokenizer, a big data file) froze the window for minutes.
- **VS Code extensions that read all their settings in one go start.** Error Lens failed with
  "Cannot read properties of undefined".
- **No update offered that can't be installed.** An extension whose newest version needs a newer
  VS Code than the IDE follows was offered that version right after installing an older one.
- **Double-clicking a preview tab (italic title) keeps it open.**

## 0.1.2

Agents you bring (Claude Code, Codex…) work with the IDE the way its own agent does, and
extensions with their own editors behave better.

- **An agent you brought asks in its chat.** Its questions about IDE commands are cards in the
  chat, under the chat's access mode, not a dialog over the window. One question per action, not
  two.
- **It knows this isn't VS Code.** A guide for agents is among its tools: how to reach the IDE,
  where the documentation is, and how to build an extension in the IDE's own format or as a VS
  Code extension.
- **It can load and install an extension folder for you**, after asking. Installing the same
  folder again updates the installed copy.
- **Extensions with their own editors** (VS Code's custom editors):
  - their buttons show in the tab's toolbar and their keys work;
  - "open as text" opens the text editor;
  - undo and redo work;
  - a file open in one comes back when you reopen the folder;
  - their pages can use the IDE's colors, sizes and corners;
  - their JSON schemas check and complete your files.
- **Resize handles next to an extension's page** show their highlight fully and are easier to
  grab.
- **The Send button's icon is back** in the agent's message box.
- **The language server settings page scrolls.**

## 0.1.1

Small fixes, and the first update delivered through the app itself.

- **The agent's icon is right from the start.** An agent that shows its model's logo could show a
  stand-in character until something else redrew it.
- **The icon beside the agent's name follows the chat's model.** It showed the default model's
  logo even after the chat was switched to another provider.
- **A macOS installer** (Apple silicon and Intel). It isn't signed yet: see Install in the README
  for how to open it.

## 0.1.0 — The first public alpha

Welcome. This is the first build anyone can download, so there is nothing to compare it with yet.
What's in it:

- **A complete editor:** Monaco with VS Code's grammars and themes, language servers, multi-cursor
  and Vim mode; VS Code's keybindings, `settings.json`, themes and `tasks.json` work as they are.
- **An agent harness:** a built-in agent with file, search, terminal, browser and IDE tools, on
  local models or hosted ones with your own key. Claude Code, Codex and other CLI agents run
  inside it over ACP, or drive it from outside over MCP.
- **Review before anything changes:** the agent's edits are a changeset you accept or reject per
  file or per hunk, with a checkpoint for every turn.
- **Git, a debugger, tests, terminals and a browser preview**, all of them reachable by the agent.
- **Extensions:** VS Code extensions from Open VSX, and small sandboxed ones the agent can write
  for you.
- **No telemetry**, and no account needed. Signing in is optional.

It's an alpha: expect rough edges, and tell us what breaks with Help → Report a problem.

// What an agent that isn't the IDE's own needs to know to work in the IDE (D419): the IDE's own
// agent gets this in its prompt (extensions/agent/context.ts); an external agent (Claude Code,
// Codex… over ACP) or any MCP client brings its own prompt and knew none of it, so it treated
// the IDE as VS Code. `help.agentGuide` returns these texts; the MCP server's instructions point
// at it. DOM-free and tested. No product name: "the IDE".

export const AGENT_GUIDE_TOPICS = ["extensions", "voice", "agents"] as const;
export type AgentGuideTopic = (typeof AGENT_GUIDE_TOPICS)[number];

export interface AgentGuideFacts {
  /** The IDE's own folder inside a project (product.json: workspaceFolderName). */
  workspaceFolder: string;
}

function overview({ workspaceFolder }: AgentGuideFacts): string {
  return `# Working in this IDE (for agents)

This IDE is its own program, not VS Code: its menus, keys, settings and extension format differ.
Check before you describe them to the user.

## How you reach it
- Everything the IDE does is a command. A few are listed as tools; find the rest with
  ide_find_commands { query } and run one with ide_run_command { command, input }. (The IDE's
  documentation writes "call_command <id> {…}": that is ide_run_command.)
- State is under ide:// resources: ide://workspace, ide://editors, ide://diagnostics, ide://terminals, ide://git, ide://debug,
  ide://tests, ide://layout, ide://extensions.
- Reading never asks. A command that changes something asks the user in your chat; changing the
  IDE itself (layout, views, theme, settings, extensions) asks once per chat even with full
  access. Do those when the user asked for them, not on your own initiative.

## What to use
- The user guide: help.readDocs (no input: the pages; { page }: one page). Use it for "how do
  I…" questions about the IDE instead of answering from what VS Code does.
- Show the user something: editor.openFile { path, line }, editor.compareFiles, help.showDocs.
- Debugger: debug.setBreakpoint, debug.start, debug.continue / debug.stepOver, debug.evaluate;
  ide://debug says where it stopped and the variables.
- Tests: tests.run (ide://tests). Problems: problems.list (ide://diagnostics).
- Terminals: terminal.start for servers and long commands, terminal.readOutput for what the
  user's terminals show.
- Browser preview and DevTools: browser.open, browser.devtools, browser.console.
- A real Chrome, Edge or Brave on the user's computer: browser.launchExternal (a window with a
  profile of the IDE's own, sign-ins kept), or browser.connectExternal { running: "chrome" } for
  the one they have open; then the browser commands with tab "external", browser.externalTabs for
  its tabs. Nothing is installed.
- Git: git.* commands (ide://git).
- Settings: ide://settings to read, settings.set { key, value } to change one.
- When the user asks you to use or demo one of the IDE's tools, drive it with its commands
  rather than describing steps for them to follow.

## Where things are
- The IDE keeps a project's settings, tasks, launch configurations and extensions in
  ${workspaceFolder}/ inside the project ("<workspace folder>" in command descriptions).
- Project instructions for agents: AGENTS.md at the project's root.

## Extending the IDE
To add a feature to the IDE itself (a command, view, panel, theme, file viewer; users may say
mod or plugin), build an extension. Read help.agentGuide { "topic": "extensions" } first.

## The user's agents
The IDE has agents of its own (Customize, Agents: "Your agents"): each has a name, a face,
instructions and a model, can be picked for a chat, and can be handed work. When the user asks
you to make, change or remove an agent, they mean one of these unless they say otherwise: read
help.agentGuide { "topic": "agents" } first. Your own subagent format is something else.

## Voice
Dictation (the microphone in the message box) and Read aloud (the speaker under answers) can use
this computer, a speech service, a server the user runs, or any program. To set either up or
change its model or voice for the user, read help.agentGuide { "topic": "voice" } first.`;
}

function voice(): string {
  return `# Setting up dictation and read aloud (for agents)

Both are set with settings (settings.set { key, value }, user scope; ide://settings lists every
key with its description). Changing them asks the user, as any setting does. Check your work
with the state paths and the test commands below, then tell the user what you set.

## Read aloud (text to speech)
State: ide://agent/readAloud (what would speak now, or what is missing; what is being read).
Try it: agent.readAloud { "text": "Hello." }; agent.readAloud.stop.
Asked to read things aloud: agent.readAloud reads an answer already there (or { "last": 2 }
for the last two, or { "text": … } for anything else); agent.readAloud.next, called during
your turn, has this turn's final answer read when it ends ("read your next message aloud");
"read every message aloud" is the setting agent.readAloud.auto.
- agent.readAloud.enabled: the speaker button under answers (on by default).
- agent.readAloud.provider chooses what speaks:
  - "" or "system": the computer's own voices. Nothing to install. agent.readAloud.voices lists
    them; put a name or a part of one in agent.readAloud.voice.
  - a provider id from agent.providers: that server's OpenAI-compatible POST /audio/speech.
    Set agent.readAloud.model and agent.readAloud.voice (OpenAI has defaults for both). This is
    how a model on the user's computer is used: start a server that offers /v1/audio/speech
    (Kokoro-FastAPI, openedai-speech, a Piper or other server with that endpoint), add
    { "id", "name", "kind": "openai", "baseUrl": "http://127.0.0.1:<port>/v1" } to
    agent.providers, and name its model and voice. A service that needs a key: ask the user to
    run "Set model provider API key…"; never ask them to paste a key into the chat.
    A server on this computer needs no entry in agent.providers (which you may not be allowed to change): put
    its address in agent.readAloud.provider itself, "http://127.0.0.1:<port>/v1", and a voice
    in agent.readAloud.voice.
    To have the IDE start that server itself and keep it running (the model stays loaded, so
    speaking starts at once), put the command that starts it in agent.readAloud.server.
    Prefer this to "command" for a model that takes seconds to load.
  - "command": the program in agent.readAloud.command. It gets the text on standard input
    (plain text) and must play the sound itself; Stop ends it. It runs in the user's shell
    (PowerShell on Windows) with SPEECH_VOICE, SPEECH_SPEED and SPEECH_VOLUME set. Use this for
    anything without such an endpoint: a script you write that calls a model and plays the
    result is fine. Keep such a script outside the project unless the user wants it there.
- agent.readAloud.speed (0.5 to 3), agent.readAloud.volume (0 to 1),
  agent.readAloud.instructions (manner of speaking, for models that take directions).

## Dictation (speech to text)
State: ide://agent/voice (where a recording goes now, the downloadable models).
Try it: agent.voice.transcribeFile { "path": "<an audio file in the workspace>" }.
- agent.voice.provider chooses what listens:
  - "": this computer's downloaded model if there is one, else Groq, else OpenAI (with a key).
  - "device": the built-in Whisper model. agent.voice.downloadModel { "model": "base" | "small" }
    downloads it; agent.voice.localModel picks which one is used.
  - a provider id: that server's OpenAI-compatible POST /audio/transcriptions, with
    agent.voice.model (a whisper.cpp server, faster-whisper-server, Speaches, a hosted service).
  - "command": the program in agent.voice.command. {file} is replaced by the recording (a 16 kHz
    mono WAV file); what the program prints is the text.
- agent.voice.language (a code such as "en"; empty: detected), agent.voice.prompt (names and
  words to expect; services only), agent.voice.replacements ({ "heard": "written" }, any engine),
  agent.voice.submitWords (said last, they send the message).

## Rules
- Installing a program or downloading a model is the user's decision: say what it is, its size
  and where it comes from before you do it, and prefer what they named.
- A program you put in agent.readAloud.command or agent.voice.command runs with the user's
  rights every time the feature is used: keep it to what the feature needs.`;
}

function agents({ workspaceFolder }: AgentGuideFacts): string {
  return `# The user's agents (for agents)

The IDE keeps two kinds, and they are easy to mix up:
- **Agents** ("Your agents" in Customize, Agents): who the user talks to. Each has a name, a
  face, a role, instructions, a model and an access level. The user picks one for a chat, types
  @Name to bring one in, or lets agents hand work to each other. ide://agent/agents lists them.
- **Subagents**: workers an agent runs for one task, which report back and are never talked
  to. These are Claude Code files (.claude/agents/*.md in the project or the home folder).
  ide://agent/subagents lists them.
"Make me an agent" means the first kind unless the user says subagent, or names Claude Code's
own. A file you write in your own subagent format is not one of the user's agents and doesn't
show under Your agents.

## Which kind to make
Decide from what the user wants done, and say which you chose and why:
- **Another product does the work** (Codex makes the images, another agent reviews): an agent
  with \`model\` acp/<that agent>, which any chat reaches with agent.askAgent. (A subagent
  in the IDE can be set to an external agent too, but only the IDE's own agent runs those;
  subagents you run yourself are on your own models.)
- **Someone to talk to or @mention**, or a standing role with its own instructions: an agent.
- **A private worker for one kind of task** that reports back and is never talked to (run the
  tests, search the code), on your own models: a subagent.
When both would do, make the agent: the user sees it under Your agents and can pick it.

## Manage them with commands
Use these rather than writing the files: they check the name, put the file in the right folder
and apply at once (no restart, and nothing for the user to reopen).
- agent.createAgent { label, description, instructions, role, access, model, scope }: a new
  agent. \`label\` is its name as shown (its id comes from it). \`description\` says what it
  does and when to hand it work: other agents read it. \`access\`: read (the default), edit, or
  full (commands too). \`scope\`: user (the default: in every project) or project.
- agent.updateAgent { name, … }: changes only the fields given (label, role, description,
  instructions, icon, access, tools, mode, maxSteps, model, enabled). \`instructions\` replaces
  the whole prompt.
- agent.setSubagent { name, model, enabled }: the model or the switch alone, for an agent or a
  subagent.
- agent.deleteSubagent { name }: an agent's or a subagent's file goes to the trash.
- agent.editAgent { name }: opens the agent's page for the user to look at.
- agent.newSubagent { name, description, scope }: a subagent file, when that is what they want.
Changing these asks the user in your chat unless they work in Auto.

An agent's id (\`name\`) is its file's name and never changes; renaming it changes only the
name it shows (\`label\`). These commands take either, and answer with the id.

## Who answers as the agent
\`model\` is provider/model for a model set up in the IDE, or acp/<external agent> to run the
agent on an external agent the user has installed and signed in to (acp/Claude Code,
acp/Codex…; ide://agent/registry says which are installed, and as which acp/<name>). Left out, the agent answers on the chat's
model. Choose an external agent when the work needs something only it has, such as its own
image tool or its sign-in: then write the instructions for that agent's tools, not yours.

## Writing one
- Instructions address the agent ("You make images…"), say what it handles and what it hands
  back, and name no tool the agent may not have: an agent can run on any model.
- Paths in instructions are whole paths; "~" and one shell's syntax aren't safe to assume
  (Windows users have PowerShell).
- Give it the least access that does the job.

## Using one afterwards
- agent.askAgent { agent, task } has it do a task on its own and returns its result to you:
  it works in a chat of its own, on its own model, and sees nothing of your conversation, so
  the task must stand alone (what to make, whole paths, what to report). It can take minutes;
  a long one reports later as a message. This is how any chat gets what only one agent can do.
- agent.inviteAgent { agent } brings it into your chat to answer next, in the open.
- "Let agents hand work to each other" (Customize, Agents) is the user's switch: say so when
  it is off and they expect agents to pass work on, and leave it to them.
- Tell the user where it is: under Your agents, and in a chat's agent picker.

## The files, if you must read one
A Markdown file with a header (name, label, role, icon, description, model, and optionally
tools, permissionMode: plan for read-only, mode, maxTurns) and the instructions under it. The
user's are in the agents folder beside the IDE's user settings; a project's in
${workspaceFolder}/agents. ide://agent/agents gives each one's \`path\`. A file changed by hand
is read again when the window comes back to the front or the next message is sent, so after
writing one yourself, run agent.updateAgent { name } (no other field) to load it now.`;
}

function extensions({ workspaceFolder }: AgentGuideFacts): string {
  return `# Building an extension for this IDE (for agents)

The full reference is the extensions.guide command (no input: its sections; { section }: one).
Read its "choosing-a-format" section before you start, then the sections for what you build.

## Pick the format
1. **The IDE's own format** (default): a folder with extension.json and main.js. Its code runs
   in a sandbox and reaches the IDE only through the \`ide\` object, with the permissions the
   user grants. Its commands have descriptions and input schemas, so agents can call them, and
   it can publish ide:// state. Choose it for anything the \`ide\` API covers.
2. **The same format in Node** ("host": "node" with the "node" permission): for an npm package,
   a native module, a server or direct file access the sandbox doesn't allow. Still \`ide\`.
3. **A VS Code extension** (package.json, require("vscode")): when it must also run in VS Code,
   or when you are changing one that already exists. It runs in Node behind the IDE's vscode
   module; most of VS Code's API is there, and calls that aren't are logged.
Say which one you chose and why. Don't write a VS Code extension only because the IDE looks
like VS Code.

## The IDE's own format
1. extensions.create { name, displayName, description }: never write the folder by hand. It goes
   in ${workspaceFolder}/extensions/<name> and loads at once as a development extension that
   reloads when its files change.
2. extensions.examples lists small working extensions to copy.
3. Edit its files, then extensions.validate { folder }; fix what it lists.
4. Added permissions: extensions.grantPermissions { id } so the user can allow them.

## A VS Code extension
1. Write it in ${workspaceFolder}/extensions/<name> (package.json with "publisher", "name" and
   "main"), then extensions.loadFromWorkspace { folder }. A folder elsewhere:
   extensions.loadUnpacked { folder } (absolute path). Both run it in place and reload it when
   its files change; the user is asked to allow its code.
2. Its npm dependencies stay in its own node_modules.

## Check it before you say it works (both formats)
- ide://extensions?id=<id>: \`status\` must be "active"; \`log\` has its console output, errors
  and refused requests; \`live\` what it registered. A folder that didn't load is under
  \`notLoaded\` with the reason.
- extensions.try { id, command, input } runs one of its commands and returns the result and
  the log lines it wrote. Try every command it adds.
- A VS Code extension: ide://ext/<id>/vscode lists the VS Code calls the IDE doesn't support
  and its webviews' errors.
- extensions.reload { id } restarts it; extensions.showLog { id } opens the log for the user.

## Installing and updating
- A development extension shows under Development in the Extensions view, for this project.
  extensions.installPermanently { id } copies it into the installed ones (every project).
- extensions.installFromFolder { folder } installs a folder directly. Run again on the same
  folder after you change it, it replaces the installed copy: that is how a folder-installed
  extension is updated (raise "version" first). Nothing watches the folder for you.
- Changing an installed extension (yours or anyone's, VS Code ones too): its files are
  read-only. extensions.copyForDevelopment { id } makes a development copy that replaces it
  while loaded; change the copy, check it, then extensions.installPermanently { id, mode:
  "replace" }. Extensions from the store are updated by the store; a customized copy isn't.
- Installing and loading always ask the user. Tell them what you installed and where.`;
}

/** The guide's text: the overview, or one topic. */
export function agentGuide(topic: AgentGuideTopic | undefined, facts: AgentGuideFacts): string {
  if (topic === "voice") return voice();
  if (topic === "agents") return agents(facts);
  return topic === "extensions" ? extensions(facts) : overview(facts);
}

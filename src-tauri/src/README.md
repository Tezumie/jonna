# src-tauri/src

The native side: Tauri commands are registered in `lib.rs` and implemented by the modules below
(`ipc/` holds the thin `#[tauri::command]` layer; each other folder is one service). One section
per folder.

## Two builds: desktop and host

The crate builds one of two ways (Cargo features; exactly one, `lib.rs` refuses anything else):

- `desktop` (the default): the app with its window. Program `ide` (`main.rs`).
- `host`: the same services with no window, answering the same commands over a byte stream.
  Program `ide-host` (`host_main.rs`, `host/`). `cargo build --no-default-features --features
  host --bin ide-host`.

The source is the same. The host build compiles it against `../host-shim` (with
`../host-shim-macros`), a stand-in that offers the part of the desktop framework's API the
services use under the framework's own name (`extern crate host_shim as tauri` in `lib.rs`):
`#[tauri::command]`, `generate_handler!`, `State`, `ipc::{Channel, Request, Response,
InvokeBody, InvokeResponseBody}`, `async_runtime` (over tokio), `AppHandle` + `Manager` (managed
state, `path()` with the desktop's folder formulas), `Url`, `Error`, and `Webview` / `Window` /
`WebviewWindow` that carry only a label (who owns a request). What needs a window isn't faked:
it is behind `#[cfg(feature = "desktop")]` (whole modules: `accelerators`, `aux_window`,
`desktop`, `frame_guard`, `screenshot`, `update`, `window_bounds`, `agent/render`,
`browser/{downloads,embed,trusted_input}`, `instances/{client,dock_menu,jump_list,server,
shell_command}`, `ipc/{desktop,instances}`; single commands elsewhere).

`lib.rs` lists every command once, in `all_commands!`: `desktop_only [...]` and `common [...]`.
The desktop registers both; the host answers the common ones. A new command goes in one of the
two lists (and, as before, in `build.rs` COMMANDS and a capability file;
`scripts/check-commands.mjs` checks all of it). `AppState::new`, `open_session`,
`AppState::set_local_dirs` and `AppState::shutdown` are what both builds do at start and exit.

Checks for both: `cargo clippy -- -D warnings` and `cargo clippy --no-default-features
--features host -- -D warnings`; `cargo test --lib` and `cargo test --no-default-features
--features host --lib`; `node scripts/host-smoke.mjs` runs the built host program.

## host/

The windowless host (the `host` feature only). `mod.rs`: the program's arguments (`--listen
127.0.0.1:<port>`, `--token-file`, `--linger`, `--user-data-dir` and `--disable-extensions` as
the desktop's, `--help`, `--version`), start (the same app folders as the desktop app, by
product.json's identifier; the session log; `AppState`), serving, and the exit (`$/shutdown`,
the end of stdin, Ctrl+C or SIGTERM, and on Windows Ctrl+Break and the console's close, logoff
and shutdown events: `AppState::shutdown`, exit 0). `frame.rs`: the wire's
frame (two little-endian u32 lengths, a JSON header, a raw body; 64 MiB / 1 GiB limits).
`server.rs`: one client's connection: `$/hello` first (protocol 1, the token over TCP, the list
of commands; the first frame is at most 64 KiB with no body, nothing behind it is read before
it is accepted, and a TCP client has 5 s to send it), requests run as tasks (at most 1024 at once, 16 frames read ahead: beyond that the
host stops reading and the stream pushes back; sync commands one at a time on the connection's
own thread, in the order their requests arrived, as the desktop runs them: the shim's
`SyncQueue`), answers in any order through one writer thread (at most 64 MiB queued for a
client that reads slowly: past it senders wait, nothing is dropped; at the end the writer gets
5 s to flush, then the stream is hung up whether it returned or not),
channel messages (`{channel, data}` or raw), `{channel, end}` once the host dropped a channel,
`$/channelClose` (later sends on it fail, as on the desktop when the page is gone), a panic in a
command answers `Unknown`. Commands see the client as the window label `main`. `stdio.rs`: the
process's stdin and stdout are the client's stream, so they are taken out of the standard
handles first (stdin becomes the null device, stdout becomes stderr, the pipes aren't
inherited): a stray print or a started program can't corrupt the stream. Over TCP (loopback
only) one client is served at a time, others are closed at once; when the client goes, the host
waits `--linger` seconds (60) for it to come back, then exits (a connection that never said an
accepted `$/hello` is no client: it neither starts that wait nor makes it longer). The port is printed on stderr
(`host: listening on 127.0.0.1:<port>`). The program answers the same helper starts as the
desktop one first (the remote relay, git's prompt, the MCP stdio proxy, the Ctrl+C helper).
`ws.rs` (D459): `--listen-ws`, the same wire inside WebSocket binary messages for a
client that is a page in a browser (`src/web`): the upgrade is answered only for a `Host` that
is this computer (or a name given with `--allow-host`: a proxy with TLS in front, D460) and an
`Origin` on the `--allow-origin` list (required when the name isn't this computer's own: a
program that names none isn't the page, D466), each on a thread of its own, where the first
message is waited for too, so that only a client that was let in and has spoken takes the
host's one place; `--active-file` is written while a client that showed the token is
connected (a workspace machine's idle switch-off reads it, `scripts/workspace`). Then the
messages' bytes are
the carrier's stream (a reader that unmasks as it reads, a writer of messages of at most
1 MiB, ping answered, text refused; the handshake's SHA-1 is written out there, so no
dependency). `scripts/web-host.mjs` starts it for a page and prints the link (`--public`
for a host behind a proxy);
`scripts/web-e2e.mjs` checks it against the built program.
Tests: `server_tests.rs` (a socket pair and a small command table), `shim_tests.rs` (the
attribute's argument and return mapping), `folders_tests.rs` (the app folders' formulas).

## accounts/

The IDE account (D140, D414): OAuth code + PKCE through the system browser with a loopback
redirect (`mod.rs`); the saved session, tokens in the OS keychain and the profile check that
refreshes rotating tokens (`session.rs`). Server: product.json's `accountsUrl`, passed by the
front end with each call; what a server must implement is in docs/own-services.md. Commands in
`ipc/accounts.rs`.

## node_runtime.rs

The pinned Node.js for extensions' code (D267): the version and each platform's archive
SHA-256, `ext_node_status` (the downloaded program, if any) and `ext_node_install` (downloaded
from nodejs.org through `acp_agents::install_into` into `<data>/runtimes/node/<version>/`).

## power.rs

Keeping the computer awake (D476): `set(on)` / `is_on()`, one switch for the program. Windows:
`SetThreadExecutionState` on a thread of its own; macOS: `caffeinate`; Linux: `systemd-inhibit`.
Commands: `keep_awake_set`, `keep_awake_get` (desktop build only).

## toast.rs

A notification from the system (D490): `notify(identifier, title, body, on_click)`. Windows: a
toast through the `windows` crate (`UI_Notifications`), by the app id the taskbar uses
(`instances::jump_list::app_id`), whose display name it writes under
`HKCU\Software\Classes\AppUserModelId`; the last few toasts are kept alive so a click reaches
its handler. Other systems: `Ok(false)`. Command: `app_notify` (desktop build only; never in a
test run), which brings the window forward on a click and tells the front end through a channel.

## speech/

Dictation without a key (D384): Whisper on the CPU with candle (pure Rust). `mod.rs`: the
models (whisper.cpp's multilingual `base` 60 MB and `small` 190 MB, q5_1, pinned by commit and
SHA-256), downloaded on first use through `acp_agents::download` into `<data>/speech/` with a
`.sha256` mark once verified; status, cancel, remove; `transcribe` on a worker thread, the loaded
model kept 3 minutes. `ggml.rs` reads whisper.cpp's file format into candle's tensors (names
mapped to Hugging Face's; compressed weights widened to f16, much faster in candle; data copied
to aligned memory). `model.rs` is the network, adapted from candle's with a decoder that keeps
its keys and values. `decode.rs`: log-mel segments of 30 s, the language asked or heard, greedy
decoding with Whisper's suppressed tokens, the no-speech check, a silence gate and a loop guard.
Commands in `ipc/speech.rs`: `speech_status`, `speech_install` (a progress Channel; a local
`url` + `sha256` in test builds), `speech_cancel`, `speech_remove`, `speech_transcribe` (a raw
body of 16 kHz f32 samples, headers `x-model`, `x-language`). Dev builds compile candle and its
matrix crates optimized (Cargo.toml) so the UI tests transcribe in seconds. `recording.rs`
(D502): a recording as a 16-bit WAV in `<data>/speech/recordings/` for a program of the
person's own (`speech_recording_save`, `speech_recording_remove`: only that folder's files).

## acp_agents/

External ACP agents from the ACP agent registry (D215). `mod.rs`: the registry file fetched from
its CDN (`acp_registry_fetch`; another address only in debug builds, for the UI tests) and cached
in `<data>/acp-agents/registry.json` (`acp_registry_cached`), agents' icons (`acp_registry_icon`,
`icons/<id>.svg`, a week), and binary agents: `acp_agent_install` streams the download (progress
over a Channel, `acp_agent_cancel`) into a scratch folder, checks its SHA-256 when the registry
lists one, unpacks it and moves it to `<data>/acp-agents/<id>/<version>/` (older versions
removed), returning the command's absolute path; `acp_agent_remove`, `acp_agents_on_disk`.
https to public hosts only (each redirect checked). `archive.rs`: .zip (the `extensions::vsix`
reader), .tar.gz, .tar.bz2 (`tar`, `flate2`, `bzip2`) or a raw binary; zip slip, absolute
names, Windows device names and links out of the folder are refused, nothing is written through a
link, only the executable bit of modes is kept, sizes are capped.

D561: `acp_task_output_read { path, offset }` (`ipc/acp_agents.rs`) reads what an external
agent's own background command printed: up to 256 KiB of its output file from a byte offset
(`text`, `nextOffset`, `size`), never ending inside a character. The agent writes that file in
the system's temp directory, so this is the one read outside the workspace and the app's
folders, kept narrow: read-only, an absolute `…/tasks/<name>.output` under the temp directory
(on Unix `/tmp` too), checked as asked for and again once links are resolved
(`task_output_file`), a regular file. No such file yet is an empty answer. Tested there.

## agent/

Agent session transcripts (`<appData>/agent/sessions/<id>.json`) and checkpoints — the contents of
files before an agent turn's changes were applied (`agent/checkpoints/<session>/<turn>.json`; the
first snapshot of a file in a turn wins). Never stored in the repository. `usage.rs` (D201): the
usage log, one JSON line per model request in `agent/usage/<n>.jsonl` (a file per 10 days, 90
days and 20 MB kept; `usage_append`, `usage_load`, `usage_clear`). Local only. D204: `docs.rs`
keeps @docs indexes (`agent/docs/<name>.json`; `docs_index_save` / `_load` / `_delete`);
`worktree.rs` sets up and compares worktree agents (`agent_worktree_copy`, `agent_worktree_run`,
`agent_worktree_diff`, `agent_worktree_apply`), only on a linked worktree of the open repository.
D208: `scratch.rs` — a chat's private folder with no folder open (`agent/scratch/<session>`,
`agent_scratch_dir`; removed with the chat): an external agent's process (`lsp_start`) and
commands (`exec_run`) may run there, and its file requests go through `agent_scratch_read` /
`_write`, confined to that one folder (`fs::resolve_under`, the workspace's own rule).
D485: `files.rs` — files attached to a chat, kept beside it (`agent/files/<chat>/<id>/<name>`,
up to 1 GB each; `agent_file_keep` copies a dropped / picked file, `agent_file_put` takes a
pasted one's bytes, `_path`, `_forget`, `agent_files_copy` for a fork, `_to_project`,
`_export`; removed with the chat). `in_chat_files` lets the window read exactly those files
(played, opened in a viewer), nothing else of app data.
D233: `reports.rs` keeps helper reports waiting for a chat (`agent/pending-reports/<helper>.json`,
`agent_report_put` / `_list` / `_claim`: a claim renames the file first, so exactly one window of
all takes it); `render.rs` loads a documentation page that needs JavaScript in a hidden incognito
window (`docs-render-<n>`, same-origin navigations only, no new windows) and returns
`document.body.innerText` once the page settles (`docs_render`; the page may only call
`docs_render_post`, capability `docs-render.json`); `tree.rs` lists an external agent's folder with
sizes and times for its changes without git (`agent_tree_stats`: the open folder or a chat's
private folder, .gitignore honored, dependency and build folders skipped). `agent_sessions_watch` /
`_unwatch` watch the saved chats' folder for the worktree overview.
`session_index.rs`: `agent_session_list` reads a chat only when its file's stamp (size and modified
time) moved; the metas are kept in memory and in `agent/sessions/.meta-index` (atomic, checked
against each file's stamp before use, rebuilt when missing or corrupt). A save or delete forgets
that chat's entry.
D328: `socket.rs` — the agent's WebSocket monitors (`agent_monitor_socket_open` / `_close`,
state `monitor_sockets`): `ws://` / `wss://` to the address the user approved; the handshake
through reqwest's HTTP/1.1 upgrade (its TLS for wss, no new crate), frames read with
`mcp::ide_ws::read_frame` and written masked with `debug::encode_frame`. Text frames (fragments
joined) and binary frames' sizes stream on a Channel, pings are answered, errors come before
the `closed` event (code, reason); a lifetime closes a socket whose page went away.

## ai/
`limits.rs` (D201): the rate-limit headers of each provider's last chat response
(`anthropic-ratelimit-*`, `x-ratelimit-*`), kept in memory per provider id (`ai_rate_limits`),
and OpenRouter's key credits (`GET /key`, the label left out; `ai_provider_limits`). OpenRouter's
`usage.cost` rides on the done event as `cost`.

D355: `ToolStreamProgress` reports a tool call being written; for `STREAMED_TOOLS` (show_widget)
it also sends the arguments so far (`arguments`, partial JSON) at most every 150 ms, and every
report carries the call's `id`, so the chat draws the widget as it streams.

`transcribe.rs`: speech to text for the agent's voice input over an OpenAI-compatible
`/audio/transcriptions` (`ai_transcribe`, D180; `prompt`, a hint of words to expect, D502).
`speak.rs`: text to speech for reading answers aloud over an OpenAI-compatible `/audio/speech`
(`ai_speak`, D502): model, voice, format, speed and manner; the audio goes back base64-encoded
with its type.

D223: model reply streams (`anthropic.rs`, `openai.rs`, `ollama.rs`) go through `next_chunk`: five
minutes without a byte ends the reply with a "timed out" error (which the agent retries).
`secrets.rs` changes the file under an exclusive lock on `secrets.json.lock` (`File::lock`) as well
as the in-process mutex, reading it again inside, so two windows saving keys at once keep both.

`fim.rs` (D204): fill-in-the-middle for suggestions as you type (`ai_fim`, cancellable with
`ai_cancel`): Ollama `/api/generate` with `suffix`, OpenAI-style `/v1/completions` with `suffix`,
Mistral's `/v1/fim/completions`, DeepSeek's `/beta/completions`; not streamed. A provider or
model without FIM (Ollama's "does not support insert", 404/405/501, a refused `suffix`) answers
`supported: false`, so the webview uses its chat prompt (tested).


Model providers for the built-in agent (D69): Ollama (`ollama.rs`: `/api/tags`, `/api/show`,
NDJSON `/api/chat`) and OpenAI-compatible endpoints (`openai.rs`: `/v1/models`, SSE
`/v1/chat/completions`, tool-call fragments assembled; cache hints for Claude/Gemini on OpenRouter)
and Anthropic's Messages API (`anthropic.rs`, D112: cache breakpoints, adaptive thinking whose
signed blocks are returned as `reasoning` events and sent back, cache usage). One provider-neutral
message shape in, normalized `ChatEvent`s (text, thinking, reasoning, toolCall, done with cache
tokens) out over a Channel; requests are cancellable. `web.rs` fetches one web page for agent
context (`web_fetch`, D130: http/https only, 3 MB cap). `search.rs` (D200) is `web_search`: Brave
Search, Tavily or Exa with the key from the secrets file (`websearch.<provider>`), or a SearXNG
address; results trimmed to title, URL and snippet (tested parsers). A request's `hosted_search`
(D450) adds Anthropic's own web search tool instead (a reply's thinking and text blocks always go
back in the order they came, D451, and a request refused because its thinking no longer fits its
history is asked again with those blocks dropped, `Replay`; D452: to its own API,
`deferred_tools` are declared with `defer_loading` and a tool search's result is the
references that load them, `trim_at` asks it to clear old tool results, and a refusal of either
falls back to the plain request, `request_body`): `anthropic.rs` keeps the reply's text, search
and result blocks as `reasoning` events so they go back in order, and reports each search as
`webSearched`. What an API needs beyond the plain request is told by its host (`openai.rs`
`dialect`, tests in `provider_tests.rs`): DeepSeek's `reasoning_content` and a Gemini tool call's
thought signature (`extra_content`) are kept as `reasoning` events and go back with the reply
they came with, and a refusal for one that is missing is asked again (thinking off; the
documented placeholder signature). `think: false` is said the way each API takes it (DeepSeek
`thinking: disabled`, Claude `disabled` on the models that accept it, `thinking_off`); where
thinking cannot be turned off, a short reply (a title, a suggestion) is asked at low effort with
room for the thinking (`SHORT_REPLY_FLOOR`). `ipc/agent.rs` also lists and reads files
the user picked (`attach_pick`) or dropped from the OS for agent attachments (D131).
API keys live in `<appData>/secrets.json` (`secrets.rs`) and never reach the webview; so do MCP
password inputs (`mcp.input.<server>::<input>`), filled into that server's process or requests
only (D193). D207: the values go to the OS keychain (`keychain.rs`, the `keyring` crate: Windows
Credential Manager, macOS Keychain, the Secret Service; long values split into parts) and the
file keeps a marker per id; without a keychain (headless Linux, `IDE_NO_KEYCHAIN=1`) or for a
value it refuses, the file keeps the value as before. Plain values move on first use. Whether
there is a keychain is asked once per run by reading, never by writing (D480); a mark that isn't
a secret (`set_plain`) stays in the file. Parsers are
pure and tested in `tests.rs`.

## audit/

Append-only `logs/audit.jsonl`: one compact JSON object per dispatched command. Rotates at 10 MB,
keeps 5 (`audit.jsonl.1` … `.5`).

## debug/
A minimal WebSocket client for debuggers' inspector sockets (D143: Node's `--inspect`): local
addresses only (127.0.0.1, localhost, ::1), text frames, pings answered, messages up to 64 MB.
Commands `debug_socket_connect` / `debug_socket_send` / `debug_socket_close`, and
`debug_inspector_targets` (an inspector's `/json/list`, to attach to a running Node, D145). DAP
adapters use the stdio host (`lsp/`) instead. `debug_local_get` (`ipc/process.rs`, D196) reads an
http:// URL on a local address, for the source maps a dev server serves while debugging a page in
Chrome or Edge.
D204: `debug_dap_connect` — a debug adapter listening on a local port (Delve), DAP's
Content-Length framing over the same channel (`dap_frame`, tested). `autoattach.rs` (tested) —
auto-attach registration folders under `<data>/debug-attach/<hex id>` and `bootloader.js`
(NODE_OPTIONS=--require: Node child processes and a JavaScript debug terminal's programs open
their inspector, register and wait): `debug_autoattach_prepare` / `_take` / `_dispose`.
`processes.rs` — `debug_list_processes` (`ps`, or PowerShell's Win32_Process as JSON).
`browsers.rs` (tested) — `debug_find_browser { kind }`: where Chrome or Edge is (both Program
Files folders, LOCALAPPDATA, Windows' App Paths, PATH); the page's fs access can't look there.
`pane_port.rs` (tested) — `debug_set_pane_port`: the browser pane's WebView2 debugging port for
the next start (WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS, kept out of terminals and commands).
`pty_spawn` takes `env` for interactive shells too (the JavaScript debug terminal).

## desktop/

Desktop control for the agent's `computer` tool (D353; commands in `ipc/desktop.rs`). Windows
only (`supported()` is false elsewhere and every call fails): `win.rs` lists monitors, captures an
area of the virtual desktop scaled to the model's size with GDI `StretchBlt` (HALFTONE) into BGRA
bytes, names the app at a point or in front (`WindowFromPoint` / `GetForegroundWindow`, the root
window's process and title, `is_self` for the IDE's own windows) and sends input with `SendInput`
(absolute moves over the virtual desktop, clicks with held keys, drag in steps, wheel ticks,
Unicode typing, virtual-key chords). `banner.rs`: the always-on-top "Controlling your computer"
window with Stop on its own thread (no-activate, excluded from captures) and an Esc watch that
ignores the IDE's own injected keys. Policy (which apps, grants) is the webview's.

## browser/

Browser previews (D89). `proxy.rs`: a hyper server on 127.0.0.1:<random> per target — a local dev
server (requests forwarded over hyper's client, WebSocket upgrades piped both ways, HTML bodies
get the bridge tag, frame-blocking headers dropped, redirects rewritten) or a workspace folder
(static files, no `..` or symlinks out). Requests must name the proxy as Host (no DNS
rebinding). `bridge.js` is the page-side script, also the initialization script of external
windows (`BrowserService::open_window`, labels `browser-*`, which may call only
`browser_bridge_post`). `netlog.rs`: every proxied request (headers, bodies ≤ 2 MB, 64 MB total,
timing) streamed to the IDE over the `browser_subscribe` Channel with external windows' reports;
`devtools.js` is the bridge's DevTools half (DOM, styles, storage, resources). Static previews
serve unsaved editor text (`browser_overlay`), and `/__ide/live?since=N` (D284) answers when
the change counter `browser_overlay` bumps moves (25 s at most): a preview open in an outside browser
reloads on it. `net_port_open` confirms detected servers. `browser_bridge_source` (D341) hands the
bridge to the IDE, which installs it over the DevTools protocol in a page of the user's own Chrome
or Edge (there it posts through a protocol binding and leaves links, keys and scrollbars alone).
`trusted_input.rs` (`browser_trusted_input`, D346): one `Input.*` DevTools protocol call into an
IDE webview through WebView2's in-process `CallDevToolsProtocolMethod` (no debugging port; any
other method refused), so a browser tab's page gets trusted events; Windows only.
`stream.rs`: request bodies forwarded as they arrive and HTML passed on as it comes, the bridge
tag inserted once `<head>` is seen (`/__ide/post` is the passing page a form posted into a new tab
is sent from). `embed.rs` (`browser_embed_open` / `_place` / `_focus`): another site in a child
webview of the IDE window over a browser tab (Tauri's multi-webview, the `unstable` feature;
Windows and macOS), labelled like site windows; site webviews never load the IDE's own origins.
`downloads.rs` (`browser_downloads`, `browser_download_cancel` / `_open` / `_reveal`,
`browser_downloads_clear`): downloads of the main webview, site windows and embedded sites, as
`BrowserEvent::Download` (Windows: WebView2's download operation with progress and cancel, its
own UI suppressed; elsewhere Tauri's start and end). Because a window can now hold several
webviews, code looks "main" up with `get_window` / `get_webview`, drops are also read from
webview events, and `capabilities/default.json` grants by webview (`main`), not by window.
Commands in `ipc/browser.rs`. D565: `browser_proxy` also serves a chat's own folder, or a
folder inside one, with no folder open (`agent::scratch::within`); nothing else outside the
workspace.

## extensions/

Third-party extensions on disk (D102): installed ones in `<appData>/extensions/<id>/`, unpacked
folders from `registry.json`; manifests listed for the frontend to validate, files read only from a
known extension root by a relative path, install (copy via a staging folder) and uninstall,
per-extension storage files. Webview panels are served by the browser proxy in static mode with a
restrictive CSP (`browser::webview_target`); a panel an extension's code opens at run time has its
HTML served there too, at `/__webview-<name>.html` (`ext_webview_page`, `Shared::webview_pages`, keyed
by the folder). Files of the folders its pages may read besides its own (VS Code's
localResourceRoots: the workspace's folders and declared roots inside them, `ext_webview_roots`,
`Shared::webview_roots`) are served at `/__fs/<absolute path>` (`proxy::resolve_rooted`: a file
inside one of them once links are followed). Commands in `ipc/extensions.rs` (`ext_fetch` makes the
HTTP requests the frontend allowed). `download.rs`: git repositories cloned into a scratch folder
(D185); `vsix.rs` (D200): a `.vsix` / `.zip` unpacked there (`ext_unpack_vsix`; stored and
deflated entries through `flate2`, already in the build for png and the updater; names that would
leave the folder, encryption and Zip64 refused; sizes capped and CRCs checked), installed and
discarded the same way. `store.rs` (D254): the extension store, Open VSX: search and an
extension's details as its JSON (`ext_store_search`, `ext_store_details`), and a version's
`.vsix` downloaded over https from Open VSX's hosts only and checked against the SHA-256 it
publishes (`ext_store_download`), then installed like any `.vsix`. `ext_node_host_script` (D255)
writes the Node extension host's script (the frontend's bundled copy) to `<data>/extension-host`,
named by its hash, for `node` to run.

## exec/

Non-interactive commands for agents (`exec_run`): the user's login shell (`$SHELL -lc`, or
PowerShell `-NoProfile -Command` on Windows), cwd inside the workspace, output streamed as it
arrives, exit code, timeout and cancel (kills the process group / tree).

`search_dirs` / `path_search_dirs` (D469) are the folders a program is looked up in: PATH's
absolute entries only. An empty or relative entry means "the working directory" to the
system, and the app is often started from inside a folder it doesn't trust. Everything that
finds a program by name (the shells in `pty/`, the formatter lookup, `lsp/`) goes through
them; a bare name that isn't found is NotFound, never handed to the system to search for.

Since the D469 audit, elsewhere in this folder: addresses are parsed before they are judged
(`accounts::http::secure_or_loopback`, used for the accounts server, pictures and frames);
`git` gets `--literal-pathspecs` wherever the IDE names files (`git::LITERAL_PATHS`) and
`git_show` takes `exact` (non-UTF-8 text is an error, for hunk staging); the registry of
extensions is never rewritten from a failed read; `ext_webview_page` takes `scripts` (a page
stored with `false` is served with a policy that runs none); a snapshot's paths are refused
unless they are written as the file system reads them (`sync::snapshot::safe_join`).

The command sandbox (`exec/sandbox.rs`, D336): `exec_run { sandbox: true }` runs the shell under
the OS's isolation with writes limited to the command's workspace folder, its repository's git
folder and a temp folder. Windows: cmd started suspended, its token lowered to low integrity
(`job::spawn_then`), then PowerShell from it (the script in `AGENT_SANDBOX_SCRIPT`); the folders get
an inheritable low mandatory label once (`windows_low::mark_writable`), TEMP/TMP go to
`<LocalLow>\<data folder>\sandbox-temp`. Reads and the network aren't limited there. macOS:
`sandbox-exec` with a profile (`macos_profile`: no writes outside, no network but localhost).
Linux: `bwrap` when installed (`bwrap_args`), else none. Remote and WSL folders: never.
`exec_sandbox_info` says what this system has; `ExecResult.sandboxed` whether a run was.
D348–D350: `exec_run`'s `sandboxPolicy { denyRead, allowWrite, allowHosts }` (`SandboxPolicy`,
`Sandbox::with_policy`). `exec/sandbox_net.rs`: a filtering HTTP proxy per sandboxed command
(`NetProxy`, CONNECT and plain HTTP, allowed hosts only, loopback always; the refused hosts come
back as `ExecResult.blocked_hosts`), set through the proxy variables: on macOS the only way out, on
Windows for proxy-aware tools only (a normal user can't add a WFP filter: `sandbox_win_tests.rs`),
on Linux only with allowed hosts (bubblewrap then shares the network). `exec/sandbox_read.rs`:
the denyRead entries expanded (`~/`, `${secrets}`, `${keychains}`, `${browserProfiles}`,
`${envFiles}`), hidden by sandbox-exec deny rules, bubblewrap tmpfs / /dev/null mounts, or on
Windows a medium no-read-up label set once and recorded in `<data>/sandbox-hidden.json`;
`exec_sandbox_unhide` puts the labels back. `exec/sandbox_protect.rs` (D392): what a command
may not write inside its folders, as Claude Code's sandbox: git's `config`, `config.worktree`,
`commondir`, `hooks` (also under `modules/` and `worktrees/`), the repository's `.git` itself,
`.claude`, `.codex`, `.cursor`, `.mcp.json` and the IDE's folders (`protectFolders` in the
policy): macOS deny rules after the allow, bubblewrap read-only binds of what exists. Windows
can't hold them (the folder's low label lets them be deleted and remade): `git/guard.rs` there.

Project formatters (`exec/format.rs`, D140): Biome / Prettier from node_modules, Ruff / Black,
rustfmt, gofmt, clang-format detected from the file up to the root, text through stdin/stdout
(`format_project`); `find_program` finds tools also when the app's PATH is short.

## fs/

Workspace-scoped file access. `Workspace::resolve` canonicalizes every path (via the nearest existing
ancestor for new paths) and rejects anything outside the open folder. A file the user opened from
outside it (`allow_file`) is in scope alone, also when it and its folders don't exist yet (saving
creates them, m7.12). A headless helper's git worktree is an extra root while it works
(`allow_root` / `forget_root`, commands `workspace_allow_root` / `workspace_forget_root`): only a
linked worktree of the open folder's repository is taken, everything inside it is in scope like
the open folder's (`resolve`, `resolve_entry`, `root_of`; `scope_root` for `search_start` and
`index_query` with `root`, which walks it with `index::query_walk`), and opening or closing a
folder forgets it. Multi-root workspaces (several folders in one window, VS Code's
`.code-workspace`): the first folder stays `root` (the primary); `set_folders`
(`workspace_folders_set`, one `FolderStatus` per path, a missing folder reported and left out)
adds the others, in scope exactly like the root (`resolve`, `resolve_entry` — no workspace folder
itself is ever renamed, moved or deleted, nested ones included — `root_of`, `scope_root`;
`folder_of` / `all_folders` leave helper worktrees out). `set_file` (`workspace_set_file`) keeps
the open `.code-workspace` file: `location()` (it, else the root) keys the per-workspace state,
the window registry and the window's place. `workspace_file_read` / `_write` touch only absolute,
local `*.code-workspace` files (`checked_workspace_file`), `workspace_untitled_path` hands out
`<data>/workspaces/untitled/<ms>.code-workspace`, `workspace_folders` lists them root first.
`open` and `close` forget the folders and the file. `list_dir` lists one level,
dirs first, natural order, `.gitignore` matches flagged `ignored`. Create/rename/delete with name
validation; writes go through `store::atomic_write`.

`fs/encoding.rs` (D204): legacy text encodings. `encode` writes any WHATWG encoding with
`encoding_rs` without replacement (characters it can't hold are returned, so a save never writes
`&#NNNN;`); `guess` asks `chardetng` (Firefox's detector) about bytes that aren't UTF-8
(`files.autoGuessEncoding`). Commands `encoding_encode` (body: the text; header `x-encoding`) and
`encoding_guess` (body: the bytes). Decoding stays in the webview's `TextDecoder`, the same tables.

## git/

Git through the user's `git` CLI (D5, D65): `mod.rs` builds machine-friendly commands (no prompts,
no optional locks, no colors; on Windows the local git also gets `-c core.longpaths=true`, so paths
over 260 characters work); `status.rs` parses `status --porcelain=v2 -z`; `ops.rs` has the
operations (remote ones stream progress lines). Hunks are staged by writing a file's new index text
(`write_index`, via `hash-object --path` so clean filters and line endings apply), computed in TS
from a line diff (D66); `show` returns text in working-tree form (`cat-file --filters`) so the two
sides compare directly. `service.rs` holds the open repo and turns paths into repo-relative ones
(`find_workspace_repos`: each other workspace folder's own repository, kind "folder", then the
nested ones and submodules of every folder; `git_init { folder }` in any workspace folder);
`watch.rs` watches the git dir (HEAD, index, refs). Tests in `tests.rs` use throwaway repositories.
D139: `ops::log_graph` (date-ordered, HEAD + upstream or `--all`) for the commit graph;
`worktree.rs` (list / add / remove / prune); `rebase.rs` (interactive rebase from a prepared todo
list: `GIT_SEQUENCE_EDITOR=cp "$IDE_REBASE_TODO"`, rewords by `exec git commit --amend`);
`github.rs` (pull requests / issues through the `gh` CLI, fixed operations); `askpass.rs` (the
binary as git's and ssh's askpass: `main.rs` calls `askpass_client()` first, which relays the
prompt to the running IDE over a token-checked 127.0.0.1 socket). `journal.rs`: every `run`'s
arguments, time and error (the last 1000), read redacted by `log_git_commands` (in
`ipc/diagnostics.rs`) for the Git output channel's command lines. `guard.rs` (D392): every `run`
first checks that a repository where sandboxed commands ran (`arm`, from `exec_run`) still has
the git settings recorded then; changed, it fails with `GitSettingsChanged` until
`git_trust_settings`. The IDE's own commands that may change settings record what they left
(`settle`); the record lives in `<data>/git-guard.json`, an earlier session's dropped once it
matches.

## history/

Local history and the app trash (D86): `LocalHistory::record` snapshots a workspace file's bytes
(`<appData>/history/<hash>/`, `entries.json` index, deduplicated, 50 per file, ≤ 1 MB);
`before_write` keeps what was on disk before the app's first write or after an outside change.
`fs_write` and `search::replace` record through it. `trash` / `untrash` move items into
`<appData>/trash/<id>/` and back (swept at startup after 30 days; "Restore deleted files…" lists them). Commands in `ipc/history.rs`.

## index/

Workspace file list for quick open (`index_query`). Built by an `ignore` walk when a folder opens
(`FileIndex::open`, called from `workspace_open`), rebuilt in a background thread when its watcher
reports structural changes. `fuzzy.rs` ranks paths (tested; a first look without allocating
skips the paths a query can't match, D254). See docs/decisions.md D57.
Its watcher has no file-id cache (`NoCache`, D250): the recommended one walks and opens every
file under the folder before `workspace_open` returns. Every workspace folder has its own list,
walk and watcher (`set_folders` adds and drops the others, keeping unchanged ones); a query merges
them, and an item from another folder than the primary carries `root` (its folder), `path`
relative to it. `index_query { root }` with a workspace folder lists that folder alone.

## instances/

Windows across processes and the command line (D209). `mod.rs` (tested): each window's
registration in `<data>/windows/<pid>.json` (port, token, folder, last focus; written 0600), the
line protocol (`ping`, `focus`, `open { files, diff, wait, add }`; `add` left out when empty),
which window gets files (the one with their folder, else the last focused; `--add` folders always
the last focused) and which folders a new session reopens. A window with a `.code-workspace` file
open registers that file as its folder, so `<cli> team.code-workspace` focuses it. `server.rs`:
this window's listener on 127.0.0.1 (token checked), requests to the frontend through a Channel
(queued until it listens), `--wait`'s second line once the frontend says the tabs closed; on
quit the last window keeps its entry for `window.restoreWindows`. `client.rs`: `main.rs` calls
`cli_forward()` first — a folder already open is focused, files go to a running window
(`AllowSetForegroundWindow` on Windows), `--wait` starts a window when none runs and blocks; from a
shell (the PATH shim's `IDE_CLI`, a terminal on stdout) a new window starts detached.
`shell_command.rs` (tested): "Install shell command in PATH" — Windows: a `.cmd` shim (next to a
per-user install's exe as `bin\<name>.cmd`, else in the data folder) and the user PATH
(HKCU\Environment through PowerShell, REG_EXPAND_SZ kept, the value passed in a variable; never
the system PATH); macOS: a symlink in `/usr/local/bin` through the administrator prompt
(`osascript … with administrator privileges`, paths quoted for sh and AppleScript, tested),
`~/.local/bin` when refused; Linux: a symlink in `~/.local/bin` (or `~/bin` when only that is on
PATH). The shim makes cmd.exe / PowerShell wait for `--help`, `--version` and `--wait`; a plain
`<cli>` / `<cli> -n` from a shell detaches (`client::should_detach`).
Empty windows (m7.12): each window has a backup id (random, or `--restore-empty <id>`); while it
has no folder the frontend keeps its unsaved text in `<data>/windows/empty/<id>.json` (0600,
`instances_empty_backups_save` / `_load`). The first window of a session gets the leftover ids
with the folders (`instances_restorable` → `{ folders, empty }`, newest first) and may adopt one
(`instances_adopt_empty`); `app_new_window { empty }` starts the others (only ids handed out).
`instances_others_running` tells the frontend whether closing this window ends the session.
`jump_list.rs` (Windows) and `dock_menu.rs` (macOS, unverified: `applicationDockMenu:` added to
the app delegate's class with plain Objective-C runtime calls) both take `jump_list_set`.

## ipc/

Public Tauri commands, one file per domain (`accounts`, `agent`, `app`, `browser`, `extensions`,
`fs`, `git`, `history`, `mcp`, `process`, `settings` — mirroring `src/core/ipc/`); thin wrappers that scope-check paths and call the service
modules. All are `async` (off the main thread). Each command has a generated
`allow-<command>` permission (build.rs), granted in `capabilities/default.json`.
`settings.rs` also lets the fs commands reach the user settings, keybindings and snippet files
(and the agent's user files: `<config>/memory`, `agents`, `commands`, `AGENTS.md`, plus
`~/.claude/CLAUDE.md` and `~/.claude/commands/*.md`, D200), and saves / opens settings profiles through the system dialog (`profile_save` / `profile_open`,
D130). `skills.rs` (D206): the agent's user skills folders — `~/.claude/skills`,
`~/.cursor/skills`, `~/.agents/skills` read only, the IDE's own `~/<dataFolderName>/skills` read
and written (no links below a skill's folder) — and `skills_delete_user`; D221: `skills_watch_start` /
`skills_watch_set_dirs` watch the user skills folders themselves, recursively (`skills_watcher`).
`agent_session_save` takes `expect` (a version from `agent_session_version`: mtime and size) and
refuses a save over another window's newer one.

## mcp/

MCP server with `rmcp` (Streamable HTTP) on 127.0.0.1:<random>, bearer token per start, rmcp's
Host/Origin checks. `handler.rs` lists tools/resources from the catalog the frontend pushes and
forwards calls/reads through `bridge.rs` (a Channel to the webview + `mcp_respond`). `http.rs` is the
hyper server and token check. The URL and token are written to `<app data>/mcp.json` while running.
Test: `tests.rs` (401 without the token, initialize + tools/list with it). See docs/mcp.md, D64.
D497: `stdio_connect.rs` is the binary as a stdio MCP server other apps start (`--mcp [--folder
<dir>] [--user-data-dir <dir>]`): it finds the window to talk to in `<data>/mcp/<pid>.json`
(`McpService::announce`, `mcp_announce`: written while the server runs with `mcp.enabled` on) and
the windows' registry (the folder's window, else the last focused), keeps a session of its own
there with the app's name, answers itself while no window runs (`ide_open` starts one), and
finds the IDE again after a restart. Tests: `stdio_connect_tests.rs`.
`remote.rs` (D193) is the client side for the agent's remote MCP servers: Streamable HTTP POSTs
(`mcp_remote_post`; https or localhost, no redirects), JSON or server-sent events back. D200:
the server's own requests and notifications in an event stream (an elicitation it waits on) go
to the page at once over the command's Channel, not with the reply.
D204: `oauth.rs` signs in to remote servers (RFC 9728 / 8414 discovery, dynamic client
registration, PKCE S256, a loopback redirect; `mcp_oauth_begin` / `_finish` / `_status` /
`_sign_out`), keeps tokens in the secrets file (`mcp.oauth.<server>`) and `remote::post` sends and
refreshes them (tested against a mock authorization server, `oauth_tests.rs`). `ide_ws.rs` is
Claude Code's IDE integration: the `~/.claude/ide/<port>.lock` file and an in-house WebSocket
(RFC 6455) MCP server with the auth-token header check (`ide_integration_*`; `ide_ws_tests.rs`).
D207: a 403 with `insufficient_scope` notes the challenge and fails with an error the page turns
into a step-up sign-in (`oauth::begin` asks for the granted scopes plus the new ones);
`stream.rs` keeps a remote server's GET stream open (`mcp_remote_listen` / `_unlisten`: events
on a Channel, reconnect with backoff and Last-Event-ID, 405 = none; tested against a local
server); `executeCode` is listed for Claude Code.
D222: `app_windows_alive(tags, folders)` answers a tag this process doesn't know from the window
registry (`instances::open_with_folder`: a live window with that folder); `agent_session_stamps`
gives each saved chat's size and modification time, so the worktree overview reads only changed
chats.
D223: `stdio_proxy.rs` makes the binary a stdio MCP server for agents that take no HTTP ones:
`<binary> --mcp-stdio-proxy <url>` with the token in `IDE_MCP_PROXY_TOKEN` (checked in `main.rs`
before anything of the app starts, like askpass); loopback `http://…:<port>` only; each stdin line
is POSTed with the session id and protocol version from initialize, answers (JSON or SSE) come
back one per line, requests run side by side, initialize and notifications in order, a refused
request gets a JSON-RPC error, stdin closing sends DELETE (`mcp_stdio_proxy` gives the frontend the
binary's path; tested against a local server, `stdio_proxy_tests.rs`). D233: after
`notifications/initialized` it also opens the standalone GET stream (Accept `text/event-stream`,
session, protocol version, `Last-Event-ID` on reconnect, stream.rs's `backoff`); the server's own
messages there go to stdout; 405 or a non-stream answer stops it, 404/401/403 too (tested against
`tests/fixtures/mock-remote-mcp.mjs` when Node is installed). `ide_ws.rs` tracks each
connection's calls and, when it closes, fails them and sends the webview `BridgeRequest::Cancel`
(a diff tab Claude Code left).

## url_scheme.rs

Links to the IDE (D255): `<urlScheme>://<extension id>/…` (product.json) reach an extension's URI
handler. `cli.rs` takes such an argument as `open_url`; a running window gets it over the instance
protocol (`Request::Open`'s `url`), a new one from its own command line. On Windows an installed
build registers the scheme for the user at start (`HKCU\Software\Classes\<scheme>`), only when it
points elsewhere; macOS and Linux declare it in their bundles.

## accelerators.rs

WebView2 (Windows) browser accelerator keys off for every window (D138), so keys like
Ctrl+Shift+P reach the page.

## file_types.rs

Windows' "Open with", file icons and Default apps (D471): `register` / `unregister` write and
remove the keys under HKCU from one table (`TYPES`); the installer runs them as
`--register-file-types` / `--unregister-file-types` (`src-tauri/windows/`), and start-up registers
once per version. Icons: `src-tauri/filetypes/*.ico`, drawn by `scripts/build-filetype-icons.ps1`.
`registry` has the small HKCU helpers `url_scheme.rs` uses too.

## frame_guard.rs

WebView2 (Windows) doesn't apply the page's CSP `frame-src` to a frame's own later navigations
(D253): each frame created directly in the IDE's page (main and pop-out windows) gets a
navigation check with the same rule (`http://127.0.0.1:*`, `about:`; `frame_allowed`, tested).
Frames inside those aren't touched. The opener plugin runs without its link-click script (lib.rs):
on WebView2 it ran in the browser pane's page frames and took their `target=_blank` links.

## job.rs
Children the IDE spawns for itself (PTYs, `exec`, formatters, language servers) go into one Windows
job object with `KILL_ON_JOB_CLOSE`. The children end with the IDE however it ends, so no orphaned
shells or console hosts are left (D180). It's a no-op elsewhere. m7.12: they're started suspended,
put in the job, then resumed, so nothing they start escapes it: `spawn(cmd)` for a
`std::process::Command` (adds `CREATE_NO_WINDOW | CREATE_SUSPENDED`, resumes the thread found with
a Toolhelp snapshot), `adopt_handle` for the terminals' own spawner (`pty/conpty.rs`); `adopt(pid)`
is the old racy way, kept for callers that can't. D264: `spawn_owned` also puts the program in a job
of its own, nested in the IDE's (`OwnJob`; dropping it ends everything in it): stdio servers
(`lsp/`, the Node extension host among them) close theirs when stopped or reaped, so what a
crashed server started doesn't run on until the IDE closes.

## lsp/

The stdio JSON-RPC host: spawns a process (language server, MCP server, ACP agent, debug adapter,
notebook kernel host), frames messages both ways (`framing.rs`: LSP's `Content-Length` headers or
newline-delimited JSON; for a program's output, its lines or, `chunks`, what the pipe has as it
comes, UTF-8 characters kept whole) and forwards them over a Channel. The protocols are TS (`src/core/lsp`,
`src/core/mcp`, `src/core/acp`); Rust only moves bytes. `LspHost` is a cheap clone (shared maps):
the IPC commands run its blocking calls (a write to a full pipe, killing and reaping a process
tree) on `spawn_blocking` threads through `LspHost::blocking` (D218). Closing the folder stops
its servers but not an extension's own processes (`ext-node:…`, `ext:…`: `stop_folder_servers`,
D271).

## pty/

`portable-pty` sessions: default shell (login shell on Unix, PowerShell on Windows), raw output over a
Channel, exit as `{ "exit": code }`, write/resize/kill. Flow control: reading pauses above 512 KB of
unacknowledged output and resumes below 128 KB (`pty_ack`). One thread reads, another sends what
arrived within 5 ms (at most 256 KiB) as one message (D254: ConPTY hands a flood over in many
small reads, and each message and ack is an IPC round trip on WebView2). All shells are killed on
app exit.
`pty_spawn` with a `run` spec (D134) starts a task instead of an interactive shell: a command line
through the task's or the default shell (`-l -c`, `-Command`, `/d /c`) or a program with its
arguments, with extra environment variables; `${env:NAME}` is expanded there. Which shell starts
(the default one, a profile's command, a task's variables) is `shell.rs` (split from `mod.rs`, D245).

`commands.rs` parses shell-integration marks (OSC 633/133) into command records; `integration.rs`
writes the scripts in `scripts/` to the app data folder and starts bash/zsh/fish/PowerShell with
them (D62). `pty_commands` returns the records. zsh's script prefixes `PROMPT_EOL_MARK` with the
D mark while a command runs (PROMPT_SP prints the mark before precmd), so records don't end with
a stray `%` / `#` (D207).

D204: `profiles.rs` finds the installed shells (VS Code's detected profiles: PowerShell 7, Windows
PowerShell, Git Bash via the registry / install folders / `git.exe` on PATH, Command Prompt,
Cygwin, WSL distributions; `/etc/shells` on macOS / Linux) for `pty_profiles` (which also says
whether a sideloaded `conpty.dll` sits next to the app); `pty_spawn`'s `profile` starts one (first
existing `path`, `args`, `env` with null to unset), with integration when its arguments allow
(`integration_flags`). `suggest.rs`: program names on PATH (cached, `pty_path_commands`) and a
folder's entry names relative to a live terminal's folder (`pty_list_dir`) for suggestions.

D229: `globals.rs` asks a live terminal's shell for the user's aliases and functions
(`pty_shell_globals`: bash / zsh / fish `-i -c` with `alias` and their function lists, PowerShell
`Get-Command -CommandType Alias,Function`; 5 s at most, text after a marker line; the frontend
parses it). A `.bat` / `.cmd` process task runs through `cmd.exe /e:ON /v:OFF /d /c %VAR%` with a
line quoted as Rust's std does since BatBadBut (`batch_quote`, `batch_command_line`): the variable
keeps portable-pty from quoting it the C way, and an expanded variable isn't expanded again. A task
in a WSL folder runs in its `options.shell` / the linux automation profile, else bash
(`wsl_task_shell`).

m7.12: task command lines live in `tasks.rs` (`task_command` returns a `TaskLaunch`). A shell
task run by cmd.exe gets its line verbatim: `/d /s /c "<line>"` (`cmd_verbatim_tail`), the
command-line tail passed as written by the spawner, so `echo "a b"` and quoted programs reach cmd
as typed (C quoting gave `\"`).

**Windows spawner** (`conpty.rs`): the IDE starts ConPTY children itself instead of portable-pty's
spawner (portable-pty still runs Unix ptys). Same pseudo-console flags, stdio and environment
block; differences: a `conpty.dll` + `OpenConsole.exe` next to the exe are loaded by full path
(else kernel32's ConPTY; `pty_profiles` → `conpty` says which actually loaded), the child is
created suspended, adopted into the job and resumed, and a verbatim command-line tail is allowed,
and the child's PATH is the IDE's own first, then the registry's additions (portable-pty's builder
starts from the registry's environment, which dropped what the IDE was started with).

**Process revival** (`revive.rs`, VS Code's): each session keeps its last 1 MiB of output in a
ring with absolute byte offsets. `page_loaded { page }` (main window) detaches the terminals of
every other page instead of killing them (`detach_except`); output keeps being read into the ring.
`pty_attach { id, key, since, cols?, rows?, onOutput, page }` takes one back: `key` is the secret
`pty_spawn` returned in `PtyInfo.key` (a tab saves it), `since` the output offset its saved screen
reflects; the bytes after it go first on the new channel (else the whole lines kept), then live
output. Errors: "Gone" (ended, or another run of the IDE), "AlreadyAttached" (a page has it; the
frontend retries ~2 s). `pty_detach { id }` lets one go without ending it (a view dropped mid
restore). A detached terminal not taken back within 60 s (`ORPHAN_GRACE`) is killed (tree and
all on Windows); app exit still kills everything (`kill_all`).
## remote/

Remote development (D252; the protocol is docs/remote.md, the server `src-tauri/remote-server/`).
A window works on one remote (`ssh:<host>`, `container:[user@]<id>` for a dev container (D266), or
`wsl:<distro>` for development and the UI tests),
process-wide (`active()`: every window is a process). `mod.rs`: the remote, `connect` /
`disconnect`, `is_remote_path` (the one rule: on Windows a POSIX path starting with `/`, not `//`,
in a remote window; elsewhere a remote window's path outside the app's own folders), `of_dir`,
`posix`, `command` + `share_env` (a program through the relay, like `wsl::command`), blocking
helpers (`is_dir`, `is_file`, `kind_blocking`, `subdirs_blocking`, `run_sh`), the remote trash
(`trash` / `untrash`, `~/<serverDir>/trash`), the git directory poll (`poll_git_dir`), and the
dispatch of `watch.batch` (by watcher name: `explorer`, `settings`, `docs`), `index.changes` and
`search.event`. `connection.rs`: `RemoteConn` (frames, ids, `call` / `call_blocking`,
`open_stream_blocking`, `StreamEvent`, lost-connection handling, remote errors as the app's).
`transport.rs`: `Authority` (validation: no leading `-`, `[A-Za-z0-9._@:\[\]%-]`; a container: one
`user@`, never an option-like container), the ssh, wsl.exe and `docker exec -i` commands (`-T`, keepalives, `BatchMode=no`, `-p` from `host:port`, askpass forced),
`~/.ssh/config` hosts. `install.rs`: the one-connection setup script (`uname`, the installed
server at `~/<serverDataFolderName>/<version>-<sha256[..12]>/ide-server`, else an upload of the
bundled build through `head -c`), `handshake`. `relay.rs`: the loopback relay listener and the
`--remote-relay` client (frames over TCP, token, stdin/stdout/stderr, exit codes, Ctrl+C → SIGINT
on Windows). `pty.rs`: a terminal as a remote pty (`Console::Remote` in `crate::pty`; no local
ConPTY, no pid). `ports.rs`: forwarded ports (`tcp.connect` per connection). `fs.rs`: the file
commands' remote side. Commands in `ipc/remote.rs`: `remote_connect { authority, onEvent }`,
`remote_askpass_answer`, `remote_disconnect`, `remote_status`, `remote_browse`, `remote_log`,
`remote_hosts`, `remote_forward_port`, `remote_unforward`, `remote_forwarded`, `remote_listening`.

## search/

Text search (`search_start` → Channel of `SearchEvent`, `search_cancel`) with grep-searcher /
grep-regex and the same ignore rules as the index plus include/exclude globs (ignore files and
symlinks per options; a workspace-relative file path means that one file); `search_replace`
rewrites files atomically with the `regex` crate, optionally only on given lines and keeping each
match's case (D139). A query that can match a line break (a regex with `\n`, or text holding a
newline) searches in multi-line mode (D200): each match is reported on the line it starts on,
the range running to the match's end or that line's end; `\n` outside a character class also
matches `\r\n`. Replace uses the same pattern. Tests in `tests.rs`. See docs/decisions.md D58.
One search runs several roots in order (`search_start { root, roots }`, each `scope_root`-checked;
neither: every workspace folder): `rel` is relative to the file's own folder, a file of a nested
folder is reported once, the result cap and the one `Done` count across them.

## store/

`atomic_write` (temp file → fsync → rename; keeps permissions; follows symlinks) and `AppDirs`
(app data/config/logs from the identifier in `product.json`; per-workspace state at
`workspaces/<sha256(canonical root)>/state.json`).

## storage/

What the IDE keeps on this computer (D499). `measure(data, web, worktrees)`: the data folder's
sizes by part (`chats.history`, `extensions.installed`, `files.trash`, `app.logs`…; `data_part`,
`agent_part`), the web view's own folders outside it (`WebDirs`: cache folders by name, the rest
as page data), saved chats, and for each worktree given its package and build folders
(`package_dirs`: `node_modules`, a `target` beside `Cargo.toml`, a `venv` with `pyvenv.cfg`, tool
caches; never `dist` or `build`) and when it was last touched. `clear_worktree_packages` deletes
those folders only in a linked worktree (`is_linked_worktree`: `.git` is a file), never in a
repository's own folder. `mark_clear` / `clear_marked`: "Clear cache and restart" leaves a marker
and the next start deletes the web view's caches and earlier sessions' logs before a window
opens. Commands (desktop only, `ipc/storage.rs`): `storage_measure`, `storage_clear_worktrees`,
`storage_clear_cache`. Tests: `storage/tests.rs`.

## diagnostics/

Alpha support (D204). `log.rs`: the session log, one file per run in
`<data>/logs/sessions/session-<UTC time>-<pid>.log`, the last 10 kept, each capped at 4 MB, every
line redacted (`redact.rs`: keys, tokens, `key=value` secrets, URL passwords, the home folder);
the panic hook writes Rust panics with a backtrace (never waiting for the log's lock).
`zip.rs`: a small deflate zip writer for the problem report. `mod.rs`: the one-shot
`next-start-extensions` flag ("off" / "on", read and removed at start; "on" overrides
`--disable-extensions`) and `last-version` (for What's new). Commands in `ipc/diagnostics.rs`:
`session_info`, `log_write`, `log_recent`, `report_save_zip`, `app_relaunch`.

## sync/

Sync (D435, `docs/sync.md`): an account's settings, chats and unfinished work between its
computers, sealed here before anything leaves. Commands in `ipc/sync.rs` (`sync_*`), each
taking the accounts server as `base`.

- `crypto.rs` — device key pairs, the keyring and its generations (`extends`: a new
  keyring continues an older one), handing the keys from one device to another (`box_to` /
  `open_from`: an authenticated box) and sealing content (XChaCha20-Poly1305, HKDF), chunk
  ids (HMAC), the recovery key as text, the pairing code (`commitment`, `pairing_code`:
  six digits from both keys and a value from each side). Unit tested.
- `api.rs` — requests to the sync service with the account's token (a 401 refreshes it once);
  refusals as `Error::Sync(code, message)`: `SyncOffline`, `SyncSignedOut`,
  `SyncUnavailable`, `SyncNotApproved`, `SyncReset`, `SyncFull`, `SyncOff`,
  `SyncRecoveryKey`, `SyncDirty`.
- `vault.rs` — this computer as a device: `status` (which also catches up: answers the
  computer checking it, takes the keys from that computer or from a device on the list it
  holds, removed, reset), `prepare` / `setup` (saved before sent, so it can be picked up
  again), `join`, `review` (starts checking a waiting computer), `join_with_recovery`,
  `approve`, `remove`, `new_recovery_key`, the sealed list of trusted devices and its
  copy and counter kept here, new keys after a removal. Keys that look lost put the state
  aside and delete nothing; with no state but both keys held, `way_back` makes the state
  again when the account lists a device under this computer's key and the trusted list
  names it (D501). State in
  `<data>/sync/local.json`; the device key and the keyring are secrets (`sync-device-key`,
  `sync-keyring`).
- `records.rs` — sealed records with versions: `get`, `put` (done, conflict, or "check the
  chunks again"), `changes`, `update`. A record sealed with newer keys is `unreadable`
  (for now); one that no key opens is `damaged`. `keep` is the service's mark on a record (a
  snapshot pinned from the account page; beside the record, not sealed), and `set_keep` sets
  or clears it (`sync_snapshot_keep`). Every call that names a record passes `named` first:
  a collection and an id are each one part of an address (the service's own patterns), or
  nothing is asked. `api.rs` refuses any path that isn't made of plain parts as well. The
  front end's commands (`ipc/sync.rs`) never name, read the content of, or write the
  backend's own collections (`sys`, `shares`), also not through the record a refused write
  comes back with.
- `chunks.rs` — content as chunks of at most 4 MB named by their content: `Uploader` (asks
  what is missing, sends that a few batches at a time, remembers what a record must name),
  `fetch`, `read`, `read_into` (piece by piece, never whole in memory), `read_within`. A
  length is only what the writer said: no room is made from it, content with more chunks
  than its length allows is refused before anything is fetched, and reading stops the
  moment more arrives than was said.
- `chats.rs` — a chat's file and images as chunks under one record; `pull` saves it into this
  computer's folder for the project, unless the chat here changed since the caller looked
  (`if_stamp`). The chats the person deleted are listed by `agent::deleted_sessions`.
- `project.rs` — a git remote's address in one form, whatever form it was written in; a
  folder's identity remote (`folder_remote`), and whether an address names the repository a
  folder is a clone of (`same_remote`: how a reader's folder is matched to a share).
- `snapshot/` — a project's files as a snapshot (`create`, `estimate`, `fingerprint`,
  `manifest`, `list`, `restore`, `restore_file`, `rewrite` for a pin). Asks git; writes
  nothing inside `.git` to make one; the file list is stored in parts; a folder without git
  honours `.syncignore`, `.gitignore` and `.ignore`; a manifest's paths can't leave the
  project, enter `.git` or name what Windows reserves; a snapshot's remote is used only when
  it is an ordinary address. Every write, read and deletion of a restore finds its place
  through `Project::place`: no link (or Windows junction) anywhere on the way, and what
  exists resolves inside the folder; a capture doesn't read through one either. A list is
  read within what a capture could have written (200,000 files, 100 MB a file, 256 MB of
  list); files and bundles are written to disk a chunk at a time. `CreateOptions::head_only`
  is a share's capture (only what the commit checked out needs, no stash, key files in
  those commits refuse it); `RestoreOptions::network` false is a copy of a share (nothing
  is asked of the snapshot's remote; a commit that is then in neither the folder nor the
  bundles refuses it as `SyncNeedsRemote`). In a folder that isn't trusted yet
  (`git::trust`) a git project's capture, and a restore through git, are refused up front
  as `SyncUntrusted`, in a snapshot's own words; a folder without git isn't.
- `share/` — sharing a project with a team (`docs/sync.md`): `keys` (fingerprints, wraps),
  `pins` (teammates' keys, anchored by a marker in `sys/member`), `plan` (key files, a
  shown remote, what to do about a share's keys, the floor a reader keeps), `sharer`,
  `reader` (also what is news for this computer, `news_of`, and asks), `chats` (D454: a
  shared project's chats, written by the sharer as `chats/<chat>` records through
  `sync/chats.rs` `for_teammates` and `push_text`, listed, read and copied by a reader).
  Whom a share is for (D453, D457) is the sealed record `sys/readers-<project>`
  (`Audience`), and keys go by it alone (`plan::audience`, `plan::allowed`); a shared or
  copied chat is built from a whitelist (`chats::conversation`). The proof of holding a key
  names its purpose where the service knows that form (`Vault::proof`, D458). A copy whose
  snapshot names a commit and carries none can only be made of a clone (`plan::needs_clone`,
  `CopyPlan::needs_clone`): without one, or when the clone fails, it is refused as
  `ShareNeedsClone` and the copy's folder is left empty. Commands in `ipc/share.rs`.
- `incoming.rs` — which of those files are here as a sync download wrote them and weren't
  accepted on this computer (`<data>/sync-incoming.json`, never synced, kept when sync goes
  off): `downloading` (before the write), `list` (drops what was edited here since), `accept`,
  `told`. Commands `sync_incoming`, `sync_incoming_accept`, `sync_incoming_told`.
- `user_files.rs` — the user's own files that sync, under names that are the same on every
  computer (`scan`, which also says what it kept out and whether it saw everything;
  `read`, `write`); only those names resolve.

## team/

A team's library (D442, `src/extensions/team/README.md`): what a team published for its
members, fetched from the accounts server (`/api/team/`, through `sync::api::Api::of("team", …)`:
the same session and token refresh) and kept in `<data>/team/<team>/`. Commands in
`ipc/team.rs` (`team_library`, `team_cache`, `team_fetch`, `team_apply`, `team_clear`,
`team_item_text`, `team_put`, `team_delete`), one at a time. The front end decides which items
are on; where files go is decided here, and nothing a library says is trusted to name a place.

- `mod.rs` — the calls (`listing`, `item_text`, `put`, `delete`), `parse_listing` (unknown
  kinds, names that fit no kind, bad ids, oversized items and repeats left out; at most 500
  items and 20 MiB), refusals as `Error::Sync(code, message)`: `TeamNone`, `TeamNotPublisher`,
  `TeamLapsed`, `TeamNameTaken`, `TeamConflict`, `TeamTooLarge`, `TeamFull`, `TeamMissing`,
  `TeamInvalid`, `TeamOffline`, `TeamSignedOut`. A publish that meets a newer version comes
  back as `Put::Conflict`, not an error.
- `paths.rs` — `check(kind, path)`: the names each kind may have (relative, plain parts, no
  `..`, no `\` or `:`, no hidden files, no Windows device names, the kind's own shape);
  `valid_id`; `folder_name` (a team's folder: its id when that is a plain name).
- `cache.rs` — `library.json` (the list and which texts are here), `items/<id in hex>.txt`
  (every item's text), `active/` (only the items that are on, at their names): `set_listing`,
  `store_text`, `apply` (writes what changed, removes the rest, never a name that fails
  `paths::check`), `clear_others`. Atomic writes.

The front end reads `active/` with the normal fs commands: `ipc::team::read_path` (called from
`settings::resolve`) lets in paths inside a team's `active/` tree, no links, reading only.

## update/

Updates (D192): tauri-plugin-updater, registered only when the build has an update endpoint and
public key (product.json `updates`, or `IDE_UPDATE_*` at build time), so source builds never
connect. Checks `latest.json`, and with the user's go-ahead downloads, verifies, installs and
restarts. Release setup: docs/releasing.md. `update.channel` "beta" (D204) checks the beta
endpoint (`IDE_UPDATE_BETA_ENDPOINT` at build time, else product.json `updates.betaEndpoint`)
with the same public key; without one the check is stable's.

## viewers/

What the file viewers can't do in the page (D472; commands in `ipc/viewers.rs`):
- `archives.rs` — lists an archive without unpacking it or reading it whole: ZIP (`zip`), tar
  with gzip / bzip2 / xz, a lone .gz, 7z (`sevenz-rust2`), and RAR 4 / 5 by walking its headers
  here. At most 20,000 entries.
- `database.rs` — SQLite (`rusqlite`, bundled) opened read-only: tables and views with columns
  and counts, rows a page at a time, one query. An authorizer refuses ATTACH and the functions
  that read files, a statement that isn't read-only is refused, and a progress handler stops what
  runs too long.
- `images.rs` — a PNG or JPEG of an image the webview can't draw: the `image` crate's formats
  (TIFF, TGA, DDS, HDR, QOI, PNM), a PSD's flattened picture and a camera raw file's embedded
  JPEG read here, and on Windows whatever its imaging component has a codec for (HEIC). At most
  8192 px a side.
- `media.rs` (desktop) — the `media-file` URI scheme: a file of the open workspace in parts, for
  the page's audio / video player (Range requests, 4 MB a part). The URL carries a token made at
  start, the path goes through the workspace's scope check, and a remote window's files are
  refused (the page falls back to reading the file).

`fs_read_range` (`ipc/fs.rs`) reads a part of a file (64 MB at most): the PDF and Parquet viewers.

## watch/

`notify` + `notify-debouncer-full` (150 ms). Watches only the directories the explorer asks for
(non-recursive) and sends `{ dirs, paths }` batches over a Channel. See decision D21.
D485: a batch that only says changes came too fast to list names every watched folder
(`batch_of`), and a watched folder that was itself removed, made or renamed is marked stale
and watched again at the next `set_dirs` (the old watch is on the folder that is gone).

## Single files

- `app_package.rs` — Windows (D501): whether this run is inside another app's container (a
  package identity, or a new file in `%APPDATA%` landing somewhere else), and the message a
  window start ends with there (`refuse_inside`; `lib.rs` `refuse_app_package`, not with
  `--user-data-dir`).
- `aux_window.rs` — a tab in a window of its own (D101): the main webview opens `about:blank` and
  fills it; any other `window.open` from the IDE is denied.
- `cli.rs` — command-line arguments (tested): `[folder]` (or an existing `*.code-workspace`
  file), files as `path[:line[:column]]` (`--goto`), `--add <folder>` (repeatable; with no window
  running the first is the new window's folder, `into_window`), `--diff a b`, `--wait`,
  `--new-window`, `--verbose`,
  `--run-test-script`, `--user-data-dir`, `--test-timeout`, `--disable-extensions` (D209).
- `error.rs` — the one error type, sent to the frontend as `{ code, message }`.
- `screenshot.rs` — webview screenshots for agents (D96): WebKitGTK on Linux, WebView2 on
  Windows; not macOS yet.
- `window_bounds.rs` — the main window opens where it was last closed (`<appData>/window.json`:
  normal bounds in logical px and whether it was maximized), unless that screen is gone; not for
  "New window" or test runs.
- `user_folders.rs` — the user's Downloads, Desktop and temp folders for the risky-folder checks
  (D213), in `app_info`'s `userFolders`: Windows' Known Folders (`SHGetKnownFolderPath` through
  Tauri's path resolver) plus `%USERPROFILE%\Downloads`, macOS `~/Downloads`, Linux
  `XDG_DOWNLOAD_DIR` from `user-dirs.dirs` (parsed, tested) plus `~/Downloads`; each as found and
  canonical. `IDE_TEST_DOWNLOADS_DIR` replaces the Downloads list.
- `wsl.rs` — WSL folders (D192): files through `\\wsl.localhost\<distro>\…`, programs inside the
  distribution with `wsl.exe -d <distro> --cd <linux path> --exec …`, polling instead of watching.
